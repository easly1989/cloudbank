package transaction

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// moveFixture is a wallet with Checking and Savings in one currency.
func moveFixture(t *testing.T) (s *Service, q *db.Queries, raw *sql.DB, wid, here, there int64) {
	t.Helper()
	s, q, raw, wid, here = newMailReviewService(t)
	return s, q, raw, wid, here, addAccount(t, q, wid, here, "Savings")
}

func addAccount(t *testing.T, q *db.Queries, wid, like int64, name string) int64 {
	t.Helper()
	ctx := context.Background()
	a, err := q.GetAccount(ctx, like)
	if err != nil {
		t.Fatal(err)
	}
	b, err := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: wid, Name: name, Type: "savings", CurrencyID: a.CurrencyID, Position: 9})
	if err != nil {
		t.Fatal(err)
	}
	return b.ID
}

func addTxn(t *testing.T, s *Service, wid int64, in Input) int64 {
	t.Helper()
	if in.Date == "" {
		in.Date = "2026-03-01"
	}
	got, err := s.Create(context.Background(), wid, in)
	if err != nil {
		t.Fatal(err)
	}
	return got.ID
}

// link makes a transfer of two rows.
func link(t *testing.T, raw *sql.DB, from, to int64) {
	t.Helper()
	if _, err := raw.Exec(`INSERT INTO transfers (txn_from_id, txn_to_id) VALUES (?, ?)`, from, to); err != nil {
		t.Fatal(err)
	}
}

func TestMovingARowChangesOnlyItsAccount(t *testing.T) {
	s, q, raw, wid, _, _, hand := mergePair(t)
	ctx := context.Background()
	before, _ := q.GetTransaction(ctx, hand)
	there := addAccount(t, q, wid, before.AccountID, "Savings")

	if err := s.MoveToAccount(ctx, wid, hand, there, 0); err != nil {
		t.Fatal(err)
	}
	got, _ := q.GetTransaction(ctx, hand)
	want := before
	want.AccountID, want.UpdatedAt = there, got.UpdatedAt
	if got != want {
		t.Errorf("moved = %+v, want %+v", got, want)
	}
	if tags, _ := q.ListTransactionTags(ctx, hand); !slices.Equal(tags, []string{"games", "subscriptions"}) {
		t.Errorf("tags = %v", tags)
	}
	if att, mail := links(t, raw); att != hand || mail != hand {
		t.Errorf("receipt on %d, mail on %d, want both on %d", att, mail, hand)
	}
}

func TestMovingASplitKeepsItsLines(t *testing.T) {
	s, _, _, wid, here, there := moveFixture(t)
	ctx := context.Background()
	id := addTxn(t, s, wid, Input{AccountID: here, Amount: -1000, Splits: []Split{{Amount: -300, Memo: "a"}, {Amount: -700, Memo: "b"}}})
	if err := s.MoveToAccount(ctx, wid, id, there, 0); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Get(ctx, id); got.AccountID != there || len(got.Splits) != 2 {
		t.Errorf("moved = %+v", got)
	}
}

// The other side of a transfer may be reconciled: only the side that moves
// changes, and the two stay linked.
func TestMovingOneSideOfATransfer(t *testing.T) {
	s, q, raw, wid, here, there := moveFixture(t)
	ctx := context.Background()
	third := addAccount(t, q, wid, here, "Holiday")
	from := addTxn(t, s, wid, Input{AccountID: here, Amount: -500, Status: StatusReconciled})
	to := addTxn(t, s, wid, Input{AccountID: there, Amount: 500})
	link(t, raw, from, to)
	fromBefore, _ := q.GetTransaction(ctx, from)

	if err := s.MoveToAccount(ctx, wid, to, here, 0); !errors.Is(err, ErrMoveOtherSide) {
		t.Fatalf("onto the other side's account = %v, want ErrMoveOtherSide", err)
	}
	if err := s.MoveToAccount(ctx, wid, to, third, 0); err != nil {
		t.Fatal(err)
	}
	if got, _ := q.GetTransaction(ctx, from); got != fromBefore {
		t.Errorf("the other side = %+v, want it as it was", got)
	}
	if got, _ := s.Get(ctx, from); got.TransferAccountID == nil || *got.TransferAccountID != third {
		t.Errorf("the other side is linked to %v, want account %d", got.TransferAccountID, third)
	}
}

