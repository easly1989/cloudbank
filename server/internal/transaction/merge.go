package transaction

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"

	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Merging two register rows into one, field by field (#786): the kept row takes
// the chosen fields from the dropped one, the attachments and mails of the
// dropped row move to it, and the dropped row goes. All at once, and the
// wallet's last merge is kept so it can be undone until the next one.

// Sentinel errors of a merge.
var (
	ErrMergeAccounts = errors.New("transaction: the rows are on different accounts")
	// ErrMergeKind means one of the rows is a transfer leg or a split.
	ErrMergeKind  = errors.New("transaction: a transfer or a split cannot be merged")
	ErrMergeField = errors.New("transaction: unknown merge field")
	// ErrMergeUnsettled means the rows differ in info, payment mode or vehicle and
	// the request does not say which one stays.
	ErrMergeUnsettled = errors.New("transaction: the merge does not say which value stays")
	// ErrMergeLocked means the merge would not keep the date, amount and status of
	// the only reconciled row of the two.
	ErrMergeLocked = errors.New("transaction: the merge changes what is reconciled")
	// ErrMergeReconciled means Review's merge would delete a reconciled row.
	ErrMergeReconciled = errors.New("transaction: a reconciled transaction cannot be merged away")

	ErrNoMerge     = errors.New("transaction: no merge to undo")
	ErrUndoChanged = errors.New("transaction: the merged rows changed since")
	// ErrUndoStale means the merge asked about is no longer the wallet's last.
	ErrUndoStale = errors.New("transaction: a later merge replaced this one")
)

// MergeFields are the fields a merge can take from the dropped row.
var MergeFields = []string{"date", "amount", "status", "payee", "category", "memo", "tags", "info", "paymentMode", "vehicle"}

// accountRef is an import ref recorded for an account.
type accountRef struct {
	AccountID int64  `json:"accountId"`
	ImportRef string `json:"importRef"`
}

// UnmarshalJSON also reads an undo saved by 3.24.0 or before, which has the ref
// alone: AccountID is 0 then, for the dropped row's account.
func (r *accountRef) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		return json.Unmarshal(b, &r.ImportRef)
	}
	type plain accountRef
	return json.Unmarshal(b, (*plain)(r))
}

// mergeUndo is what undoing a merge needs: both rows as they were, every
// column, and the attachments and mails that moved from the dropped one.
type mergeUndo struct {
	// Token names this merge: an undo for another one is refused.
	Token string    `json:"token"`
	Keep  mergedRow `json:"keep"`
	Drop  mergedRow `json:"drop"`
	// Merged is the kept row as the merge left it: undo is refused once it
	// has changed, rather than overwrite the change.
	Merged      mergedRow `json:"merged"`
	Attachments []int64   `json:"attachments,omitempty"`
	Mails       []int64   `json:"mails,omitempty"`
	// LostRefs are the import refs no row keeps after the merge, recorded by
	// this merge so import and sync count them as already imported.
	LostRefs []string `json:"lostRefs,omitempty"`
	// BankDay is the kept row's from before, when the merge replaced it.
	BankDay *db.GetImportRefDayRow `json:"bankDay,omitempty"`
	// Pending means the kept row's ref was pending at the bank, and the merge
	// with its booked form ended that.
	Pending bool `json:"pending,omitempty"`
	// What went with the dropped row: its snooze and waiting time on Review,
	// the pairs marked "not a duplicate", and the integrity problems it is set
	// aside for.
	Snooze     string                             `json:"snooze,omitempty"`
	Waiting    string                             `json:"waiting,omitempty"`
	Dismissals []db.ListDuplicateDismissalsForRow `json:"dismissals,omitempty"`
	Ignored    []string                           `json:"ignored,omitempty"`
	// The AI's flags, on the dropped row or on a pair it is in.
	Unusual []db.AiUnusual `json:"unusual,omitempty"`
	// The import refs an earlier merge recorded as merged into the dropped row:
	// they moved as well.
	Refs []accountRef `json:"refs,omitempty"`
}

type mergedRow struct {
	Row  db.Transaction `json:"row"`
	Tags []string       `json:"tags,omitempty"`
}

