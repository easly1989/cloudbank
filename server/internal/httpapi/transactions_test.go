package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// makeAccount sets up admin + wallet (EUR base) + an account, returning the
// wallet id and account id.
func makeAccount(t *testing.T, c *testClient) (int64, int64) {
	t.Helper()
	wid := createWalletWithBase(t, c, "EUR")
	acc := decodeAccount(t, c.do(http.MethodPost,
		"/api/v1/wallets/"+strconv.FormatInt(wid, 10)+"/accounts",
		map[string]any{"name": "Checking", "type": "checking"}, true))
	return wid, acc.ID
}

func decodeTxn(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	defer resp.Body.Close()
	var m map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		t.Fatalf("decode transaction: %v", err)
	}
	return m
}

// Without an accountId the list is the wallet's latest transactions across
// all its accounts, up to the to date, and never another wallet's (#814).
func TestListLatestAcrossWallet(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"
	acc2 := decodeAccount(t, c.do(http.MethodPost, base+"/accounts",
		map[string]any{"name": "Savings", "type": "savings"}, true)).ID
	for _, tx := range []map[string]any{
		{"accountId": acc, "date": "2026-01-10", "amount": -100},
		{"accountId": acc2, "date": "2026-01-12", "amount": -200},
		{"accountId": acc, "date": "2026-01-11", "amount": -300},
		{"accountId": acc2, "date": "2026-02-01", "amount": -400},
	} {
		c.do(http.MethodPost, txns, tx, true).Body.Close()
	}
	other := "/api/v1/wallets/" + strconv.FormatInt(createWalletWithBase(t, c, "EUR"), 10)
	oacc := decodeAccount(t, c.do(http.MethodPost, other+"/accounts",
		map[string]any{"name": "Other", "type": "checking"}, true)).ID
	c.do(http.MethodPost, other+"/transactions",
		map[string]any{"accountId": oacc, "date": "2026-01-15", "amount": -999}, true).Body.Close()

	resp := c.do(http.MethodGet, txns+"?limit=2&to=2026-01-31", nil, false)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("latest = %d, want 200", resp.StatusCode)
	}
	var list struct {
		Transactions []map[string]any `json:"transactions"`
		Total        int64            `json:"total"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&list); err != nil {
		t.Fatal(err)
	}
	var amounts []float64
	for _, tx := range list.Transactions {
		amounts = append(amounts, tx["amount"].(float64))
	}
	if !slices.Equal(amounts, []float64{-200, -300}) || list.Total != 2 {
		t.Fatalf("latest = %v total %d, want [-200 -300] total 2", amounts, list.Total)
	}

	bad := c.do(http.MethodGet, txns+"?to=31/01/2026", nil, false)
	bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad to = %d, want 400", bad.StatusCode)
	}
}

func TestTransactionCrud(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"

	cat := decodeCategory(t, c.do(http.MethodPost, base+"/categories", map[string]any{"name": "Food"}, true))

	resp := c.do(http.MethodPost, txns, map[string]any{
		"accountId": acc, "date": "2026-01-15", "amount": -5000, "paymentMode": 3, "status": 1,
		"categoryId": cat.ID, "memo": "lunch", "tags": []string{"food", "cash"},
	}, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create txn = %d, want 201", resp.StatusCode)
	}
	tx := decodeTxn(t, resp)
	id := int64(tx["id"].(float64))
	if tags, ok := tx["tags"].([]any); !ok || len(tags) != 2 {
		t.Fatalf("tags = %v", tx["tags"])
	}

	// List for the account.
	lresp := c.do(http.MethodGet, txns+"?accountId="+strconv.FormatInt(acc, 10), nil, false)
	defer lresp.Body.Close()
	var list struct {
		Transactions []map[string]any `json:"transactions"`
		Total        int64            `json:"total"`
	}
	_ = json.NewDecoder(lresp.Body).Decode(&list)
	if list.Total != 1 || len(list.Transactions) != 1 {
		t.Fatalf("list = %+v", list)
	}

	// Get + update + delete.
	if r := c.do(http.MethodGet, txns+"/"+strconv.FormatInt(id, 10), nil, false); r.StatusCode != http.StatusOK {
		t.Fatalf("get = %d", r.StatusCode)
	}
	uresp := c.do(http.MethodPatch, txns+"/"+strconv.FormatInt(id, 10), map[string]any{
		"accountId": acc, "date": "2026-01-16", "amount": -6000, "tags": []string{"food"},
	}, true)
	if uresp.StatusCode != http.StatusOK {
		t.Fatalf("update = %d", uresp.StatusCode)
	}
	if u := decodeTxn(t, uresp); int64(u["amount"].(float64)) != -6000 {
		t.Fatalf("updated amount = %v", u["amount"])
	}
	if r := c.do(http.MethodDelete, txns+"/"+strconv.FormatInt(id, 10), nil, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("delete = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Tags endpoint returns the wallet's tags.
	tresp := c.do(http.MethodGet, base+"/tags", nil, false)
	defer tresp.Body.Close()
	var tags []string
	_ = json.NewDecoder(tresp.Body).Decode(&tags)
	if len(tags) != 2 {
		t.Fatalf("wallet tags = %v, want 2", tags)
	}
}

func TestTransactionSplitMismatchRejected(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	resp := c.do(http.MethodPost, "/api/v1/wallets/"+strconv.FormatInt(wid, 10)+"/transactions", map[string]any{
		"accountId": acc, "date": "2026-01-15", "amount": -10000,
		"splits": []map[string]any{{"amount": -6000}, {"amount": -3000}},
	}, true)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("split mismatch = %d, want 400", resp.StatusCode)
	}
}

func TestTransactionDuplicateCheck(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	txns := "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/transactions"
	c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-15", "amount": -5000}, true).Body.Close()

	resp := c.do(http.MethodGet, txns+"/duplicates?accountId="+strconv.FormatInt(acc, 10)+"&date=2026-01-16&amount=-5000", nil, false)
	defer resp.Body.Close()
	var dups []map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&dups)
	if len(dups) != 1 {
		t.Fatalf("duplicates = %d, want 1", len(dups))
	}
}

func TestTransactionRegisterAndStatus(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"

	// Insert out of date order; the register must order by (date, id).
	c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-10", "amount": 10000}, true).Body.Close()
	c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-05", "amount": -3000}, true).Body.Close()
	last := decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-10", "amount": 2000}, true))
	lastID := int64(last["id"].(float64))

	resp := c.do(http.MethodGet, txns+"/register?accountId="+strconv.FormatInt(acc, 10), nil, false)
	defer resp.Body.Close()
	var reg struct {
		Rows []struct {
			ID             int64 `json:"id"`
			Date           string
			RunningBalance int64 `json:"runningBalance"`
		} `json:"rows"`
		Summary struct {
			Bank, Today, Future int64
		} `json:"summary"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&reg); err != nil {
		t.Fatalf("decode register: %v", err)
	}
	if len(reg.Rows) != 3 {
		t.Fatalf("rows = %d, want 3", len(reg.Rows))
	}
	if reg.Rows[0].Date != "2026-01-05" || reg.Rows[0].RunningBalance != -3000 {
		t.Fatalf("row 0 = %+v", reg.Rows[0])
	}
	if reg.Rows[2].RunningBalance != 9000 || reg.Summary.Future != 9000 {
		t.Fatalf("final balance = %d / future = %d, want 9000", reg.Rows[2].RunningBalance, reg.Summary.Future)
	}

	// Inline status toggle.
	sresp := c.do(http.MethodPatch, txns+"/"+strconv.FormatInt(lastID, 10)+"/status", map[string]any{"status": 2}, true)
	if sresp.StatusCode != http.StatusNoContent {
		t.Fatalf("set status = %d, want 204", sresp.StatusCode)
	}
	sresp.Body.Close()
	got := decodeTxn(t, c.do(http.MethodGet, txns+"/"+strconv.FormatInt(lastID, 10), nil, false))
	if int64(got["status"].(float64)) != 2 {
		t.Fatalf("status after toggle = %v, want 2", got["status"])
	}
}

