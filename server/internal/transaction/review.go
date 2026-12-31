package transaction

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/recurrence"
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
// and the transfer with its other account, so the two can be compared field by
// field (#484), and that other leg's id when it is reconciled, as deleting one leg
// deletes both (#999); the uncategorised list, which can be long, does without.
type ReviewTxn struct {
	ID                   int64    `json:"id"`
	AccountID            int64    `json:"accountId"`
	Date                 string   `json:"date"`
	Amount               int64    `json:"amount"`
	Memo                 string   `json:"memo"`
	Info                 string   `json:"info"`
	PaymentMode          int      `json:"paymentMode"`
	PayeeID              *int64   `json:"payeeId,omitempty"`
	CategoryID           *int64   `json:"categoryId,omitempty"`
	IsSplit              bool     `json:"isSplit"`
	Status               int      `json:"status"`
	ImportRef            string   `json:"importRef,omitempty"`
	Tags                 []string `json:"tags,omitempty"`
	TransferID           *int64   `json:"transferId,omitempty"`
	TransferAccountID    *int64   `json:"transferAccountId,omitempty"`
	TransferReconciledID *int64   `json:"transferReconciledId,omitempty"`
}

// DuplicatePair is two transactions that look like the same movement.
type DuplicatePair struct {
	A ReviewTxn `json:"a"`
	B ReviewTxn `json:"b"`
}

// Why a pair is probably fine.
const (
	// FineReconciled: both were checked against a statement, and neither came
	// from the bank sync, which books rows reconciled by itself.
	FineReconciled = "reconciled"
	// FineSchedule: one schedule posted both, about an interval or more apart.
	FineSchedule = "schedule"
)

// FinePair is two transactions that look alike for a known reason.
type FinePair struct {
	DuplicatePair
	Reason string `json:"reason"`
}

