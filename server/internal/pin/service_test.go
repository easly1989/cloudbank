package pin

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// fixture: two users who both belong to wallet w1, and a wallet w2 of the
// first user's only. Each wallet has an account, a category and a goal.
type fixture struct {
	s                 *Service
	db                *sql.DB
	u1, u2, w1, w2    int64
	acc1, cat1, goal1 int64
	acc2, cat2, goal2 int64
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	d := st.Write()
	exec := func(q string, args ...any) int64 {
		t.Helper()
		res, err := d.Exec(q, args...)
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		id, _ := res.LastInsertId()
		return id
	}
	f := fixture{s: NewService(d), db: d}
	f.u1 = exec(`INSERT INTO users (username, password_hash) VALUES ('ann', 'x')`)
	f.u2 = exec(`INSERT INTO users (username, password_hash) VALUES ('bob', 'x')`)
	seed := func(user ...int64) (w, acc, cat, goal int64) {
		w = exec(`INSERT INTO wallets (title) VALUES ('W')`)
		for _, u := range user {
			exec(`INSERT INTO wallet_members (wallet_id, user_id) VALUES (?, ?)`, w, u)
		}
		cur := exec(`INSERT INTO currencies (wallet_id, iso_code, name, is_base) VALUES (?, 'EUR', 'Euro', 1)`, w)
		acc = exec(`INSERT INTO accounts (wallet_id, name, type, currency_id) VALUES (?, 'Savings', 'bank', ?)`, w, cur)
		cat = exec(`INSERT INTO categories (wallet_id, name) VALUES (?, 'Food')`, w)
		goal = exec(`INSERT INTO goals (wallet_id, name, target_amount) VALUES (?, 'Trip', 100000)`, w)
		return
	}
	f.w1, f.acc1, f.cat1, f.goal1 = seed(f.u1, f.u2)
	f.w2, f.acc2, f.cat2, f.goal2 = seed(f.u1)
	return f
}

func id(v int64) *int64 { return &v }

func TestPinsArePerUserAndWallet(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()

	p, created, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindAccount, AccountID: id(f.acc1)})
	if err != nil || !created || p.AccountID == nil || *p.AccountID != f.acc1 {
		t.Fatalf("add = %+v, %v, %v", p, created, err)
	}
	// The other member of the wallet, and the same user in another wallet, see none of it.
	for _, c := range []struct{ w, u int64 }{{f.w1, f.u2}, {f.w2, f.u1}} {
		got, err := f.s.List(ctx, c.w, c.u)
		if err != nil || len(got) != 0 {
			t.Fatalf("list(w%d, u%d) = %+v, %v; want none", c.w, c.u, got, err)
		}
	}
	// Nor can they remove it.
	if err := f.s.Remove(ctx, f.w1, f.u2, p.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other user's remove = %v, want ErrNotFound", err)
	}
	if err := f.s.Remove(ctx, f.w2, f.u1, p.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other wallet's remove = %v, want ErrNotFound", err)
	}
	// Another wallet's item is refused.
	if _, _, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindGoal, GoalID: id(f.goal2)}); !errors.Is(err, walletref.ErrForeign) {
		t.Fatalf("foreign goal = %v, want ErrForeign", err)
	}
	if _, _, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindBudget, CategoryID: id(f.cat2)}); !errors.Is(err, walletref.ErrForeign) {
		t.Fatalf("foreign category = %v, want ErrForeign", err)
	}
	// Pinned again: the same pin, not a second one.
	again, created, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindAccount, AccountID: id(f.acc1)})
	if err != nil || created || again.ID != p.ID {
		t.Fatalf("re-pin = %+v, %v, %v; want pin %d, not created", again, created, err, p.ID)
	}
	if err := f.s.Remove(ctx, f.w1, f.u1, p.ID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if got, _ := f.s.List(ctx, f.w1, f.u1); len(got) != 0 {
		t.Fatalf("after remove = %+v", got)
	}
}

func TestPinsInvalid(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for name, in := range map[string]Input{
		"unknown kind":    {Kind: "payee", AccountID: id(f.acc1)},
		"no target":       {Kind: KindAccount},
		"wrong target":    {Kind: KindAccount, GoalID: id(f.goal1)},
		"two targets":     {Kind: KindGoal, GoalID: id(f.goal1), AccountID: id(f.acc1)},
		"report target":   {Kind: KindReport, Report: "tab=cashflow", AccountID: id(f.acc1)},
		"empty report":    {Kind: KindReport},
		"bad report":      {Kind: KindReport, Report: "a=%zz"},
		"unknown key":     {Kind: KindReport, Report: "tab=spending&next=/admin"},
		"no tab":          {Kind: KindReport, Report: "p=year"},
		"key twice":       {Kind: KindReport, Report: "tab=spending&tab=cashflow"},
		"report on goal":  {Kind: KindGoal, GoalID: id(f.goal1), Report: "tab=cashflow"},
		"zero account id": {Kind: KindAccount, AccountID: id(0)},
	} {
		if _, _, err := f.s.Add(ctx, f.w1, f.u1, in); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: err = %v, want ErrInvalid", name, err)
		}
	}
}

