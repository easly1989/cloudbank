package transaction

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// RegisterQuery asks for one window of an account's register, with the
// register's filters and sort applied in SQL (#844). The browser used to fetch
// the whole account and do this itself; on a 57k-row account that was 19 MB.
//
// Every filter means what it meant in the browser (registerFilterModel.ts):
// they combine with AND, the date bounds are inclusive and come resolved from
// the client, a category takes its direct children with it, tags match any of
// those given, and the text is a case-blind substring of the note, the info,
// the payee or the category. Case folding is Go's, which differs from the
// browser's only for a Greek final sigma.
type RegisterQuery struct {
	Offset int
	Limit  int
	// Sort is a column id (see RegisterSorts); empty is the register's own
	// order, newest first. Rows that tie keep newest first, and an empty name
	// sorts last whichever way the column points, as in the browser.
	Sort string
	Desc bool
	// Today is the reader's civil date, for "hide future" and the headline
	// balances; empty means today in UTC.
	Today         string
	From          string
	To            string
	Status        *int
	PayeeID       *int64
	CategoryID    *int64
	Tags          []string
	AmountMin     *int64
	AmountMax     *int64
	Text          string
	HideFuture    bool
	Transfers     string // "", TransfersOnly or TransfersNone
	NoFlags       bool
	Uncategorised bool
}

// Values of RegisterQuery.Transfers.
const (
	TransfersOnly = "only"
	TransfersNone = "none"
)

// MaxRegisterLimit caps one window.
const MaxRegisterLimit = 500

// RegisterPage is one window of the register.
type RegisterPage struct {
	Rows    []RegisterRow   `json:"rows"`
	Summary RegisterSummary `json:"summary"`
	// Total is how many rows the filters keep.
	Total  int64 `json:"total"`
	Offset int   `json:"offset"`
	// HiddenNewer is how many rows newer than the newest one kept the filters
	// hide (the register's notice); zero when none are kept.
	HiddenNewer int64 `json:"hiddenNewer"`
	// ReconciledMarks are the lines standing for runs of hidden reconciled
	// rows (#480, #848) that belong to this window: the one above each of its
	// rows, and, on the window holding the last row, the one after it.
	ReconciledMarks []ReconciledMark `json:"reconciledMarks"`
}

// ReconciledMark is a line standing for a run of reconciled rows the status
// filter hides, between two rows the filters keep (registerFilterModel.ts
// reconciledMarks).
type ReconciledMark struct {
	// Before is the index of the kept row the line sits above, or Total for a
	// line after the last one.
	Before int64 `json:"before"`
	Count  int64 `json:"count"`
	// From and To are the run's oldest and newest dates.
	From string `json:"from"`
	To   string `json:"to"`
	// ClosesLedger: every older row of the account is reconciled; only ever
	// on the line after the last row.
	ClosesLedger bool `json:"closesLedger"`
}

// registerSort is what a sortable column compares.
type registerSort struct {
	expr string
	// name: a payee or category name, sorted by groups (namedWindow).
	name string
	// text: a note, empties last, compared in Unicode order by SQLite.
	text bool
}

// RegisterSorts are the columns the register sorts by; tx is the alias for
// the transaction's own columns (registerFilter).
var RegisterSorts = map[string]registerSort{
	"date":           {expr: "b.date"},
	"payee":          {expr: "b.payee_id", name: "payee"},
	"category":       {expr: "b.category_id", name: "category"},
	"note":           {expr: "tx.memo", text: true},
	"status":         {expr: "b.status"},
	"amount":         {expr: "b.amount"},
	"runningBalance": {expr: "b.running_delta"},
}

// registerBalances is every row of the account with its running balance, in
// the account's own order: the balance belongs to the whole ledger, so it is
// worked out before any filter (the index on account, date, id covers it).
// Only a sort by the balance needs it for every row; any other window works
// out the balance of its own rows (runningDeltas).
const registerBalances = `WITH b AS (
  SELECT t.id, t.date, t.amount, t.status, t.payee_id, t.category_id,
         SUM(t.amount) OVER (ORDER BY t.date, t.id ROWS UNBOUNDED PRECEDING) AS running_delta
  FROM transactions t
  WHERE t.account_id = ?
)
`

