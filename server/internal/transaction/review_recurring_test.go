package transaction

import (
	"context"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// What repeats is not a duplicate (#995): two entries of one schedule on
// different days, and two transfers on different days, each with the same date
// in both of its accounts. Everything else still pairs.
func TestRecurringEntriesAreNotDuplicates(t *testing.T) {
	type entry struct {
		date     string
		template int    // 1 or 2: the template it was filled in from; 0 for none
		schedule bool   // posted by a schedule
		transfer string // the other side's date; "" when it is no transfer
	}
	tests := []struct {
		name string
		a, b entry
		want int
	}{
		{"one schedule, a week apart",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-08", template: 1, schedule: true}, 0},
		{"one schedule, twice on a day",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-01", template: 1, schedule: true}, 1},
		{"two schedules",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-08", template: 2, schedule: true}, 1},
		{"a scheduled entry and one typed in",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-02"}, 1},
		{"a scheduled entry and one typed in from its template",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-02", template: 1}, 1},
		{"two transfers, a week apart",
			entry{date: "2026-05-01", transfer: "2026-05-01"},
			entry{date: "2026-05-08", transfer: "2026-05-08"}, 0},
		{"two transfers on a day",
			entry{date: "2026-05-01", transfer: "2026-05-01"},
			entry{date: "2026-05-01", transfer: "2026-05-01"}, 1},
		{"a transfer whose sides have different dates",
			entry{date: "2026-05-01", transfer: "2026-05-01"},
			entry{date: "2026-05-08", transfer: "2026-05-09"}, 1},
		{"a transfer and an entry that is none",
			entry{date: "2026-05-01", transfer: "2026-05-01"},
			entry{date: "2026-05-02"}, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, q, wid, acc := newTestService(t)
			ctx := context.Background()
			first, err := q.GetAccount(ctx, acc)
			if err != nil {
				t.Fatal(err)
			}
			var templates []int64
			for _, name := range []string{"One", "Two"} {
				tpl, err := q.InsertTemplate(ctx, db.InsertTemplateParams{WalletID: wid, Name: name})
				if err != nil {
					t.Fatal(err)
				}
				templates = append(templates, tpl.ID)
			}
			for i, e := range []entry{tt.a, tt.b} {
				in := Input{AccountID: acc, Date: e.date, Amount: -10000}
				if e.template > 0 {
					in.TemplateID = &templates[e.template-1]
				}
				cctx := ctx
				if e.schedule {
					cctx = provenance.WithOrigin(ctx, provenance.Schedule)
				}
				tx, err := s.Create(cctx, wid, in)
				if err != nil {
					t.Fatalf("create: %v", err)
				}
				if e.transfer == "" {
					continue
				}
				// Each other side in an account of its own, so that only the
				// two entries under test can pair.
				other, err := q.InsertAccount(ctx, db.InsertAccountParams{
					WalletID: wid, Name: []string{"Food", "Fun"}[i], Type: "savings",
					CurrencyID: first.CurrencyID, Position: int64(i) + 2,
				})
				if err != nil {
					t.Fatal(err)
				}
				leg, err := s.Create(ctx, wid, Input{AccountID: other.ID, Date: e.transfer, Amount: 10000})
				if err != nil {
					t.Fatalf("create the other side: %v", err)
				}
				if _, err := q.InsertTransfer(ctx, db.InsertTransferParams{TxnFromID: tx.ID, TxnToID: leg.ID}); err != nil {
					t.Fatal(err)
				}
			}

			rev, err := s.Review(ctx, wid)
			if err != nil {
				t.Fatalf("review: %v", err)
			}
			if len(rev.Duplicates) != tt.want {
				t.Errorf("listed duplicates = %d, want %d", len(rev.Duplicates), tt.want)
			}
			if n, err := s.ReviewCounts(ctx, wid); err != nil || n.Duplicates != tt.want {
				t.Errorf("counted duplicates = %d (%v), want %d", n.Duplicates, err, tt.want)
			}
		})
	}
}