func TestAMoveIsRefused(t *testing.T) {
	s, q, raw, wid, here, there := moveFixture(t)
	ctx := context.Background()
	usd, err := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: wid, IsoCode: "USD", Name: "Dollar", Symbol: "$", DecimalChar: ".", FracDigits: 2, Rate: 1})
	if err != nil {
		t.Fatal(err)
	}
	foreign, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: wid, Name: "Dollars", Type: "checking", CurrencyID: usd.ID, Position: 3})
	closed := addAccount(t, q, wid, here, "Old")
	if _, err := raw.Exec(`UPDATE accounts SET closed = 1 WHERE id = ?`, closed); err != nil {
		t.Fatal(err)
	}
	w2, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	c2, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{WalletID: w2.ID, IsoCode: "EUR", Name: "Euro", FracDigits: 2, IsBase: 1, Rate: 1})
	elsewhere, _ := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: w2.ID, Name: "X", Type: "checking", CurrencyID: c2.ID})

	plain := addTxn(t, s, wid, Input{AccountID: here, Amount: -100})
	for name, tc := range map[string]struct {
		wallet, id, to int64
		want           error
	}{
		"the same account":     {wid, plain, here, ErrMoveSameAccount},
		"a closed account":     {wid, plain, closed, ErrMoveClosed},
		"another currency":     {wid, plain, foreign.ID, ErrMoveCurrency},
		"another wallet's":     {wid, plain, elsewhere.ID, ErrInvalidAccount},
		"no such account":      {wid, plain, 999, ErrInvalidAccount},
		"no such row":          {wid, 999, there, ErrNotFound},
		"a row of another one": {w2.ID, plain, elsewhere.ID, ErrNotFound},
	} {
		t.Run(name, func(t *testing.T) {
			before, _ := q.GetTransaction(ctx, tc.id)
			if err := s.MoveToAccount(ctx, tc.wallet, tc.id, tc.to, 0); !errors.Is(err, tc.want) {
				t.Errorf("err = %v, want %v", err, tc.want)
			}
			if after, _ := q.GetTransaction(ctx, tc.id); after != before {
				t.Errorf("the row changed: %+v", after)
			}
		})
	}
}

// The account a bank row leaves still counts its ref as imported, and only
// that one: moving on, or back, leaves no other trace.
func TestAMovedBankRowStaysImportedWhereItCameFrom(t *testing.T) {
	s, q, _, wid, here, there := moveFixture(t)
	ctx := context.Background()
	third := addAccount(t, q, wid, here, "Holiday")
	id := addTxn(t, s, wid, Input{AccountID: here, Amount: -100, ImportRef: "eb:1"})
	want := func(when string, a, b, c []string) {
		t.Helper()
		for acc, refs := range map[int64][]string{here: a, there: b, third: c} {
			if got := refsOf(t, q, acc); !slices.Equal(got, refs) {
				t.Errorf("%s: account %d has refs %v, want %v", when, acc, got, refs)
			}
		}
	}
	for _, step := range []struct {
		when string
		to   int64
		here []string
	}{
		{"moved", there, []string{"eb:1"}},
		{"moved on", third, []string{"eb:1"}},
		{"moved back", here, []string{}},
	} {
		if err := s.MoveToAccount(ctx, wid, id, step.to, 0); err != nil {
			t.Fatal(err)
		}
		want(step.when, step.here, []string{}, []string{})
	}
	byHand := addTxn(t, s, wid, Input{AccountID: here, Amount: -100})
	if err := s.MoveToAccount(ctx, wid, byHand, there, 0); err != nil {
		t.Fatal(err)
	}
	want("by hand", []string{}, []string{}, []string{})
}

