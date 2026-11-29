package store

import (
	"database/sql/driver"
	"strings"
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
	"modernc.org/sqlite"
)

// SQLite's own lower() and NOCASE fold ASCII only, so "È" does not find "è"
// and accented names sort after "z". The register searches and sorts in SQL
// (#844), and has to match what the browser did with toLowerCase and
// localeCompare, so CloudBank gives SQLite two of Go's:
//
//   - cb_lower(text): Unicode lower case, for a case-blind search;
//   - COLLATE cb_text: Unicode collation order, for sorting by a name.
//
// The driver registers them on every connection it opens.

// collators hands out a collator per call: a collate.Collator keeps state
// between comparisons, and connections compare at the same time.
var collators = sync.Pool{New: func() any { return collate.New(language.Und) }}

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("cb_lower", 1,
		func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			switch v := args[0].(type) {
			case nil:
				return nil, nil
			case string:
				return strings.ToLower(v), nil
			case []byte:
				return strings.ToLower(string(v)), nil
			default:
				return v, nil
			}
		})
	sqlite.MustRegisterCollationUtf8("cb_text", func(a, b string) int {
		c := collators.Get().(*collate.Collator)
		defer collators.Put(c)
		return c.CompareString(a, b)
	})
}
