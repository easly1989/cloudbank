package schedule

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/template"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
)

type fixture struct {
	s    *Service
	tpl  *template.Service
	q    *db.Queries
	wid  int64
	accA int64
	accB int64
	// A payee, which every income and expense schedule needs (#723).
	payee int64
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ",", GroupChar: ".", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	a, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "A", Type: "checking", CurrencyID: cur.ID, Position: 1})
	b, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "B", Type: "savings", CurrencyID: cur.ID, Position: 2})
	p, _ := q.InsertPayee(ctx, db.InsertPayeeParams{WalletID: w.ID, Name: "Landlord"})
	txns := transaction.NewService(st.Write())
	transfers := transfer.NewService(st.Write())
	return fixture{
		s:     NewService(st.Write(), txns, transfers, nil),
		tpl:   template.NewService(st.Write()),
		q:     q,
		wid:   w.ID,
		accA:  a.ID,
		accB:  b.ID,
		payee: p.ID,
	}
}

func (f fixture) expenseTemplate(t *testing.T, amount int64) int64 {
	t.Helper()
	tpl, err := f.tpl.Create(context.Background(), f.wid, template.Input{
		Name: "Rent", AccountID: &f.accA, Amount: amount, PaymentMode: 4, PayeeID: &f.payee,
	})
	if err != nil {
		t.Fatalf("template: %v", err)
	}
	return tpl.ID
}

func (f fixture) count(t *testing.T, acc int64) int64 {
	t.Helper()
	n, err := f.q.CountTransactionsForAccount(context.Background(), acc)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func at(t *testing.T, s string) time.Time {
	t.Helper()
	v, _ := ParseDate(s)
	return v
}

func TestRunDueCatchUpAndIdempotent(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -120000)
	_, err := f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: true})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}

	// Catch up across three months.
	n, err := f.s.RunDue(ctx, at(t, "2026-03-20"))
	if err != nil {
		t.Fatalf("RunDue: %v", err)
	}
	if n != 3 || f.count(t, f.accA) != 3 {
		t.Fatalf("posted %d (account has %d), want 3", n, f.count(t, f.accA))
	}

	// Re-running with the same clock must post nothing (idempotent on restart).
	n2, err := f.s.RunDue(ctx, at(t, "2026-03-20"))
	if err != nil {
		t.Fatalf("RunDue 2: %v", err)
	}
	if n2 != 0 || f.count(t, f.accA) != 3 {
		t.Fatalf("re-run posted %d (account has %d), want 0/3", n2, f.count(t, f.accA))
	}

	// The schedule advanced past the catch-up window.
	list, _ := f.s.List(ctx, f.wid)
	if list[0].NextDue != "2026-04-15" {
		t.Fatalf("next_due = %s, want 2026-04-15", list[0].NextDue)
	}
}

// The timer, the app's catch-up (#1003) and the reader can all come at once.
func TestRunDueAtOncePostsOnce(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for range 20 {
		tpl := f.expenseTemplate(t, -100)
		if _, err := f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: true}); err != nil {
			t.Fatal(err)
		}
	}
	var wg sync.WaitGroup
	var total atomic.Int64
	for range 4 {
		wg.Go(func() {
			n, err := f.s.RunDue(ctx, at(t, "2026-03-20"))
			if err != nil {
				t.Error(err)
			}
			total.Add(int64(n))
		})
	}
	wg.Wait()
	if total.Load() != 60 || f.count(t, f.accA) != 60 {
		t.Errorf("posted %d (account has %d), want 60", total.Load(), f.count(t, f.accA))
	}
}

// Two that act on the same occurrence at once act once; the other learns that
// nothing was done, and the next occurrence is left alone.
func TestOneOccurrenceIsPostedOrSkippedOnce(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for name, act := range map[string]func(id int64) error{
		"post": func(id int64) error { return f.s.PostNowWith(ctx, id, "2026-01-15", nil) },
		"skip": func(id int64) error { return f.s.Skip(ctx, id, "2026-01-15") },
	} {
		for _, last := range []bool{false, true} {
			before, posted := f.count(t, f.accA), int64(0)
			if name == "post" {
				posted = 1
			}
			in := Input{TemplateID: f.expenseTemplate(t, -100), Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15"}
			if one := int64(1); last {
				in.Remaining = &one
			}
			sc, err := f.s.Create(ctx, f.wid, in)
			if err != nil {
				t.Fatal(err)
			}
			errs := make(chan error, 2)
			for range 2 {
				go func() { errs <- act(sc.ID) }()
			}
			a, b := <-errs, <-errs
			if a != nil {
				a, b = b, a
			}
			if a != nil || !errors.Is(b, ErrMoved) {
				t.Errorf("%s: %v and %v, want one ErrMoved", name, a, b)
			}
			if n := f.count(t, f.accA) - before; n != posted {
				t.Errorf("%s posted %d, want %d", name, n, posted)
			}
			got, err := f.s.Get(ctx, sc.ID)
			if last && !errors.Is(err, ErrNotFound) || !last && got.NextDue != "2026-02-15" {
				t.Errorf("%s: next due %s, %v", name, got.NextDue, err)
			}
		}
	}
}

func TestPostedTransactionReferencesTemplate(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -5000)
	sc, _ := f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: true})
	if err := f.s.PostNow(ctx, sc.ID); err != nil {
		t.Fatalf("PostNow: %v", err)
	}
	rows, _ := f.q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: f.accA, Limit: 10, Offset: 0})
	if len(rows) != 1 {
		t.Fatalf("rows = %d, want 1", len(rows))
	}
	full, _ := f.q.GetTransaction(ctx, rows[0].ID)
	if !full.TemplateID.Valid || full.TemplateID.Int64 != tpl {
		t.Fatalf("template_id = %+v, want %d", full.TemplateID, tpl)
	}
	// A posted scheduled transaction defaults to Cleared (1), not None (0). (#243)
	if full.Status != 1 {
		t.Fatalf("posted status = %d, want Cleared (1)", full.Status)
	}
}

