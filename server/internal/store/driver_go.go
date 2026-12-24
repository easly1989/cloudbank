//go:build !android && !cgo_sqlite

package store

import (
	"database/sql/driver"
	"net/url"

	"modernc.org/sqlite" // pure-Go driver, registered as "sqlite"
)

const driverName = "sqlite"

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("cb_lower", 1,
		func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			return lowerSQL(args[0]), nil
		})
	sqlite.MustRegisterCollationUtf8("cb_text", compareText)
}

// dataSource names the database file with CloudBank's standard pragmas.
func dataSource(dbPath string) string {
	return "file:" + dbPath + "?" + url.Values{
		"_pragma": {
			"journal_mode(WAL)",
			"foreign_keys(ON)",
			"busy_timeout(5000)",
			"synchronous(NORMAL)",
		},
	}.Encode()
}