// reader runs the register's reads, all in one transaction (see RegisterPage).
type reader interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// RegisterPage returns one window of the account's register: the rows the
// filters keep, sorted, from Offset, at most Limit of them. Its reads share one
// transaction, so the total, the rows and their balances are of one moment.
func (s *Service) RegisterPage(ctx context.Context, accountID int64, q RegisterQuery) (RegisterPage, error) {
	tx, err := s.read.BeginTx(ctx, nil)
	if err != nil {
		return RegisterPage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	acc, err := db.New(tx).GetAccount(ctx, accountID)
	if err != nil {
		return RegisterPage{}, err
	}
	today := q.Today
	if today == "" {
		today = time.Now().UTC().Format(dateLayout)
	}
	out := RegisterPage{Rows: []RegisterRow{}, Offset: q.Offset, ReconciledMarks: []ReconciledMark{}}
	if out.Summary, err = registerSummary(ctx, tx, accountID, acc.InitialBalance, today); err != nil {
		return RegisterPage{}, err
	}

	src, args := registerSource(accountID, q, today)
	var newest string
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*), COALESCE(MAX(b.date), '') "+src, args...,
	).Scan(&out.Total, &newest); err != nil {
		return RegisterPage{}, err
	}
	if out.Total > 0 {
		// Every row after the newest kept one is one the filters hide.
		if err := tx.QueryRowContext(ctx,
			"SELECT COUNT(*) FROM transactions WHERE account_id = ? AND date > ?", accountID, newest,
		).Scan(&out.HiddenNewer); err != nil {
			return RegisterPage{}, err
		}
	}
	if out.Total == 0 || int64(q.Offset) >= out.Total {
		return out, nil
	}

	ids, delta, err := registerWindow(ctx, tx, acc.WalletID, accountID, q, today, src, args)
	if err != nil {
		return RegisterPage{}, err
	}

	byID, err := registerRows(ctx, tx, ids)
	if err != nil {
		return RegisterPage{}, err
	}
	if q.Sort != "runningBalance" {
		if delta, err = runningDeltas(ctx, tx, accountID, byID); err != nil {
			return RegisterPage{}, err
		}
	}
	for _, id := range ids {
		r := byID[id]
		r.RunningBalance = acc.InitialBalance + delta[id]
		out.Rows = append(out.Rows, r)
	}
	if out.ReconciledMarks, err = reconciledMarks(ctx, tx, accountID, q, today, src, args, out.Rows, out.Total); err != nil {
		return RegisterPage{}, err
	}
	return out, nil
}