func TestOccurrenceLimit(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	two := int64(2)
	sc, _ := f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", Remaining: &two, AutoPost: true})

	n, err := f.s.RunDue(ctx, at(t, "2026-12-31"))
	if err != nil {
		t.Fatalf("RunDue: %v", err)
	}
	if n != 2 || f.count(t, f.accA) != 2 {
		t.Fatalf("posted %d (account %d), want 2", n, f.count(t, f.accA))
	}
	if _, err := f.s.Get(ctx, sc.ID); err != ErrNotFound {
		t.Fatalf("exhausted schedule should be deleted, got %v", err)
	}
}

func TestWeekendSkipDoesNotPost(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	// 2026-03-14 is a Saturday; weekly cadence keeps landing on Saturdays.
	sc, _ := f.s.Create(ctx, f.wid, Input{
		TemplateID: tpl, Unit: UnitWeek, EveryN: 1, NextDue: "2026-03-14", WeekendMode: WeekendSkip, AutoPost: true,
	})
	n, err := f.s.RunDue(ctx, at(t, "2026-03-14"))
	if err != nil {
		t.Fatalf("RunDue: %v", err)
	}
	if n != 1 { // one occurrence processed (skipped, not inserted)
		t.Fatalf("processed %d, want 1", n)
	}
	if f.count(t, f.accA) != 0 {
		t.Fatalf("weekend-skip should not insert; account has %d", f.count(t, f.accA))
	}
	got, _ := f.s.Get(ctx, sc.ID)
	if got.NextDue != "2026-03-21" || got.LastPosted != "2026-03-14" {
		t.Fatalf("schedule = %+v", got)
	}
}

func TestWeekendAfterAdjustsPostDate(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	sc, _ := f.s.Create(ctx, f.wid, Input{
		TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-03-14", WeekendMode: WeekendAfter, AutoPost: true,
	})
	if err := f.s.PostNow(ctx, sc.ID); err != nil {
		t.Fatalf("PostNow: %v", err)
	}
	rows, _ := f.q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: f.accA, Limit: 10, Offset: 0})
	if len(rows) != 1 || rows[0].Date != "2026-03-16" {
		t.Fatalf("posted on %v, want 2026-03-16 (Monday)", rows)
	}
}

func TestSkipAdvancesWithoutPosting(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	sc, _ := f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: true})
	if err := f.s.Skip(ctx, sc.ID, "2026-01-15"); err != nil {
		t.Fatalf("Skip: %v", err)
	}
	if f.count(t, f.accA) != 0 {
		t.Fatalf("skip should not post; account has %d", f.count(t, f.accA))
	}
	got, _ := f.s.Get(ctx, sc.ID)
	if got.NextDue != "2026-02-15" {
		t.Fatalf("next_due = %s, want 2026-02-15", got.NextDue)
	}
}

func TestRemindOnlyNotAutoPosted(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	_, _ = f.s.Create(ctx, f.wid, Input{TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: false})
	n, _ := f.s.RunDue(ctx, at(t, "2026-06-01"))
	if n != 0 || f.count(t, f.accA) != 0 {
		t.Fatalf("remind-only should not auto-post; posted %d, account %d", n, f.count(t, f.accA))
	}
}

