package transaction

import (
	"context"
	"errors"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Review's merge deletes the dropped row, so it refuses a reconciled one, and a
// transfer whose other side is reconciled: that side would go with it (#999).
// Keeping the reconciled row is fine: it stays as it is.
func TestReviewMergeNeverDeletesAReconciledRow(t *testing.T) {
	tests := []struct {
		name       string
		keep, drop int
		leg        int // the status of the dropped row's other side; -1 when it is no transfer
		want       error
	}{
		{"the dropped row is reconciled", StatusCleared, StatusReconciled, -1, ErrMergeReconciled},
		{"both are", StatusReconciled, StatusReconciled, -1, ErrMergeReconciled},
		{"the dropped transfer's other side is", StatusNone, StatusNone, StatusReconciled, ErrMergeReconciled},
		{"only the kept row is", StatusReconciled, StatusCleared, -1, nil},
		{"none is", StatusCleared, StatusNone, StatusCleared, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, q, wid, acc := newTestService(t)
			ctx := context.Background()
			create := func(account int64, amount int64, status int) int64 {
				t.Helper()
				tx, err := s.Create(ctx, wid, Input{AccountID: account, Date: "2026-05-01", Amount: amount, Status: status})
				if err != nil {
					t.Fatalf("create: %v", err)
				}
				return tx.ID
			}
			keep := create(acc, -4000, tt.keep)
			drop := create(acc, -4000, tt.drop)
			ids := []int64{keep, drop}
			var leg, transfer int64
			if tt.leg >= 0 {
				first, err := q.GetAccount(ctx, acc)
				if err != nil {
					t.Fatal(err)
				}
				other, err := q.InsertAccount(ctx, db.InsertAccountParams{
					WalletID: wid, Name: "Savings", Type: "savings", CurrencyID: first.CurrencyID, Position: 2,
				})
				if err != nil {
					t.Fatal(err)
				}
				leg = create(other.ID, 4000, tt.leg)
				tr, err := q.InsertTransfer(ctx, db.InsertTransferParams{TxnFromID: drop, TxnToID: leg})
				if err != nil {
					t.Fatal(err)
				}
				transfer = tr.ID
				ids = append(ids, leg)
			}

			// What the page goes by to turn the button off beforehand.
			rev, err := s.Review(ctx, wid)
			if err != nil {
				t.Fatalf("review: %v", err)
			}
			pairs := rev.Duplicates
			for _, p := range rev.ProbablyFine {
				pairs = append(pairs, p.DuplicatePair)
			}
			if len(pairs) != 1 {
				t.Fatalf("pairs = %+v, want one", pairs)
			}
			for _, p := range pairs {
				for _, side := range []ReviewTxn{p.A, p.B} {
					var wantTransfer, wantLeg int64
					if side.ID == drop {
						wantTransfer = transfer
						if tt.leg == StatusReconciled {
							wantLeg = leg
						}
					}
					id := func(p *int64) int64 {
						if p == nil {
							return 0
						}
						return *p
					}
					if id(side.TransferID) != wantTransfer || id(side.TransferReconciledID) != wantLeg {
						t.Errorf("transaction %d: transfer %d, reconciled leg %d, want %d and %d",
							side.ID, id(side.TransferID), id(side.TransferReconciledID), wantTransfer, wantLeg)
					}
				}
			}

			if err := s.Merge(ctx, wid, keep, drop); !errors.Is(err, tt.want) {
				t.Fatalf("merge = %v, want %v", err, tt.want)
			}
			for _, id := range ids {
				_, err := s.Get(ctx, id)
				if gone := tt.want == nil && id != keep; gone != errors.Is(err, ErrNotFound) {
					t.Errorf("transaction %d after the merge: %v, want deleted = %v", id, err, gone)
				}
			}
			if got, err := s.Get(ctx, keep); err != nil || got.Status != tt.keep || got.Amount != -4000 || got.Date != "2026-05-01" {
				t.Errorf("the kept row = %+v (%v), want it unchanged", got, err)
			}
		})
	}
}
