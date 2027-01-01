// Package backup exports a wallet to a self-contained, versioned JSON document
// and restores such a document into a brand-new wallet. Restore never mutates an
// existing wallet, so a backup → restore round-trip is always non-destructive.
package backup

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

// Version is the backup document schema version.
const Version = 1

// MaxRestoreBytes is the largest backup file a restore accepts (256 MiB).
const MaxRestoreBytes = 256 << 20

// errAttachmentMissing is an attachment whose file is no longer on disk.
var errAttachmentMissing = errors.New("attachment file missing")

// Document is the root of a wallet backup.
type Document struct {
	Version      int           `json:"version"`
	ExportedAt   string        `json:"exportedAt"`
	Wallet       WalletMeta    `json:"wallet"`
	Currencies   []Currency    `json:"currencies"`
	Accounts     []Account     `json:"accounts"`
	Payees       []Payee       `json:"payees"`
	Categories   []Category    `json:"categories"`
	Tags         []Tag         `json:"tags"`
	Transactions []Transaction `json:"transactions"`
	Transfers    []Transfer    `json:"transfers"`
	Templates    []Template    `json:"templates"`
	Schedules    []Schedule    `json:"schedules"`
	Assignments  []Assignment  `json:"assignments"`
	Budgets      []Budget      `json:"budgets"`
	Goals        []Goal        `json:"goals,omitempty"`
	Attachments  []Attachment  `json:"attachments,omitempty"`
	// Vehicles were left out until #528, so a restore lost them and every
	// transaction's link to one. Older backups simply have none.
	Vehicles []Vehicle `json:"vehicles,omitempty"`
}

// Vehicle is a backed-up vehicle. Transactions reference it by its in-document id.
type Vehicle struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Plate string `json:"plate,omitempty"`
	Notes string `json:"notes,omitempty"`
}

// Attachment is a backed-up transaction file: its metadata plus the file bytes
// (base64) so a restore is fully self-contained. TransactionID references the
// transaction by its in-document id.
type Attachment struct {
	TransactionID int64  `json:"transactionId"`
	Filename      string `json:"filename"`
	ContentType   string `json:"contentType"`
	Size          int64  `json:"size"`
	Content       string `json:"content"` // base64-encoded file bytes
}

// WalletMeta is the wallet's own metadata.
type WalletMeta struct {
	Title     string `json:"title"`
	OwnerName string `json:"ownerName"`
}

// Currency is a backed-up currency plus its rate history.
type Currency struct {
	ID           int64   `json:"id"`
	IsoCode      string  `json:"isoCode"`
	Name         string  `json:"name"`
	Symbol       string  `json:"symbol"`
	SymbolPrefix bool    `json:"symbolPrefix"`
	DecimalChar  string  `json:"decimalChar"`
	GroupChar    string  `json:"groupChar"`
	FracDigits   int64   `json:"fracDigits"`
	IsBase       bool    `json:"isBase"`
	Rate         float64 `json:"rate"`
	Rates        []Rate  `json:"rates,omitempty"`
}

// Rate is one exchange-rate history record.
type Rate struct {
	Date   string  `json:"date"`
	Rate   float64 `json:"rate"`
	Source string  `json:"source"`
}

// Account is a backed-up account.
type Account struct {
	ID             int64  `json:"id"`
	Name           string `json:"name"`
	Type           string `json:"type"`
	CurrencyID     int64  `json:"currencyId"`
	Institution    string `json:"institution"`
	Number         string `json:"number"`
	BIC            string `json:"bic,omitempty"`
	InitialBalance int64  `json:"initialBalance"`
	MinimumBalance int64  `json:"minimumBalance"`
	Closed         bool   `json:"closed"`
	NoSummary      bool   `json:"noSummary"`
	NoBudget       bool   `json:"noBudget"`
	NoReport       bool   `json:"noReport"`
	Position       int64  `json:"position"`
	GroupName      string `json:"groupName"`
	Notes          string `json:"notes"`
	Website        string `json:"website"`
	// Valuations are the account's recorded asset valuations (asset accounts only).
	Valuations []Valuation `json:"valuations,omitempty"`
}

// Valuation is one dated asset-account valuation.
type Valuation struct {
	Date  string `json:"date"`
	Value int64  `json:"value"`
	Note  string `json:"note"`
}

// Payee is a backed-up payee.
type Payee struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	DefaultCategoryID  *int64 `json:"defaultCategoryId,omitempty"`
	DefaultPaymentMode *int64 `json:"defaultPaymentMode,omitempty"`
}

// Category is a backed-up category.
type Category struct {
	ID       int64  `json:"id"`
	ParentID *int64 `json:"parentId,omitempty"`
	Name     string `json:"name"`
	IsIncome bool   `json:"isIncome"`
	NoBudget bool   `json:"noBudget"`
	NoReport bool   `json:"noReport"`
}

// Tag is a backed-up tag.
type Tag struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// Split is one split line of a transaction or template.
type Split struct {
	CategoryID *int64 `json:"categoryId,omitempty"`
	Amount     int64  `json:"amount"`
	Memo       string `json:"memo"`
	Position   int64  `json:"position"`
}

