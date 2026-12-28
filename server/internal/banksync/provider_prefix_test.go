package banksync

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Review must know every provider's ref prefix: a reconciled row the sync only
// matched has nothing else that says the bank reconciled it (#996). A new
// provider goes into ListReconciledBankSyncIDs.
func TestReviewKnowsEveryProviderPrefix(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var code strings.Builder
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		code.Write(b)
	}
	query, err := os.ReadFile("../store/queries/review.sql")
	if err != nil {
		t.Fatal(err)
	}
	providers := regexp.MustCompile(`\bprovider\w+\s*=\s*"(\w+)"`).FindAllStringSubmatch(code.String(), -1)
	if len(providers) < 3 {
		t.Fatalf("providers found = %d, want at least 3", len(providers))
	}
	for _, p := range providers {
		if !strings.Contains(code.String(), `"`+p[1]+`:`) {
			t.Errorf("provider %s does not start its refs with %q", p[1], p[1]+":")
		}
		if !strings.Contains(string(query), "import_ref LIKE '"+p[1]+":%'") {
			t.Errorf("ListReconciledBankSyncIDs does not know the refs of %s", p[1])
		}
	}
}
