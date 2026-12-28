//go:build android || phone

package store

import (
	"errors"
	"fmt"
	"syscall"
	"testing"
)

// A phone that is full, or whose disk fails, is not a broken file: SQLite says
// "disk I/O error" for both, and only the system's own error tells them apart.
func TestATroubledPhoneIsNoDamagedDatabase(t *testing.T) {
	for err, want := range map[error]bool{
		fmt.Errorf("disk I/O error: %w", syscall.ENOSPC): false,
		errors.New("database or disk is full"):           false,
		errors.New("disk I/O error"):                     true,
		errors.New("database disk image is malformed"):   true,
	} {
		if got := errors.Is(damaged(err), ErrDamaged); got != want {
			t.Errorf("%v: damaged is %v", err, got)
		}
	}
}