// reconciledMarks is the lines of a window (rows, at q.Offset of total kept
// rows) standing for the reconciled rows the status filter hides (#480), as
// the browser draws them: only when the status filter hides reconciled rows
// ("not reconciled", "cleared", "no status") and the register runs newest
// first. Hidden reconciled rows that pass every other filter and sit between
// the same two kept rows make one line, above the older of the two; those
// older than the last kept row make one line after it, which closes the
// ledger when every older row of the account is reconciled.
//
// The window owns the line above each of its rows and, when it holds the last
// row, the line after it, so a run across a page edge is counted whole: the
// rows read are those after the kept row before the window (a page's first
// line runs back to it) and down to the window's last row, or to the start
// of the account for the last window.
func reconciledMarks(ctx context.Context, rd reader, accountID int64, q RegisterQuery, today, src string, args []any, rows []RegisterRow, total int64) ([]ReconciledMark, error) {
	out := []ReconciledMark{}
	newestFirst := q.Sort == "" || (q.Sort == "date" && q.Desc)
	hides := (q.Status != nil && *q.Status != StatusReconciled) || q.NoFlags
	if !newestFirst || !hides || len(rows) == 0 {
		return out, nil
	}
	// The kept row before the window: the oldest kept row newer than its first.
	first, last := rows[0], rows[len(rows)-1]
	var bound string
	var bargs []any
	if q.Offset > 0 {
		var date string
		var id int64
		err := rd.QueryRowContext(ctx, "SELECT b.date, b.id "+src+" AND (b.date, b.id) > (?, ?) ORDER BY b.date, b.id LIMIT 1",
			append(slices.Clone(args), first.Date, first.ID)...).Scan(&date, &id)
		if err != nil {
			return nil, err
		}
		bound += " AND (b.date, b.id) < (?, ?)"
		bargs = append(bargs, date, id)
	}
	end := int64(q.Offset+len(rows)) >= total
	if !end {
		bound += " AND (b.date, b.id) >= (?, ?)"
		bargs = append(bargs, last.Date, last.ID)
	}
	// The hidden reconciled rows: every filter but the status ones, reconciled.
	hq := q
	hq.Status, hq.NoFlags = nil, false
	hsrc, hargs := registerSource(accountID, hq, today)
	// Kept and hidden rows together, newest first; each hidden row's gap is
	// how many kept rows of the window are newer, so its line sits above the
	// kept row at Offset + gap.
	query := `SELECT gap, COUNT(*), MIN(date), MAX(date) FROM (
  SELECT date, hid, SUM(1 - hid) OVER (ORDER BY date DESC, id DESC ROWS UNBOUNDED PRECEDING) AS gap FROM (
    SELECT b.date, b.id, 0 AS hid ` + src + bound + `
    UNION ALL
    SELECT b.date, b.id, 1 ` + hsrc + ` AND b.status = ?` + bound + `
  )
) WHERE hid = 1 GROUP BY gap ORDER BY gap`
	qargs := slices.Concat(args, bargs, hargs, []any{StatusReconciled}, bargs)
	r, err := rd.QueryContext(ctx, query, qargs...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	for r.Next() {
		var m ReconciledMark
		var gap int64
		if err := r.Scan(&gap, &m.Count, &m.From, &m.To); err != nil {
			return nil, err
		}
		m.Before = int64(q.Offset) + gap
		out = append(out, m)
	}
	if err := r.Err(); err != nil {
		return nil, err
	}
	if n := len(out); n > 0 && out[n-1].Before == total {
		var open int
		if err := rd.QueryRowContext(ctx,
			"SELECT EXISTS (SELECT 1 FROM transactions WHERE account_id = ? AND status <> ? AND (date, id) < (?, ?))",
			accountID, StatusReconciled, last.Date, last.ID,
		).Scan(&open); err != nil {
			return nil, err
		}
		out[n-1].ClosesLedger = open == 0
	}
	return out, nil
}

// registerWindow is the ids of q's window in the register's order, src and
// args being registerSource's, and, sorted by the balance, each one's running
// sum (only that sort works it out for every row).
func registerWindow(ctx context.Context, tx *sql.Tx, walletID, accountID int64, q RegisterQuery, today, src string, args []any) ([]int64, map[int64]int64, error) {
	var ids []int64
	delta := map[int64]int64{}
	var err error
	switch {
	case q.Sort == "runningBalance":
		src, args := registerSourceWindowed(accountID, q, today)
		err = eachRow(ctx, tx, registerBalances+"SELECT b.id, b.running_delta "+src+" ORDER BY "+registerOrder(q)+" LIMIT ? OFFSET ?",
			append(args, q.Limit, q.Offset), func(id, d int64) { ids = append(ids, id); delta[id] = d })
	case RegisterSorts[q.Sort].name != "":
		ids, err = namedWindow(ctx, tx, walletID, src, args, q)
	default:
		err = eachRow(ctx, tx, "SELECT b.id, 0 "+src+" ORDER BY "+registerOrder(q)+" LIMIT ? OFFSET ?",
			append(args, q.Limit, q.Offset), func(id, _ int64) { ids = append(ids, id) })
	}
	return ids, delta, err
}

// RegisterSelection is every row the register's filters keep, in the
// register's order, with what a selection of them needs (#846): its sum, the
// reconcile and the merge check. Select-all and a Shift range past the loaded
// pages ask for it, so a selection holds rows that were never loaded. Columns,
// not one object per row: about 1.5 MB at 100k rows.
type RegisterSelection struct {
	IDs      []int64 `json:"ids"`
	Amounts  []int64 `json:"amounts"`
	Statuses []int   `json:"statuses"`
	// Transfers is the transfer of each row that is a leg of one, by row id.
	Transfers map[int64]int64 `json:"transfers"`
	// Splits is the rows that are split.
	Splits []int64 `json:"splits"`
}

// RegisterSelection returns every row q keeps (its Offset and Limit aside),
// in the order RegisterPage pages them, read in one transaction.
func (s *Service) RegisterSelection(ctx context.Context, accountID int64, q RegisterQuery) (RegisterSelection, error) {
	out := RegisterSelection{IDs: []int64{}, Amounts: []int64{}, Statuses: []int{}, Transfers: map[int64]int64{}, Splits: []int64{}}
	tx, err := s.read.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer func() { _ = tx.Rollback() }()
	acc, err := db.New(tx).GetAccount(ctx, accountID)
	if err != nil {
		return out, err
	}
	today := q.Today
	if today == "" {
		today = time.Now().UTC().Format(dateLayout)
	}
	src, args := registerSource(accountID, q, today)

	// What each row needs, read over the same rows: a list of 100k ids would
	// not fit in one query's parameters.
	type facts struct {
		amount   int64
		status   int
		split    bool
		transfer sql.NullInt64
	}
	byID := map[int64]facts{}
	rows, err := tx.QueryContext(ctx, "SELECT b.id, b.amount, b.status, b.is_split, "+
		"COALESCE((SELECT id FROM transfers WHERE txn_from_id = b.id), (SELECT id FROM transfers WHERE txn_to_id = b.id)) "+src, args...)
	if err != nil {
		return out, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var (
			id    int64
			f     facts
			split int64
		)
		if err := rows.Scan(&id, &f.amount, &f.status, &split, &f.transfer); err != nil {
			return out, err
		}
		f.split = split != 0
		byID[id] = f
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	if len(byID) == 0 {
		return out, nil
	}

	q.Offset, q.Limit = 0, len(byID)
	ids, _, err := registerWindow(ctx, tx, acc.WalletID, accountID, q, today, src, args)
	if err != nil {
		return out, err
	}
	for _, id := range ids {
		f := byID[id]
		out.IDs = append(out.IDs, id)
		out.Amounts = append(out.Amounts, f.amount)
		out.Statuses = append(out.Statuses, f.status)
		if f.transfer.Valid {
			out.Transfers[id] = f.transfer.Int64
		}
		if f.split {
			out.Splits = append(out.Splits, id)
		}
	}
	return out, nil
}

// RegisterPosition is where the row id sits in the register q asks for (#847):
// its 0-based index among the rows the filters keep, in the order RegisterPage
// pages them, and false when the filters hide it. A row that is not the
// account's is ErrNotFound. The order is registerWindow's own, read whole as
// RegisterSelection reads it, so the two cannot disagree for any sort.
func (s *Service) RegisterPosition(ctx context.Context, accountID, id int64, q RegisterQuery) (int, bool, error) {
	tx, err := s.read.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer func() { _ = tx.Rollback() }()
	var mine int
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM transactions WHERE id = ? AND account_id = ?", id, accountID,
	).Scan(&mine); err != nil {
		return 0, false, err
	}
	if mine == 0 {
		return 0, false, ErrNotFound
	}
	acc, err := db.New(tx).GetAccount(ctx, accountID)
	if err != nil {
		return 0, false, err
	}
	today := q.Today
	if today == "" {
		today = time.Now().UTC().Format(dateLayout)
	}
	src, args := registerSource(accountID, q, today)
	var kept, total int
	if err := tx.QueryRowContext(ctx,
		"SELECT COUNT(*), COALESCE(SUM(b.id = ?), 0) "+src, append([]any{id}, args...)...,
	).Scan(&total, &kept); err != nil {
		return 0, false, err
	}
	if kept == 0 {
		return 0, false, nil
	}
	q.Offset, q.Limit = 0, total
	ids, _, err := registerWindow(ctx, tx, acc.WalletID, accountID, q, today, src, args)
	if err != nil {
		return 0, false, err
	}
	at := slices.Index(ids, id)
	return at, at >= 0, nil
}

// eachRow runs a query of (id, number) rows and hands each to fn.
func eachRow(ctx context.Context, rd reader, query string, args []any, fn func(id, n int64)) error {
	rows, err := rd.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, n int64
		if err := rows.Scan(&id, &n); err != nil {
			return err
		}
		fn(id, n)
	}
	return rows.Err()
}

