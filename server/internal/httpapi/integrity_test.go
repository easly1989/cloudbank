package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
)

// The integrity check and the auto-fix happy path are covered by
// databackup_test.go; this covers the not-auto-fixable branch and a healthy
// wallet reporting no issues.
func TestIntegrityFixUnknownType(t *testing.T) {
	c := newTestAPI(t)
	wid := createWalletWithBase(t, c, "EUR")
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)

	// A healthy wallet reports no issues.
	cr := c.do(http.MethodGet, base+"/integrity", nil, false)
	var out struct {
		Issues []map[string]any `json:"issues"`
	}
	json.NewDecoder(cr.Body).Decode(&out)
	cr.Body.Close()
	if len(out.Issues) != 0 {
		t.Fatalf("healthy wallet issues = %+v, want none", out.Issues)
	}

	// A non-auto-fixable issue type is rejected with 400.
	if r := c.do(http.MethodPost, base+"/integrity/fix",
		map[string]any{"type": "split_sum"}, true); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("fix split_sum = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
}

// Resolve (#958) answers 400 on a bad action, 404 on another wallet's row,
// and sets a row aside so the check no longer counts it.
func TestIntegrityResolve(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	txn := decodeTxn(t, c.do(http.MethodPost, base+"/transactions", map[string]any{
		"accountId": acc, "date": "2099-01-01", "amount": 1000, "status": 2,
	}, true))
	id := int64(txn["id"].(float64))
	otherWid, otherAcc := makeAccount(t, c)
	otherTxn := decodeTxn(t, c.do(http.MethodPost, "/api/v1/wallets/"+strconv.FormatInt(otherWid, 10)+"/transactions",
		map[string]any{"accountId": otherAcc, "date": "2099-01-01", "amount": 1000, "status": 2}, true))
	otherID := int64(otherTxn["id"].(float64))

	resolve := func(body map[string]any) int {
		r := c.do(http.MethodPost, base+"/integrity/resolve", body, true)
		r.Body.Close()
		return r.StatusCode
	}
	if got := resolve(map[string]any{"type": "future_reconciled", "action": "flip", "ids": []int64{id}}); got != http.StatusBadRequest {
		t.Fatalf("flip on future_reconciled = %d, want 400", got)
	}
	if got := resolve(map[string]any{"type": "future_reconciled", "action": "ignore", "ids": []int64{otherID}}); got != http.StatusNotFound {
		t.Fatalf("ignore another wallet's row = %d, want 404", got)
	}
	if got := resolve(map[string]any{"type": "future_reconciled", "action": "ignore", "ids": []int64{id}}); got != http.StatusOK {
		t.Fatalf("ignore = %d, want 200", got)
	}

	// Flip: 200 on a row with the problem, then 409: its sign is right now.
	cat := c.do(http.MethodPost, base+"/categories", map[string]any{"name": "Integrity test"}, true)
	var made struct {
		ID int64 `json:"id"`
	}
	_ = json.NewDecoder(cat.Body).Decode(&made)
	cat.Body.Close()
	wrong := decodeTxn(t, c.do(http.MethodPost, base+"/transactions", map[string]any{
		"accountId": acc, "date": "2026-01-01", "amount": 1000, "categoryId": made.ID,
	}, true))
	for _, want := range []int{http.StatusOK, http.StatusConflict} {
		if got := resolve(map[string]any{"type": "category_sign", "action": "flip", "ids": []int64{int64(wrong["id"].(float64))}}); got != want {
			t.Fatalf("flip = %d, want %d", got, want)
		}
	}

	cr := c.do(http.MethodGet, base+"/integrity", nil, false)
	var out struct {
		Issues []struct {
			Type         string `json:"type"`
			Count        int    `json:"count"`
			IgnoredCount int    `json:"ignoredCount"`
		} `json:"issues"`
	}
	_ = json.NewDecoder(cr.Body).Decode(&out)
	cr.Body.Close()
	if len(out.Issues) != 1 || out.Issues[0].Count != 0 || out.Issues[0].IgnoredCount != 1 {
		t.Fatalf("issues after ignore = %+v, want one set aside", out.Issues)
	}
}
