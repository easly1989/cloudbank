package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/reconciled"
)

// limited sends a request with X-Reconciled-Limit, or without when limit is "".
func (c *testClient) limited(method, path string, body any, limit string) (int, []byte) {
	c.t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		c.t.Fatal(err)
	}
	req, err := http.NewRequest(method, c.base+path, bytes.NewReader(b))
	if err != nil {
		c.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	if limit != "" {
		req.Header.Set("X-Reconciled-Limit", limit)
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out bytes.Buffer
	if _, err := out.ReadFrom(resp.Body); err != nil {
		c.t.Fatal(err)
	}
	return resp.StatusCode, out.Bytes()
}

// ledger is every transaction, its tags and its files, on disk too.
func (c *testClient) ledger() string {
	c.t.Helper()
	var rows string
	if err := c.st.Read().QueryRow(`SELECT COALESCE(group_concat(r, char(10)), '') FROM (
SELECT json_array(t.id, t.date, t.amount, t.status, t.memo, t.category_id,
  (SELECT group_concat(tag_id) FROM transaction_tags g WHERE g.transaction_id = t.id),
  (SELECT COUNT(*) FROM attachments a WHERE a.transaction_id = t.id)) AS r
FROM transactions t ORDER BY t.id)`).Scan(&rows); err != nil {
		c.t.Fatal(err)
	}
	files, err := filepath.Glob(filepath.Join(c.dir, "attachments", "*", "*"))
	if err != nil {
		c.t.Fatal(err)
	}
	return fmt.Sprintf("%s\n%d files", rows, len(files))
}

// Every change that asks: over the limit it is refused and nothing at all
// changes, with the limit raised to the count it is made, and without the header
// it is made as it always was.
func TestReconciledLimit(t *testing.T) {
	c := newTestAPI(t)
	wid, here, there := makeTwoAccounts(t, c)
	base := fmt.Sprintf("/api/v1/wallets/%d", wid)
	made := func(path string, body map[string]any) map[string]any {
		t.Helper()
		resp := c.do(http.MethodPost, base+path, body, true)
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("POST %s = %d", path, resp.StatusCode)
		}
		return decodeTxn(t, resp)
	}
	category := int64(made("/categories", map[string]any{"name": "Food"})["id"].(float64))
	date := "2026-01-05"
	txn := func(status int, more map[string]any) int64 {
		t.Helper()
		body := map[string]any{"accountId": here, "date": date, "amount": 700, "status": status}
		for k, v := range more {
			body[k] = v
		}
		id := int64(made("/transactions", body)["id"].(float64))
		uploadAttachment(t, c, wid, id, "a.txt", "text/plain", []byte("hi")).Body.Close()
		return id
	}
	setStatus := func(id int64, status int) {
		t.Helper()
		if got, _ := c.limited("PATCH", fmt.Sprintf("%s/transactions/%d/status", base, id), map[string]any{"status": status}, ""); got != http.StatusNoContent {
			t.Fatalf("status = %d", got)
		}
	}
	// A transfer reconciled only in the other account: its id and this side's.
	transfer := func() (id, side int64) {
		t.Helper()
		tr := made("/transfers", map[string]any{"fromAccountId": here, "toAccountId": there, "date": date, "fromAmount": 500})
		setStatus(int64(tr["txnToId"].(float64)), 2)
		return int64(tr["id"].(float64)), int64(tr["txnFromId"].(float64))
	}
	type request struct {
		method, path string
		body         map[string]any
		where        map[int64]int // the reconciled rows by account
	}
	one := map[int64]int{here: 1}
	for name, prepare := range map[string]func() request{
		"edit": func() request {
			return request{"PATCH", fmt.Sprintf("/transactions/%d", txn(2, nil)), map[string]any{"accountId": here, "date": date, "amount": -1, "status": 2}, one}
		},
		"status": func() request {
			return request{"PATCH", fmt.Sprintf("/transactions/%d/status", txn(2, nil)), map[string]any{"status": 1}, one}
		},
		"move": func() request {
			return request{"PATCH", fmt.Sprintf("/transactions/%d/account", txn(2, nil)), map[string]any{"accountId": there}, one}
		},
		"move, another in its place": func() request {
			return request{"PATCH", fmt.Sprintf("/transactions/%d/account", txn(2, nil)), map[string]any{"accountId": there, "replacementId": txn(1, nil)}, one}
		},
		"delete": func() request {
			return request{"DELETE", fmt.Sprintf("/transactions/%d", txn(2, nil)), nil, one}
		},
		"delete a transfer by its side here": func() request {
			_, side := transfer()
			return request{"DELETE", fmt.Sprintf("/transactions/%d", side), nil, map[int64]int{there: 1}}
		},
		"bulk edit": func() request {
			return request{"POST", "/transactions/bulk", map[string]any{"ids": []int64{txn(2, nil), txn(0, nil), txn(2, nil)}, "field": "category", "value": category}, map[int64]int{here: 2}}
		},
		"bulk status": func() request {
			return request{"POST", "/transactions/bulk", map[string]any{"ids": []int64{txn(2, nil), txn(0, nil)}, "field": "status", "value": 1}, one}
		},
		"bulk tags": func() request {
			return request{"POST", "/transactions/bulk-tags", map[string]any{"ids": []int64{txn(2, nil), txn(0, nil)}, "tags": []string{"x"}}, one}
		},
		"bulk delete": func() request {
			_, side := transfer()
			return request{"POST", "/transactions/bulk-delete", map[string]any{"ids": []int64{txn(0, nil), txn(2, nil), side}}, map[int64]int{here: 1, there: 1}}
		},
		"merge": func() request {
			return request{"POST", "/transactions/merge", map[string]any{"keepId": txn(0, nil), "dropId": txn(2, map[string]any{"memo": "checked"}), "take": []string{"status"}}, one}
		},
		"edit a transfer": func() request {
			id, _ := transfer()
			return request{"PATCH", fmt.Sprintf("/transfers/%d", id), map[string]any{"date": date, "fromAmount": 900}, map[int64]int{there: 1}}
		},
		"delete a transfer": func() request {
			id, _ := transfer()
			return request{"DELETE", fmt.Sprintf("/transfers/%d", id), nil, map[int64]int{there: 1}}
		},
		"integrity fix": func() request {
			txn(2, map[string]any{"date": "2099-01-01"})
			return request{"POST", "/integrity/fix", map[string]any{"type": "future_reconciled"}, one}
		},
		"integrity flip": func() request {
			return request{"POST", "/integrity/resolve", map[string]any{"type": "category_sign", "action": "flip", "ids": []int64{txn(2, map[string]any{"categoryId": category})}}, one}
		},
	} {
		t.Run(name, func(t *testing.T) {
			for _, plain := range []bool{false, true} {
				q := prepare()
				before, limit := c.ledger(), ""
				if !plain {
					status, body := c.limited(q.method, base+q.path, q.body, "0")
					var got struct {
						Error      struct{ Code string }
						Reconciled reconciled.Found
					}
					if err := json.Unmarshal(body, &got); err != nil || status != http.StatusConflict || got.Error.Code != "touches_reconciled" {
						t.Fatalf("limit 0 = %d %s (%v), want 409 touches_reconciled", status, body, err)
					}
					where := map[int64]int{}
					for _, a := range got.Reconciled.Accounts {
						where[a.ID] = a.Count
						if a.Name == "" {
							t.Error("an account without its name")
						}
					}
					if !reflect.DeepEqual(where, q.where) {
						t.Errorf("reconciled rows by account = %v, want %v", where, q.where)
					}
					if after := c.ledger(); after != before {
						t.Fatalf("a refused change changed something:\n%s\nwas\n%s", after, before)
					}
					limit = fmt.Sprint(got.Reconciled.Count)
				}
				if status, body := c.limited(q.method, base+q.path, q.body, limit); status/100 != 2 {
					t.Fatalf("limit %q = %d %s, want it made", limit, status, body)
				}
				if c.ledger() == before {
					t.Fatalf("limit %q: nothing changed", limit)
				}
			}
		})
	}

	// Nothing reconciled is changed by any of these.
	plain, marked := txn(0, nil), txn(2, nil)
	for _, q := range []request{
		{"PATCH", fmt.Sprintf("/transactions/%d/status", marked), map[string]any{"status": 2}, nil},
		{"POST", "/transactions/bulk", map[string]any{"ids": []int64{plain, marked}, "field": "status", "value": 2}, nil},
		{"DELETE", fmt.Sprintf("/transactions/%d", txn(0, nil)), nil, nil},
	} {
		if status, body := c.limited(q.method, base+q.path, q.body, "0"); status/100 != 2 {
			t.Errorf("%s %s = %d %s, want it made", q.method, q.path, status, body)
		}
	}
	for _, bad := range []string{"-1", "x", "1.5"} {
		if status, _ := c.limited("DELETE", fmt.Sprintf("%s/transactions/%d", base, marked), nil, bad); status != http.StatusBadRequest {
			t.Errorf("limit %q = %d, want 400", bad, status)
		}
	}
}