func TestScheduledTransfer(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl, _ := f.tpl.Create(ctx, f.wid, template.Input{
		Name: "Move", IsTransfer: true, AccountID: &f.accA, ToAccountID: &f.accB, Amount: -5000,
		Tags: []string{"salary", "pension"},
	})
	one := int64(1)
	sc, _ := f.s.Create(ctx, f.wid, Input{TemplateID: tpl.ID, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", Remaining: &one, AutoPost: true})

	n, err := f.s.RunDue(ctx, at(t, "2026-02-01"))
	if err != nil || n != 1 {
		t.Fatalf("RunDue: n=%d err=%v", n, err)
	}
	if f.count(t, f.accA) != 1 || f.count(t, f.accB) != 1 {
		t.Fatalf("transfer legs not posted: A=%d B=%d", f.count(t, f.accA), f.count(t, f.accB))
	}
	// Both legs reference the template.
	rowsA, _ := f.q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: f.accA, Limit: 5})
	full, _ := f.q.GetTransaction(ctx, rowsA[0].ID)
	if !full.TemplateID.Valid || full.TemplateID.Int64 != tpl.ID {
		t.Fatalf("leg template_id = %+v", full.TemplateID)
	}
	// Both legs carry the template's tags (#1048).
	for _, acc := range []int64{f.accA, f.accB} {
		rows, _ := f.q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 5})
		tags, err := f.q.ListTransactionTags(ctx, rows[0].ID)
		slices.Sort(tags)
		if err != nil || !slices.Equal(tags, []string{"pension", "salary"}) {
			t.Fatalf("account %d: tags %v err=%v", acc, tags, err)
		}
	}
	if _, err := f.s.Get(ctx, sc.ID); err != ErrNotFound {
		t.Fatalf("single-occurrence schedule should be gone, got %v", err)
	}
}

// A transfer schedule posts one figure on both sides, so it is refused between
// accounts in different currencies, and between an account and itself (#950).
func TestTransferScheduleValidation(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	usd, err := f.q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: f.wid, IsoCode: "USD", Name: "Dollar", Symbol: "$",
		DecimalChar: ".", GroupChar: ",", FracDigits: 2, Rate: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	c, err := f.q.InsertAccount(ctx, db.InsertAccountParams{WalletID: f.wid, Name: "C", Type: "checking", CurrencyID: usd.ID, Position: 3})
	if err != nil {
		t.Fatal(err)
	}
	in := func(from, to int64) Input {
		tpl, err := f.tpl.Create(ctx, f.wid, template.Input{
			Name: "Move", IsTransfer: true, AccountID: &from, ToAccountID: &to, Amount: -5000,
		})
		if err != nil {
			t.Fatalf("template: %v", err)
		}
		return Input{TemplateID: tpl.ID, Unit: UnitMonth, EveryN: 1, NextDue: "2026-01-15", AutoPost: true}
	}
	if _, err := f.s.Create(ctx, f.wid, in(f.accA, c.ID)); err != ErrTransferCurrency {
		t.Fatalf("different currencies: got %v, want ErrTransferCurrency", err)
	}
	if _, err := f.s.Create(ctx, f.wid, in(f.accA, f.accA)); err != ErrTransferSame {
		t.Fatalf("same account: got %v, want ErrTransferSame", err)
	}
	ok := in(f.accA, f.accB)
	if _, err := f.s.Create(ctx, f.wid, ok); err != nil {
		t.Fatalf("same currency: %v", err)
	}
	// The template a schedule posts cannot be edited around the same rules.
	upd := func(to int64) error {
		_, err := f.tpl.Update(ctx, f.wid, ok.TemplateID, template.Input{
			Name: "Move", IsTransfer: true, AccountID: &f.accA, ToAccountID: &to, Amount: -5000,
		})
		return err
	}
	if err := upd(c.ID); err != template.ErrTransferCurrency {
		t.Fatalf("template to other currency: got %v, want template.ErrTransferCurrency", err)
	}
	if err := upd(f.accA); err != template.ErrTransferSame {
		t.Fatalf("template to same account: got %v, want template.ErrTransferSame", err)
	}
	if err := upd(f.accB); err != nil {
		t.Fatalf("template same currency: %v", err)
	}
}

func TestRunDuePostsAheadByWalletMonths(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	tpl := f.expenseTemplate(t, -1000)
	// Next occurrence is ~2 months after "today".
	if _, err := f.s.Create(ctx, f.wid, Input{
		TemplateID: tpl, Unit: UnitMonth, EveryN: 1, NextDue: "2026-03-15", AutoPost: true,
	}); err != nil {
		t.Fatalf("create schedule: %v", err)
	}
	today := at(t, "2026-01-10")

	// Default horizon (0 months, postAdvance 0): the future occurrence isn't due.
	if n, err := f.s.RunDue(ctx, today); err != nil || n != 0 {
		t.Fatalf("RunDue without horizon = %d, %v; want 0, nil", n, err)
	}

	// Set the wallet to pre-register up to 3 months ahead → the occurrence posts.
	if err := f.q.UpdateWallet(ctx, db.UpdateWalletParams{
		Title: "W", SettingsJson: `{"schedulePostMonths":3}`, ID: f.wid,
	}); err != nil {
		t.Fatalf("update wallet settings: %v", err)
	}
	if n, err := f.s.RunDue(ctx, today); err != nil || n != 1 {
		t.Fatalf("RunDue with 3-month horizon = %d, %v; want 1, nil", n, err)
	}
}
