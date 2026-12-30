// Package transaction manages transactions, their split lines and tags.
package transaction

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// Payment modes (numerically HomeBank PAYMODE-compatible).
const minPaymentMode, maxPaymentMode = 0, 11

// Status values.
const (
	StatusNone = iota
	StatusCleared
	StatusReconciled
	StatusRemind
	StatusVoid
	statusCount
)

const dateLayout = "2006-01-02"

// Sentinel errors.
var (
	ErrNotFound           = errors.New("transaction: not found")
	ErrInvalidAccount     = errors.New("transaction: account does not belong to the wallet")
	ErrInvalidPaymentMode = errors.New("transaction: invalid payment mode")
	ErrInvalidStatus      = errors.New("transaction: invalid status")
	ErrInvalidDate        = errors.New("transaction: invalid date (want YYYY-MM-DD)")
	ErrSplitMismatch      = errors.New("transaction: split amounts must sum to the transaction amount")
	ErrEmptySplit         = errors.New("transaction: a split transaction needs at least one line")
)

// Split is one line of a split transaction.
type Split struct {
	CategoryID *int64 `json:"categoryId"`
	Amount     int64  `json:"amount"`
	Memo       string `json:"memo"`
}

// Transaction is the public representation of a transaction.
type Transaction struct {
	ID           int64    `json:"id"`
	AccountID    int64    `json:"accountId"`
	Date         string   `json:"date"`
	Amount       int64    `json:"amount"`
	PaymentMode  int      `json:"paymentMode"`
	Status       int      `json:"status"`
	Info         string   `json:"info"`
	PayeeID      *int64   `json:"payeeId,omitempty"`
	CategoryID   *int64   `json:"categoryId,omitempty"`
	VehicleID    *int64   `json:"vehicleId,omitempty"`
	Memo         string   `json:"memo"`
	IsSplit      bool     `json:"isSplit"`
	Tags         []string `json:"tags"`
	Splits       []Split  `json:"splits,omitempty"`
	PayeeName    string   `json:"payeeName,omitempty"`
	CategoryName string   `json:"categoryName,omitempty"`
	// TransferID and TransferAccountID are set when the transaction is one leg of
	// an internal transfer; the UI uses them to open the transfer editor and to
	// warn that deleting the row also removes the paired leg.
	TransferID        *int64 `json:"transferId,omitempty"`
	TransferAccountID *int64 `json:"transferAccountId,omitempty"`
	// AttachmentCount is the number of files attached to the transaction. It is
	// populated for register rows so the ledger can show a paperclip glyph.
	AttachmentCount int `json:"attachmentCount"`
	// ImportRef is the bank's (or a mail's, "mail:…") reference of an imported
	// row; set on a single transaction only. A merge keeps the bank's (#786).
	ImportRef string `json:"importRef,omitempty"`
	// FromFile marks a row that an import wrote without a reference, so that only
	// its account, date and amount tell it again. A restored backup writes such
	// rows too. Set on a single transaction only.
	FromFile  bool   `json:"fromFile,omitempty"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

// Input carries the editable fields of a transaction. When Splits is non-empty
// the transaction is a split (and CategoryID is ignored).
type Input struct {
	AccountID   int64
	Date        string
	Amount      int64
	PaymentMode int
	Status      int
	Info        string
	PayeeID     *int64
	CategoryID  *int64
	VehicleID   *int64
	Memo        string
	Tags        []string
	Splits      []Split
	// ImportRef is an optional external reference (e.g. an OFX FITID) recorded so
	// re-importing the same file can detect already-imported rows. Empty for
	// manual entry.
	ImportRef string
	// TemplateID is the template the transaction was filled in from, when it
	// was (#560): the templates page counts how often each is used. Create
	// records it; Update leaves the link as it is.
	TemplateID *int64
}

// Service implements transaction management.
type Service struct {
	db   *sql.DB
	read *sql.DB     // read pool, for the queries built at run time (register pages)
	q    *db.Queries // write pool (mutations)
	rq   *db.Queries // read pool (read-only methods)
	// purgeAttachments, when set, removes the backing files of the given
	// attachments. The DB rows cascade on transaction delete; this hook cleans
	// the on-disk files. It is injected to avoid a hard dependency on the
	// attachment service (which owns the filesystem).
	purgeAttachments func([]db.Attachment)
}

// NewService builds a Service backed by the write connection pool for both
// reads and writes.
func NewService(write *sql.DB) *Service {
	return &Service{db: write, read: write, q: db.New(write), rq: db.New(write)}
}

// NewServiceWithRead builds a Service whose read-only methods (register, list,
// get, duplicate/tag/vehicle lookups) run on the read pool while mutations use
// the single write connection (WAL allows concurrent readers).
func NewServiceWithRead(read, write *sql.DB) *Service {
	return &Service{db: write, read: read, q: db.New(write), rq: db.New(read)}
}

// SetAttachmentPurger wires the attachment file cleanup invoked when a
// transaction is deleted. Optional; when unset, deletion skips file cleanup.
func (s *Service) SetAttachmentPurger(fn func([]db.Attachment)) {
	s.purgeAttachments = fn
}

func nullID(p *int64) sql.NullInt64 {
	if p == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *p, Valid: true}
}

func idPtr(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	v := n.Int64
	return &v
}

// AccountInWallet reports whether accountID exists and belongs to walletID.
func (s *Service) AccountInWallet(ctx context.Context, walletID, accountID int64) (bool, error) {
	acc, err := s.q.GetAccount(ctx, accountID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return acc.WalletID == walletID, nil
}

func (s *Service) validate(ctx context.Context, walletID int64, in *Input) error {
	ok, err := s.AccountInWallet(ctx, walletID, in.AccountID)
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidAccount
	}
	if in.PaymentMode < minPaymentMode || in.PaymentMode > maxPaymentMode {
		return ErrInvalidPaymentMode
	}
	if in.Status < 0 || in.Status >= statusCount {
		return ErrInvalidStatus
	}
	if _, err := time.Parse(dateLayout, in.Date); err != nil {
		return ErrInvalidDate
	}
	if len(in.Splits) > 0 {
		var sum int64
		for _, sp := range in.Splits {
			sum += sp.Amount
		}
		if sum != in.Amount {
			return ErrSplitMismatch
		}
	}
	refs := (&walletref.Refs{}).Payee(in.PayeeID).Category(in.CategoryID).Vehicle(in.VehicleID).Template(in.TemplateID)
	for i := range in.Splits {
		refs.Category(in.Splits[i].CategoryID)
	}
	return walletref.Check(ctx, s.q, walletID, refs)
}

// Create inserts a transaction with its splits and tags, atomically.
func (s *Service) Create(ctx context.Context, walletID int64, in Input) (Transaction, error) {
	if err := s.validate(ctx, walletID, &in); err != nil {
		return Transaction{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Transaction{}, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)

	id, err := s.CreateInTx(ctx, qtx, walletID, in)
	if err != nil {
		return Transaction{}, err
	}
	if in.TemplateID != nil {
		if err := qtx.SetTransactionTemplate(ctx, db.SetTransactionTemplateParams{
			TemplateID: sql.NullInt64{Int64: *in.TemplateID, Valid: true}, ID: id,
		}); err != nil {
			return Transaction{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Transaction{}, err
	}
	return s.Get(ctx, id)
}

// CreateInTx inserts a transaction (with splits and tags) using the supplied
// querier, without committing — so callers (e.g. the scheduler) can post and
// advance their own state atomically in one transaction. It does not validate;
// callers that accept untrusted input should validate first.
func (s *Service) CreateInTx(ctx context.Context, qtx *db.Queries, walletID int64, in Input) (int64, error) {
	isSplit := len(in.Splits) > 0
	categoryID := in.CategoryID
	if isSplit {
		categoryID = nil
	}
	row, err := qtx.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: walletID, AccountID: in.AccountID, Date: in.Date, Amount: in.Amount,
		PaymentMode: int64(in.PaymentMode), Status: int64(in.Status), Info: in.Info,
		PayeeID: nullID(in.PayeeID), CategoryID: nullID(categoryID), Memo: in.Memo, IsSplit: dbconv.B2i(isSplit),
		ImportRef: in.ImportRef, VehicleID: nullID(in.VehicleID),
		Origin: provenance.Origin(ctx), CreatedBy: provenance.User(ctx),
	})
	if err != nil {
		return 0, err
	}
	if err := s.writeSplitsAndTags(ctx, qtx, walletID, row.ID, in); err != nil {
		return 0, err
	}
	return row.ID, nil
}

// Update replaces a transaction's fields, splits and tags.
func (s *Service) Update(ctx context.Context, walletID, id int64, in Input) (Transaction, error) {
	if err := s.validate(ctx, walletID, &in); err != nil {
		return Transaction{}, err
	}
	isSplit := len(in.Splits) > 0
	categoryID := in.CategoryID
	if isSplit {
		categoryID = nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Transaction{}, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)

	if err := reconciled.Check(ctx, tx, []int64{id}, false); err != nil {
		return Transaction{}, err
	}
	if err := qtx.KeepImportRefDay(ctx, db.KeepImportRefDayParams{ID: id, Date: in.Date}); err != nil {
		return Transaction{}, err
	}
	if err := qtx.UpdateTransaction(ctx, db.UpdateTransactionParams{
		Date: in.Date, Amount: in.Amount, PaymentMode: int64(in.PaymentMode), Status: int64(in.Status),
		Info: in.Info, PayeeID: nullID(in.PayeeID), CategoryID: nullID(categoryID), Memo: in.Memo,
		IsSplit: dbconv.B2i(isSplit), VehicleID: nullID(in.VehicleID), ID: id,
	}); err != nil {
		return Transaction{}, err
	}
	if err := qtx.DeleteSplits(ctx, id); err != nil {
		return Transaction{}, err
	}
	if err := qtx.DeleteTransactionTags(ctx, id); err != nil {
		return Transaction{}, err
	}
	if err := s.writeSplitsAndTags(ctx, qtx, walletID, id, in); err != nil {
		return Transaction{}, err
	}
	if err := tx.Commit(); err != nil {
		return Transaction{}, err
	}
	return s.Get(ctx, id)
}

func (s *Service) writeSplitsAndTags(ctx context.Context, qtx *db.Queries, walletID, txID int64, in Input) error {
	for i, sp := range in.Splits {
		if err := qtx.InsertSplit(ctx, db.InsertSplitParams{
			TransactionID: txID, CategoryID: nullID(sp.CategoryID), Amount: sp.Amount, Memo: sp.Memo, Position: int64(i),
		}); err != nil {
			return err
		}
	}
	return s.AddTagsInTx(ctx, qtx, walletID, txID, in.Tags)
}

// AddTagsInTx puts tags on a transaction, creating the ones the wallet does not
// have, through the supplied querier and without committing.
func (s *Service) AddTagsInTx(ctx context.Context, qtx *db.Queries, walletID, txID int64, tags []string) error {
	seen := map[string]bool{}
	for _, name := range tags {
		name = strings.TrimSpace(name)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		tag, err := s.getOrCreateTag(ctx, qtx, walletID, name)
		if err != nil {
			return err
		}
		if err := qtx.AddTransactionTag(ctx, db.AddTransactionTagParams{TransactionID: txID, TagID: tag.ID}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) getOrCreateTag(ctx context.Context, qtx *db.Queries, walletID int64, name string) (db.Tag, error) {
	tag, err := qtx.GetTagByName(ctx, db.GetTagByNameParams{WalletID: walletID, Name: name})
	if err == nil {
		return tag, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return db.Tag{}, err
	}
	return qtx.InsertTag(ctx, db.InsertTagParams{WalletID: walletID, Name: name})
}

// Get returns a transaction with its splits and tags.
func (s *Service) Get(ctx context.Context, id int64) (Transaction, error) {
	row, err := s.rq.GetTransaction(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return Transaction{}, ErrNotFound
	}
	if err != nil {
		return Transaction{}, err
	}
	out := Transaction{
		ID: row.ID, AccountID: row.AccountID, Date: row.Date, Amount: row.Amount,
		PaymentMode: int(row.PaymentMode), Status: int(row.Status), Info: row.Info,
		PayeeID: idPtr(row.PayeeID), CategoryID: idPtr(row.CategoryID), VehicleID: idPtr(row.VehicleID),
		Memo:    row.Memo,
		IsSplit: row.IsSplit != 0, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		Tags: []string{}, ImportRef: row.ImportRef,
		FromFile: row.Origin == provenance.Import && row.ImportRef == "",
	}
	tags, err := s.rq.ListTransactionTags(ctx, id)
	if err != nil {
		return Transaction{}, err
	}
	out.Tags = append(out.Tags, tags...)
	if out.IsSplit {
		splits, err := s.rq.ListSplits(ctx, id)
		if err != nil {
			return Transaction{}, err
		}
		for _, sp := range splits {
			out.Splits = append(out.Splits, Split{CategoryID: idPtr(sp.CategoryID), Amount: sp.Amount, Memo: sp.Memo})
		}
	}
	if out.TransferID, out.TransferAccountID, err = s.transferInfo(ctx, id); err != nil {
		return Transaction{}, err
	}
	return out, nil
}

// transferInfo returns the transfer id and the counterpart leg's account id when
// txnID is one leg of an internal transfer; (nil, nil) otherwise.
func (s *Service) transferInfo(ctx context.Context, txnID int64) (*int64, *int64, error) {
	id, other, err := s.otherLeg(ctx, txnID)
	if id == nil || err != nil {
		return nil, nil, err
	}
	return id, &other.AccountID, nil
}

// otherLeg returns the internal transfer txnID is one leg of, with its other leg;
// a nil id when it is none.
func (s *Service) otherLeg(ctx context.Context, txnID int64) (*int64, db.Transaction, error) {
	tr, err := s.rq.GetTransferByTransaction(ctx, db.GetTransferByTransactionParams{TxnFromID: txnID, TxnToID: txnID})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, db.Transaction{}, nil
	}
	if err != nil {
		return nil, db.Transaction{}, err
	}
	otherTxn := tr.TxnToID
	if otherTxn == txnID {
		otherTxn = tr.TxnFromID
	}
	other, err := s.rq.GetTransaction(ctx, otherTxn)
	return &tr.ID, other, err
}

// WalletOf returns the wallet id a transaction belongs to (for ownership
// checks), or ErrNotFound.
func (s *Service) WalletOf(ctx context.Context, id int64) (int64, error) {
	row, err := s.rq.GetTransaction(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	return row.WalletID, nil
}

// List returns a page of an account's transactions (newest first) and the total
// count. Tags and splits are omitted here; fetch a single transaction for those.
func (s *Service) List(ctx context.Context, accountID int64, limit, offset int64) ([]Transaction, int64, error) {
	rows, err := s.rq.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{
		AccountID: accountID, Limit: limit, Offset: offset,
	})
	if err != nil {
		return nil, 0, err
	}
	total, err := s.rq.CountTransactionsForAccount(ctx, accountID)
	if err != nil {
		return nil, 0, err
	}
	return s.listRows(ctx, rows, total)
}

// ListLatest returns the wallet's latest transactions across all its accounts
// (newest first), dated on or before toDate (#814). The total is the number
// of rows returned: the dashboard does not page this list.
func (s *Service) ListLatest(ctx context.Context, walletID int64, toDate string, limit int64) ([]Transaction, int64, error) {
	rows, err := s.rq.ListLatestTransactionsForWallet(ctx, db.ListLatestTransactionsForWalletParams{
		WalletID: walletID, ToDate: toDate, RowLimit: limit,
	})
	if err != nil {
		return nil, 0, err
	}
	total := int64(len(rows))
	same := make([]db.ListTransactionsForAccountRow, len(rows))
	for i, r := range rows {
		same[i] = db.ListTransactionsForAccountRow(r)
	}
	return s.listRows(ctx, same, total)
}

func (s *Service) listRows(ctx context.Context, rows []db.ListTransactionsForAccountRow, total int64) ([]Transaction, int64, error) {
	var err error
	out := make([]Transaction, 0, len(rows))
	for _, r := range rows {
		t := Transaction{
			ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount,
			PaymentMode: int(r.PaymentMode), Status: int(r.Status), Info: r.Info,
			PayeeID: idPtr(r.PayeeID), CategoryID: idPtr(r.CategoryID), Memo: r.Memo,
			IsSplit: r.IsSplit != 0, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, Tags: []string{},
		}
		if r.PayeeName.Valid {
			t.PayeeName = r.PayeeName.String
		}
		if r.CategoryName.Valid {
			t.CategoryName = r.CategoryName.String
		}
		if t.TransferID, t.TransferAccountID, err = s.transferInfo(ctx, r.ID); err != nil {
			return nil, 0, err
		}
		out = append(out, t)
	}
	return out, total, nil
}

// RegisterRow is a register ledger row: a transaction plus its chronological
// running balance (initial balance + cumulative amount up to and including it).
type RegisterRow struct {
	Transaction
	RunningBalance int64 `json:"runningBalance"`
	// FromMail marks a row read from a bank mail that the bank has not booked
	// yet (#660).
	FromMail bool `json:"fromMail"`
}

// RegisterSummary holds an account's headline balances (HomeBank semantics).
type RegisterSummary struct {
	Bank   int64 `json:"bank"`   // initial + reconciled amounts dated on or before today
	Today  int64 `json:"today"`  // initial + amounts dated on or before today
	Future int64 `json:"future"` // initial + all amounts
	// Reconciled is initial + every reconciled amount, whatever its date: the
	// reconcile's cleared balance before the rows ticked (#846).
	Reconciled int64 `json:"reconciled"`
}

// Register returns the full account ledger in chronological order (date, then
// id) with a server-computed running balance per row, plus the account's
// bank/today/future headline balances. Transfer legs carry transferId so the
// register can flag them. Splits/tags are omitted (fetch a single transaction).
func (s *Service) Register(ctx context.Context, accountID int64) ([]RegisterRow, RegisterSummary, error) {
	acc, err := s.rq.GetAccount(ctx, accountID)
	if err != nil {
		return nil, RegisterSummary{}, err
	}
	rows, err := s.rq.ListAccountRegister(ctx, accountID)
	if err != nil {
		return nil, RegisterSummary{}, err
	}
	today := time.Now().UTC().Format(dateLayout)
	out := make([]RegisterRow, 0, len(rows))
	sum := RegisterSummary{Bank: acc.InitialBalance, Today: acc.InitialBalance, Future: acc.InitialBalance, Reconciled: acc.InitialBalance}
	for _, r := range rows {
		row := RegisterRow{
			Transaction: Transaction{
				ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount,
				PaymentMode: int(r.PaymentMode), Status: int(r.Status), Info: r.Info,
				PayeeID: idPtr(r.PayeeID), CategoryID: idPtr(r.CategoryID), Memo: r.Memo,
				IsSplit: r.IsSplit != 0, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
				Tags:       splitTags(r.Tags),
				TransferID: idPtr(r.TransferID), TransferAccountID: idPtr(r.TransferAccountID),
				AttachmentCount: int(r.AttachmentCount),
			},
			RunningBalance: acc.InitialBalance + r.RunningDelta,
			FromMail:       r.FromMail != 0,
		}
		if r.PayeeName.Valid {
			row.PayeeName = r.PayeeName.String
		}
		if r.CategoryName.Valid {
			row.CategoryName = r.CategoryName.String
		}
		sum.Future += r.Amount
		if r.Date <= today {
			sum.Today += r.Amount
		}
		// Bank = what the bank has actually confirmed: reconciled rows only, up to
		// today. This is the confirmed subset of Today (Bank <= Today); cleared but
		// not-yet-reconciled rows count toward Today/Future, not Bank.
		if r.Status == StatusReconciled && r.Date <= today {
			sum.Bank += r.Amount
		}
		if r.Status == StatusReconciled {
			sum.Reconciled += r.Amount
		}
		out = append(out, row)
	}
	return out, sum, nil
}

// SearchQuery carries the register-search filters. Query is the text to match
// (case-insensitive substring across memo/info/payee/category/tags); every other
// field is optional — its zero value (or nil) means "no filter".
type SearchQuery struct {
	Query     string
	AccountID int64  // 0 = every account in the wallet
	From      string // "" = no lower date bound (YYYY-MM-DD)
	To        string // "" = no upper date bound
	Status    *int64 // nil = any status
	AmountMin *int64 // nil = no lower amount bound (signed minor units)
	AmountMax *int64 // nil = no upper amount bound
	Limit     int64
	Offset    int64
}

// SearchRow is a search hit: a transaction plus the name of its account (results
// span accounts, so each row shows which account it belongs to).
type SearchRow struct {
	Transaction
	AccountName string `json:"accountName"`
}

// SearchResult is one page of search hits with the total match count (so the
// client can paginate and show "N results").
type SearchResult struct {
	Rows   []SearchRow `json:"rows"`
	Total  int64       `json:"total"`
	Limit  int64       `json:"limit"`
	Offset int64       `json:"offset"`
}

const (
	searchDefaultLimit = 100
	searchMaxLimit     = 500
)

// Search runs a wallet-wide register search (newest first). A blank query
// returns no rows (rather than the whole ledger).
func (s *Service) Search(ctx context.Context, walletID int64, sq SearchQuery) (SearchResult, error) {
	q := strings.TrimSpace(sq.Query)
	limit := sq.Limit
	if limit <= 0 {
		limit = searchDefaultLimit
	}
	if limit > searchMaxLimit {
		limit = searchMaxLimit
	}
	offset := sq.Offset
	if offset < 0 {
		offset = 0
	}
	res := SearchResult{Rows: []SearchRow{}, Limit: limit, Offset: offset}
	if q == "" {
		return res, nil
	}

	status := int64(-1) // -1 = any
	if sq.Status != nil {
		status = *sq.Status
	}
	amountMinSet, amountMin := int64(0), int64(0)
	if sq.AmountMin != nil {
		amountMinSet, amountMin = 1, *sq.AmountMin
	}
	amountMaxSet, amountMax := int64(0), int64(0)
	if sq.AmountMax != nil {
		amountMaxSet, amountMax = 1, *sq.AmountMax
	}

	rows, err := s.rq.SearchTransactions(ctx, db.SearchTransactionsParams{
		WalletID:     walletID,
		AccountID:    sq.AccountID,
		FromDate:     sq.From,
		ToDate:       sq.To,
		Status:       status,
		AmountMinSet: amountMinSet,
		AmountMin:    amountMin,
		AmountMaxSet: amountMaxSet,
		AmountMax:    amountMax,
		Q:            q,
		Off:          offset,
		Lim:          limit,
	})
	if err != nil {
		return SearchResult{}, err
	}
	for _, r := range rows {
		row := SearchRow{
			Transaction: Transaction{
				ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount,
				PaymentMode: int(r.PaymentMode), Status: int(r.Status), Info: r.Info,
				PayeeID: idPtr(r.PayeeID), CategoryID: idPtr(r.CategoryID), Memo: r.Memo,
				IsSplit: r.IsSplit != 0, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
				Tags: splitTags(r.Tags),
			},
			AccountName: r.AccountName,
		}
		if r.PayeeName.Valid {
			row.PayeeName = r.PayeeName.String
		}
		if r.CategoryName.Valid {
			row.CategoryName = r.CategoryName.String
		}
		res.Total = r.TotalCount
		res.Rows = append(res.Rows, row)
	}
	return res, nil
}

// splitTags turns a group_concat list ("a,b,c") into a slice (empty when none).
// The column is an untyped expression, so the driver hands back string/[]byte.
func splitTags(v any) []string {
	var s string
	switch t := v.(type) {
	case string:
		s = t
	case []byte:
		s = string(t)
	}
	if s == "" {
		return []string{}
	}
	return strings.Split(s, ",")
}

// Bulk-edit fields (each request sets exactly one of these across the selection).
const (
	BulkFieldStatus      = "status"
	BulkFieldCategory    = "category"
	BulkFieldPayee       = "payee"
	BulkFieldPaymentMode = "paymentMode"
)

// ErrInvalidBulkField is returned for an unknown bulk-edit field.
var ErrInvalidBulkField = errors.New("transaction: invalid bulk field")

// BulkUpdate atomically sets one field across the given transactions (all must
// belong to walletID). It is all-or-nothing: any failure rolls the whole batch
// back. value is nil to clear category/payee; it is required for status and
// payment mode. Returns the number of transactions updated.
func (s *Service) BulkUpdate(ctx context.Context, walletID int64, ids []int64, field string, value *int64) (int, error) {
	switch field {
	case BulkFieldStatus:
		if value == nil || *value < 0 || *value >= statusCount {
			return 0, ErrInvalidStatus
		}
	case BulkFieldPaymentMode:
		if value == nil || *value < minPaymentMode || *value > maxPaymentMode {
			return 0, ErrInvalidPaymentMode
		}
	case BulkFieldCategory, BulkFieldPayee:
		// value may be nil (clear) or an id; ownership of a non-nil target is
		// validated below against the wallet.
	default:
		return 0, ErrInvalidBulkField
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)

	if value != nil && (field == BulkFieldCategory || field == BulkFieldPayee) {
		if err := s.validateTarget(ctx, qtx, walletID, field, *value); err != nil {
			return 0, err
		}
	}

	if err := inWallet(ctx, qtx, walletID, ids); err != nil {
		return 0, err
	}
	// Marking a reconciled row reconciled changes nothing.
	if field != BulkFieldStatus || *value != StatusReconciled {
		if err := reconciled.Check(ctx, tx, ids, false); err != nil {
			return 0, err
		}
	}
	for _, id := range ids {
		if err := applyBulkField(ctx, qtx, id, field, value); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(ids), nil
}

// Categorized is one row of BulkCategorize: its category and, when PayeeID is
// set, its payee.
type Categorized struct {
	ID         int64  `json:"id"`
	PayeeID    *int64 `json:"payeeId,omitempty"`
	CategoryID int64  `json:"categoryId"`
}

// BulkCategorize sets each row's own category, and payee where given, all or
// nothing: Review's confirmed proposals (#706). Every row, category and payee
// must belong to walletID.
func (s *Service) BulkCategorize(ctx context.Context, walletID int64, rows []Categorized) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	for _, r := range rows {
		row, err := qtx.GetTransaction(ctx, r.ID)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && row.WalletID != walletID) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		set := map[string]*int64{BulkFieldCategory: &r.CategoryID}
		if r.PayeeID != nil {
			set[BulkFieldPayee] = r.PayeeID
		}
		for field, value := range set {
			if err := s.validateTarget(ctx, qtx, walletID, field, *value); err != nil {
				return 0, err
			}
			if err := applyBulkField(ctx, qtx, r.ID, field, value); err != nil {
				return 0, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(rows), nil
}

// inWallet checks that every id is a transaction of the wallet (ErrNotFound).
func inWallet(ctx context.Context, q *db.Queries, walletID int64, ids []int64) error {
	for _, id := range ids {
		row, err := q.GetTransaction(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && row.WalletID != walletID) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// Reconciled counts the reconciled transactions that deleting ids, or editing
// their transfers, touches, for the question asked before the change is sent.
func (s *Service) Reconciled(ctx context.Context, walletID int64, ids []int64) (reconciled.Found, error) {
	return reconciled.Count(ctx, s.read, walletID, ids, true)
}

// BulkDelete removes several transactions at once (each with its transfer leg and
// attachments, exactly like Delete), all or nothing. Every id must belong to the
// wallet, checked up front so a bad id rejects the whole batch.
func (s *Service) BulkDelete(ctx context.Context, walletID int64, ids []int64) (int, error) {
	if err := inWallet(ctx, s.q, walletID, ids); err != nil {
		return 0, err
	}
	if err := s.delete(ctx, ids); err != nil {
		return 0, err
	}
	return len(ids), nil
}

// BulkSetTags applies tags to several transactions at once. When replace is true
// each transaction's tags are set to exactly `tags` (existing ones cleared
// first); otherwise `tags` are added to whatever is already there. Blank/dup tag
// names are ignored, and unknown tags are created. Every id must belong to the
// wallet, checked up front so a bad id rejects the whole batch.
func (s *Service) BulkSetTags(ctx context.Context, walletID int64, ids []int64, tags []string, replace bool) (int, error) {
	clean := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, name := range tags {
		name = strings.TrimSpace(name)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		clean = append(clean, name)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)

	if err := inWallet(ctx, qtx, walletID, ids); err != nil {
		return 0, err
	}
	if err := reconciled.Check(ctx, tx, ids, false); err != nil {
		return 0, err
	}

	tagIDs := make([]int64, 0, len(clean))
	for _, name := range clean {
		tag, err := s.getOrCreateTag(ctx, qtx, walletID, name)
		if err != nil {
			return 0, err
		}
		tagIDs = append(tagIDs, tag.ID)
	}

	for _, id := range ids {
		if replace {
			if err := qtx.DeleteTransactionTags(ctx, id); err != nil {
				return 0, err
			}
		}
		for _, tid := range tagIDs {
			if err := qtx.AddTransactionTag(ctx, db.AddTransactionTagParams{TransactionID: id, TagID: tid}); err != nil {
				return 0, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(ids), nil
}

func (s *Service) validateTarget(ctx context.Context, qtx *db.Queries, walletID int64, field string, id int64) error {
	if field == BulkFieldCategory {
		cat, err := qtx.GetCategory(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && cat.WalletID != walletID) {
			return ErrNotFound
		}
		return err
	}
	pe, err := qtx.GetPayee(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && pe.WalletID != walletID) {
		return ErrNotFound
	}
	return err
}

func applyBulkField(ctx context.Context, qtx *db.Queries, id int64, field string, value *int64) error {
	switch field {
	case BulkFieldStatus:
		return qtx.UpdateTransactionStatus(ctx, db.UpdateTransactionStatusParams{Status: *value, ID: id})
	case BulkFieldPaymentMode:
		return qtx.SetTransactionPaymentMode(ctx, db.SetTransactionPaymentModeParams{PaymentMode: *value, ID: id})
	case BulkFieldCategory:
		return qtx.SetTransactionCategory(ctx, db.SetTransactionCategoryParams{CategoryID: nullID(value), ID: id})
	case BulkFieldPayee:
		return qtx.SetTransactionPayee(ctx, db.SetTransactionPayeeParams{PayeeID: nullID(value), ID: id})
	}
	return ErrInvalidBulkField
}

// Delete removes a transaction (its splits and tag links cascade). When the
// transaction is one leg of an internal transfer, the paired leg is removed too
// (and the transfers row cascades) so no orphan legs are ever left behind.
func (s *Service) Delete(ctx context.Context, id int64) error {
	return s.delete(ctx, []int64{id})
}

func (s *Service) delete(ctx context.Context, ids []int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	if err := reconciled.Check(ctx, tx, ids, true); err != nil {
		return err
	}
	files, err := deleteRows(ctx, qtx, ids)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.purge(files)
	return nil
}

// deleteRows deletes transactions, each with its transfer leg, and returns the
// attachments that went with them: purge their files once it is committed.
func deleteRows(ctx context.Context, qtx *db.Queries, ids []int64) ([]db.Attachment, error) {
	var files []db.Attachment
	for _, id := range ids {
		legs := []int64{id}
		tr, err := qtx.GetTransferByTransaction(ctx, db.GetTransferByTransactionParams{TxnFromID: id, TxnToID: id})
		if err == nil {
			legs = []int64{tr.TxnFromID, tr.TxnToID}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		for _, leg := range legs {
			// Read before the delete cascades away their rows.
			atts, err := qtx.ListAttachmentsForTransaction(ctx, leg)
			if err != nil {
				return nil, err
			}
			files = append(files, atts...)
			if err := qtx.DeleteTransaction(ctx, leg); err != nil {
				return nil, err
			}
		}
	}
	return files, nil
}

// purge removes the files of deleted attachments. Only after the commit: a delete
// that is refused or fails must keep its files.
func (s *Service) purge(files []db.Attachment) {
	if s.purgeAttachments != nil {
		s.purgeAttachments(files)
	}
}

// SetStatus updates only a transaction's reconciliation status (used by the
// register's inline status toggle); tags and splits are left untouched. Status
// is per-transaction, so a transfer leg's status is independent of its pair.
func (s *Service) SetStatus(ctx context.Context, id int64, status int) error {
	if status < 0 || status >= statusCount {
		return ErrInvalidStatus
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if status != StatusReconciled {
		if err := reconciled.Check(ctx, tx, []int64{id}, false); err != nil {
			return err
		}
	}
	if err := s.q.WithTx(tx).UpdateTransactionStatus(ctx, db.UpdateTransactionStatusParams{
		Status: int64(status), ID: id,
	}); err != nil {
		return err
	}
	return tx.Commit()
}

// FindDuplicates returns transactions in the same account with the same amount
// within windowDays of date (a non-blocking warning for the UI).
func (s *Service) FindDuplicates(ctx context.Context, accountID int64, date string, amount int64, windowDays int) ([]Transaction, error) {
	d, err := time.Parse(dateLayout, date)
	if err != nil {
		return nil, ErrInvalidDate
	}
	from := d.AddDate(0, 0, -windowDays).Format(dateLayout)
	to := d.AddDate(0, 0, windowDays).Format(dateLayout)
	rows, err := s.rq.FindDuplicateTransactions(ctx, db.FindDuplicateTransactionsParams{
		AccountID: accountID, Amount: amount, Date: from, Date_2: to,
	})
	if err != nil {
		return nil, err
	}
	out := make([]Transaction, 0, len(rows))
	for _, r := range rows {
		out = append(out, Transaction{ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount, Memo: r.Memo})
	}
	return out, nil
}

// ReconcileCandidate is an existing transaction that an incoming imported row
// might be the settled ("contabilizzata") form of.
type ReconcileCandidate struct {
	ID          int64
	Date        string
	Amount      int64
	Memo        string
	Info        string
	PaymentMode int
	Status      int
	ImportRef   string
}

// FindReconcileCandidates returns transactions in the account with the exact
// amount within windowDays of date, with their import ref — used to match an
// incoming posted row to a previously-imported pending one.
func (s *Service) FindReconcileCandidates(ctx context.Context, accountID int64, date string, amount int64, windowDays int) ([]ReconcileCandidate, error) {
	d, err := time.Parse(dateLayout, date)
	if err != nil {
		return nil, ErrInvalidDate
	}
	from := d.AddDate(0, 0, -windowDays).Format(dateLayout)
	to := d.AddDate(0, 0, windowDays).Format(dateLayout)
	rows, err := s.rq.FindDuplicateTransactions(ctx, db.FindDuplicateTransactionsParams{
		AccountID: accountID, Amount: amount, Date: from, Date_2: to,
	})
	if err != nil {
		return nil, err
	}
	moved, err := s.rq.FindMovedPendingTransactions(ctx, db.FindMovedPendingTransactionsParams{
		AccountID: accountID, Amount: amount, Date: from, Date_2: to,
	})
	if err != nil {
		return nil, err
	}
	rows = append(rows, moved...)
	out := make([]ReconcileCandidate, 0, len(rows))
	for _, r := range rows {
		out = append(out, ReconcileCandidate{
			ID: r.ID, Date: r.Date, Amount: r.Amount, Memo: r.Memo, Info: r.Info,
			PaymentMode: int(r.PaymentMode), Status: int(r.Status), ImportRef: r.ImportRef,
		})
	}
	return out, nil
}