func TestTransactionBulkEdit(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"

	a := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-15", "amount": -100}, true))["id"].(float64))
	b := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-16", "amount": -200}, true))["id"].(float64))

	resp := c.do(http.MethodPost, txns+"/bulk", map[string]any{"ids": []int64{a, b}, "field": "status", "value": 2}, true)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bulk = %d, want 200", resp.StatusCode)
	}
	var out struct {
		Updated int `json:"updated"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if out.Updated != 2 {
		t.Fatalf("updated = %d, want 2", out.Updated)
	}
	got := decodeTxn(t, c.do(http.MethodGet, txns+"/"+strconv.FormatInt(a, 10), nil, false))
	if int64(got["status"].(float64)) != 2 {
		t.Fatalf("status = %v, want 2", got["status"])
	}

	// Unknown field → 400.
	bad := c.do(http.MethodPost, txns+"/bulk", map[string]any{"ids": []int64{a}, "field": "nope"}, true)
	defer bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad field = %d, want 400", bad.StatusCode)
	}
}

func TestTransactionBulkDelete(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"

	a := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-02-01", "amount": -100}, true))["id"].(float64))
	b := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-02-02", "amount": -200}, true))["id"].(float64))

	resp := c.do(http.MethodPost, txns+"/bulk-delete", map[string]any{"ids": []int64{a, b}}, true)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bulk-delete = %d, want 200", resp.StatusCode)
	}
	var out struct {
		Deleted int `json:"deleted"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if out.Deleted != 2 {
		t.Fatalf("deleted = %d, want 2", out.Deleted)
	}
	g := c.do(http.MethodGet, txns+"/"+strconv.FormatInt(a, 10), nil, false)
	g.Body.Close()
	if g.StatusCode != http.StatusNotFound {
		t.Fatalf("after delete, GET = %d, want 404", g.StatusCode)
	}

	// Empty ids → 400.
	bad := c.do(http.MethodPost, txns+"/bulk-delete", map[string]any{"ids": []int64{}}, true)
	bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty ids = %d, want 400", bad.StatusCode)
	}
}

