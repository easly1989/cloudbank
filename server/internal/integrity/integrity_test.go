package integrity

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

func issueByType(issues []Issue, typ string) (Issue, bool) {
	for _, i := range issues {
		if i.Type == typ {
			return i, true
		}
	}
	return Issue{}, false
}

func TestCheckFindsSeededIssues(t *testing.T) {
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
		DecimalChar: ".", GroupChar: ",", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "A", Type: "bank", CurrencyID: cur.ID, Position: 1})
	income, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: w.ID, Name: "Salary", IsIncome: 1})

	// 1) split-sum mismatch: a split transaction whose splits don't add up.
	splitTxn, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-01", Amount: -100, IsSplit: 1,
	})
	_ = q.InsertSplit(ctx, db.InsertSplitParams{TransactionID: splitTxn.ID, Amount: -60, Position: 0})
	_ = q.InsertSplit(ctx, db.InsertSplitParams{TransactionID: splitTxn.ID, Amount: -30, Position: 1}) // sums to -90, not -100

	// 2) orphan transfer leg: a payment_mode 5 transaction with no transfers row.
	_, _ = q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-02", Amount: -50, PaymentMode: 5,
	})

	// 3) category-sign mismatch: income category with a negative amount.
	_, _ = q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-03", Amount: -200,
		CategoryID: sql.NullInt64{Int64: income.ID, Valid: true},
	})

	// 4) future-reconciled: reconciled (status 2) but dated far in the future.
	_, _ = q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: w.ID, AccountID: acc.ID, Date: "2099-01-01", Amount: 100, Status: 2,
	})

	s := NewService(st.Write())
	issues, err := s.Check(ctx, w.ID)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}

	for _, typ := range []string{TypeSplitSum, TypeOrphanTransfer, TypeCategorySign, TypeFutureReconciled} {
		iss, ok := issueByType(issues, typ)
		if !ok {
			t.Fatalf("issue %q not detected; got %+v", typ, issues)
		}
		if iss.Count != 1 {
			t.Fatalf("issue %q count = %d, want 1", typ, iss.Count)
		}
	}

	// Fixing future-reconciled downgrades it to cleared and clears the issue.
	n, err := s.Fix(ctx, w.ID, TypeFutureReconciled)
	if err != nil || n != 1 {
		t.Fatalf("Fix future_reconciled = (%d, %v), want (1, nil)", n, err)
	}
	issues2, _ := s.Check(ctx, w.ID)
	if _, ok := issueByType(issues2, TypeFutureReconciled); ok {
		t.Fatalf("future_reconciled still present after fix: %+v", issues2)
	}

	// A non-fixable type returns an error.
	if _, err := s.Fix(ctx, w.ID, TypeSplitSum); err == nil {
		t.Fatalf("expected an error fixing a non-fixable type")
	}
}

func TestCheckCleanWallet(t *testing.T) {
	st, _ := store.Open(t.TempDir())
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Clean"})

	issues, err := s(st).Check(ctx, w.ID)
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if len(issues) != 0 {
		t.Fatalf("clean wallet has issues: %+v", issues)
	}
}

func s(st *store.Store) *Service { return NewService(st.Write()) }

