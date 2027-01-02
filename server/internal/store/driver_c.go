//go:build (android || phone) && cgo

package store

import (
	"database/sql"
	"net/url"
	"os"

	"github.com/mattn/go-sqlite3"
)

// Android kills an app that makes a system call outside its list, and the
// pure-Go SQLite makes some. The C one goes through Android's own C library.
// The phone tag gives the same build on any system, for the tests. Without cgo
// go-sqlite3 is a stub that fails only when it runs, so the build asks for it.
const driverName = "sqlite_c"

func init() {
	sql.Register(driverName, &sqlite3.SQLiteDriver{ConnectHook: func(c *sqlite3.SQLiteConn) error {
		if err := c.RegisterFunc("cb_lower", lowerSQL, true); err != nil {
			return err
		}
		return c.RegisterCollation("cb_text", compareText)
	}})
}

// dataSource names the database file with the pragmas of driver_go.go.
func dataSource(dbPath string) string {
	sync := "NORMAL"
	if os.Getenv("CB_SYNCHRONOUS") == "FULL" { // only to measure it (native/README.md)
		sync = "FULL"
	}
	return "file:" + dbPath + "?" + url.Values{
		"_journal_mode": {"WAL"},
		"_foreign_keys": {"on"},
		"_busy_timeout": {"5000"},
		"_synchronous":  {sync},
	}.Encode()
}