func TestTransactionBulkCategorize(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"
	id := func(path string, body map[string]any) int64 {
		t.Helper()
		return int64(decodeTxn(t, c.do(http.MethodPost, path, body, true))["id"].(float64))
	}
	a := id(txns, map[string]any{"accountId": acc, "date": "2026-03-01", "amount": -100})
	cat := id(base+"/categories", map[string]any{"name": "Food"})
	payee := id(base+"/payees", map[string]any{"name": "Shop"})

	resp := c.do(http.MethodPost, txns+"/bulk-categorize", map[string]any{"rows": []map[string]any{{"id": a, "payeeId": payee, "categoryId": cat}}}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bulk-categorize = %d, want 200", resp.StatusCode)
	}
	got := decodeTxn(t, c.do(http.MethodGet, txns+"/"+strconv.FormatInt(a, 10), nil, false))
	if got["categoryId"] != float64(cat) || got["payeeId"] != float64(payee) {
		t.Fatalf("after = %v/%v, want %d/%d", got["categoryId"], got["payeeId"], cat, payee)
	}
	bad := c.do(http.MethodPost, txns+"/bulk-categorize", map[string]any{"rows": []any{}}, true)
	bad.Body.Close()
	if bad.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty rows = %d, want 400", bad.StatusCode)
	}
}

func TestTransactionBulkTags(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txns := base + "/transactions"

	a := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-03-01", "amount": -100}, true))["id"].(float64))
	b := int64(decodeTxn(t, c.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-03-02", "amount": -200, "tags": []string{"old"}}, true))["id"].(float64))

	// Add "shared" to both (b keeps its "old").
	resp := c.do(http.MethodPost, txns+"/bulk-tags", map[string]any{"ids": []int64{a, b}, "tags": []string{"shared"}, "replace": false}, true)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bulk-tags add = %d, want 200", resp.StatusCode)
	}
	gb := decodeTxn(t, c.do(http.MethodGet, txns+"/"+strconv.FormatInt(b, 10), nil, false))
	tags := toStrings(gb["tags"])
	if !contains(tags, "old") || !contains(tags, "shared") {
		t.Fatalf("b tags = %v, want both old and shared", tags)
	}

	// Replace b's tags with just "only".
	resp2 := c.do(http.MethodPost, txns+"/bulk-tags", map[string]any{"ids": []int64{b}, "tags": []string{"only"}, "replace": true}, true)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("bulk-tags replace = %d, want 200", resp2.StatusCode)
	}
	gb2 := decodeTxn(t, c.do(http.MethodGet, txns+"/"+strconv.FormatInt(b, 10), nil, false))
	tags2 := toStrings(gb2["tags"])
	if len(tags2) != 1 || tags2[0] != "only" {
		t.Fatalf("b tags after replace = %v, want [only]", tags2)
	}
}

func toStrings(v any) []string {
	arr, _ := v.([]any)
	out := make([]string, 0, len(arr))
	for _, e := range arr {
		if s, ok := e.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func contains(ss []string, want string) bool {
	for _, s := range ss {
		if s == want {
			return true
		}
	}
	return false
}

func TestTransactionCrossUserIsolation(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	txns := "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/transactions"
	tx := decodeTxn(t, admin.do(http.MethodPost, txns, map[string]any{"accountId": acc, "date": "2026-01-15", "amount": -100}, true))
	id := int64(tx["id"].(float64))

	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()

	if r := bob.do(http.MethodGet, txns+"?accountId="+strconv.FormatInt(acc, 10), nil, false); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob list = %d, want 404", r.StatusCode)
	}
	if r := bob.do(http.MethodGet, txns+"/"+strconv.FormatInt(id, 10), nil, false); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob get = %d, want 404", r.StatusCode)
	}
}