// Resolve (#958): flip and ignore act on the type's reported rows of the
// wallet only; ignored rows leave the count and come back on unignore.
func TestResolve(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()

	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	other, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ".", GroupChar: ",", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "A", Type: "bank", CurrencyID: cur.ID, Position: 1})
	food, _ := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: w.ID, Name: "Food"})
	cat := sql.NullInt64{Int64: food.ID, Valid: true}
	// Two expense-category rows with a positive amount, and one that is fine.
	a, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-01", Amount: 500, CategoryID: cat})
	b, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-02", Amount: 700, CategoryID: cat})
	ok, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-03", Amount: -100, CategoryID: cat})

	svc := s(st)
	signIssue := func() Issue {
		t.Helper()
		issues, err := svc.Check(ctx, w.ID)
		if err != nil {
			t.Fatalf("Check: %v", err)
		}
		iss, _ := issueByType(issues, TypeCategorySign)
		return iss
	}
	if iss := signIssue(); iss.Count != 2 || len(iss.Rows) != 2 || iss.Rows[0].ID != b.ID || iss.Rows[0].CategoryName != "Food" {
		t.Fatalf("category_sign = %+v, want rows b, a", iss)
	}

	// Refused: unknown type or action, no ids, flip on another type, an id
	// of another wallet or none, a row without the problem.
	for _, c := range []struct {
		typ, action string
		ids         []int64
		want        error
	}{
		{"nope", ActionIgnore, []int64{a.ID}, ErrInvalid},
		{TypeCategorySign, "delete", []int64{a.ID}, ErrInvalid},
		{TypeCategorySign, ActionFlip, nil, ErrInvalid},
		{TypeSplitSum, ActionFlip, []int64{a.ID}, ErrInvalid},
		{TypeCategorySign, ActionIgnore, []int64{a.ID, 999999}, ErrNotFound},
		{TypeCategorySign, ActionFlip, []int64{ok.ID}, ErrNotApplicable},
		{TypeSplitSum, ActionIgnore, []int64{a.ID}, ErrNotApplicable},
	} {
		if _, err := svc.Resolve(ctx, w.ID, c.typ, c.action, c.ids); !errors.Is(err, c.want) {
			t.Errorf("Resolve(%s, %s, %v) = %v, want %v", c.typ, c.action, c.ids, err, c.want)
		}
	}
	if _, err := svc.Resolve(ctx, other.ID, TypeCategorySign, ActionIgnore, []int64{a.ID}); !errors.Is(err, ErrNotFound) {
		t.Errorf("ignore from another wallet = %v, want ErrNotFound", err)
	}

	// A row paired in a transfer is not reported, whatever its payment mode.
	leg, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-04", Amount: 900, CategoryID: cat})
	out, _ := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2026-01-04", Amount: -900})
	if iss := signIssue(); iss.Count != 3 {
		t.Fatalf("before the pairing = %+v, want 3 rows", iss)
	}
	if _, err := q.InsertTransfer(ctx, db.InsertTransferParams{TxnFromID: out.ID, TxnToID: leg.ID}); err != nil {
		t.Fatal(err)
	}
	if iss := signIssue(); iss.Count != 2 {
		t.Fatalf("with a paired leg = %+v, want 2 rows", iss)
	}

	// Ignore a: it leaves the count and is listed as set aside.
	if n, err := svc.Resolve(ctx, w.ID, TypeCategorySign, ActionIgnore, []int64{a.ID}); err != nil || n != 1 {
		t.Fatalf("ignore = (%d, %v)", n, err)
	}
	if iss := signIssue(); iss.Count != 1 || iss.IgnoredCount != 1 || iss.Ignored[0].ID != a.ID {
		t.Fatalf("after ignore = %+v", iss)
	}

	if _, err := svc.Resolve(ctx, w.ID, TypeCategorySign, ActionFlip, []int64{a.ID}); !errors.Is(err, ErrNotApplicable) {
		t.Errorf("flip a row set aside = %v, want ErrNotApplicable", err)
	}

	// Flip b, named twice: it flips once and leaves the problem.
	if n, err := svc.Resolve(ctx, w.ID, TypeCategorySign, ActionFlip, []int64{b.ID, b.ID}); err != nil || n != 1 {
		t.Fatalf("flip = (%d, %v)", n, err)
	}
	got, _ := q.GetTransaction(ctx, b.ID)
	if got.Amount != -700 {
		t.Fatalf("flipped amount = %d, want -700", got.Amount)
	}
	if iss := signIssue(); iss.Count != 0 || iss.IgnoredCount != 1 {
		t.Fatalf("after flip = %+v, want only the set-aside row", iss)
	}

	// Unignore brings a back.
	if n, err := svc.Resolve(ctx, w.ID, TypeCategorySign, ActionUnignore, []int64{a.ID}); err != nil || n != 1 {
		t.Fatalf("unignore = (%d, %v)", n, err)
	}
	if iss := signIssue(); iss.Count != 1 || iss.IgnoredCount != 0 {
		t.Fatalf("after unignore = %+v", iss)
	}
}

// The automatic fix leaves the rows set aside as they are, and an issue details
// only its newest rows while its counts cover them all (#958).
func TestFixSkipsSetAsideAndRowsAreCapped(t *testing.T) {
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
		DecimalChar: ".", GroupChar: ",", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w.ID, Name: "A", Type: "bank", CurrencyID: cur.ID, Position: 1})
	var ids []int64
	for range maxRows + 2 {
		r, err := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: w.ID, AccountID: acc.ID, Date: "2099-01-01", Amount: -100, Status: 2})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, r.ID)
	}
	svc := s(st)
	if _, err := svc.Resolve(ctx, w.ID, TypeFutureReconciled, ActionIgnore, ids[:1]); err != nil {
		t.Fatal(err)
	}
	issues, err := svc.Check(ctx, w.ID)
	if err != nil {
		t.Fatal(err)
	}
	iss, _ := issueByType(issues, TypeFutureReconciled)
	if iss.Count != maxRows+1 || len(iss.IDs) != maxRows+1 || len(iss.Rows) != maxRows || iss.Rows[0].ID != ids[len(ids)-1] {
		t.Fatalf("count %d, ids %d, rows %d; want %d, %d, %d newest first", iss.Count, len(iss.IDs), len(iss.Rows), maxRows+1, maxRows+1, maxRows)
	}
	if n, err := svc.Fix(ctx, w.ID, TypeFutureReconciled); err != nil || n != maxRows+1 {
		t.Fatalf("Fix = (%d, %v), want %d", n, err, maxRows+1)
	}
	if got, _ := q.GetTransaction(ctx, ids[0]); got.Status != 2 {
		t.Errorf("the row set aside has status %d, want it still reconciled", got.Status)
	}
}
