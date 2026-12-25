package appsync

import (
	"hash/crc32"
	"strings"
	"testing"
)

// A phone keeps numbers for as long as it is linked: a table never changes its
// block. For a new table, add it at the end and its line here.
func TestBlocksNeverMove(t *testing.T) {
	const tables, sum = 24, uint32(3498476671)
	if len(blocks) < tables || crc32.ChecksumIEEE([]byte(strings.Join(blocks[:tables], " "))) != sum {
		t.Errorf("the first %d blocks changed: %d", tables, crc32.ChecksumIEEE([]byte(strings.Join(blocks[:min(tables, len(blocks))], " "))))
	}
	if FirstLocalID != 4503599627370496 || Block("wallets") != FirstLocalID || Block("currencies") != 4538783999459328 || Block("users") != 0 {
		t.Errorf("blocks start at %d, %d", Block("wallets"), Block("currencies"))
	}
	seen := map[string]bool{}
	for _, table := range blocks {
		first := Block(table)
		if seen[table] || !InBlock(table, first) || InBlock(table, first-1) || !InBlock(table, first+blockSize-1) || InBlock(table, first+blockSize) || first+blockSize > 1<<53 {
			t.Errorf("%s: its block is not its own", table)
		}
		seen[table] = true
	}
	if InBlock("users", 0) || IsLocalID(FirstLocalID-1) || IsLocalID(1<<53) {
		t.Error("a number of nobody's is one")
	}
	// Each record a phone can make has one.
	for _, tbl := range Tables {
		if tbl.Name == tbl.Record && tbl.Wallet != "" && !seen[tbl.Name] {
			t.Errorf("%s has no block", tbl.Name)
		}
	}
}