// MergeRows folds dropID into keepID. The kept row takes the fields named in
// take from the dropped one and keeps its own others, info, payment mode and
// vehicle only when keep names them (settle); it keeps its import ref,
// or inherits the dropped row's when it has none or only a mail's, so sync
// does not import the movement again. Both rows must be the wallet's, on one
// account, and neither a transfer leg nor a split. When one of them is reconciled
// and the other is not, the kept row has to end up with that one's date, amount
// and status (ErrMergeLocked).
// It returns the token that undoes it.
func (s *Service) MergeRows(ctx context.Context, walletID, keepID, dropID int64, take, keep []string) (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	token := hex.EncodeToString(b)
	return token, s.mergeRows(ctx, walletID, keepID, dropID, take, keep, token)
}

// trimmed is a text as JavaScript's trim leaves it, so that a memo or an info
// equal in the merge window is equal here: a byte order mark goes, a next line
// character stays.
func trimmed(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return r == '\uFEFF' || unicode.IsSpace(r) && r != '\u0085' })
}

// settle completes from, the fields taken from d, for a request that names info,
// payment mode or vehicle neither there nor in stay, though k and d differ: an
// older page, which does not show them. The one filled in stays; with both it is
// ErrMergeUnsettled, as one would be lost unseen. So is a fill's figures parted
// from its vehicle: they are in the memo.
func settle(from, stay map[string]bool, k, d db.Transaction) error {
	info, dInfo := trimmed(k.Info), trimmed(d.Info)
	for _, f := range []struct {
		name               string
		differ, kHas, dHas bool
	}{
		{"info", info != dInfo, info != "", dInfo != ""},
		{"paymentMode", k.PaymentMode != d.PaymentMode, k.PaymentMode != 0, d.PaymentMode != 0},
		{"vehicle", k.VehicleID != d.VehicleID, k.VehicleID.Valid, d.VehicleID.Valid},
	} {
		if !f.differ || from[f.name] || stay[f.name] {
			continue
		}
		if f.kHas && f.dHas {
			return ErrMergeUnsettled
		}
		from[f.name] = f.dHas
	}
	fill := func(r db.Transaction) bool { return r.VehicleID.Valid && FuelToken.MatchString(r.Memo) }
	if k.VehicleID != d.VehicleID && trimmed(k.Memo) != trimmed(d.Memo) &&
		(fill(k) || fill(d)) && from["vehicle"] != from["memo"] {
		return ErrMergeUnsettled
	}
	return nil
}

// editsRow says whether a merge that leaves res and tags changes what a person
// wrote on one: its date, amount and status are not compared, nor its import ref.
func editsRow(one mergedRow, res db.Transaction, tags []string) bool {
	r := one.Row
	return r.PayeeID != res.PayeeID || r.CategoryID != res.CategoryID || r.VehicleID != res.VehicleID ||
		r.PaymentMode != res.PaymentMode || trimmed(r.Memo) != trimmed(res.Memo) ||
		trimmed(r.Info) != trimmed(res.Info) || !slices.Equal(one.Tags, tags)
}

