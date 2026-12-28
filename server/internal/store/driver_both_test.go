//go:build phone

package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"slices"
	"testing"

	_ "modernc.org/sqlite" // the driver of the other builds; only this test has both
)

// A database moves between a server, on the Go SQLite, and a phone, on the C
// one. Each opens what the other left: the files of a server that was killed,
// with the last writes still in the WAL, and then a backup.
func TestDatabaseMovesBetweenDrivers(t *testing.T) {
	openGo := func(t *testing.T, dir string) *Store {
		t.Helper()
		path := filepath.Join(dir, "cloudbank.db")
		db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=foreign_keys(ON)")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = db.Close() })
		db.SetMaxOpenConns(1)
		if err := migrate(db); err != nil {
			t.Fatal(err)
		}
		return &Store{read: db, write: db, path: path}
	}
	same := func(t *testing.T, a, b *Store) {
		t.Helper()
		if got := texts(t, b.Read(), `PRAGMA integrity_check`); !slices.Equal(got, []string{"ok"}) {
			t.Fatalf("integrity check: %v", got)
		}
		if n := number(t, b, `SELECT COUNT(*) FROM pragma_foreign_key_check`); n != 0 {
			t.Errorf("%d rows without their parent", n)
		}
		for _, table := range texts(t, a.Read(), `SELECT name FROM sqlite_master WHERE type = 'table'`) {
			if table == "sync_epochs" { // Open adds one
				continue
			}
			cols := columnsOf(t, a, table)
			if want, got := rowsOf(t, a, table, cols), rowsOf(t, b, table, cols); !slices.Equal(want, got) {
				t.Errorf("%s:\n  had  %q\n  has  %q", table, want, got)
			}
		}
	}
	for name, open := range map[string][2]func(*testing.T, string) *Store{
		"Go to C and back": {openGo, reopen},
		"C to Go and back": {reopen, openGo},
	} {
		t.Run(name, func(t *testing.T) {
			dir, moved := t.TempDir(), t.TempDir()
			a := open[0](t, dir)
			mustExec(t, a, `INSERT INTO users (id, username, password_hash) VALUES (1, 'zoë €', 'x'), (2, 'bob', 'x')`)
			seedWallet(t, a, 1)
			if wal, err := os.Stat(a.path + "-wal"); err != nil || wal.Size() == 0 {
				t.Fatalf("nothing in the WAL: %v", err)
			}
			if err := os.CopyFS(moved, os.DirFS(dir)); err != nil {
				t.Fatal(err)
			}
			b := open[1](t, moved)
			same(t, a, b)
			seedWallet(t, b, 2)
			same(t, b, open[0](t, backUp(t, b)))
		})
	}
}