// A row read from a bank mail that the bank has not booked shows in the review
// with the bank rows near it, and merges into one of them (#660).
func TestUnconfirmedMailRowsInTheReview(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, -n).Format("2006-01-02") }
	admin.do(http.MethodPost, base+"/import/commit", map[string]any{
		"accountId": acc, "rows": []map[string]any{
			{"date": day(7), "amount": -10000, "memo": "Distributore Demo", "importRef": "mail:1"},
			{"date": day(6), "amount": -4000, "memo": "POS STAZIONE DEMO", "importRef": "eb:1"},
			{"date": day(8), "amount": -750, "memo": "Bar Demo", "importRef": "mail:2"},
			{"date": day(8), "amount": 750, "memo": "Storno Bar Demo", "importRef": "mail:3"},
		},
	}, true).Body.Close()

	var rev struct {
		Unconfirmed []struct {
			ID       int64 `json:"id"`
			BankRows []struct {
				ID int64 `json:"id"`
			} `json:"bankRows"`
		} `json:"unconfirmed"`
		Reversals []struct {
			Payment  struct{ ID int64 } `json:"payment"`
			Reversal struct{ ID int64 } `json:"reversal"`
		} `json:"reversals"`
	}
	r := admin.do(http.MethodGet, base+"/transactions/review", nil, false)
	if err := json.NewDecoder(r.Body).Decode(&rev); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	if len(rev.Unconfirmed) != 1 || len(rev.Unconfirmed[0].BankRows) != 1 || len(rev.Reversals) != 1 {
		t.Fatalf("review = %+v, want one unconfirmed row with one bank row, and one reversal", rev)
	}
	mail, bank := rev.Unconfirmed[0].ID, rev.Unconfirmed[0].BankRows[0].ID

	if r := admin.do(http.MethodPost, base+"/transactions/merge-mail", map[string]any{"mailId": bank, "bankId": mail}, true); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("merge the wrong way round = %d, want 400", r.StatusCode)
	}
	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if r := bob.do(http.MethodPost, base+"/transactions/merge-mail", map[string]any{"mailId": mail, "bankId": bank}, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob merge = %d, want 404", r.StatusCode)
	}
	if r := admin.do(http.MethodPost, base+"/transactions/merge-mail", map[string]any{"mailId": mail, "bankId": bank}, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("merge = %d, want 204", r.StatusCode)
	}
	got := decodeTxn(t, admin.do(http.MethodGet, base+"/transactions/"+strconv.FormatInt(bank, 10), nil, false))
	if got["memo"] != "Distributore Demo" || got["amount"].(float64) != -4000 {
		t.Fatalf("merged = %+v, want the bank's amount with the mail's memo", got)
	}
}