func (s *Service) mergeRows(ctx context.Context, walletID, keepID, dropID int64, take, stays []string, token string) error {
	from, stay := map[string]bool{}, map[string]bool{}
	for i, f := range slices.Concat(take, stays) {
		if !slices.Contains(MergeFields, f) {
			return ErrMergeField
		}
		if i < len(take) {
			from[f] = true
		} else {
			stay[f] = true
		}
	}
	if keepID == dropID {
		return ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)

	var rows [2]mergedRow
	for i, id := range []int64{keepID, dropID} {
		r, err := qtx.GetTransaction(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && r.WalletID != walletID) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		// A transfer is two rows, deleted together; a split's amount is the sum
		// of its lines. Neither fits a field-by-field merge.
		_, err = qtx.GetTransferByTransaction(ctx, db.GetTransferByTransactionParams{TxnFromID: id, TxnToID: id})
		if err == nil || r.IsSplit != 0 {
			return ErrMergeKind
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		tags, err := qtx.ListTransactionTags(ctx, id)
		if err != nil {
			return err
		}
		rows[i] = mergedRow{Row: r, Tags: tags}
	}
	keep, drop := rows[0], rows[1]
	if keep.Row.AccountID != drop.Row.AccountID {
		return ErrMergeAccounts
	}
	res, k, d := keep.Row, keep.Row, drop.Row
	if err := settle(from, stay, k, d); err != nil {
		return err
	}
	if from["date"] {
		res.Date = d.Date
	}
	if from["amount"] {
		res.Amount = d.Amount
	}
	if from["status"] {
		res.Status = d.Status
	}
	if from["payee"] {
		res.PayeeID = d.PayeeID
	}
	if from["category"] {
		res.CategoryID = d.CategoryID
	}
	if from["memo"] {
		res.Memo = d.Memo
	}
	if from["info"] {
		res.Info = d.Info
	}
	if from["paymentMode"] {
		res.PaymentMode = d.PaymentMode
	}
	if from["vehicle"] {
		res.VehicleID = d.VehicleID
	}
	tags := keep.Tags
	if from["tags"] {
		tags = drop.Tags
	}
	touched := []int64{keepID, dropID}
	// The values, not the fields named: the merge window leaves out one equal in
	// both. Before the limit, which asks about a merge that can be made.
	if (k.Status == StatusReconciled) != (d.Status == StatusReconciled) {
		one := keep
		if d.Status == StatusReconciled {
			one = drop
		}
		if res.Date != one.Row.Date || res.Amount != one.Row.Amount || res.Status != one.Row.Status {
			return ErrMergeLocked
		}
		// It counts as an edit of the reconciled one, when it is one.
		if !editsRow(one, res, tags) {
			touched = nil
		}
	}
	if err := reconciled.Check(ctx, tx, touched, false); err != nil {
		return err
	}
	undo := mergeUndo{Token: token, Keep: keep, Drop: drop}
	optional := func(v string, err error) (string, error) {
		if errors.Is(err, sql.ErrNoRows) {
			return "", nil
		}
		return v, err
	}
	if undo.Snooze, err = optional(qtx.GetReviewSnoozeUntil(ctx, dropID)); err != nil {
		return err
	}
	if undo.Waiting, err = optional(qtx.GetReviewWaitingSince(ctx, dropID)); err != nil {
		return err
	}
	if undo.Dismissals, err = qtx.ListDuplicateDismissalsFor(ctx, dropID); err != nil {
		return err
	}
	if undo.Ignored, err = qtx.ListIntegrityIgnoredFor(ctx, dropID); err != nil {
		return err
	}
	if undo.Unusual, err = qtx.ListAIUnusualFor(ctx, dropID); err != nil {
		return err
	}

	mail := func(ref string) bool { return strings.HasPrefix(ref, MailRefPrefix) }
	ref, refRow := k.ImportRef, keepID
	if d.ImportRef != "" && (k.ImportRef == "" || (mail(k.ImportRef) && !mail(d.ImportRef))) {
		ref, refRow = d.ImportRef, dropID
	}
	if undo.BankDay, undo.Pending, err = takeBankDay(ctx, qtx, k, d, from["date"] && from["status"]); err != nil {
		return err
	}
	if undo.BankDay == nil {
		if err := qtx.KeepImportRefDay(ctx, db.KeepImportRefDayParams{ID: refRow, Date: res.Date}); err != nil {
			return err
		}
	}
	if err := qtx.UpdateTransaction(ctx, db.UpdateTransactionParams{
		Date: res.Date, Amount: res.Amount, PaymentMode: res.PaymentMode, Status: res.Status,
		Info: res.Info, PayeeID: res.PayeeID, CategoryID: res.CategoryID, Memo: res.Memo,
		IsSplit: k.IsSplit, VehicleID: res.VehicleID, ID: keepID,
	}); err != nil {
		return err
	}
	if refRow == dropID {
		if err := qtx.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{
			ImportRef: ref, ID: keepID, WalletID: walletID,
		}); err != nil {
			return err
		}
	}
	// After the bank days: until then a ref's account is found by the row it is on.
	if undo.Attachments, undo.Mails, undo.Refs, err = moveLinks(ctx, qtx, keepID, dropID); err != nil {
		return err
	}
	for _, r := range []string{k.ImportRef, d.ImportRef} {
		if r == "" || r == ref {
			continue
		}
		// A moved row's is recorded for the account it came from.
		moved, err := qtx.ImportRefIsFromElsewhere(ctx, db.ImportRefIsFromElsewhereParams{
			TransactionID: sql.NullInt64{Int64: keepID, Valid: true}, ImportRef: r, AccountID: k.AccountID,
		})
		if err != nil {
			return err
		}
		if moved {
			continue
		}
		n, err := qtx.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
			AccountID: k.AccountID, ImportRef: r, TransactionID: sql.NullInt64{Int64: keepID, Valid: true},
		})
		if err != nil {
			return err
		}
		if n > 0 { // a ref an earlier merge recorded stays that merge's
			undo.LostRefs = append(undo.LostRefs, r)
		}
	}
	if err := s.setTags(ctx, qtx, walletID, keepID, tags); err != nil {
		return err
	}
	// Not s.Delete: it runs outside this transaction and removes the files of
	// the attachments, which have just moved to the kept row.
	if err := qtx.DeleteTransaction(ctx, dropID); err != nil {
		return err
	}
	if undo.Merged.Row, err = qtx.GetTransaction(ctx, keepID); err != nil {
		return err
	}
	if undo.Merged.Tags, err = qtx.ListTransactionTags(ctx, keepID); err != nil {
		return err
	}
	raw, err := json.Marshal(undo)
	if err != nil {
		return err
	}
	if err := qtx.UpsertTransactionMerge(ctx, db.UpsertTransactionMergeParams{WalletID: walletID, Undo: string(raw)}); err != nil {
		return err
	}
	return tx.Commit()
}