// namedWindow is the window of a sort by payee or by category. Sorting the
// rows in SQLite would compare names in Go about a million times on a large
// account, so the names are put in order here instead, once each: the rows
// are counted per name, the names walked in order up to the window, and only
// the names the window falls on are read, newest first within each. Names
// that compare equal are one group, and rows with no name come last, as in
// the browser.
func namedWindow(ctx context.Context, rd *sql.Tx, walletID int64, src string, args []any, q RegisterQuery) ([]int64, error) {
	col := RegisterSorts[q.Sort].expr
	counts := map[int64]int64{} // id 0: no name
	err := eachRow(ctx, rd, "SELECT COALESCE("+col+", 0), COUNT(*) "+src+" GROUP BY "+col, args,
		func(id, n int64) { counts[id] += n })
	if err != nil {
		return nil, err
	}
	groups, err := nameGroups(ctx, db.New(rd), walletID, q.Sort)
	if err != nil {
		return nil, err
	}
	if q.Desc {
		slices.Reverse(groups)
	}
	// Rows whose name is empty, or unknown, sort last both ways.
	named := map[int64]bool{}
	for _, g := range groups {
		for _, id := range g {
			named[id] = true
		}
	}
	var unnamed []int64
	for id := range counts {
		if !named[id] {
			unnamed = append(unnamed, id)
		}
	}
	groups = append(groups, unnamed)

	var ids []int64
	skip, want := int64(q.Offset), int64(q.Limit)
	for _, g := range groups {
		var n int64
		for _, id := range g {
			n += counts[id]
		}
		if n == 0 {
			continue
		}
		if skip >= n {
			skip -= n
			continue
		}
		in := marks(len(g))
		cond := col + " IN (" + in + ")"
		if slices.Contains(g, 0) {
			cond = "(" + cond + " OR " + col + " IS NULL)"
		}
		gargs := append([]any{}, args...)
		for _, id := range g {
			gargs = append(gargs, id)
		}
		gargs = append(gargs, want, skip)
		err := eachRow(ctx, rd, "SELECT b.id, 0 "+src+" AND "+cond+" ORDER BY b.date DESC, b.id DESC LIMIT ? OFFSET ?",
			gargs, func(id, _ int64) { ids = append(ids, id) })
		if err != nil {
			return nil, err
		}
		want -= min(want, n-skip)
		skip = 0
		if want == 0 {
			break
		}
	}
	return ids, nil
}