// A reconciled row arrives as cleared, and another can be reconciled in its
// place: both and the move, or nothing.
func TestMovingAReconciledRow(t *testing.T) {
	s, q, _, wid, here, there := moveFixture(t)
	ctx := context.Background()
	is := func(when string, id, account, status int64) {
		t.Helper()
		if r, _ := q.GetTransaction(ctx, id); r.AccountID != account || r.Status != status {
			t.Errorf("%s: on account %d with status %d, want %d and %d", when, r.AccountID, r.Status, account, status)
		}
	}
	locked := addTxn(t, s, wid, Input{AccountID: here, Amount: -100, Status: StatusReconciled})
	for name, id := range map[string]int64{
		"itself":             locked,
		"another account":    addTxn(t, s, wid, Input{AccountID: there, Amount: -100}),
		"the opposite sign":  addTxn(t, s, wid, Input{AccountID: here, Amount: 100}),
		"already reconciled": addTxn(t, s, wid, Input{AccountID: here, Amount: -100, Status: StatusReconciled}),
		"no such row":        999,
	} {
		before, _ := q.GetTransaction(ctx, id)
		if err := s.MoveToAccount(ctx, wid, locked, there, id); !errors.Is(err, ErrReplacement) {
			t.Errorf("%s: err = %v, want ErrReplacement", name, err)
		}
		is(name, locked, here, StatusReconciled)
		if after, _ := q.GetTransaction(ctx, id); after != before {
			t.Errorf("%s: the replacement changed", name)
		}
	}
	good := addTxn(t, s, wid, Input{AccountID: here, Amount: -100})
	// The account refuses it: neither status may change either.
	if err := s.MoveToAccount(ctx, wid, locked, here, good); !errors.Is(err, ErrMoveSameAccount) {
		t.Errorf("to the same account: err = %v", err)
	}
	// The sender did not know that it is reconciled.
	var refused *reconciled.Refused
	if err := s.MoveToAccount(reconciled.WithLimit(ctx, wid, 0), wid, locked, there, good); !errors.As(err, &refused) {
		t.Errorf("not known to be reconciled: err = %v", err)
	}
	is("refused", locked, here, StatusReconciled)
	is("refused, the replacement", good, here, StatusNone)

	if err := s.MoveToAccount(reconciled.WithLimit(ctx, wid, 1), wid, locked, there, good); err != nil {
		t.Fatal(err)
	}
	is("moved", locked, there, StatusCleared)
	is("the replacement", good, here, StatusReconciled)

	// Not reconciled any more: the balance must not be fed twice.
	spare := addTxn(t, s, wid, Input{AccountID: there, Amount: -100})
	if err := s.MoveToAccount(ctx, wid, locked, here, spare); !errors.Is(err, ErrReplacement) {
		t.Errorf("not reconciled any more: err = %v", err)
	}
	is("not reconciled any more", spare, there, StatusNone)

	if err := s.MoveToAccount(ctx, wid, good, there, 0); err != nil {
		t.Fatal(err)
	}
	is("without another", good, there, StatusCleared)
}