// Transaction is a backed-up transaction with its splits and tag names.
type Transaction struct {
	ID          int64  `json:"id"`
	AccountID   int64  `json:"accountId"`
	Date        string `json:"date"`
	Amount      int64  `json:"amount"`
	PaymentMode int64  `json:"paymentMode"`
	Status      int64  `json:"status"`
	Info        string `json:"info"`
	PayeeID     *int64 `json:"payeeId,omitempty"`
	CategoryID  *int64 `json:"categoryId,omitempty"`
	Memo        string `json:"memo"`
	IsSplit     bool   `json:"isSplit"`
	ImportRef   string `json:"importRef,omitempty"`
	BankDay     string `json:"bankDay,omitempty"` // the bank's, when the date is not or was not
	// BankPending says whether the bank had not booked it yet. A backup from before
	// it was recorded has none, and the status then says it (see Restore).
	BankPending *bool `json:"bankPending,omitempty"`
	// OtherRefs are the refs it answers for besides, so that no bank adds it again:
	// those of rows merged into it, and its own when it was moved, for the account
	// it came from. BankDay and BankPending are then that account's.
	OtherRefs []OtherRef `json:"otherRefs,omitempty"`
	Tags      []string   `json:"tags,omitempty"`
	Splits    []Split    `json:"splits,omitempty"`
	VehicleID *int64     `json:"vehicleId,omitempty"`
	// TemplateID is the template of the schedule that posted it, which is how
	// the schedules calendar finds it (#546).
	TemplateID *int64 `json:"templateId,omitempty"`
}

// OtherRef is an import ref that a transaction answers for in an account.
type OtherRef struct {
	AccountID int64  `json:"accountId"`
	ImportRef string `json:"importRef"`
	Pending   bool   `json:"pending,omitempty"` // the bank had not booked it yet
}

// refAccount is the account the transaction's own ref belongs to: the one it came
// from when it was moved.
func (t Transaction) refAccount() int64 {
	for _, o := range t.OtherRefs {
		if o.ImportRef == t.ImportRef && o.AccountID != t.AccountID {
			return o.AccountID
		}
	}
	return t.AccountID
}

// Transfer links two transactions as an internal transfer.
type Transfer struct {
	TxnFromID int64 `json:"txnFromId"`
	TxnToID   int64 `json:"txnToId"`
}

// Template is a backed-up transaction template with its splits.
type Template struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	AccountID   *int64  `json:"accountId,omitempty"`
	Amount      int64   `json:"amount"`
	PaymentMode int64   `json:"paymentMode"`
	Status      int64   `json:"status"`
	Info        string  `json:"info"`
	PayeeID     *int64  `json:"payeeId,omitempty"`
	CategoryID  *int64  `json:"categoryId,omitempty"`
	Memo        string  `json:"memo"`
	Tags        string  `json:"tags"`
	IsSplit     bool    `json:"isSplit"`
	IsTransfer  bool    `json:"isTransfer"`
	ToAccountID *int64  `json:"toAccountId,omitempty"`
	Splits      []Split `json:"splits,omitempty"`
}

// Schedule is a backed-up scheduled transaction.
type Schedule struct {
	ID          int64  `json:"id"`
	TemplateID  int64  `json:"templateId"`
	Unit        string `json:"unit"`
	EveryN      int64  `json:"everyN"`
	NextDue     string `json:"nextDue"`
	WeekendMode int64  `json:"weekendMode"`
	Remaining   *int64 `json:"remaining,omitempty"`
	PostAdvance int64  `json:"postAdvance"`
	AutoPost    int64  `json:"autoPost"`
	LastPosted  string `json:"lastPosted,omitempty"`
}

// Assignment is a backed-up assignment rule.
type Assignment struct {
	ID             int64  `json:"id"`
	Position       int64  `json:"position"`
	MatchField     string `json:"matchField"`
	MatchType      string `json:"matchType"`
	Pattern        string `json:"pattern"`
	CaseSensitive  bool   `json:"caseSensitive"`
	SetPayeeID     *int64 `json:"setPayeeId,omitempty"`
	SetCategoryID  *int64 `json:"setCategoryId,omitempty"`
	SetPaymentMode *int64 `json:"setPaymentMode,omitempty"`
	// The account condition, the info and the tags: a backup made before #566
	// has none of them, and restores with none.
	MatchAccountID *int64   `json:"matchAccountId,omitempty"`
	SetInfo        *string  `json:"setInfo,omitempty"`
	SetTags        []string `json:"setTags,omitempty"`
	ApplyOnManual  bool     `json:"applyOnManual"`
	ApplyOnImport  bool     `json:"applyOnImport"`
}

// Budget is a backed-up per-category budget entry.
type Budget struct {
	ID         int64 `json:"id"`
	CategoryID int64 `json:"categoryId"`
	Year       int64 `json:"year"`
	Month      int64 `json:"month"`
	Amount     int64 `json:"amount"`
}

// Goal is a backed-up savings goal with its contributions. AccountID (an
// optional reference) is remapped to the restored account; the running saved
// total is derived from the contributions, so it is not stored.
type Goal struct {
	ID            int64              `json:"id"`
	Name          string             `json:"name"`
	TargetAmount  int64              `json:"targetAmount"`
	TargetDate    string             `json:"targetDate,omitempty"`
	AccountID     *int64             `json:"accountId,omitempty"`
	Note          string             `json:"note"`
	Position      int64              `json:"position"`
	ClosedOn      string             `json:"closedOn,omitempty"`
	Contributions []GoalContribution `json:"contributions,omitempty"`
	Repeats       []GoalRepeat       `json:"repeats,omitempty"`
}

