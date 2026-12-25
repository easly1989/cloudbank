package appsync

import "slices"

// Rows made offline take their ids from here (#986), far above the server's own:
// each table has a block of its own, so that a number says whose it is. All stay
// below 2^53, where JavaScript's numbers stop being exact.
const (
	FirstLocalID = int64(1) << 52
	blockSize    = int64(1) << 45
)

// blocks has the tables in the order of their blocks. A phone may hold numbers
// of any version of this list: only ever add at the end.
var blocks = []string{
	"wallets", "currencies", "exchange_rates", "accounts", "asset_valuations", "categories", "payees", "tags",
	"vehicles", "templates", "template_splits", "schedules", "assignments", "budgets", "goals", "goal_contributions",
	"goal_repeats", "dashboard_pins", "csv_mappings", "transactions", "splits", "transfers", "attachments",
	"duplicate_dismissals",
}

// Block is the first id a phone gives to its own rows of a table, or 0 for a
// table it makes none in. A phone sets sqlite_sequence to the one before.
func Block(table string) int64 {
	i := slices.Index(blocks, table)
	if i < 0 {
		return 0
	}
	return FirstLocalID + int64(i)*blockSize
}

// IsLocalID says whether n is a phone's own number, of whatever table.
func IsLocalID(n int64) bool { return n >= FirstLocalID && n < 2*FirstLocalID }

// InBlock says whether n is a phone's own number for a row of table.
func InBlock(table string, n int64) bool {
	first := Block(table)
	return first > 0 && n >= first && n < first+blockSize
}