// bankDay is the day the bank has for a row's import ref, the kept one or the
// row's date without one, and whether the bank still has the ref as pending, both
// as kept for accountID, the ref's.
func bankDay(ctx context.Context, qtx *db.Queries, r db.Transaction, accountID int64) (day db.GetImportRefDayRow, pending bool, err error) {
	n, err := qtx.CountPendingImportRef(ctx, db.CountPendingImportRefParams{AccountID: accountID, ImportRef: r.ImportRef})
	if err != nil {
		return day, false, err
	}
	day, err = qtx.GetImportRefDay(ctx, db.GetImportRefDayParams{AccountID: accountID, ImportRef: r.ImportRef})
	if errors.Is(err, sql.ErrNoRows) {
		return db.GetImportRefDayRow{Day: r.Date, Booked: dbconv.B2i(n == 0)}, n > 0, nil
	}
	return day, n > 0, err
}

// takeBankDay gives k, before d merges into it, the bank day of d when only d had
// booked: k was its pending form, and is no longer pending. It returns the day k
// had, nil when it stays, and whether k was pending. The fields chosen do not
// matter for that: the merge window leaves out one equal in both. But a pending
// row can be unknown as such (a restored backup): settles, date and status both
// chosen from d, says so, unless k's day is the date chosen.
func takeBankDay(ctx context.Context, qtx *db.Queries, k, d db.Transaction, settles bool) (*db.GetImportRefDayRow, bool, error) {
	for _, r := range []db.Transaction{k, d} {
		if !strings.HasPrefix(r.ImportRef, EnableBankingRefPrefix) {
			return nil, false, nil
		}
	}
	kAccount, err := qtx.GetImportRefAccount(ctx, k.ID)
	if err != nil {
		return nil, false, err
	}
	dAccount, err := qtx.GetImportRefAccount(ctx, d.ID)
	if err != nil {
		return nil, false, err
	}
	was, pending, err := bankDay(ctx, qtx, k, kAccount)
	if err != nil {
		return nil, false, err
	}
	day, dPending, err := bankDay(ctx, qtx, d, dAccount)
	if err != nil || dPending || (!pending && (!settles || was.Day == d.Date)) {
		return nil, false, err
	}
	if err := qtx.DeletePendingImportRef(ctx, db.DeletePendingImportRefParams{AccountID: kAccount, ImportRef: k.ImportRef}); err != nil {
		return nil, false, err
	}
	return &was, pending, setBankDay(ctx, qtx, kAccount, k.ImportRef, day)
}