// A bulk delete that fails halfway deletes nothing, on disk either.
func TestBulkDeleteAllOrNothing(t *testing.T) {
	c := newTestAPI(t)
	wid, here, _ := makeTwoAccounts(t, c)
	base := fmt.Sprintf("/api/v1/wallets/%d", wid)
	var ids []int64
	for range 3 {
		id := int64(decodeTxn(t, c.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": here, "date": "2026-01-05", "amount": -700,
		}, true))["id"].(float64))
		uploadAttachment(t, c, wid, id, "a.txt", "text/plain", []byte("hi")).Body.Close()
		ids = append(ids, id)
	}
	if _, err := c.st.Write().Exec(fmt.Sprintf(`CREATE TRIGGER stuck BEFORE DELETE ON transactions
WHEN OLD.id = %d BEGIN SELECT RAISE(ABORT, 'stuck'); END`, ids[1])); err != nil {
		t.Fatal(err)
	}
	before, body := c.ledger(), map[string]any{"ids": ids}
	for _, limit := range []string{"", "0"} {
		if status, got := c.limited("POST", base+"/transactions/bulk-delete", body, limit); status != http.StatusInternalServerError {
			t.Fatalf("limit %q = %d %s, want 500", limit, status, got)
		}
		if after := c.ledger(); after != before {
			t.Fatalf("limit %q: a failed delete left\n%s\nwas\n%s", limit, after, before)
		}
	}
	if _, err := c.st.Write().Exec("DROP TRIGGER stuck"); err != nil {
		t.Fatal(err)
	}
	if status, got := c.limited("POST", base+"/transactions/bulk-delete", body, ""); status != http.StatusOK {
		t.Fatalf("bulk delete = %d %s", status, got)
	}
	if got := c.ledger(); got != "\n0 files" {
		t.Fatalf("after the delete: %s", got)
	}
}

