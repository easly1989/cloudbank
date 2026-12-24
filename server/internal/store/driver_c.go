//go:build android || cgo_sqlite

package store

import (
	"database/sql"
	"net/url"

	"github.com/mattn/go-sqlite3"
)

// Android kills an app that makes a system call outside its list, and the
// pure-Go SQLite makes some. The C one goes through Android's own C library.
// The cgo_sqlite tag runs the tests with it on any system.
const driverName = "sqlite_c"

func init() {
	sql.Register(driverName, &sqlite3.SQLiteDriver{ConnectHook: func(c *sqlite3.SQLiteConn) error {
		if err := c.RegisterFunc("cb_lower", lowerSQL, true); err != nil {
			return err
		}
		return c.RegisterCollation("cb_text", compareText)
	}})
}

// dataSource names the database file with CloudBank's standard pragmas.
func dataSource(dbPath string) string {
	return "file:" + dbPath + "?" + url.Values{
		"_journal_mode": {"WAL"},
		"_foreign_keys": {"on"},
		"_busy_timeout": {"5000"},
		"_synchronous":  {"NORMAL"},
	}.Encode()
}