// A row from a mail is snoozed for the wallet and brought back through its own
// routes; another wallet's row, or a non-member, gets 404 (#775).
func TestSnoozeAnUnconfirmedMailRow(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format("2006-01-02") }
	admin.do(http.MethodPost, base+"/import/commit", map[string]any{
		"accountId": acc, "rows": []map[string]any{
			{"date": day(-7), "amount": -10000, "memo": "Distributore Demo", "importRef": "mail:1"},
		},
	}, true).Body.Close()

	type review struct {
		Unconfirmed []struct{ ID int64 } `json:"unconfirmed"`
		Snoozed     []struct {
			ID    int64  `json:"id"`
			Until string `json:"until"`
		} `json:"snoozed"`
	}
	get := func() review {
		t.Helper()
		var rev review
		r := admin.do(http.MethodGet, base+"/transactions/review", nil, false)
		if err := json.NewDecoder(r.Body).Decode(&rev); err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		return rev
	}
	rev := get()
	if len(rev.Unconfirmed) != 1 {
		t.Fatalf("review = %+v, want one unconfirmed row", rev)
	}
	snooze := base + "/transactions/" + strconv.FormatInt(rev.Unconfirmed[0].ID, 10) + "/snooze"

	if r := admin.do(http.MethodPut, snooze, map[string]any{"until": day(-2)}, true); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("snooze until two days ago = %d, want 400", r.StatusCode)
	}
	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if r := bob.do(http.MethodPut, snooze, map[string]any{"until": day(3)}, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob snooze = %d, want 404", r.StatusCode)
	}
	// A member of another wallet naming this wallet's row through their own.
	other := createWalletWithBase(t, admin, "EUR")
	cross := "/api/v1/wallets/" + strconv.FormatInt(other, 10) + "/transactions/" + strconv.FormatInt(rev.Unconfirmed[0].ID, 10) + "/snooze"
	if r := admin.do(http.MethodPut, cross, map[string]any{"until": day(3)}, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("snooze through another wallet = %d, want 404", r.StatusCode)
	}

	if r := admin.do(http.MethodPut, snooze, map[string]any{"until": day(3)}, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("snooze = %d, want 204", r.StatusCode)
	}
	if rev := get(); len(rev.Unconfirmed) != 0 || len(rev.Snoozed) != 1 || rev.Snoozed[0].Until != day(3) {
		t.Fatalf("review = %+v, want the row snoozed until %s", rev, day(3))
	}
	if r := admin.do(http.MethodDelete, snooze, nil, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("unsnooze = %d, want 204", r.StatusCode)
	}
	if rev := get(); len(rev.Unconfirmed) != 1 || len(rev.Snoozed) != 0 {
		t.Fatalf("review = %+v, want the row back", rev)
	}
}

// Two register rows merge into one, field by field, and the merge is undone
// (#786); only the wallet's members can do either.
func TestMergingRegisterRowsAndUndo(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	admin.do(http.MethodPost, base+"/import/commit", map[string]any{
		"accountId": acc, "rows": []map[string]any{{"date": "2026-11-26", "amount": -1299, "memo": "PP*HUMBLEBUNDL", "importRef": "eb:h"}},
	}, true).Body.Close()
	hand := decodeTxn(t, admin.do(http.MethodPost, base+"/transactions", map[string]any{
		"accountId": acc, "date": "2026-11-29", "amount": -1299, "memo": "Humble Choice", "tags": []string{"games"},
	}, true))
	var reg struct {
		Rows []struct {
			ID   int64  `json:"id"`
			Memo string `json:"memo"`
		} `json:"rows"`
	}
	r := admin.do(http.MethodGet, base+"/transactions/register?accountId="+strconv.FormatInt(acc, 10), nil, false)
	if err := json.NewDecoder(r.Body).Decode(&reg); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	var bank int64
	for _, row := range reg.Rows {
		if row.Memo == "PP*HUMBLEBUNDL" {
			bank = row.ID
		}
	}
	handID := int64(hand["id"].(float64))
	merge := map[string]any{"keepId": bank, "dropId": handID, "take": []string{"memo", "tags"}}

	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if r := bob.do(http.MethodPost, base+"/transactions/merge", merge, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob merge = %d, want 404", r.StatusCode)
	}
	if r := admin.do(http.MethodPost, base+"/transactions/merge", map[string]any{"keepId": bank, "dropId": handID, "take": []string{"color"}}, true); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("merge an unknown field = %d, want 400", r.StatusCode)
	}
	r = admin.do(http.MethodPost, base+"/transactions/merge", merge, true)
	var merged struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&merged); err != nil || r.StatusCode != http.StatusOK || merged.Token == "" {
		t.Fatalf("merge = %d %+v, want 200 with a token", r.StatusCode, merged)
	}
	r.Body.Close()
	undo := base + "/transactions/merge?token=" + merged.Token
	got := decodeTxn(t, admin.do(http.MethodGet, base+"/transactions/"+strconv.FormatInt(bank, 10), nil, false))
	if got["memo"] != "Humble Choice" || got["importRef"] != "eb:h" || got["date"] != "2026-11-26" {
		t.Fatalf("merged = %+v, want the hand memo on the bank row", got)
	}
	if r := bob.do(http.MethodDelete, undo, nil, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob undo = %d, want 404", r.StatusCode)
	}
	if r := admin.do(http.MethodDelete, base+"/transactions/merge?token=other", nil, true); r.StatusCode != http.StatusConflict {
		t.Fatalf("undo with another token = %d, want 409", r.StatusCode)
	}
	if r := admin.do(http.MethodDelete, undo, nil, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("undo = %d, want 204", r.StatusCode)
	}
	back := decodeTxn(t, admin.do(http.MethodGet, base+"/transactions/"+strconv.FormatInt(handID, 10), nil, false))
	if back["memo"] != "Humble Choice" {
		t.Fatalf("restored = %+v", back)
	}
	if r := admin.do(http.MethodDelete, undo, nil, true); r.StatusCode != http.StatusNotFound {
		t.Fatalf("second undo = %d, want 404", r.StatusCode)
	}
}