func TestPinsCap(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	reports := []string{"tab=spending", "tab=cashflow", "tab=balances", "tab=vehicle", "p=year&tab=spending"}
	if _, _, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindGoal, GoalID: id(f.goal1)}); err != nil {
		t.Fatal(err)
	}
	for _, r := range reports {
		if _, _, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindReport, Report: r}); err != nil {
			t.Fatalf("pin %q: %v", r, err)
		}
	}
	// The seventh is refused; one already pinned still answers.
	if _, _, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindAccount, AccountID: id(f.acc1)}); !errors.Is(err, ErrFull) {
		t.Fatalf("7th pin = %v, want ErrFull", err)
	}
	// Written another way, the same report is the same pin.
	if _, created, err := f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindReport, Report: "tab=spending&p=year"}); err != nil || created {
		t.Fatalf("same report reordered = created %v, %v; want the pin there", created, err)
	}
	// The cap is the user's in the wallet: the other member and the other wallet still have room.
	if _, _, err := f.s.Add(ctx, f.w1, f.u2, Input{Kind: KindAccount, AccountID: id(f.acc1)}); err != nil {
		t.Fatalf("other user's pin: %v", err)
	}
	if _, _, err := f.s.Add(ctx, f.w2, f.u1, Input{Kind: KindAccount, AccountID: id(f.acc2)}); err != nil {
		t.Fatalf("other wallet's pin: %v", err)
	}
	if got, _ := f.s.List(ctx, f.w1, f.u1); len(got) != MaxPins {
		t.Fatalf("pins = %d, want %d", len(got), MaxPins)
	}
}

// Eight pins asked at once: six land, two are refused as full, none fails otherwise.
func TestPinsCapUnderRace(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tab := []string{"spending", "cashflow", "balances", "vehicle"}[i%4]
			per := []string{"month", "year"}[i/4]
			_, _, errs[i] = f.s.Add(ctx, f.w1, f.u1, Input{Kind: KindReport, Report: fmt.Sprintf("tab=%s&p=%s", tab, per)})
		}()
	}
	wg.Wait()
	ok, full := 0, 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrFull):
			full++
		default:
			t.Fatalf("add: %v", err)
		}
	}
	if ok != MaxPins || full != 2 {
		t.Fatalf("added %d, refused %d; want %d and 2", ok, full, MaxPins)
	}
	if got, _ := f.s.List(ctx, f.w1, f.u1); len(got) != MaxPins {
		t.Fatalf("pins = %d, want %d", len(got), MaxPins)
	}
}

// What a pin points at going takes the pin with it, and so does leaving the wallet.
func TestPinsGoWithTheirItem(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for _, in := range []Input{
		{Kind: KindAccount, AccountID: id(f.acc1)},
		{Kind: KindBudget, CategoryID: id(f.cat1)},
		{Kind: KindGoal, GoalID: id(f.goal1)},
		{Kind: KindReport, Report: "tab=cashflow"},
	} {
		if _, _, err := f.s.Add(ctx, f.w1, f.u1, in); err != nil {
			t.Fatalf("add %+v: %v", in, err)
		}
	}
	if _, _, err := f.s.Add(ctx, f.w1, f.u2, Input{Kind: KindGoal, GoalID: id(f.goal1)}); err != nil {
		t.Fatal(err)
	}
	for _, d := range []struct {
		q  string
		id int64
	}{
		{`DELETE FROM accounts WHERE id = ?`, f.acc1},
		{`DELETE FROM categories WHERE id = ?`, f.cat1},
		{`DELETE FROM goals WHERE id = ?`, f.goal1},
	} {
		if _, err := f.db.Exec(d.q, d.id); err != nil {
			t.Fatalf("%s: %v", d.q, err)
		}
	}
	got, err := f.s.List(ctx, f.w1, f.u1)
	if err != nil || len(got) != 1 || got[0].Kind != KindReport || got[0].Report != "tab=cashflow" {
		t.Fatalf("after deletes = %+v, %v; want the report alone", got, err)
	}
	if got, _ := f.s.List(ctx, f.w1, f.u2); len(got) != 0 {
		t.Fatalf("other user's goal pin survived its goal: %+v", got)
	}
	if _, err := f.db.Exec(`DELETE FROM wallet_members WHERE wallet_id = ? AND user_id = ?`, f.w1, f.u1); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := f.db.QueryRow(`SELECT COUNT(*) FROM dashboard_pins WHERE user_id = ? AND wallet_id = ?`, f.u1, f.w1).Scan(&n); err != nil || n != 0 {
		t.Fatalf("pins after leaving = %d, %v; want 0", n, err)
	}
}