// A merge takes the ref of a moved row along by the row, not by the account it is
// in now, and an undo gives back exactly what it took: another row can have the
// same ref for another account.
func TestMergingAMovedRowKeepsItsRef(t *testing.T) {
	s, q, _, wid, here, there := moveFixture(t)
	ctx := context.Background()
	third := addAccount(t, q, wid, here, "Holiday")
	keep := addTxn(t, s, wid, Input{AccountID: third, Amount: -100, ImportRef: "eb:1"})
	drop := addTxn(t, s, wid, Input{AccountID: here, Amount: -100, ImportRef: "eb:1"})
	for _, id := range []int64{keep, drop} {
		if err := s.MoveToAccount(ctx, wid, id, there, 0); err != nil {
			t.Fatal(err)
		}
	}
	is := func(when string, left, holiday int64) {
		t.Helper()
		for acc, id := range map[int64]int64{here: left, third: holiday} {
			rows, err := q.ListMergedImportRefs(ctx, acc)
			if err != nil || len(rows) != 1 || rows[0].TransactionID.Int64 != id {
				t.Errorf("%s: account %d has %+v (%v), want its ref on row %d", when, acc, rows, err, id)
			}
		}
	}
	is("moved", drop, keep)
	token, err := s.MergeRows(ctx, wid, keep, drop, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	is("merged", keep, keep)
	if err := s.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	is("undone", drop, keep)
	if err := s.Merge(ctx, wid, keep, drop); err != nil {
		t.Fatal(err)
	}
	is("merged on Review", keep, keep)
}

// An undo saved before the refs had their account gives them back all the same.
func TestUndoOfAnOlderMergeGivesItsRefsBack(t *testing.T) {
	s, q, raw, wid, here, _ := moveFixture(t)
	ctx := context.Background()
	keep := addTxn(t, s, wid, Input{AccountID: here, Amount: -100})
	drop := addTxn(t, s, wid, Input{AccountID: here, Amount: -100})
	if _, err := q.InsertMergedImportRef(ctx, db.InsertMergedImportRefParams{AccountID: here, ImportRef: "eb:old", TransactionID: nullID(&drop)}); err != nil {
		t.Fatal(err)
	}
	token, err := s.MergeRows(ctx, wid, keep, drop, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res, err := raw.Exec(`UPDATE transaction_merges SET undo = json_set(undo, '$.refs', json('["eb:old"]')) WHERE wallet_id = ?`, wid); err != nil {
		t.Fatal(err)
	} else if n, _ := res.RowsAffected(); n != 1 {
		t.Fatalf("%d undos changed, want 1", n)
	}
	if err := s.UndoMerge(ctx, wid, token); err != nil {
		t.Fatal(err)
	}
	if rows, err := q.ListMergedImportRefs(ctx, here); err != nil || len(rows) != 1 || rows[0].TransactionID != nullID(&drop) {
		t.Errorf("refs = %+v (%v), want the old one on row %d", rows, err, drop)
	}
}

// Another wallet's transaction answers for nothing here.
func TestAMovedRefNeedsTheRowsWallet(t *testing.T) {
	s, q, _, wid, here, there := moveFixture(t)
	ctx := context.Background()
	w2, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	id := addTxn(t, s, wid, Input{AccountID: there, Amount: -100})
	for wallet, want := range map[int64]int64{w2.ID: 0, wid: 1} {
		n, err := q.RecordMovedImportRef(ctx, db.RecordMovedImportRefParams{AccountID: here, ImportRef: "eb:1", TransactionID: id, WalletID: wallet})
		if err != nil || n != want {
			t.Errorf("wallet %d: %d recorded (%v), want %d", wallet, n, err, want)
		}
	}
}

// Importing the file again into the account it left would add such a row again.
func TestAnImportedRowWithoutARefIsFromFile(t *testing.T) {
	s, _, _, wid, here, there := moveFixture(t)
	for _, c := range []struct {
		origin, ref string
		want        bool
	}{
		{provenance.Import, "", true}, // a file on the import page, a HomeBank file or a backup
		{provenance.Import, "FIT1", false},
		{provenance.Bank, "", false},
		{"", "", false},
	} {
		ctx := provenance.WithOrigin(context.Background(), c.origin)
		row, err := s.Create(ctx, wid, Input{AccountID: here, Date: "2026-03-01", Amount: -100, ImportRef: c.ref})
		if err != nil {
			t.Fatal(err)
		}
		if err := s.MoveToAccount(ctx, wid, row.ID, there, 0); err != nil {
			t.Fatal(err)
		}
		got, err := s.Get(ctx, row.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.FromFile != c.want {
			t.Errorf("origin %q, ref %q: from a file = %v, want %v", c.origin, c.ref, got.FromFile, c.want)
		}
	}
}
