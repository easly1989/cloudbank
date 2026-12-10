package httpapi

import (
	"net/http"
	"strconv"
	"testing"
)

// A payee's latest transaction for the entry sheet (#819): the newest on or
// before the day asked, voided ones left out, null without one, and never a
// payee of another wallet.
func TestPayeeLastTransaction(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	id := func(path string, body map[string]any) int64 {
		t.Helper()
		return int64(decodeTxn(t, c.do(http.MethodPost, path, body, true))["id"].(float64))
	}
	shop := id(base+"/payees", map[string]any{"name": "Shop"})
	lastOf := func(payee int64, to string) (int, map[string]any) {
		t.Helper()
		r := c.do(http.MethodGet, base+"/payees/"+strconv.FormatInt(payee, 10)+"/last?to="+to, nil, false)
		if r.StatusCode != http.StatusOK {
			r.Body.Close()
			return r.StatusCode, nil
		}
		return r.StatusCode, decodeTxn(t, r)
	}

	if _, out := lastOf(shop, "2026-12-10"); out["last"] != nil {
		t.Fatalf("no transactions = %v, want null", out)
	}
	id(base+"/transactions", map[string]any{"accountId": acc, "date": "2026-12-01", "amount": -6500, "payeeId": shop})
	id(base+"/transactions", map[string]any{"accountId": acc, "date": "2026-12-05", "amount": -900, "payeeId": shop, "status": 4})
	id(base+"/transactions", map[string]any{"accountId": acc, "date": "2026-12-20", "amount": -100, "payeeId": shop})

	_, out := lastOf(shop, "2026-12-10")
	last, _ := out["last"].(map[string]any)
	if last["date"] != "2026-12-01" || last["amount"] != float64(-6500) || last["currencyCode"] != "EUR" {
		t.Fatalf("last = %v, want the 1 Dec one in EUR (void and future left out)", out)
	}
	if code, _ := lastOf(shop, "10/12/2026"); code != http.StatusBadRequest {
		t.Fatalf("bad date = %d, want 400", code)
	}

	// Another wallet's payee is not found here.
	other, _ := makeAccount(t, c)
	foreign := id("/api/v1/wallets/"+strconv.FormatInt(other, 10)+"/payees", map[string]any{"name": "Elsewhere"})
	if code, _ := lastOf(foreign, "2026-12-10"); code != http.StatusNotFound {
		t.Fatalf("foreign payee = %d, want 404", code)
	}
}
