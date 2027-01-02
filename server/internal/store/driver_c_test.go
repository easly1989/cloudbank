//go:build (android || phone) && cgo

package store

import (
	"slices"
	"testing"
)

func TestFullSyncWhenAskedFor(t *testing.T) {
	t.Setenv("CB_SYNCHRONOUS", "FULL")
	s := newTestStore(t)
	if got := texts(t, s.Write(), `PRAGMA synchronous`); !slices.Equal(got, []string{"2"}) {
		t.Errorf("synchronous = %v, want 2", got)
	}
}