// The register answers a window when asked for one (#844), checks what it is
// asked, keeps answering the whole account without a limit, and stays the
// wallet members' only.
func TestRegisterPageEndpoint(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	for i := 1; i <= 5; i++ {
		admin.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": acc, "date": "2026-11-0" + strconv.Itoa(i), "amount": -100 * i, "memo": "Caffè " + strconv.Itoa(i),
		}, true).Body.Close()
	}
	reg := base + "/transactions/register?accountId=" + strconv.FormatInt(acc, 10)

	var page struct {
		Rows []struct {
			Date           string `json:"date"`
			RunningBalance int64  `json:"runningBalance"`
		} `json:"rows"`
		Total       int64          `json:"total"`
		Offset      int            `json:"offset"`
		HiddenNewer int64          `json:"hiddenNewer"`
		Summary     map[string]any `json:"summary"`
	}
	r := admin.do(http.MethodGet, reg+"&limit=2&offset=1&q=CAFF%C3%88&today=2026-11-04", nil, false)
	if r.StatusCode != http.StatusOK {
		t.Fatalf("page = %d", r.StatusCode)
	}
	if err := json.NewDecoder(r.Body).Decode(&page); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	// Newest first: 11-05 is skipped by the offset, then 11-04 and 11-03.
	if page.Total != 5 || page.Offset != 1 || len(page.Rows) != 2 || page.Rows[0].Date != "2026-11-04" ||
		page.Rows[0].RunningBalance != -1000 || page.Summary == nil {
		t.Fatalf("page = %+v", page)
	}

	for _, q := range []string{"&limit=0", "&limit=501", "&limit=x", "&limit=5&offset=-1", "&limit=5&sort=memo",
		"&limit=5&transfers=some", "&limit=5&from=2026-13-01", "&limit=5&status=x", "&limit=5&payeeId=x",
		"&limit=5&hideFuture=yes", "&limit=5&hideReconciled=yes", "&limit=5&keep=1,x",
		"&limit=5&keep=1" + strings.Repeat(",1", 500), "&limit=5&q=" + strings.Repeat("%C3%A8", 201)} {
		if r := admin.do(http.MethodGet, reg+q, nil, false); r.StatusCode != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", q, r.StatusCode)
		} else {
			r.Body.Close()
		}
	}

	var whole map[string]any
	r = admin.do(http.MethodGet, reg, nil, false)
	if err := json.NewDecoder(r.Body).Decode(&whole); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	if rows, _ := whole["rows"].([]any); len(rows) != 5 || len(whole) != 2 {
		t.Fatalf("whole register = %d rows, keys %v; want 5 rows, rows and summary only", len(rows), whole)
	}

	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if r := bob.do(http.MethodGet, reg+"&limit=2", nil, false); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob = %d, want 404", r.StatusCode)
	}
}

// The register's selection (#846) is every row its filters keep, in its order,
// with their amounts and states; it checks what it is asked and answers only
// the wallet's members, about the wallet's own accounts.
func TestRegisterSelectionEndpoint(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	for i := 1; i <= 5; i++ {
		admin.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": acc, "date": "2026-11-0" + strconv.Itoa(i), "amount": -100 * i, "status": i % 3, "memo": "Caffè " + strconv.Itoa(i),
		}, true).Body.Close()
	}
	sel := base + "/transactions/register/selection?accountId=" + strconv.FormatInt(acc, 10)

	var got struct {
		IDs       []int64          `json:"ids"`
		Amounts   []int64          `json:"amounts"`
		Statuses  []int            `json:"statuses"`
		Transfers map[string]int64 `json:"transfers"`
		Splits    []int64          `json:"splits"`
	}
	// The window's filters and sort, but every row: 11-02 to 11-04 by amount,
	// smallest first, whatever limit is sent.
	r := admin.do(http.MethodGet, sel+"&from=2026-11-02&to=2026-11-04&sort=amount&limit=1", nil, false)
	if r.StatusCode != http.StatusOK {
		t.Fatalf("selection = %d", r.StatusCode)
	}
	if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	if len(got.IDs) != 3 || !slices.Equal(got.Amounts, []int64{-400, -300, -200}) ||
		!slices.Equal(got.Statuses, []int{1, 0, 2}) || got.Transfers == nil || got.Splits == nil {
		t.Fatalf("selection = %+v", got)
	}

	for _, q := range []string{"&sort=memo", "&transfers=some", "&from=2026-13-01", "&status=x", "&payeeId=x",
		"&hideFuture=yes", "&q=" + strings.Repeat("%C3%A8", 201)} {
		if r := admin.do(http.MethodGet, sel+q, nil, false); r.StatusCode != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", q, r.StatusCode)
		} else {
			r.Body.Close()
		}
	}

	// Another wallet's account is not found from this wallet.
	_, elsewhere := makeAccount(t, admin)
	if r := admin.do(http.MethodGet, base+"/transactions/register/selection?accountId="+strconv.FormatInt(elsewhere, 10), nil, false); r.StatusCode != http.StatusNotFound {
		t.Fatalf("another wallet's account = %d, want 404", r.StatusCode)
	}
	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if r := bob.do(http.MethodGet, sel, nil, false); r.StatusCode != http.StatusNotFound {
		t.Fatalf("bob = %d, want 404", r.StatusCode)
	}
}