func setBankDay(ctx context.Context, qtx *db.Queries, accountID int64, ref string, day db.GetImportRefDayRow) error {
	return qtx.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{
		AccountID: accountID, ImportRef: ref, Day: day.Day, Booked: day.Booked,
	})
}

// moveLinks moves the attachments and mails of a row about to be dropped to
// the row it merges into, and returns their ids. So do the import refs merged into
// it before, and its own when it was moved: a bank sync must find which row a
// movement it still gives is in, or a new payment of the same day and amount takes
// that row for its own. A moved row's is recorded for another account.
func moveLinks(ctx context.Context, qtx *db.Queries, keepID, dropID int64) (atts, mails []int64, refs []accountRef, err error) {
	keep, drop := sql.NullInt64{Int64: keepID, Valid: true}, sql.NullInt64{Int64: dropID, Valid: true}
	rows, err := qtx.ListAttachmentsForTransaction(ctx, dropID)
	if err != nil {
		return nil, nil, nil, err
	}
	for _, a := range rows {
		atts = append(atts, a.ID)
	}
	if mails, err = qtx.ListMailMessageIDsForTransaction(ctx, drop); err != nil {
		return nil, nil, nil, err
	}
	if len(atts) > 0 {
		if err := qtx.MoveAttachmentsByIDs(ctx, db.MoveAttachmentsByIDsParams{ToID: keepID, FromID: dropID, Ids: atts}); err != nil {
			return nil, nil, nil, err
		}
	}
	if len(mails) > 0 {
		if err := qtx.MoveMailMessagesByIDs(ctx, db.MoveMailMessagesByIDsParams{
			ToID: keep, FromID: drop, Ids: mails,
		}); err != nil {
			return nil, nil, nil, err
		}
	}
	merged, err := qtx.ListImportRefsMergedInto(ctx, drop)
	if err != nil {
		return nil, nil, nil, err
	}
	for _, r := range merged {
		if err := qtx.SetMergedImportRefRow(ctx, db.SetMergedImportRefRowParams{TransactionID: keep, AccountID: r.AccountID, ImportRef: r.ImportRef}); err != nil {
			return nil, nil, nil, err
		}
		refs = append(refs, accountRef(r))
	}
	return atts, mails, refs, nil
}

