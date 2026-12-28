//go:build (android || phone) && !windows

package phone

import (
	"testing"

	"github.com/easly1989/cloudbank/server/internal/backup"
)

func TestRoomKeepsSomeOfThePhoneFree(t *testing.T) {
	if err := room(t.TempDir(), 1); err != nil {
		t.Error(err)
	}
	if err := room(t.TempDir(), 1<<60); !backup.DiskFull(err) {
		t.Errorf("a file larger than the disk: %v", err)
	}
}