// GoalContribution is one signed top-up (+) or withdrawal (−) of a goal.
type GoalContribution struct {
	Date   string `json:"date"`
	Amount int64  `json:"amount"`
	Note   string `json:"note"`
	// Scheduled marks a movement a repeat added.
	Scheduled bool `json:"scheduled,omitempty"`
}

// GoalRepeat is a scheduled put-in (+) or take-out (−) of a goal.
type GoalRepeat struct {
	Amount       int64  `json:"amount"`
	Note         string `json:"note"`
	Unit         string `json:"unit"`
	EveryN       int64  `json:"everyN"`
	StartDate    string `json:"startDate"`
	Done         int64  `json:"done"`
	UntilReached bool   `json:"untilReached,omitempty"`
	EndDate      string `json:"endDate,omitempty"`
}

// Service exports and restores wallets.
type Service struct {
	db          *sql.DB
	q           *db.Queries
	attachments *attachment.Service
}

// NewService builds a backup Service backed by the write connection pool.
func NewService(write *sql.DB) *Service {
	return &Service{db: write, q: db.New(write)}
}

// SetAttachments wires the attachment service so exports embed attachment files
// and restores recreate them. Optional; when unset, attachments are skipped.
func (s *Service) SetAttachments(a *attachment.Service) { s.attachments = a }

// Export reads a whole wallet into a backup document.
func (s *Service) Export(ctx context.Context, walletID int64) (*Document, error) {
	doc, err := s.exportData(ctx, walletID)
	if err != nil {
		return nil, err
	}
	// Embed attachment files (metadata + base64 bytes) so the backup is
	// self-contained. Skipped when no attachment store is wired.
	if s.attachments != nil {
		atts, err := s.q.ListAttachmentsForWallet(ctx, walletID)
		if err != nil {
			return nil, err
		}
		for _, a := range atts {
			data, err := s.attachments.Bytes(walletID, a.StorageKey)
			if err != nil {
				return nil, attachmentError(a.ID, err)
			}
			doc.Attachments = append(doc.Attachments, Attachment{
				TransactionID: a.TransactionID, Filename: a.Filename, ContentType: a.ContentType,
				Size: a.Size, Content: base64.StdEncoding.EncodeToString(data),
			})
		}
	}
	return doc, nil
}

// attachmentError names the attachment by its id: these errors are logged, and
// the path has the file's secret key in it.
func attachmentError(id int64, err error) error {
	if p := (*fs.PathError)(nil); errors.As(err, &p) {
		err = p.Err
	}
	if errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("%w: %d: %w", errAttachmentMissing, id, err)
	}
	return fmt.Errorf("read attachment %d: %w", id, err)
}

// ExportTo returns a function that writes the JSON of Export's document, byte
// for byte, with one attachment in memory at a time: all of them at once took
// 800 MB for a backup of 100 MB, and a phone closes other programs for that.
// What can be known to fail before the first byte fails here.
func (s *Service) ExportTo(ctx context.Context, walletID int64) (func(io.Writer) error, error) {
	doc, err := s.exportData(ctx, walletID)
	if err != nil {
		return nil, err
	}
	var atts []db.Attachment
	if s.attachments != nil {
		if atts, err = s.q.ListAttachmentsForWallet(ctx, walletID); err != nil {
			return nil, err
		}
	}
	for _, a := range atts {
		if err := s.attachments.Check(walletID, a.StorageKey); err != nil {
			return nil, attachmentError(a.ID, err)
		}
	}
	return func(to io.Writer) error {
		if len(atts) == 0 {
			return json.NewEncoder(to).Encode(doc)
		}
		// base64 writes 1 KB at a time. Sent like that, each 2 KB is an HTTP chunk
		// of its own, and the phone's app makes 40 MB of garbage reading them.
		w := bufio.NewWriterSize(to, 1<<16)
		// The vehicles are the only field after the attachments.
		vehicles := doc.Vehicles
		doc.Vehicles = nil
		head, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, `%s,"attachments":[`, head[:len(head)-1]); err != nil {
			return err
		}
		for i, a := range atts {
			if i > 0 {
				if _, err := io.WriteString(w, ","); err != nil {
					return err
				}
			}
			data, err := s.attachments.Bytes(walletID, a.StorageKey)
			if err != nil {
				return attachmentError(a.ID, err)
			}
			// The content is its last field, and base64 needs no escapes.
			meta, err := json.Marshal(Attachment{
				TransactionID: a.TransactionID, Filename: a.Filename, ContentType: a.ContentType, Size: a.Size,
			})
			if err != nil {
				return err
			}
			if _, err := w.Write(meta[:len(meta)-len(`"}`)]); err != nil {
				return err
			}
			content := base64.NewEncoder(base64.StdEncoding, w)
			if _, err := content.Write(data); err != nil {
				return err
			}
			if err := content.Close(); err != nil {
				return err
			}
			if _, err := io.WriteString(w, `"}`); err != nil {
				return err
			}
		}
		end := []byte("]")
		if len(vehicles) > 0 {
			v, err := json.Marshal(vehicles)
			if err != nil {
				return err
			}
			end = append(append(end, `,"vehicles":`...), v...)
		}
		if _, err := w.Write(append(end, "}\n"...)); err != nil {
			return err
		}
		return w.Flush()
	}, nil
}