// nameGroups is the wallet's payees or categories in name order, Unicode
// order as the browser's localeCompare, as groups of ids whose names compare
// equal. Empty names are left out.
func nameGroups(ctx context.Context, rq *db.Queries, walletID int64, kind string) ([][]int64, error) {
	type named struct {
		id   int64
		name string
	}
	var names []named
	if kind == "payee" {
		ps, err := rq.ListPayeesForWallet(ctx, walletID)
		if err != nil {
			return nil, err
		}
		for _, p := range ps {
			names = append(names, named{p.ID, p.Name})
		}
	} else {
		cs, err := rq.ListCategoriesForWallet(ctx, walletID)
		if err != nil {
			return nil, err
		}
		for _, c := range cs {
			names = append(names, named{c.ID, c.Name})
		}
	}
	names = slices.DeleteFunc(names, func(n named) bool { return n.name == "" })
	col := collate.New(language.Und)
	slices.SortStableFunc(names, func(a, b named) int { return col.CompareString(a.name, b.name) })
	var groups [][]int64
	for i, n := range names {
		if i == 0 || col.CompareString(names[i-1].name, n.name) != 0 {
			groups = append(groups, nil)
		}
		groups[len(groups)-1] = append(groups[len(groups)-1], n.id)
	}
	return groups, nil
}

// runningDeltas is the running sum of the account's amounts at each of the
// given rows: the sum before the oldest of them, then the account's rows from
// the oldest to the newest of them in (date, id) order. The sums stay in
// SQLite, and only the window's own rows come back.
func runningDeltas(ctx context.Context, rd reader, accountID int64, rows map[int64]RegisterRow) (map[int64]int64, error) {
	out := make(map[int64]int64, len(rows))
	if len(rows) == 0 {
		return out, nil
	}
	first := true
	var lo, hi RegisterRow
	for _, r := range rows {
		if first || r.Date < lo.Date || (r.Date == lo.Date && r.ID < lo.ID) {
			lo = r
		}
		if first || r.Date > hi.Date || (r.Date == hi.Date && r.ID > hi.ID) {
			hi = r
		}
		first = false
	}
	var before int64
	if err := rd.QueryRowContext(ctx,
		"SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE account_id = ? AND (date, id) < (?, ?)",
		accountID, lo.Date, lo.ID,
	).Scan(&before); err != nil {
		return nil, err
	}
	args := []any{accountID, lo.Date, lo.ID, hi.Date, hi.ID}
	for id := range rows {
		args = append(args, id)
	}
	err := eachRow(ctx, rd, `
SELECT id, s FROM (
  SELECT id, SUM(amount) OVER (ORDER BY date, id ROWS UNBOUNDED PRECEDING) AS s
  FROM transactions
  WHERE account_id = ? AND (date, id) >= (?, ?) AND (date, id) <= (?, ?)
) WHERE id IN (`+marks(len(rows))+`)`, args, func(id, sum int64) { out[id] = before + sum })
	return out, err
}

