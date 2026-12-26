package transaction

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// duplicateFinderWindowDays bounds how far apart two same-account/same-amount
// transactions may be dated and still be surfaced as a possible duplicate. Wider
// than the bank-sync auto-match window so hand-entered rows with a wrong date are
// caught; a false positive is dismissed once and never shown again.
const duplicateFinderWindowDays = 14

// duplicateIDChunk bounds the ids of one ListTransactionsByIDs call, well under
// SQLite's limit on bound parameters.
const duplicateIDChunk = 500

// ReviewTxn is the transaction shape the review surfaces: enough to judge a
// duplicate or complete a category, including the import ref so the
// bank-sourced row is distinguishable. A duplicate pair also carries the tags
// and the transfer's other account, so the two can be compared field by field
// (#484); the uncategorised list, which can be long, does without.
type ReviewTxn struct {
	ID                int64    `json:"id"`
	AccountID         int64    `json:"accountId"`
	Date              string   `json:"date"`
	Amount            int64    `json:"amount"`
	Memo              string   `json:"memo"`
	Info              string   `json:"info"`
	PaymentMode       int      `json:"paymentMode"`
	PayeeID           *int64   `json:"payeeId,omitempty"`
	CategoryID        *int64   `json:"categoryId,omitempty"`
	IsSplit           bool     `json:"isSplit"`
	Status            int      `json:"status"`
	ImportRef         string   `json:"importRef,omitempty"`
	Tags              []string `json:"tags,omitempty"`
	TransferAccountID *int64   `json:"transferAccountId,omitempty"`
}

// DuplicatePair is two transactions that look like the same movement.
type DuplicatePair struct {
	A ReviewTxn `json:"a"`
	B ReviewTxn `json:"b"`
}

// ReviewResult is the bank-sync review payload: imported rows still missing a
// category, pairs of suspected duplicates (dismissed pairs excluded), and the
// rows read from bank mails that the bank has not booked (#660), less the ones
// snoozed for now (#775), which are listed apart.
type ReviewResult struct {
	NeedsCategory []ReviewTxn      `json:"needsCategory"`
	Duplicates    []DuplicatePair  `json:"duplicates"`
	Unconfirmed   []UnconfirmedRow `json:"unconfirmed"`
	Reversals     []ReversalPair   `json:"reversals"`
	Snoozed       []SnoozedRow     `json:"snoozed"`
}

func reviewTxn(r db.Transaction) ReviewTxn {
	return ReviewTxn{
		ID: r.ID, AccountID: r.AccountID, Date: r.Date, Amount: r.Amount, Memo: r.Memo,
		Info: r.Info, PaymentMode: int(r.PaymentMode),
		PayeeID: idPtr(r.PayeeID), CategoryID: idPtr(r.CategoryID), IsSplit: r.IsSplit != 0,
		Status: int(r.Status), ImportRef: r.ImportRef,
	}
}

// pairTxn is reviewTxn plus what a side-by-side comparison needs: the tags and,
// for a transfer leg, the other leg's account. seen caches rows that appear in
// several pairs.
func (s *Service) pairTxn(ctx context.Context, r db.Transaction, seen map[int64]ReviewTxn) (ReviewTxn, error) {
	if t, ok := seen[r.ID]; ok {
		return t, nil
	}
	t := reviewTxn(r)
	tags, err := s.rq.ListTransactionTags(ctx, r.ID)
	if err != nil {
		return ReviewTxn{}, err
	}
	t.Tags = tags
	if _, t.TransferAccountID, err = s.transferInfo(ctx, r.ID); err != nil {
		return ReviewTxn{}, err
	}
	seen[r.ID] = t
	return t, nil
}

func pairKey(a, b int64) (int64, int64) {
	if a <= b {
		return a, b
	}
	return b, a
}

// daysApart returns the absolute day difference between two YYYY-MM-DD dates, or a
// large number when either cannot be parsed (so they never pair).
func daysApart(d1, d2 string) int {
	t1, e1 := time.Parse(dateLayout, d1)
	t2, e2 := time.Parse(dateLayout, d2)
	if e1 != nil || e2 != nil {
		return 1 << 30
	}
	diff := t1.Sub(t2)
	if diff < 0 {
		diff = -diff
	}
	return int(diff.Hours() / 24)
}

// Review builds the bank-sync review: imported-but-uncategorised transactions and
// suspected duplicate pairs (same account + amount within the finder window, minus
// what recurs and any pair the user has marked "not a duplicate").
func (s *Service) Review(ctx context.Context, walletID int64) (ReviewResult, error) {
	out := ReviewResult{NeedsCategory: []ReviewTxn{}, Duplicates: []DuplicatePair{}}

	uncat, err := s.rq.ListImportedUncategorized(ctx, walletID)
	if err != nil {
		return ReviewResult{}, err
	}
	for _, r := range uncat {
		out.NeedsCategory = append(out.NeedsCategory, reviewTxn(r))
	}

	pairs, err := s.duplicatePairs(ctx, walletID)
	if err != nil {
		return ReviewResult{}, err
	}
	out.Duplicates = pairs

	if out.Unconfirmed, out.Reversals, out.Snoozed, err = s.unconfirmed(ctx, walletID, time.Now().UTC()); err != nil {
		return ReviewResult{}, err
	}
	return out, nil
}

