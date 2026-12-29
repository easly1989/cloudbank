package store

import (
	"context"
	"database/sql"
	"slices"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// planner keeps SQLite's plan of every query it runs.
type planner struct {
	*sql.DB
	plan []string
}

func (p *planner) explain(ctx context.Context, query string, args []any) {
	rows, err := p.DB.QueryContext(ctx, "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		p.plan = append(p.plan, err.Error())
		return
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			detail = err.Error()
		}
		p.plan = append(p.plan, detail)
	}
}

func (p *planner) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	p.explain(ctx, query, args)
	return p.DB.QueryContext(ctx, query, args...)
}

func (p *planner) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	p.explain(ctx, query, args)
	return p.DB.QueryRowContext(ctx, query, args...)
}

func (p *planner) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	p.explain(ctx, query, args)
	return p.DB.ExecContext(ctx, query, args...)
}

// The queries on the bank's days run for every row of a file, a bank mail or a
// sync: each step must look its rows up, never walk an account or a wallet.
func TestBankDayQueriesUseTheirIndexes(t *testing.T) {
	ctx := context.Background()
	const (
		byDay     = "SEARCH d USING INDEX idx_import_ref_days_day (account_id=? AND day=?)"
		byRef     = "SEARCH t USING INDEX idx_transactions_import_ref (account_id=? AND import_ref=?)"
		byPending = "SEARCH p USING COVERING INDEX sqlite_autoindex_pending_import_refs_1 (account_id=? AND import_ref=?)"
		byDate    = "SEARCH t USING INDEX idx_transactions_account_date (account_id=? AND date=? AND amount=?)"
	)
	for name, tc := range map[string]struct {
		run  func(q *db.Queries) error
		want []string
	}{
		"CountTransactionsOnBankDay": {func(q *db.Queries) error {
			_, err := q.CountTransactionsOnBankDay(ctx, db.CountTransactionsOnBankDayParams{AccountID: 1, Day: "2026-10-16", Amount: -643})
			return err
		}, []string{byDay, byRef}},
		"FindEBRekeyCandidates": {func(q *db.Queries) error {
			_, err := q.FindEBRekeyCandidates(ctx, db.FindEBRekeyCandidatesParams{
				WalletID: 1, AccountID: 1, Amount: -643, BookingDate: "2026-10-16", ValueDate: "2026-10-16", Since: "2026-10-01",
			})
			return err
		}, []string{byDate, byDay, byRef}},
		"KeepImportRefDay": {func(q *db.Queries) error {
			return q.KeepImportRefDay(ctx, db.KeepImportRefDayParams{ID: 1, Date: "2026-10-16"})
		}, []string{"SEARCH t USING INTEGER PRIMARY KEY (rowid=?)", byPending}},
	} {
		t.Run(name, func(t *testing.T) {
			p := &planner{DB: newTestStore(t).Write()}
			if err := tc.run(db.New(p)); err != nil {
				t.Fatal(err)
			}
			for _, step := range tc.want {
				if !slices.Contains(p.plan, step) {
					t.Errorf("plan %q\nlacks %q", p.plan, step)
				}
			}
		})
	}
}