// A row's position in the register (#847): its index under the register's
// filters and sort, null when they hide it; it checks what it is asked and
// answers only the wallet's members, about the wallet's own accounts and rows.
func TestRegisterPositionEndpoint(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	var ids []int64
	for i := 1; i <= 5; i++ {
		r := admin.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": acc, "date": "2026-11-0" + strconv.Itoa(i), "amount": -100 * i, "memo": "Caffè " + strconv.Itoa(i),
		}, true)
		var created struct {
			ID int64 `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&created); err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		ids = append(ids, created.ID)
	}
	pos := func(c *testClient, account, id int64, query string) (int, *int) {
		r := c.do(http.MethodGet, base+"/transactions/register/position?accountId="+strconv.FormatInt(account, 10)+
			"&transactionId="+strconv.FormatInt(id, 10)+query, nil, false)
		defer r.Body.Close()
		var got struct {
			Index *int `json:"index"`
		}
		if r.StatusCode == http.StatusOK {
			if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}
		}
		return r.StatusCode, got.Index
	}

	// Newest first, 11-02 is fourth; by amount, smallest first, fourth too.
	for query, want := range map[string]int{"": 3, "&sort=amount": 3, "&sort=amount&desc=true": 1, "&q=caff%C3%A8%202": 0} {
		if code, at := pos(admin, acc, ids[1], query); code != http.StatusOK || at == nil || *at != want {
			t.Errorf("%q = %d %v, want %d", query, code, at, want)
		}
	}
	// The filters hide it: an index of null.
	if code, at := pos(admin, acc, ids[1], "&from=2026-11-03"); code != http.StatusOK || at != nil {
		t.Errorf("hidden = %d %v, want 200 and null", code, at)
	}

	for _, q := range []string{"&sort=memo", "&transfers=some", "&from=2026-13-01", "&status=x", "&hideFuture=yes",
		"&q=" + strings.Repeat("%C3%A8", 201)} {
		if code, _ := pos(admin, acc, ids[1], q); code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", q, code)
		}
	}
	for _, id := range []string{"", "x", "0"} {
		r := admin.do(http.MethodGet, base+"/transactions/register/position?accountId="+strconv.FormatInt(acc, 10)+"&transactionId="+id, nil, false)
		if r.StatusCode != http.StatusBadRequest {
			t.Errorf("transactionId %q = %d, want 400", id, r.StatusCode)
		}
		r.Body.Close()
	}

	// Another wallet's account, and a row of another account, are not found.
	otherWallet, elsewhere := makeAccount(t, admin)
	if code, _ := pos(admin, elsewhere, ids[1], ""); code != http.StatusNotFound {
		t.Fatalf("another wallet's account = %d, want 404", code)
	}
	r := admin.do(http.MethodPost, "/api/v1/wallets/"+strconv.FormatInt(otherWallet, 10)+"/transactions", map[string]any{
		"accountId": elsewhere, "date": "2026-11-01", "amount": -100,
	}, true)
	var foreign struct {
		ID int64 `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&foreign); err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
	if code, _ := pos(admin, acc, foreign.ID, ""); code != http.StatusNotFound {
		t.Fatalf("another wallet's row = %d, want 404", code)
	}
	if code, _ := pos(admin, acc, foreign.ID+1000, ""); code != http.StatusNotFound {
		t.Fatalf("no such row = %d, want 404", code)
	}
	admin.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if code, _ := pos(bob, acc, ids[1], ""); code != http.StatusNotFound {
		t.Fatalf("bob = %d, want 404", code)
	}
}