// UndoMerge puts back the wallet's last merge, the one token names: both rows
// exactly as they were, import refs and timestamps included, with their tags,
// and the attachments and mails that moved return to the dropped row. It is
// refused once the kept row has changed since the merge.
func (s *Service) UndoMerge(ctx context.Context, walletID int64, token string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	m, err := qtx.GetTransactionMerge(ctx, walletID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoMerge
	}
	if err != nil {
		return err
	}
	var undo mergeUndo
	if err := json.Unmarshal([]byte(m.Undo), &undo); err != nil {
		return err
	}
	if undo.Token != token {
		return ErrUndoStale
	}
	keepID, dropID := undo.Keep.Row.ID, undo.Drop.Row.ID
	// The kept row must still be there as the merge left it, and the dropped
	// one still gone.
	cur, err := qtx.GetTransaction(ctx, keepID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrUndoChanged
	}
	if err != nil {
		return err
	}
	tags, err := qtx.ListTransactionTags(ctx, keepID)
	if err != nil {
		return err
	}
	if cur != undo.Merged.Row || !slices.Equal(tags, undo.Merged.Tags) {
		return ErrUndoChanged
	}
	if _, err := qtx.GetTransaction(ctx, dropID); !errors.Is(err, sql.ErrNoRows) {
		if err == nil {
			return ErrUndoChanged
		}
		return err
	}
	if _, err := qtx.GetTransferByTransaction(ctx, db.GetTransferByTransactionParams{TxnFromID: keepID, TxnToID: keepID}); !errors.Is(err, sql.ErrNoRows) {
		if err == nil {
			return ErrUndoChanged
		}
		return err
	}
	for _, r := range []mergedRow{undo.Drop, undo.Keep} {
		if err := qtx.RestoreTransaction(ctx, db.RestoreTransactionParams(r.Row)); err != nil {
			return err
		}
		if err := s.setTags(ctx, qtx, walletID, r.Row.ID, r.Tags); err != nil {
			return err
		}
	}
	refAccount, err := qtx.GetImportRefAccount(ctx, keepID)
	if err != nil {
		return err
	}
	if undo.BankDay != nil {
		if err := setBankDay(ctx, qtx, refAccount, undo.Keep.Row.ImportRef, *undo.BankDay); err != nil {
			return err
		}
	}
	if undo.Pending {
		if err := qtx.InsertPendingImportRef(ctx, db.InsertPendingImportRefParams{
			AccountID: refAccount, ImportRef: undo.Keep.Row.ImportRef,
		}); err != nil {
			return err
		}
	}
	if len(undo.Attachments) > 0 {
		if err := qtx.MoveAttachmentsByIDs(ctx, db.MoveAttachmentsByIDsParams{ToID: dropID, FromID: keepID, Ids: undo.Attachments}); err != nil {
			return err
		}
	}
	if len(undo.Mails) > 0 {
		if err := qtx.MoveMailMessagesByIDs(ctx, db.MoveMailMessagesByIDsParams{
			ToID: sql.NullInt64{Int64: dropID, Valid: true}, FromID: sql.NullInt64{Int64: keepID, Valid: true}, Ids: undo.Mails,
		}); err != nil {
			return err
		}
	}
	if undo.Snooze != "" {
		if err := qtx.UpsertReviewSnooze(ctx, db.UpsertReviewSnoozeParams{TransactionID: dropID, WalletID: walletID, Until: undo.Snooze}); err != nil {
			return err
		}
	}
	if undo.Waiting != "" {
		if err := qtx.InsertReviewWaiting(ctx, db.InsertReviewWaitingParams{TransactionID: dropID, WalletID: walletID, Since: undo.Waiting}); err != nil {
			return err
		}
	}
	for _, p := range undo.Dismissals {
		// The other row of the pair may have gone since.
		other := p.TxnAID
		if other == dropID {
			other = p.TxnBID
		}
		if _, err := qtx.GetTransaction(ctx, other); errors.Is(err, sql.ErrNoRows) {
			continue
		} else if err != nil {
			return err
		}
		if err := qtx.InsertDuplicateDismissal(ctx, db.InsertDuplicateDismissalParams{WalletID: walletID, TxnAID: p.TxnAID, TxnBID: p.TxnBID}); err != nil {
			return err
		}
	}
	for _, typ := range undo.Ignored {
		if err := qtx.InsertIntegrityIgnored(ctx, db.InsertIntegrityIgnoredParams{WalletID: walletID, TransactionID: dropID, Type: typ}); err != nil {
			return err
		}
	}
	for _, f := range undo.Unusual {
		if err := qtx.RestoreAIUnusual(ctx, db.RestoreAIUnusualParams{
			UserID: f.UserID, WalletID: walletID, TransactionID: f.TransactionID, Kind: f.Kind, OtherID: f.OtherID,
			Amount: f.Amount, Usual: f.Usual, Payments: f.Payments, State: f.State, CreatedAt: f.CreatedAt,
		}); err != nil {
			return err
		}
	}
	for _, r := range undo.Refs {
		account := r.AccountID
		if account == 0 {
			account = undo.Drop.Row.AccountID
		}
		if err := qtx.SetMergedImportRefRow(ctx, db.SetMergedImportRefRowParams{
			TransactionID: sql.NullInt64{Int64: dropID, Valid: true}, AccountID: account, ImportRef: r.ImportRef,
		}); err != nil {
			return err
		}
	}
	for _, r := range undo.LostRefs {
		if err := qtx.DeleteMergedImportRef(ctx, db.DeleteMergedImportRefParams{AccountID: undo.Keep.Row.AccountID, ImportRef: r}); err != nil {
			return err
		}
	}
	if err := qtx.DeleteTransactionMerge(ctx, walletID); err != nil {
		return err
	}
	return tx.Commit()
}

// setTags makes a transaction's tags exactly names.
func (s *Service) setTags(ctx context.Context, qtx *db.Queries, walletID, txID int64, names []string) error {
	if err := qtx.DeleteTransactionTags(ctx, txID); err != nil {
		return err
	}
	return s.writeSplitsAndTags(ctx, qtx, walletID, txID, Input{Tags: names})
}