// The count before the question, and that neither it nor a refusal says anything
// about another wallet.
func TestReconciledCountAndIsolation(t *testing.T) {
	c := newTestAPI(t)
	wid, here, there := makeTwoAccounts(t, c)
	base := fmt.Sprintf("/api/v1/wallets/%d", wid)
	tr := decodeTxn(t, c.do(http.MethodPost, base+"/transfers", map[string]any{
		"fromAccountId": here, "toAccountId": there, "date": "2026-01-15", "fromAmount": 5000,
	}, true))
	side, other := int64(tr["txnFromId"].(float64)), int64(tr["txnToId"].(float64))
	c.do(http.MethodPatch, fmt.Sprintf("%s/transactions/%d/status", base, other), map[string]any{"status": 2}, true).Body.Close()

	count := func(base string, ids ...int64) reconciled.Found {
		t.Helper()
		status, body := c.limited("POST", base+"/transactions/reconciled", map[string]any{"ids": ids}, "")
		var got reconciled.Found
		if err := json.Unmarshal(body, &got); err != nil || status != http.StatusOK || got.Accounts == nil {
			t.Fatalf("count = %d %s (%v)", status, body, err)
		}
		return got
	}
	if got := count(base, side, other); got.Count != 1 || got.Accounts[0].ID != there {
		t.Errorf("both sides = %+v, want the one in account %d, once", got, there)
	}
	if got := count(base, side); got.Count != 1 {
		t.Errorf("named by this side = %+v, want the other side counted", got)
	}
	// More ids than SQLite takes parameters.
	if got := count(base, append(make([]int64, 40000), side)...); got.Count != 1 {
		t.Errorf("a long selection = %+v, want 1", got)
	}

	second := fmt.Sprintf("/api/v1/wallets/%d", createWalletWithBase(t, c, "EUR"))
	if got := count(second, side, other); got.Count != 0 {
		t.Errorf("another wallet's rows = %+v, want none", got)
	}
	for _, q := range []struct {
		method, path string
		body         map[string]any
	}{
		{"POST", "/transactions/bulk", map[string]any{"ids": []int64{other}, "field": "paymentMode", "value": 1}},
		{"POST", "/transactions/bulk-delete", map[string]any{"ids": []int64{other}}},
		{"POST", "/transactions/bulk-tags", map[string]any{"ids": []int64{other}, "tags": []string{"x"}}},
		{"DELETE", fmt.Sprintf("/transactions/%d", other), nil},
		{"DELETE", fmt.Sprintf("/transfers/%d", int64(tr["id"].(float64))), nil},
	} {
		if status, body := c.limited(q.method, second+q.path, q.body, "0"); status != http.StatusNotFound {
			t.Errorf("%s %s in another wallet = %d %s, want 404", q.method, q.path, status, body)
		}
	}

	c.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := c.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if status, _ := bob.limited("POST", base+"/transactions/reconciled", map[string]any{"ids": []int64{other}}, ""); status != http.StatusNotFound {
		t.Errorf("a non-member's count = %d, want 404", status)
	}
}