// registerSource is the FROM and WHERE of the rows q keeps, straight from the
// transactions (alias b), and its arguments. It always has a WHERE, so a
// caller can add an AND.
func registerSource(accountID int64, q RegisterQuery, today string) (string, []any) {
	where, joins, args, _ := registerFilter(q, today, "b")
	where = append([]string{"b.account_id = ?"}, where...)
	return "FROM transactions b" + joins + " WHERE " + strings.Join(where, " AND "), append([]any{accountID}, args...)
}

// registerSourceWindowed is registerSource over registerBalances (alias b,
// with tx for the transaction's own columns), for a sort by the balance. Its
// arguments start with the account id that registerBalances reads.
func registerSourceWindowed(accountID int64, q RegisterQuery, today string) (string, []any) {
	where, joins, args, needsTx := registerFilter(q, today, "tx")
	src := "FROM b"
	if needsTx {
		src += " JOIN transactions tx ON tx.id = b.id"
	}
	src += joins
	if len(where) > 0 {
		src += " WHERE " + strings.Join(where, " AND ")
	}
	return src, append([]any{accountID}, args...)
}

// isTransfer holds for a row that is a leg of a transfer, looking up only that
// row in the transfers' two indexes.
const isTransfer = "EXISTS (SELECT 1 FROM transfers WHERE txn_from_id = b.id) OR EXISTS (SELECT 1 FROM transfers WHERE txn_to_id = b.id)"

// registerFilter is the conditions keeping the rows q asks for, the joins they
// need, and their arguments; tx names the alias holding memo and info, and
// needsTx says whether a condition or the sort reads it.
func registerFilter(q RegisterQuery, today, tx string) (where []string, joins string, args []any, needsTx bool) {
	// One call folds the four texts, kept apart by a character no search holds.
	text := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(q.Text)), "\x1f", "")
	needsTx = text != "" || q.Sort == "note"

	if q.HideFuture {
		where = append(where, "b.date <= ?")
		args = append(args, today)
	}
	switch q.Transfers {
	case TransfersOnly:
		where = append(where, "("+isTransfer+")")
	case TransfersNone:
		where = append(where, "NOT ("+isTransfer+")")
	}
	if q.NoFlags {
		where = append(where, "b.status = 0")
	}
	if q.Uncategorised {
		where = append(where, "b.category_id IS NULL")
	}
	if q.From != "" {
		where = append(where, "b.date >= ?")
		args = append(args, q.From)
	}
	if q.To != "" {
		where = append(where, "b.date <= ?")
		args = append(args, q.To)
	}
	if q.Status != nil {
		where = append(where, "b.status = ?")
		args = append(args, *q.Status)
	}
	if q.PayeeID != nil {
		where = append(where, "b.payee_id = ?")
		args = append(args, *q.PayeeID)
	}
	if q.CategoryID != nil {
		where = append(where, "b.category_id IN (SELECT id FROM categories WHERE id = ? OR parent_id = ?)")
		args = append(args, *q.CategoryID, *q.CategoryID)
	}
	if len(q.Tags) > 0 {
		where = append(where, "b.id IN (SELECT tt.transaction_id FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tg.name IN ("+marks(len(q.Tags))+"))")
		for _, tag := range q.Tags {
			args = append(args, tag)
		}
	}
	if q.AmountMin != nil {
		where = append(where, "b.amount >= ?")
		args = append(args, *q.AmountMin)
	}
	if q.AmountMax != nil {
		where = append(where, "b.amount <= ?")
		args = append(args, *q.AmountMax)
	}
	if text != "" {
		where = append(where, "instr(cb_lower(COALESCE("+tx+".memo, '') || char(31) || COALESCE("+tx+".info, '') || char(31) || "+
			"COALESCE(p.name, '') || char(31) || COALESCE(c.name, '')), ?) > 0")
		args = append(args, text)
		joins = " LEFT JOIN payees p ON p.id = b.payee_id LEFT JOIN categories c ON c.id = b.category_id"
	}
	return where, joins, args, needsTx
}