// ReviewResult is the bank-sync review payload: imported rows still missing a
// category, pairs of suspected duplicates (dismissed pairs excluded), the ones
// that are probably fine apart from the others, and the rows read from bank mails that the bank has not booked (#660), less the ones
// snoozed for now (#775), which are listed apart.
type ReviewResult struct {
	NeedsCategory []ReviewTxn      `json:"needsCategory"`
	Duplicates    []DuplicatePair  `json:"duplicates"`
	ProbablyFine  []FinePair       `json:"probablyFine"`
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
// for a transfer leg, what the other leg is. seen caches rows that appear in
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
	id, leg, err := s.otherLeg(ctx, r.ID)
	if err != nil {
		return ReviewTxn{}, err
	}
	if id != nil {
		t.TransferID, t.TransferAccountID = id, &leg.AccountID
		if leg.Status == StatusReconciled {
			t.TransferReconciledID = &leg.ID
		}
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
// any pair the user has marked "not a duplicate"), the probably fine ones apart.
func (s *Service) Review(ctx context.Context, walletID int64) (ReviewResult, error) {
	out := ReviewResult{NeedsCategory: []ReviewTxn{}, Duplicates: []DuplicatePair{}, ProbablyFine: []FinePair{}}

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
	for _, p := range pairs {
		if p.Reason == "" {
			out.Duplicates = append(out.Duplicates, p.DuplicatePair)
		} else {
			out.ProbablyFine = append(out.ProbablyFine, p)
		}
	}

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
// without reading the rows themselves. The probably fine pairs are not counted:
// nobody has to look at them.
func (s *Service) ReviewCounts(ctx context.Context, walletID int64) (ReviewCounts, error) {
	n, err := s.rq.CountImportedUncategorized(ctx, walletID)
	if err != nil {
		return ReviewCounts{}, err
	}
	found, err := s.duplicateIDs(ctx, walletID)
	if err != nil {
		return ReviewCounts{}, err
	}
	out := ReviewCounts{NeedsCategory: int(n)}
	for _, p := range found {
		if p.reason == "" {
			out.Duplicates++
		}
	}
	return out, nil
}

// duplicatePairs returns the current suspected-duplicate pairs (same account +
// amount within the finder window), excluding any the user has dismissed. The
// ones that are probably fine say why; the others have no reason.
func (s *Service) duplicatePairs(ctx context.Context, walletID int64) ([]FinePair, error) {
	found, err := s.duplicateIDs(ctx, walletID)
	if err != nil {
		return nil, err
	}
	pairs := []FinePair{}
	if len(found) == 0 {
		return pairs, nil
	}

	// Only the paired rows are read in full (#541): a large wallet shares an
	// account and amount on half its rows, and nearly none of them pair.
	ids := []int64{}
	wanted := map[int64]bool{}
	for _, p := range found {
		for _, id := range p.ids {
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
		ta, err := s.pairTxn(ctx, full[p.ids[0]], seen)
		if err != nil {
			return nil, err
		}
		tb, err := s.pairTxn(ctx, full[p.ids[1]], seen)
		if err != nil {
			return nil, err
		}
		pairs = append(pairs, FinePair{DuplicatePair: DuplicatePair{A: ta, B: tb}, Reason: p.reason})
	}
	return pairs, nil
}

// knownReasons tells the pairs that are probably fine from the suspect ones.
type knownReasons struct {
	// posted is the template a schedule posted the transaction from.
	posted map[int64]int64
	// every holds the intervals of a template's schedules; none when the
	// schedule is gone.
	every map[int64][]period
	// synced holds the reconciled rows of the bank sync.
	synced map[int64]bool
	// flagged holds the pairs the AI takes for a double charge.
	flagged map[[2]int64]bool
}

func (s *Service) knownReasons(ctx context.Context, walletID int64) (knownReasons, error) {
	scheduled, err := s.rq.ListScheduledTransactions(ctx, walletID)
	if err != nil {
		return knownReasons{}, err
	}
	intervals, err := s.rq.ListScheduleIntervals(ctx, walletID)
	if err != nil {
		return knownReasons{}, err
	}
	synced, err := s.rq.ListReconciledBankSyncIDs(ctx, walletID)
	if err != nil {
		return knownReasons{}, err
	}
	doubles, err := s.rq.ListOpenAIDoubles(ctx, walletID)
	if err != nil {
		return knownReasons{}, err
	}
	k := knownReasons{
		posted:  make(map[int64]int64, len(scheduled)),
		every:   make(map[int64][]period, len(intervals)),
		synced:  make(map[int64]bool, len(synced)),
		flagged: make(map[[2]int64]bool, len(doubles)),
	}
	for _, t := range scheduled {
		k.posted[t.ID] = t.TemplateID.Int64
	}
	for _, s := range intervals {
		k.every[s.TemplateID] = append(k.every[s.TemplateID], period{s.Unit, int(s.EveryN)})
	}
	for _, id := range synced {
		k.synced[id] = true
	}
	for _, d := range doubles {
		a, b := pairKey(d.TransactionID, d.OtherID)
		k.flagged[[2]int64{a, b}] = true
	}
	return k, nil
}

type period struct {
	unit string
	n    int
}

// weekendSlackDays is how much closer than an interval the weekend rule can
// bring two occurrences.
const weekendSlackDays = 2

// orphanDaysApart is how far apart two entries of a deleted schedule are to be
// two occurrences.
const orphanDaysApart = 5

// occurrencesApart reports whether two civil dates are far enough apart to be
// two occurrences, not one posted twice. With several schedules, which one
// posted them is not recorded, so every interval has to fit. One day is never
// two: a daily schedule less the slack would allow it.
func occurrencesApart(earlier, later string, every []period) bool {
	from, err1 := time.Parse("2006-01-02", earlier)
	to, err2 := time.Parse("2006-01-02", later)
	if err1 != nil || err2 != nil || !to.After(from) {
		return false
	}
	if len(every) == 0 {
		return !to.Before(from.AddDate(0, 0, orphanDaysApart))
	}
	for _, p := range every {
		if to.Before(recurrence.AddInterval(from, p.unit, p.n).AddDate(0, 0, -weekendSlackDays)) {
			return false
		}
	}
	return true
}

// of returns why a, dated no later than b, and b are probably fine, or "" when
// they are suspect.
func (k knownReasons) of(a, b db.ListDuplicateCandidatesRow) string {
	ka, kb := pairKey(a.ID, b.ID)
	if k.flagged[[2]int64{ka, kb}] {
		return ""
	}
	ta, oka := k.posted[a.ID]
	tb, okb := k.posted[b.ID]
	if oka && okb && ta == tb {
		if occurrencesApart(a.Date, b.Date, k.every[ta]) {
			return FineSchedule
		}
		// Posted twice. Not FineReconciled either: a schedule can post rows
		// reconciled, which nobody has checked.
		return ""
	}
	if a.Status == StatusReconciled && b.Status == StatusReconciled && !k.synced[a.ID] && !k.synced[b.ID] {
		return FineReconciled
	}
	return ""
}

// foundPair is a pair's ids, and why it is probably fine when it is.
type foundPair struct {
	ids    [2]int64
	reason string
}

// duplicateIDs returns the ids of the current suspected-duplicate pairs, the
// dismissed ones left out.
func (s *Service) duplicateIDs(ctx context.Context, walletID int64) ([]foundPair, error) {
	rows, err := s.rq.ListDuplicateCandidates(ctx, walletID)
	if err != nil {
		return nil, err
	}
	dismissed, err := s.rq.ListDuplicateDismissals(ctx, walletID)
	if err != nil {
		return nil, err
	}
	known, err := s.knownReasons(ctx, walletID)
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
	// unless the pair was dismissed. Dates only grow along a group, so the first
	// row past the window ends the search.
	var found []foundPair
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
			if skip[[2]int64{ka, kb}] {
				continue
			}
			found = append(found, foundPair{ids: [2]int64{a.ID, b.ID}, reason: known.of(a, b)})
		}
	}
	return found, nil
}

// DismissAllDuplicates marks every pair of the main list, or with fine every
// probably fine one, as "not a duplicate" in one shot — for when the finder is dominated by legitimate
// look-alikes (e.g. many hand-entered expenses of the same amount). Returns the
// number of pairs dismissed.
func (s *Service) DismissAllDuplicates(ctx context.Context, walletID int64, fine bool) (int, error) {
	found, err := s.duplicateIDs(ctx, walletID)
	if err != nil {
		return 0, err
	}
	pairs := slices.DeleteFunc(found, func(p foundPair) bool { return (p.reason != "") != fine })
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
		a, b := pairKey(p.ids[0], p.ids[1])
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
// deleted, with its other leg when it is a transfer: ErrMergeReconciled when
// either is reconciled (#999). Both must belong to the wallet. Review uses it for
// transfers and splits, which MergeRows does not take.
func (s *Service) Merge(ctx context.Context, walletID, keepID, dropID int64) error {
	if keepID == dropID {
		return ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	qtx := s.q.WithTx(tx)
	if err := inWallet(ctx, qtx, walletID, []int64{keepID, dropID}); err != nil {
		return err
	}
	keep, err := qtx.GetTransaction(ctx, keepID)
	if err != nil {
		return err
	}
	drop, err := qtx.GetTransaction(ctx, dropID)
	if err != nil {
		return err
	}
	found, err := reconciled.Count(ctx, tx, walletID, []int64{dropID}, true)
	if err != nil {
		return err
	}
	if found.Count > 0 {
		return ErrMergeReconciled
	}
	// The kept row is as cleared as the two were: a pending one that takes in its
	// booked form is no longer settled by a sync. Not with another amount, which
	// the bank did not book.
	if keep.Status == 0 && drop.Status == StatusCleared && keep.Amount == drop.Amount {
		if err := qtx.UpdateTransactionStatus(ctx, db.UpdateTransactionStatusParams{Status: drop.Status, ID: keepID}); err != nil {
			return err
		}
	}
	if keep.ImportRef == "" && drop.ImportRef != "" {
		if err := qtx.KeepImportRefDay(ctx, db.KeepImportRefDayParams{ID: dropID, Date: keep.Date}); err != nil {
			return err
		}
		if err := qtx.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{
			ImportRef: drop.ImportRef, ID: keepID, WalletID: walletID,
		}); err != nil {
			return err
		}
	} else if drop.ImportRef != "" && drop.ImportRef != keep.ImportRef {
		// Both came from the bank: the dropped ref still counts as imported, for the
		// account it belongs to. A moved row's is recorded there already.
		refAccount, err := qtx.GetImportRefAccount(ctx, dropID)
		if err != nil {
			return err
		}
		if _, err := qtx.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{
			AccountID: refAccount, ImportRef: drop.ImportRef, TransactionID: sql.NullInt64{Int64: keepID, Valid: true},
		}); err != nil {
			return err
		}
		if _, _, err := takeBankDay(ctx, qtx, keep, drop, false); err != nil {
			return err
		}
	}
	// The dropped row's attachments and mails go to the kept row, so the
	// delete below does not remove their files.
	if _, _, _, err := moveLinks(ctx, qtx, keepID, dropID); err != nil {
		return err
	}
	// The register's last merge can no longer be undone: it would put back
	// rows as they were before this one.
	if err := qtx.DeleteTransactionMerge(ctx, walletID); err != nil {
		return err
	}
	files, err := deleteRows(ctx, qtx, []int64{dropID})
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.purge(files)
	return nil
}
