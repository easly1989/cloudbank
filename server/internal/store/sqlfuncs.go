package store

import (
	"strings"
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// SQLite's own lower() and NOCASE fold ASCII only, so "È" does not find "è"
// and accented names sort after "z". The register searches and sorts in SQL
// (#844), and has to match what the browser did with toLowerCase and
// localeCompare, so CloudBank gives SQLite two of Go's:
//
//   - cb_lower(text): Unicode lower case, for a case-blind search;
//   - COLLATE cb_text: Unicode collation order, for sorting by a name.
//
// The driver registers them on every connection it opens (driver_*.go).

// collators hands out a collator per call: a collate.Collator keeps state
// between comparisons, and connections compare at the same time.
var collators = sync.Pool{New: func() any { return collate.New(language.Und) }}

// lowerSQL is cb_lower.
func lowerSQL(arg any) any {
	switch v := arg.(type) {
	case string:
		return strings.ToLower(v)
	case []byte:
		if v == nil { // how the C driver passes NULL
			return nil
		}
		return strings.ToLower(string(v))
	default:
		return v
	}
}

// compareText is cb_text.
func compareText(a, b string) int {
	c := collators.Get().(*collate.Collator)
	defer collators.Put(c)
	return c.CompareString(a, b)
}