// registerOrder is the ORDER BY for q, for any sort but a name: its column,
// then newest first.
func registerOrder(q RegisterQuery) string {
	const newest = "b.date DESC, b.id DESC"
	sort, ok := RegisterSorts[q.Sort]
	if !ok {
		return newest
	}
	dir := "ASC"
	if q.Desc {
		dir = "DESC"
	}
	if sort.text {
		expr := strings.Replace(sort.expr, "tx.", "b.", 1)
		return fmt.Sprintf("(COALESCE(%[1]s, '') = '') ASC, %[1]s COLLATE cb_text %[2]s, %[3]s", expr, dir, newest)
	}
	return fmt.Sprintf("%s %s, %s", sort.expr, dir, newest)
}

// registerSummary is the account's headline balances as of today.
func registerSummary(ctx context.Context, rd reader, accountID, initial int64, today string) (RegisterSummary, error) {
	var future, upToToday, bank, reconciled int64
	err := rd.QueryRowContext(ctx, `
SELECT COALESCE(SUM(amount), 0),
       COALESCE(SUM(CASE WHEN date <= ? THEN amount END), 0),
       COALESCE(SUM(CASE WHEN date <= ? AND status = ? THEN amount END), 0),
       COALESCE(SUM(CASE WHEN status = ? THEN amount END), 0)
FROM transactions WHERE account_id = ?`, today, today, StatusReconciled, StatusReconciled, accountID,
	).Scan(&future, &upToToday, &bank, &reconciled)
	return RegisterSummary{Bank: initial + bank, Today: initial + upToToday, Future: initial + future,
		Reconciled: initial + reconciled}, err
}

// registerRows reads the rows of a window, with what the register shows of
// each (names, tags, transfer, attachments), keyed by id.
func registerRows(ctx context.Context, rd reader, ids []int64) (map[int64]RegisterRow, error) {
	out := make(map[int64]RegisterRow, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := rd.QueryContext(ctx, `
SELECT t.id, t.account_id, t.date, t.amount, t.payment_mode, t.status, t.info,
       t.payee_id, t.category_id, t.memo, t.is_split, t.created_at, t.updated_at,
       p.name, c.name, tr.id, ot.account_id,
       COALESCE((SELECT group_concat(tg.name, ',') FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id WHERE tt.transaction_id = t.id), ''),
       (SELECT COUNT(*) FROM attachments a WHERE a.transaction_id = t.id),
       CAST(t.import_ref LIKE 'mail:%' AS INTEGER)
FROM transactions t
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
LEFT JOIN transfers tr ON tr.txn_from_id = t.id OR tr.txn_to_id = t.id
LEFT JOIN transactions ot ON ot.id = (CASE WHEN tr.txn_from_id = t.id THEN tr.txn_to_id ELSE tr.txn_from_id END)
WHERE t.id IN (`+marks(len(ids))+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var (
			r                                     RegisterRow
			paymentMode, status, isSplit, attach  int64
			payeeID, categoryID, transferID, trAc sql.NullInt64
			payee, category                       sql.NullString
			tags                                  any
			fromMail                              int64
		)
		if err := rows.Scan(&r.ID, &r.AccountID, &r.Date, &r.Amount, &paymentMode, &status, &r.Info,
			&payeeID, &categoryID, &r.Memo, &isSplit, &r.CreatedAt, &r.UpdatedAt,
			&payee, &category, &transferID, &trAc, &tags, &attach, &fromMail); err != nil {
			return nil, err
		}
		r.PaymentMode, r.Status, r.IsSplit = int(paymentMode), int(status), isSplit != 0
		r.PayeeID, r.CategoryID = idPtr(payeeID), idPtr(categoryID)
		r.TransferID, r.TransferAccountID = idPtr(transferID), idPtr(trAc)
		r.PayeeName, r.CategoryName = payee.String, category.String
		r.Tags, r.AttachmentCount, r.FromMail = splitTags(tags), int(attach), fromMail != 0
		out[r.ID] = r
	}
	return out, rows.Err()
}

// marks is n comma-separated placeholders.
func marks(n int) string {
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}