// exportData reads all of a wallet but its attachments.
func (s *Service) exportData(ctx context.Context, walletID int64) (*Document, error) {
	q := s.q
	wal, err := q.GetWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	doc := &Document{
		Version:    Version,
		ExportedAt: time.Now().UTC().Format(time.RFC3339),
		Wallet:     WalletMeta{Title: wal.Title, OwnerName: wal.OwnerName},
	}

	curs, err := q.ListCurrenciesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, c := range curs {
		cur := Currency{
			ID: c.ID, IsoCode: c.IsoCode, Name: c.Name, Symbol: c.Symbol,
			SymbolPrefix: c.SymbolPrefix != 0, DecimalChar: c.DecimalChar, GroupChar: c.GroupChar,
			FracDigits: c.FracDigits, IsBase: c.IsBase != 0, Rate: c.Rate,
		}
		rates, err := q.ListExchangeRates(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		for _, r := range rates {
			cur.Rates = append(cur.Rates, Rate{Date: r.Date, Rate: r.Rate, Source: r.Source})
		}
		doc.Currencies = append(doc.Currencies, cur)
	}

	accts, err := q.ListAccountsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, a := range accts {
		ad := Account{
			ID: a.ID, Name: a.Name, Type: a.Type, CurrencyID: a.CurrencyID,
			Institution: a.Institution, Number: a.Number, BIC: a.Bic, InitialBalance: a.InitialBalance,
			MinimumBalance: a.MinimumBalance, Closed: a.Closed != 0, NoSummary: a.NoSummary != 0,
			NoBudget: a.NoBudget != 0, NoReport: a.NoReport != 0, Position: a.Position,
			GroupName: a.GroupName, Notes: a.Notes, Website: a.Website,
		}
		vals, err := q.ListValuationsForAccount(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		for _, v := range vals {
			ad.Valuations = append(ad.Valuations, Valuation{Date: v.Date, Value: v.Value, Note: v.Note})
		}
		doc.Accounts = append(doc.Accounts, ad)
	}

	payees, err := q.ListPayeesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, p := range payees {
		doc.Payees = append(doc.Payees, Payee{
			ID: p.ID, Name: p.Name, DefaultCategoryID: dbconv.NullToPtr(p.DefaultCategoryID),
			DefaultPaymentMode: dbconv.NullToPtr(p.DefaultPaymentMode),
		})
	}

	cats, err := q.ListCategoriesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, c := range cats {
		doc.Categories = append(doc.Categories, Category{
			ID: c.ID, ParentID: dbconv.NullToPtr(c.ParentID), Name: c.Name,
			IsIncome: c.IsIncome != 0, NoBudget: c.NoBudget != 0, NoReport: c.NoReport != 0,
		})
	}

	tags, err := q.ListTagsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, t := range tags {
		doc.Tags = append(doc.Tags, Tag{ID: t.ID, Name: t.Name})
	}

	vehicles, err := q.ListVehiclesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, v := range vehicles {
		doc.Vehicles = append(doc.Vehicles, Vehicle{ID: v.ID, Name: v.Name, Plate: v.Plate, Notes: v.Notes})
	}

	// By account and ref, for all of them first: a moved row's are not its account's.
	type refKey struct {
		account int64
		ref     string
	}
	bankDays, pending, otherRefs := map[refKey]string{}, map[refKey]bool{}, map[int64][]OtherRef{}
	for _, a := range accts {
		kept, err := q.ListImportRefDays(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		for _, k := range kept {
			bankDays[refKey{a.ID, k.ImportRef}] = k.Day
		}
		refs, err := q.ListPendingImportRefs(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		for _, r := range refs {
			pending[refKey{a.ID, r}] = true
		}
		merged, err := q.ListMergedImportRefs(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		for _, m := range merged {
			if m.TransactionID.Valid {
				otherRefs[m.TransactionID.Int64] = append(otherRefs[m.TransactionID.Int64],
					OtherRef{AccountID: a.ID, ImportRef: m.ImportRef, Pending: pending[refKey{a.ID, m.ImportRef}]})
			}
		}
	}
	for _, a := range accts {
		rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{
			AccountID: a.ID, Limit: 1 << 31, Offset: 0,
		})
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			txn := Transaction{
				ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount,
				PaymentMode: r.PaymentMode, Status: r.Status, Info: r.Info,
				PayeeID: dbconv.NullToPtr(r.PayeeID), CategoryID: dbconv.NullToPtr(r.CategoryID), Memo: r.Memo,
				IsSplit: r.IsSplit != 0, ImportRef: r.ImportRef, VehicleID: dbconv.NullToPtr(r.VehicleID),
				TemplateID: dbconv.NullToPtr(r.TemplateID), OtherRefs: otherRefs[r.ID],
			}
			ref := refKey{txn.refAccount(), r.ImportRef}
			txn.BankDay = bankDays[ref]
			if strings.HasPrefix(r.ImportRef, transaction.EnableBankingRefPrefix) {
				p := pending[ref]
				txn.BankPending = &p
			}
			if txn.Tags, err = q.ListTransactionTags(ctx, r.ID); err != nil {
				return nil, err
			}
			splits, err := q.ListSplits(ctx, r.ID)
			if err != nil {
				return nil, err
			}
			for _, sp := range splits {
				txn.Splits = append(txn.Splits, Split{
					CategoryID: dbconv.NullToPtr(sp.CategoryID), Amount: sp.Amount, Memo: sp.Memo, Position: sp.Position,
				})
			}
			doc.Transactions = append(doc.Transactions, txn)
		}
	}

	transfers, err := q.ListTransfersForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, t := range transfers {
		doc.Transfers = append(doc.Transfers, Transfer{TxnFromID: t.TxnFromID, TxnToID: t.TxnToID})
	}

	tpls, err := q.ListTemplatesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, t := range tpls {
		tpl := Template{
			ID: t.ID, Name: t.Name, AccountID: dbconv.NullToPtr(t.AccountID), Amount: t.Amount,
			PaymentMode: t.PaymentMode, Status: t.Status, Info: t.Info,
			PayeeID: dbconv.NullToPtr(t.PayeeID), CategoryID: dbconv.NullToPtr(t.CategoryID), Memo: t.Memo, Tags: t.Tags,
			IsSplit: t.IsSplit != 0, IsTransfer: t.IsTransfer != 0, ToAccountID: dbconv.NullToPtr(t.ToAccountID),
		}
		splits, err := q.ListTemplateSplits(ctx, t.ID)
		if err != nil {
			return nil, err
		}
		for _, sp := range splits {
			tpl.Splits = append(tpl.Splits, Split{
				CategoryID: dbconv.NullToPtr(sp.CategoryID), Amount: sp.Amount, Memo: sp.Memo, Position: sp.Position,
			})
		}
		doc.Templates = append(doc.Templates, tpl)
	}

	scheds, err := q.ListSchedulesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, s := range scheds {
		sc := Schedule{
			ID: s.ID, TemplateID: s.TemplateID, Unit: s.Unit, EveryN: s.EveryN,
			NextDue: s.NextDue, WeekendMode: s.WeekendMode, Remaining: dbconv.NullToPtr(s.Remaining),
			PostAdvance: s.PostAdvance, AutoPost: s.AutoPost,
		}
		if s.LastPosted.Valid {
			sc.LastPosted = s.LastPosted.String
		}
		doc.Schedules = append(doc.Schedules, sc)
	}

	asgs, err := q.ListAssignmentsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	asgTags, err := q.ListAssignmentTagsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	tagsOf := map[int64][]string{}
	for _, t := range asgTags {
		tagsOf[t.AssignmentID] = append(tagsOf[t.AssignmentID], t.Name)
	}
	for _, a := range asgs {
		var info *string
		if a.SetInfo.Valid {
			info = &a.SetInfo.String
		}
		doc.Assignments = append(doc.Assignments, Assignment{
			ID: a.ID, Position: a.Position, MatchField: a.MatchField, MatchType: a.MatchType,
			Pattern: a.Pattern, CaseSensitive: a.CaseSensitive != 0, SetPayeeID: dbconv.NullToPtr(a.SetPayeeID),
			SetCategoryID: dbconv.NullToPtr(a.SetCategoryID), SetPaymentMode: dbconv.NullToPtr(a.SetPaymentMode),
			MatchAccountID: dbconv.NullToPtr(a.MatchAccountID), SetInfo: info, SetTags: tagsOf[a.ID],
			ApplyOnManual: a.ApplyOnManual != 0, ApplyOnImport: a.ApplyOnImport != 0,
		})
	}

	budgets, err := q.ListBudgetsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, bd := range budgets {
		doc.Budgets = append(doc.Budgets, Budget{
			ID: bd.ID, CategoryID: bd.CategoryID, Year: bd.Year, Month: bd.Month, Amount: bd.Amount,
		})
	}

	goals, err := q.ListGoalsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, g := range goals {
		gd := Goal{
			ID: g.ID, Name: g.Name, TargetAmount: g.TargetAmount,
			AccountID: dbconv.NullToPtr(g.AccountID), Note: g.Note, Position: g.Position,
		}
		if g.TargetDate.Valid {
			gd.TargetDate = g.TargetDate.String
		}
		if g.ClosedOn.Valid {
			gd.ClosedOn = g.ClosedOn.String
		}
		contribs, err := q.ListContributionsForGoal(ctx, g.ID)
		if err != nil {
			return nil, err
		}
		for _, c := range contribs {
			gd.Contributions = append(gd.Contributions, GoalContribution{
				Date: c.Date, Amount: c.Amount, Note: c.Note, Scheduled: c.Scheduled != 0,
			})
		}
		repeats, err := q.ListRepeatsForGoal(ctx, g.ID)
		if err != nil {
			return nil, err
		}
		for _, r := range repeats {
			gd.Repeats = append(gd.Repeats, GoalRepeat{
				Amount: r.Amount, Note: r.Note, Unit: r.Unit, EveryN: r.EveryN, StartDate: r.StartDate,
				Done: r.Done, UntilReached: r.UntilReached != 0, EndDate: r.EndDate.String,
			})
		}
		doc.Goals = append(doc.Goals, gd)
	}

	return doc, nil
}

// Restore writes a backup document into a brand-new wallet owned by userID and
// returns the new wallet id. The whole restore runs in one transaction.
func (s *Service) Restore(ctx context.Context, userID int64, doc *Document) (int64, error) {
	if doc.Version != Version {
		return 0, fmt.Errorf("unsupported backup version %d", doc.Version)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	q := db.New(tx)

	title := doc.Wallet.Title
	if title == "" {
		title = "Restored wallet"
	}
	w, err := q.CreateWallet(ctx, db.CreateWalletParams{Title: title, OwnerName: doc.Wallet.OwnerName})
	if err != nil {
		return 0, err
	}
	if err := q.AddWalletMember(ctx, db.AddWalletMemberParams{WalletID: w.ID, UserID: userID, Role: wallet.RoleOwner}); err != nil {
		return 0, err
	}

	curMap := map[int64]int64{}
	var baseCurrencyNew int64
	for _, c := range doc.Currencies {
		row, err := q.InsertCurrency(ctx, db.InsertCurrencyParams{
			WalletID: w.ID, IsoCode: c.IsoCode, Name: c.Name, Symbol: c.Symbol,
			SymbolPrefix: dbconv.B2i(c.SymbolPrefix), DecimalChar: c.DecimalChar, GroupChar: c.GroupChar,
			FracDigits: c.FracDigits, IsBase: dbconv.B2i(c.IsBase), Rate: c.Rate,
		})
		if err != nil {
			return 0, err
		}
		curMap[c.ID] = row.ID
		if c.IsBase {
			baseCurrencyNew = row.ID
		}
		for _, r := range c.Rates {
			if err := q.UpsertExchangeRate(ctx, db.UpsertExchangeRateParams{
				CurrencyID: row.ID, Date: r.Date, Rate: r.Rate, Source: r.Source,
			}); err != nil {
				return 0, err
			}
		}
	}
	if baseCurrencyNew != 0 {
		if err := q.UpdateWalletBaseCurrency(ctx, db.UpdateWalletBaseCurrencyParams{
			BaseCurrencyID: sql.NullInt64{Int64: baseCurrencyNew, Valid: true}, ID: w.ID,
		}); err != nil {
			return 0, err
		}
	}

	accMap := map[int64]int64{}
	for _, a := range doc.Accounts {
		row, err := q.InsertAccount(ctx, db.InsertAccountParams{
			WalletID: w.ID, Name: a.Name, Type: a.Type, CurrencyID: curMap[a.CurrencyID],
			Institution: a.Institution, Number: a.Number, Bic: a.BIC, InitialBalance: a.InitialBalance,
			MinimumBalance: a.MinimumBalance, Closed: dbconv.B2i(a.Closed), NoSummary: dbconv.B2i(a.NoSummary),
			NoBudget: dbconv.B2i(a.NoBudget), NoReport: dbconv.B2i(a.NoReport), Position: a.Position,
			GroupName: a.GroupName, Notes: a.Notes, Website: a.Website,
		})
		if err != nil {
			return 0, err
		}
		accMap[a.ID] = row.ID
		for _, v := range a.Valuations {
			if _, err := q.InsertValuation(ctx, db.InsertValuationParams{
				AccountID: row.ID, Date: v.Date, Value: v.Value, Note: v.Note,
			}); err != nil {
				return 0, err
			}
		}
	}

	// Categories: parents first so children resolve their parent.
	catMap := map[int64]int64{}
	insertCat := func(c Category) error {
		var parent sql.NullInt64
		if c.ParentID != nil {
			if pid, ok := catMap[*c.ParentID]; ok {
				parent = sql.NullInt64{Int64: pid, Valid: true}
			}
		}
		row, err := q.InsertCategory(ctx, db.InsertCategoryParams{
			WalletID: w.ID, ParentID: parent, Name: c.Name,
			IsIncome: dbconv.B2i(c.IsIncome), NoBudget: dbconv.B2i(c.NoBudget), NoReport: dbconv.B2i(c.NoReport),
		})
		if err != nil {
			return err
		}
		catMap[c.ID] = row.ID
		return nil
	}
	for _, c := range doc.Categories {
		if c.ParentID == nil {
			if err := insertCat(c); err != nil {
				return 0, err
			}
		}
	}
	for _, c := range doc.Categories {
		if c.ParentID != nil {
			if err := insertCat(c); err != nil {
				return 0, err
			}
		}
	}

	remapCat := func(p *int64) *int64 {
		if p == nil {
			return nil
		}
		if v, ok := catMap[*p]; ok {
			return &v
		}
		return nil
	}

	payMap := map[int64]int64{}
	for _, p := range doc.Payees {
		row, err := q.InsertPayee(ctx, db.InsertPayeeParams{
			WalletID: w.ID, Name: p.Name, DefaultCategoryID: dbconv.PtrToNull(remapCat(p.DefaultCategoryID)),
			DefaultPaymentMode: dbconv.PtrToNull(p.DefaultPaymentMode),
		})
		if err != nil {
			return 0, err
		}
		payMap[p.ID] = row.ID
	}
	remapPayee := func(p *int64) *int64 {
		if p == nil {
			return nil
		}
		if v, ok := payMap[*p]; ok {
			return &v
		}
		return nil
	}

	tagByName := map[string]int64{}
	for _, t := range doc.Tags {
		row, err := q.InsertTag(ctx, db.InsertTagParams{WalletID: w.ID, Name: t.Name})
		if err != nil {
			return 0, err
		}
		tagByName[t.Name] = row.ID
	}

	vehMap := map[int64]int64{}
	for _, v := range doc.Vehicles {
		row, err := q.InsertVehicle(ctx, db.InsertVehicleParams{WalletID: w.ID, Name: v.Name, Plate: v.Plate, Notes: v.Notes})
		if err != nil {
			return 0, err
		}
		vehMap[v.ID] = row.ID
	}
	remapVehicle := func(p *int64) *int64 {
		if p == nil {
			return nil
		}
		if v, ok := vehMap[*p]; ok {
			return &v
		}
		return nil
	}

	txnMap := map[int64]int64{}
	for _, t := range doc.Transactions {
		row, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: w.ID, AccountID: accMap[t.AccountID], Date: t.Date, Amount: t.Amount,
			PaymentMode: t.PaymentMode, Status: t.Status, Info: t.Info,
			PayeeID: dbconv.PtrToNull(remapPayee(t.PayeeID)), CategoryID: dbconv.PtrToNull(remapCat(t.CategoryID)),
			Memo: t.Memo, IsSplit: dbconv.B2i(t.IsSplit), ImportRef: t.ImportRef,
			VehicleID: dbconv.PtrToNull(remapVehicle(t.VehicleID)),
			Origin:    provenance.Import, CreatedBy: provenance.User(ctx),
		})
		if err != nil {
			return 0, err
		}
		txnMap[t.ID] = row.ID
		for _, o := range t.OtherRefs {
			account, ok := accMap[o.AccountID]
			if !ok || o.ImportRef == "" {
				continue
			}
			if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
				AccountID: account, ImportRef: o.ImportRef, TransactionID: sql.NullInt64{Int64: row.ID, Valid: true},
			}); err != nil {
				return 0, err
			}
			if o.Pending {
				if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: account, ImportRef: o.ImportRef}); err != nil {
					return 0, err
				}
			}
		}
		refAccount, ok := accMap[t.refAccount()]
		if !ok {
			refAccount = row.AccountID
		}
		if _, err := time.Parse("2006-01-02", t.BankDay); err == nil && t.ImportRef != "" {
			// As KeepImportRefDay has it. Without BankPending it counts as booked, as
			// always: a new payment on the row's date could be lost otherwise.
			unbooked := t.BankPending != nil && *t.BankPending && t.Status < transaction.StatusReconciled
			if err := q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{
				AccountID: refAccount, ImportRef: t.ImportRef, Day: t.BankDay,
				Booked: dbconv.B2i(!unbooked),
			}); err != nil {
				return 0, err
			}
		}
		pending := t.Status < transaction.StatusReconciled
		if t.BankPending != nil {
			pending = *t.BankPending
		}
		if pending && strings.HasPrefix(t.ImportRef, transaction.EnableBankingRefPrefix) {
			if err := q.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{AccountID: refAccount, ImportRef: t.ImportRef}); err != nil {
				return 0, err
			}
		}
		for _, sp := range t.Splits {
			if err := q.InsertSplit(ctx, db.InsertSplitParams{
				TransactionID: row.ID, CategoryID: dbconv.PtrToNull(remapCat(sp.CategoryID)),
				Amount: sp.Amount, Memo: sp.Memo, Position: sp.Position,
			}); err != nil {
				return 0, err
			}
		}
		for _, name := range t.Tags {
			if tagID, ok := tagByName[name]; ok {
				if err := q.AddTransactionTag(ctx, db.AddTransactionTagParams{
					TransactionID: row.ID, TagID: tagID,
				}); err != nil {
					return 0, err
				}
			}
		}
	}

	for _, tr := range doc.Transfers {
		from, ok1 := txnMap[tr.TxnFromID]
		to, ok2 := txnMap[tr.TxnToID]
		if !ok1 || !ok2 {
			continue
		}
		if _, err := q.InsertTransfer(ctx, db.InsertTransferParams{TxnFromID: from, TxnToID: to}); err != nil {
			return 0, err
		}
	}

	// Recreate attachments: insert the metadata rows inside the transaction, and
	// stage the file bytes to write to disk only after a successful commit (so a
	// rollback never leaves orphaned files). Skipped when no store is wired.
	type pendingFile struct {
		key  string
		data []byte
	}
	var pendingFiles []pendingFile
	if s.attachments != nil {
		for _, a := range doc.Attachments {
			newTxn, ok := txnMap[a.TransactionID]
			if !ok {
				continue
			}
			data, err := base64.StdEncoding.DecodeString(a.Content)
			if err != nil {
				return 0, fmt.Errorf("decode attachment for txn %d: %w", a.TransactionID, err)
			}
			key, err := attachment.NewStorageKey()
			if err != nil {
				return 0, err
			}
			if _, err := q.InsertAttachment(ctx, db.InsertAttachmentParams{
				WalletID: w.ID, TransactionID: newTxn, Filename: a.Filename,
				ContentType: a.ContentType, Size: int64(len(data)), StorageKey: key,
			}); err != nil {
				return 0, err
			}
			pendingFiles = append(pendingFiles, pendingFile{key: key, data: data})
		}
	}

	remapAcc := func(p *int64) *int64 {
		if p == nil {
			return nil
		}
		if v, ok := accMap[*p]; ok {
			return &v
		}
		return nil
	}
	tplMap := map[int64]int64{}
	for _, t := range doc.Templates {
		row, err := q.InsertTemplate(ctx, db.InsertTemplateParams{
			WalletID: w.ID, Name: t.Name, AccountID: dbconv.PtrToNull(remapAcc(t.AccountID)), Amount: t.Amount,
			PaymentMode: t.PaymentMode, Status: t.Status, Info: t.Info,
			PayeeID: dbconv.PtrToNull(remapPayee(t.PayeeID)), CategoryID: dbconv.PtrToNull(remapCat(t.CategoryID)),
			Memo: t.Memo, Tags: t.Tags, IsSplit: dbconv.B2i(t.IsSplit), IsTransfer: dbconv.B2i(t.IsTransfer),
			ToAccountID: dbconv.PtrToNull(remapAcc(t.ToAccountID)),
		})
		if err != nil {
			return 0, err
		}
		for _, sp := range t.Splits {
			if err := q.InsertTemplateSplit(ctx, db.InsertTemplateSplitParams{
				TemplateID: row.ID, CategoryID: dbconv.PtrToNull(remapCat(sp.CategoryID)),
				Amount: sp.Amount, Memo: sp.Memo, Position: sp.Position,
			}); err != nil {
				return 0, err
			}
		}
		tplMap[t.ID] = row.ID
		for _, sc := range doc.Schedules {
			if sc.TemplateID != t.ID {
				continue
			}
			if _, err := q.InsertSchedule(ctx, db.InsertScheduleParams{
				WalletID: w.ID, TemplateID: row.ID, Unit: sc.Unit, EveryN: sc.EveryN,
				NextDue: sc.NextDue, WeekendMode: sc.WeekendMode, Remaining: dbconv.PtrToNull(sc.Remaining),
				PostAdvance: sc.PostAdvance, AutoPost: sc.AutoPost,
			}); err != nil {
				return 0, err
			}
		}
	}

	// The templates are in now, so the transactions they posted can point at
	// them again. A backup made before #546 has no links, and loses nothing.
	for _, t := range doc.Transactions {
		if t.TemplateID == nil {
			continue
		}
		tpl, ok1 := tplMap[*t.TemplateID]
		txn, ok2 := txnMap[t.ID]
		if !ok1 || !ok2 {
			continue
		}
		if err := q.SetTransactionTemplate(ctx, db.SetTransactionTemplateParams{
			TemplateID: sql.NullInt64{Int64: tpl, Valid: true}, ID: txn,
		}); err != nil {
			return 0, err
		}
	}

	for _, a := range doc.Assignments {
		var info sql.NullString
		if a.SetInfo != nil {
			info = sql.NullString{String: *a.SetInfo, Valid: true}
		}
		row, err := q.InsertAssignment(ctx, db.InsertAssignmentParams{
			WalletID: w.ID, Position: a.Position, MatchField: a.MatchField, MatchType: a.MatchType,
			Pattern: a.Pattern, CaseSensitive: dbconv.B2i(a.CaseSensitive), SetPayeeID: dbconv.PtrToNull(remapPayee(a.SetPayeeID)),
			SetCategoryID: dbconv.PtrToNull(remapCat(a.SetCategoryID)), SetPaymentMode: dbconv.PtrToNull(a.SetPaymentMode),
			MatchAccountID: dbconv.PtrToNull(remapAcc(a.MatchAccountID)), SetInfo: info,
			ApplyOnManual: dbconv.B2i(a.ApplyOnManual), ApplyOnImport: dbconv.B2i(a.ApplyOnImport),
		})
		if err != nil {
			return 0, err
		}
		for _, name := range a.SetTags {
			if tagID, ok := tagByName[name]; ok {
				if err := q.AddAssignmentTag(ctx, db.AddAssignmentTagParams{AssignmentID: row.ID, TagID: tagID}); err != nil {
					return 0, err
				}
			}
		}
	}

	for _, bd := range doc.Budgets {
		if cid, ok := catMap[bd.CategoryID]; ok {
			if err := q.InsertBudget(ctx, db.InsertBudgetParams{
				WalletID: w.ID, CategoryID: cid, Year: bd.Year, Month: bd.Month, Amount: bd.Amount,
			}); err != nil {
				return 0, err
			}
		}
	}

	for _, g := range doc.Goals {
		row, err := q.InsertGoal(ctx, db.InsertGoalParams{
			WalletID: w.ID, Name: g.Name, TargetAmount: g.TargetAmount,
			TargetDate: sql.NullString{String: g.TargetDate, Valid: g.TargetDate != ""},
			AccountID:  dbconv.PtrToNull(remapAcc(g.AccountID)), Note: g.Note, Position: g.Position,
			ClosedOn: sql.NullString{String: g.ClosedOn, Valid: g.ClosedOn != ""},
		})
		if err != nil {
			return 0, err
		}
		for _, c := range g.Contributions {
			if _, err := q.InsertContribution(ctx, db.InsertContributionParams{
				GoalID: row.ID, Date: c.Date, Amount: c.Amount, Note: c.Note, Scheduled: dbconv.B2i(c.Scheduled),
			}); err != nil {
				return 0, err
			}
		}
		for _, r := range g.Repeats {
			rp := db.InsertGoalRepeatParams{
				GoalID: row.ID, Amount: r.Amount, Note: r.Note, Unit: r.Unit, EveryN: r.EveryN,
				StartDate: r.StartDate, Done: r.Done, UntilReached: dbconv.B2i(r.UntilReached),
				EndDate: sql.NullString{String: r.EndDate, Valid: r.EndDate != ""},
			}
			if err := goal.CheckRepeat(rp); err != nil {
				return 0, fmt.Errorf("goal %q: %w", g.Name, err)
			}
			if _, err := q.InsertGoalRepeat(ctx, rp); err != nil {
				return 0, err
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	// The DB rows are committed; now write the attachment files. A failure here
	// leaves a row without its file (download 404) rather than failing the whole
	// restore — the ledger data is already safely persisted.
	for _, pf := range pendingFiles {
		if err := s.attachments.Put(w.ID, pf.key, pf.data); err != nil {
			return 0, fmt.Errorf("write restored attachment: %w", err)
		}
	}
	return w.ID, nil
}