// Waiting lists the transactions the review asks about as of today (#692):
// the imported ones missing a category and the mail rows the bank has not
// booked, less the snoozed ones. Suspected duplicates are left out: they ask
// about a pair.
func (s *Service) Waiting(ctx context.Context, walletID int64, today time.Time) ([]int64, error) {
	uncat, err := s.rq.ListImportedUncategorized(ctx, walletID)
	if err != nil {
		return nil, err
	}
	rows, pairs, _, err := s.unconfirmed(ctx, walletID, today)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, 0, len(uncat)+len(rows)+2*len(pairs))
	for _, r := range uncat {
		ids = append(ids, r.ID)
	}
	for _, r := range rows {
		ids = append(ids, r.ID)
	}
	for _, p := range pairs {
		ids = append(ids, p.Payment.ID, p.Reversal.ID)
	}
	return ids, nil
}

// ReviewCounts is how many rows each part of the review holds, for a page that
// shows the numbers and not the rows (#832).
type ReviewCounts struct {
	NeedsCategory int `json:"needsCategory"`
	Duplicates    int `json:"duplicates"`
}

// ReviewCounts counts what Review lists under needsCategory and duplicates,
// without reading the rows themselves.
func (s *Service) ReviewCounts(ctx context.Context, walletID int64) (ReviewCounts, error) {
	n, err := s.rq.CountImportedUncategorized(ctx, walletID)
	if err != nil {
		return ReviewCounts{}, err
	}
	found, err := s.duplicateIDs(ctx, walletID)
	if err != nil {
		return ReviewCounts{}, err
	}
	return ReviewCounts{NeedsCategory: int(n), Duplicates: len(found)}, nil
}

// duplicatePairs returns the current suspected-duplicate pairs (same account +
// amount within the finder window), excluding any the user has dismissed.
func (s *Service) duplicatePairs(ctx context.Context, walletID int64) ([]DuplicatePair, error) {
	found, err := s.duplicateIDs(ctx, walletID)
	if err != nil {
		return nil, err
	}
	pairs := []DuplicatePair{}
	if len(found) == 0 {
		return pairs, nil
	}

	// Only the paired rows are read in full (#541): a large wallet shares an
	// account and amount on half its rows, and nearly none of them pair.
	ids := []int64{}
	wanted := map[int64]bool{}
	for _, p := range found {
		for _, id := range p {
			if !wanted[id] {
				wanted[id] = true
				ids = append(ids, id)
			}
		}
	}
	full := make(map[int64]db.Transaction, len(ids))
	for start := 0; start < len(ids); start += duplicateIDChunk {
		got, err := s.rq.ListTransactionsByIDs(ctx, db.ListTransactionsByIDsParams{
			WalletID: walletID, Ids: ids[start:min(start+duplicateIDChunk, len(ids))],
		})
		if err != nil {
			return nil, err
		}
		for _, r := range got {
			full[r.ID] = r
		}
	}

	seen := map[int64]ReviewTxn{}
	for _, p := range found {
		ta, err := s.pairTxn(ctx, full[p[0]], seen)
		if err != nil {
			return nil, err
		}
		tb, err := s.pairTxn(ctx, full[p[1]], seen)
		if err != nil {
			return nil, err
		}
		pairs = append(pairs, DuplicatePair{A: ta, B: tb})
	}
	return pairs, nil
}

// recurring tells a repeated entry from one entered twice (#995).
type recurring struct {
	// template is the template a schedule posted the transaction from.
	template map[int64]int64
	// matched holds both sides of every transfer whose sides have one date.
	matched map[int64]bool
}

// recurring reads what the wallet's schedules posted and its transfers, whose
// dates are taken from rows: every transaction of the wallet.
func (s *Service) recurring(ctx context.Context, walletID int64, rows []db.ListDuplicateCandidatesRow) (recurring, error) {
	scheduled, err := s.rq.ListScheduledTransactions(ctx, walletID)
	if err != nil {
		return recurring{}, err
	}
	transfers, err := s.rq.ListTransfersForWallet(ctx, walletID)
	if err != nil {
		return recurring{}, err
	}
	r := recurring{
		template: make(map[int64]int64, len(scheduled)),
		matched:  make(map[int64]bool, 2*len(transfers)),
	}
	for _, t := range scheduled {
		r.template[t.ID] = t.TemplateID.Int64
	}
	dates := make(map[int64]string, len(rows))
	for _, t := range rows {
		dates[t.ID] = t.Date
	}
	for _, tr := range transfers {
		if from, ok := dates[tr.TxnFromID]; ok && from == dates[tr.TxnToID] {
			r.matched[tr.TxnFromID], r.matched[tr.TxnToID] = true, true
		}
	}
	return r, nil
}