// Merging a pair of Review: a row reconciled after the page read it is refused
// with a code of its own, so the page can say why (#999), and the merge that is
// made can be undone. Without take, which older pages and transfers use, the same
// row is not deleted. Another wallet's rows are not there.
func TestReviewMergeAndAReconciledRow(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	create := func(date string) int64 {
		t.Helper()
		return int64(decodeTxn(t, c.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": acc, "date": date, "amount": -4000, "memo": date,
		}, true))["id"].(float64))
	}
	bank, hand := create("2026-05-01"), create("2026-05-03")
	merge := func(base string, body map[string]any, limit string, want int, code string) string {
		t.Helper()
		status, raw := c.limited(http.MethodPost, base+"/transactions/merge", body, limit)
		var got struct {
			Token string
			Error struct{ Code string }
		}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatal(err)
			}
		}
		if status != want || got.Error.Code != code {
			t.Fatalf("merge %v = %d %q, want %d %q", body, status, got.Error.Code, want, code)
		}
		return got.Token
	}
	body := func(keep, drop int64, take ...string) map[string]any {
		return map[string]any{"keepId": keep, "dropId": drop, "take": append([]string{}, take...)}
	}

	// The page read both as not reconciled; the one by hand is now.
	c.do(http.MethodPatch, fmt.Sprintf("%s/transactions/%d/status", base, hand), map[string]any{"status": 2}, true).Body.Close()
	before := c.ledger()
	merge(base, body(bank, hand, "memo"), "0", http.StatusConflict, "reconciled_fields")
	merge(base, body(bank, hand, "memo"), "", http.StatusConflict, "reconciled_fields")
	merge(base, body(bank, hand, "date", "status"), "0", http.StatusConflict, "touches_reconciled")
	merge(base, map[string]any{"keepId": bank, "dropId": hand}, "", http.StatusConflict, "reconciled_transaction")
	other := fmt.Sprintf("/api/v1/wallets/%d", createWalletWithBase(t, c, "EUR"))
	merge(other, body(bank, hand, "date", "status"), "", http.StatusNotFound, "not_found")
	merge(other, map[string]any{"keepId": hand, "dropId": bank}, "", http.StatusNotFound, "not_found")
	if after := c.ledger(); after != before {
		t.Fatalf("a refused merge changed something:\n%s\nwas\n%s", after, before)
	}

	token := merge(base, body(bank, hand, "date", "status"), "1", http.StatusOK, "")
	got := decodeTxn(t, c.do(http.MethodGet, fmt.Sprintf("%s/transactions/%d", base, bank), nil, false))
	if got["date"] != "2026-05-03" || got["status"].(float64) != 2 || got["memo"] != "2026-05-01" {
		t.Errorf("merged = %+v, want the reconciled one's date and status", got)
	}
	if r := c.do(http.MethodDelete, base+"/transactions/merge?token="+token, nil, true); r.StatusCode != http.StatusNoContent {
		t.Fatalf("undo = %d, want 204", r.StatusCode)
	}
	if after := c.ledger(); after != before {
		t.Errorf("after the undo:\n%s\nwas\n%s", after, before)
	}
	// Nothing of the reconciled one changes: no more than any other merge.
	token = merge(base, body(bank, hand, "date", "status", "memo"), "0", http.StatusOK, "")
	c.do(http.MethodDelete, base+"/transactions/merge?token="+token, nil, true).Body.Close()

	// A page that does not show the payment mode: two of them are for a person to
	// choose from.
	for id, mode := range map[int64]int{bank: 6, hand: 4} {
		c.do(http.MethodPost, base+"/transactions/bulk", map[string]any{"ids": []int64{id}, "field": "paymentMode", "value": mode}, true).Body.Close()
	}
	settled := body(bank, hand, "date", "status", "memo")
	merge(base, settled, "0", http.StatusConflict, "fields_differ")
	settled["keep"] = []string{"color"}
	merge(base, settled, "0", http.StatusBadRequest, "invalid_field")
	settled["keep"] = []string{"paymentMode"}
	merge(base, settled, "0", http.StatusConflict, "touches_reconciled")
	token = merge(base, settled, "1", http.StatusOK, "")
	c.do(http.MethodDelete, base+"/transactions/merge?token="+token, nil, true).Body.Close()

	// The other way round, only the ordinary one goes.
	merge(base, map[string]any{"keepId": hand, "dropId": bank}, "", http.StatusNoContent, "")
}
