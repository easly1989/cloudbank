package transaction

import (
	"context"
	"fmt"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/recurrence"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Pairs that look alike for a known reason are listed apart, each with its
// reason, and not counted: two reconciled entries that did not come from the
// bank sync (#996), and two entries of one schedule about an interval apart (#995).
// Every other pair stays among the possible duplicates.
func TestProbablyFinePairs(t *testing.T) {
	type entry struct {
		date     string
		status   int
		ref      string
		template int    // 1 or 2: the template it was filled in from; 0 for none
		schedule bool   // posted by a schedule
		bank     bool   // created by the bank sync
		transfer string // the other side's date; "" when it is no transfer
	}
	const main = ""
	tests := []struct {
		name string
		a, b entry
		want string // the reason, or main
	}{
		{"both reconciled",
			entry{date: "2026-05-01", status: StatusReconciled},
			entry{date: "2026-05-02", status: StatusReconciled}, FineReconciled},
		{"both reconciled on one day",
			entry{date: "2026-05-01", status: StatusReconciled},
			entry{date: "2026-05-01", status: StatusReconciled}, FineReconciled},
		{"one reconciled",
			entry{date: "2026-05-01", status: StatusReconciled},
			entry{date: "2026-05-02", status: StatusCleared}, main},
		{"both cleared",
			entry{date: "2026-05-01", status: StatusCleared},
			entry{date: "2026-05-02", status: StatusCleared}, main},
		{"both reconciled, one from Enable Banking",
			entry{date: "2026-05-01", status: StatusReconciled},
			entry{date: "2026-05-02", status: StatusReconciled, ref: "enablebanking:1"}, main},
		{"both reconciled, one from SimpleFIN",
			entry{date: "2026-05-01", status: StatusReconciled, ref: "simplefin:1"},
			entry{date: "2026-05-02", status: StatusReconciled}, main},
		{"both reconciled, both from Pluggy",
			entry{date: "2026-05-01", status: StatusReconciled, ref: "pluggy:1"},
			entry{date: "2026-05-02", status: StatusReconciled, ref: "pluggy:2"}, main},
		// The sync marks what it creates, whatever the ref looks like.
		{"both reconciled, one created by a sync with an unknown ref",
			entry{date: "2026-05-01", status: StatusReconciled, ref: "newbank:1", bank: true},
			entry{date: "2026-05-02", status: StatusReconciled}, main},
		{"both reconciled, imported from a file",
			entry{date: "2026-05-01", status: StatusReconciled, ref: "FIT1"},
			entry{date: "2026-05-02", status: StatusReconciled, ref: "FIT2"}, FineReconciled},

		{"one schedule, a week apart",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-08", template: 1, schedule: true}, FineSchedule},
		{"one schedule, a week apart, both reconciled",
			entry{date: "2026-05-01", template: 1, schedule: true, status: StatusReconciled},
			entry{date: "2026-05-08", template: 1, schedule: true, status: StatusReconciled}, FineSchedule},
		{"one schedule, a week apart, both confirmed by the bank sync",
			entry{date: "2026-05-01", template: 1, schedule: true, status: StatusReconciled, ref: "enablebanking:1"},
			entry{date: "2026-05-08", template: 1, schedule: true, status: StatusReconciled, ref: "enablebanking:2"}, FineSchedule},
		{"one schedule, twice on a day",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-01", template: 1, schedule: true}, main},
		{"two schedules",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-08", template: 2, schedule: true}, main},
		{"a scheduled entry and one typed in",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-02"}, main},
		{"a scheduled entry and one typed in from its template",
			entry{date: "2026-05-01", template: 1, schedule: true},
			entry{date: "2026-05-02", template: 1}, main},

		{"two transfers, a week apart",
			entry{date: "2026-05-01", transfer: "2026-05-01"},
			entry{date: "2026-05-08", transfer: "2026-05-08"}, main},
		{"two reconciled transfers, a week apart",
			entry{date: "2026-05-01", transfer: "2026-05-01", status: StatusReconciled},
			entry{date: "2026-05-08", transfer: "2026-05-08", status: StatusReconciled}, FineReconciled},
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
				addSchedule(t, q, wid, tpl.ID, "week", 1)
			}
			for i, e := range []entry{tt.a, tt.b} {
				in := Input{AccountID: acc, Date: e.date, Amount: -10000, Status: e.status, ImportRef: e.ref}
				if e.template > 0 {
					in.TemplateID = &templates[e.template-1]
				}
				cctx := ctx
				if e.schedule {
					cctx = provenance.WithOrigin(ctx, provenance.Schedule)
				}
				if e.bank {
					cctx = provenance.WithOrigin(ctx, provenance.Bank)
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
					WalletID: wid, Name: fmt.Sprintf("Other %d", i), Type: "savings",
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
			checkPairs(t, s, wid, tt.want)
		})
	}
}

func addSchedule(t *testing.T, q *db.Queries, wid, template int64, unit string, every int64) int64 {
	t.Helper()
	sc, err := q.InsertSchedule(context.Background(), db.InsertScheduleParams{
		WalletID: wid, TemplateID: template, Unit: unit, EveryN: every, NextDue: "2026-06-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	return sc.ID
}

// Two entries of one schedule are probably fine only when they are an interval
// apart, less 2 days for the weekend rule. Closer than that, one occurrence was
// posted twice (a next due date moved by hand).
func TestScheduleRule(t *testing.T) {
	type every struct {
		unit string
		n    int64
	}
	weekly, monthly, daily := every{"week", 1}, every{"month", 1}, every{"day", 1}
	const main = ""
	tests := []struct {
		name      string
		schedules []every // of the one template; none when it was deleted
		a, b      string
		want      string
	}{
		{"rent posted again after its due date moved", []every{monthly}, "2026-05-01", "2026-05-05", main},
		{"monthly, a week apart", []every{monthly}, "2026-05-01", "2026-05-08", main},
		{"weekly", []every{weekly}, "2026-05-01", "2026-05-08", FineSchedule},
		{"weekly, one moved by the weekend rule", []every{weekly}, "2026-05-04", "2026-05-09", FineSchedule},
		{"weekly, due date moved", []every{weekly}, "2026-05-01", "2026-05-05", main},
		{"every two weeks", []every{{"week", 2}}, "2026-05-01", "2026-05-13", FineSchedule},
		{"every two weeks, due date moved", []every{{"week", 2}}, "2026-05-01", "2026-05-12", main},
		{"daily, next day", []every{daily}, "2026-05-01", "2026-05-02", FineSchedule},
		{"daily, one day twice", []every{daily}, "2026-05-01", "2026-05-01", main},
		{"every two days, next day", []every{{"day", 2}}, "2026-05-01", "2026-05-02", FineSchedule},
		{"every two days, one day twice", []every{{"day", 2}}, "2026-05-01", "2026-05-01", main},
		// Which of the two posted them is not recorded.
		{"two schedules of one template", []every{weekly, monthly}, "2026-05-01", "2026-05-08", main},
		{"deleted schedule, 4 days apart", nil, "2026-05-01", "2026-05-05", main},
		{"deleted schedule, 5 days apart", nil, "2026-05-01", "2026-05-06", FineSchedule},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, q, wid, acc := newTestService(t)
			tpl, err := q.InsertTemplate(context.Background(), db.InsertTemplateParams{WalletID: wid, Name: "Rent"})
			if err != nil {
				t.Fatal(err)
			}
			for _, e := range tt.schedules {
				addSchedule(t, q, wid, tpl.ID, e.unit, e.n)
			}
			ctx := provenance.WithOrigin(context.Background(), provenance.Schedule)
			for _, day := range []string{tt.a, tt.b} {
				if _, err := s.Create(ctx, wid, Input{AccountID: acc, Date: day, Amount: -90000, TemplateID: &tpl.ID}); err != nil {
					t.Fatal(err)
				}
			}
			checkPairs(t, s, wid, tt.want)
		})
	}
}

// A schedule whose template is Reconciled posts reconciled rows that nobody has
// looked at: a double post stays in the main list.
func TestAReconciledScheduleDoublePostIsNotProbablyFine(t *testing.T) {
	s, q, wid, acc := newTestService(t)
	tpl, err := q.InsertTemplate(context.Background(), db.InsertTemplateParams{WalletID: wid, Name: "Rent", Status: StatusReconciled})
	if err != nil {
		t.Fatal(err)
	}
	addSchedule(t, q, wid, tpl.ID, "month", 1)
	ctx := provenance.WithOrigin(context.Background(), provenance.Schedule)
	for _, day := range []string{"2026-05-01", "2026-05-05"} {
		if _, err := s.Create(ctx, wid, Input{AccountID: acc, Date: day, Amount: -90000, Status: int(tpl.Status), TemplateID: &tpl.ID}); err != nil {
			t.Fatal(err)
		}
	}
	checkPairs(t, s, wid, "")
}

// The finder looks 14 days back, so a monthly pair never gets as far as the
// review: the month ends are checked on the rule itself.
func TestOccurrencesApartAtMonthEnds(t *testing.T) {
	monthly := []period{{recurrence.UnitMonth, 1}}
	for later, want := range map[string]bool{"2026-02-25": false, "2026-02-26": true, "2026-02-28": true} {
		if got := occurrencesApart("2026-01-31", later, monthly); got != want {
			t.Errorf("31 January and %s apart = %v, want %v", later, got, want)
		}
	}
}

// checkPairs wants the wallet's one pair in the group for the reason, or among
// the possible duplicates when the reason is empty, and the count to agree.
func checkPairs(t *testing.T, s *Service, wid int64, reason string) {
	t.Helper()
	rev, err := s.Review(context.Background(), wid)
	if err != nil {
		t.Fatalf("review: %v", err)
	}
	if len(rev.Duplicates)+len(rev.ProbablyFine) != 1 {
		t.Fatalf("pairs = %d and %d probably fine, want one in all", len(rev.Duplicates), len(rev.ProbablyFine))
	}
	got := ""
	if len(rev.ProbablyFine) == 1 {
		got = rev.ProbablyFine[0].Reason
	}
	if got != reason {
		t.Errorf("reason = %q, want %q", got, reason)
	}
	if n, err := s.ReviewCounts(context.Background(), wid); err != nil || n.Duplicates != len(rev.Duplicates) {
		t.Errorf("counted duplicates = %d (%v), want %d", n.Duplicates, err, len(rev.Duplicates))
	}
}

// A double charge the AI flagged stays among the possible duplicates while the
// flag is open: its "See the pair" leads there (#700).
func TestAFlaggedDoubleChargeIsNotProbablyFine(t *testing.T) {
	s, q, wid, acc := newTestService(t)
	ctx := context.Background()
	var ids []int64
	for _, day := range []string{"2026-05-01", "2026-05-02"} {
		tx, err := s.Create(ctx, wid, Input{AccountID: acc, Date: day, Amount: -4000, Status: StatusReconciled})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, tx.ID)
	}
	checkPairs(t, s, wid, FineReconciled)

	user, err := q.CreateUser(ctx, db.CreateUserParams{Username: "reader", Email: "reader@example.test"})
	if err != nil {
		t.Fatal(err)
	}
	flag, err := q.InsertAIUnusual(ctx, db.InsertAIUnusualParams{
		UserID: user.ID, WalletID: wid, TransactionID: ids[1], Kind: "double", OtherID: nullID(&ids[0]), Amount: 4000,
	})
	if err != nil {
		t.Fatal(err)
	}
	checkPairs(t, s, wid, "")

	if _, err := q.SetAIUnusualFine(ctx, db.SetAIUnusualFineParams{ID: flag, UserID: user.ID, WalletID: wid}); err != nil {
		t.Fatal(err)
	}
	checkPairs(t, s, wid, FineReconciled)
}

// "Mark all as not duplicates" marks the list or the group, never both.
func TestDismissAllKeepsToItsGroup(t *testing.T) {
	for _, fine := range []bool{false, true} {
		t.Run(fmt.Sprintf("fine=%v", fine), func(t *testing.T) {
			s, _, wid, acc := newTestService(t)
			ctx := context.Background()
			for _, in := range []Input{
				{Date: "2026-05-01", Amount: -4000, Status: StatusReconciled},
				{Date: "2026-05-02", Amount: -4000, Status: StatusReconciled},
				{Date: "2026-05-01", Amount: -5000},
				{Date: "2026-05-02", Amount: -5000},
			} {
				in.AccountID = acc
				if _, err := s.Create(ctx, wid, in); err != nil {
					t.Fatal(err)
				}
			}
			if n, err := s.DismissAllDuplicates(ctx, wid, fine); err != nil || n != 1 {
				t.Fatalf("dismissed = %d (%v), want 1", n, err)
			}
			rev, err := s.Review(ctx, wid)
			if err != nil {
				t.Fatal(err)
			}
			wantList, wantFine := 0, 1
			if fine {
				wantList, wantFine = 1, 0
			}
			if len(rev.Duplicates) != wantList || len(rev.ProbablyFine) != wantFine {
				t.Errorf("left = %d and %d probably fine, want %d and %d", len(rev.Duplicates), len(rev.ProbablyFine), wantList, wantFine)
			}
		})
	}
}
