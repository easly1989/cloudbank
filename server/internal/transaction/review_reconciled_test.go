package transaction

import (
	"context"
	"testing"
)

// Two entries both checked against a statement are not duplicates (#996): the
// bank had both. With one of them not reconciled the pair is still suggested.
func TestReconciledPairsAreNotDuplicates(t *testing.T) {
	tests := []struct {
		name          string
		first, second int
		want          int
	}{
		{"both reconciled", StatusReconciled, StatusReconciled, 0},
		{"the first reconciled", StatusReconciled, StatusCleared, 1},
		{"the second reconciled", StatusNone, StatusReconciled, 1},
		{"both cleared", StatusCleared, StatusCleared, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, _, wid, acc := newTestService(t)
			ctx := context.Background()
			for _, in := range []Input{
				{AccountID: acc, Date: "2026-05-01", Amount: -4000, Status: tt.first},
				{AccountID: acc, Date: "2026-05-02", Amount: -4000, Status: tt.second},
			} {
				if _, err := s.Create(ctx, wid, in); err != nil {
					t.Fatalf("create: %v", err)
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