// repeats says that a and b are two occurrences of something that recurs: on
// different days, both posted by a schedule from one template, or both sides
// of transfers that match in their two accounts. On one day they may well be
// the same movement twice.
func (r recurring) repeats(a, b db.ListDuplicateCandidatesRow) bool {
	if a.Date == b.Date {
		return false
	}
	ta, oka := r.template[a.ID]
	tb, okb := r.template[b.ID]
	return (oka && okb && ta == tb) || (r.matched[a.ID] && r.matched[b.ID])
}

// duplicateIDs returns the ids of the current suspected-duplicate pairs, the
// dismissed ones and what recurs left out.
func (s *Service) duplicateIDs(ctx context.Context, walletID int64) ([][2]int64, error) {
	rows, err := s.rq.ListDuplicateCandidates(ctx, walletID)
	if err != nil {
		return nil, err
	}
	dismissed, err := s.rq.ListDuplicateDismissals(ctx, walletID)
	if err != nil {
		return nil, err
	}
	rec, err := s.recurring(ctx, walletID, rows)
	if err != nil {
		return nil, err
	}
	skip := make(map[[2]int64]bool, len(dismissed))
	for _, d := range dismissed {
		a, b := pairKey(d.TxnAID, d.TxnBID)
		skip[[2]int64{a, b}] = true
	}

	// rows are ordered by (account, amount, date). Each row pairs with the rows
	// after it in its account+amount group that fall inside the date window,
	// unless the pair was dismissed or recurs. Dates only grow along a group, so
	// the first row past the window ends the search.
	var found [][2]int64
	for i := 0; i < len(rows); i++ {
		for j := i + 1; j < len(rows); j++ {
			a, b := rows[i], rows[j]
			if a.AccountID != b.AccountID || a.Amount != b.Amount {
				break // ordered: the group for row i has ended
			}
			if daysApart(a.Date, b.Date) > duplicateFinderWindowDays {
				break
			}
			ka, kb := pairKey(a.ID, b.ID)
			if skip[[2]int64{ka, kb}] || rec.repeats(a, b) {
				continue
			}
			found = append(found, [2]int64{a.ID, b.ID})
		}
	}
	return found, nil
}

// DismissAllDuplicates marks every currently-surfaced duplicate pair as "not a
// duplicate" in one shot — for when the finder is dominated by legitimate
// look-alikes (e.g. many hand-entered expenses of the same amount). Returns the
// number of pairs dismissed.
func (s *Service) DismissAllDuplicates(ctx context.Context, walletID int64) (int, error) {
	pairs, err := s.duplicatePairs(ctx, walletID)
	if err != nil {
		return 0, err
	}
	if len(pairs) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	for _, p := range pairs {
		a, b := pairKey(p.A.ID, p.B.ID)
		if err := qtx.InsertDuplicateDismissal(ctx, db.InsertDuplicateDismissalParams{
			WalletID: walletID, TxnAID: a, TxnBID: b,
		}); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(pairs), nil
}

// DismissDuplicate records that two transactions are not duplicates, so the review
// stops surfacing the pair. Both must belong to the wallet.
func (s *Service) DismissDuplicate(ctx context.Context, walletID, aID, bID int64) error {
	for _, id := range []int64{aID, bID} {
		row, err := s.rq.GetTransaction(ctx, id)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && row.WalletID != walletID) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
	}
	a, b := pairKey(aID, bID)
	return s.q.InsertDuplicateDismissal(ctx, db.InsertDuplicateDismissalParams{
		WalletID: walletID, TxnAID: a, TxnBID: b,
	})
}

// Merge folds one transaction of a duplicate pair into the other: the kept row
// inherits the dropped row's import ref when it has none (so a future sync
// recognises it and does not re-create the duplicate), then the dropped row is
// deleted. Both must belong to the wallet.
func (s *Service) Merge(ctx context.Context, walletID, keepID, dropID int64) error {
	if keepID == dropID {
		return ErrNotFound
	}
	keep, err := s.rq.GetTransaction(ctx, keepID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && keep.WalletID != walletID) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	drop, err := s.rq.GetTransaction(ctx, dropID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && drop.WalletID != walletID) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	if keep.ImportRef == "" && drop.ImportRef != "" {
		if err := qtx.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{
			ImportRef: drop.ImportRef, ID: keepID, WalletID: walletID,
		}); err != nil {
			return err
		}
	} else if drop.ImportRef != "" && drop.ImportRef != keep.ImportRef {
		// Both came from the bank: the dropped ref still counts as imported.
		if _, err := qtx.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
			AccountID: drop.AccountID, ImportRef: drop.ImportRef, TransactionID: sql.NullInt64{Int64: keepID, Valid: true},
		}); err != nil {
			return err
		}
	}
	// The dropped row's attachments and mails go to the kept row, so the
	// delete below does not remove their files.
	if _, _, err := moveLinks(ctx, qtx, keepID, dropID); err != nil {
		return err
	}
	// The register's last merge can no longer be undone: it would put back
	// rows as they were before this one.
	if err := qtx.DeleteTransactionMerge(ctx, walletID); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return s.Delete(ctx, dropID)
}
