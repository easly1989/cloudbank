package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

func TestMoveTransaction(t *testing.T) {
	c := newTestAPI(t)
	wid, here, there := makeTwoAccounts(t, c)
	base := fmt.Sprintf("/api/v1/wallets/%d", wid)
	txn := func(account int64, amount, status int) int64 {
		t.Helper()
		resp := c.do(http.MethodPost, base+"/transactions", map[string]any{"accountId": account, "date": "2026-01-05", "amount": amount, "status": status}, true)
		return int64(decodeTxn(t, resp)["id"].(float64))
	}
	send := func(id int64, body map[string]any, known string) (int, string) {
		t.Helper()
		status, raw := c.limited("PATCH", fmt.Sprintf("%s/transactions/%d/account", base, id), body, known)
		var got struct{ Error struct{ Code string } }
		_ = json.Unmarshal(raw, &got)
		return status, got.Error.Code
	}
	move := func(id, to int64) (int, string) {
		t.Helper()
		return send(id, map[string]any{"accountId": to}, "0")
	}
	is := func(what string, status int, code string, wantStatus int, wantCode string) {
		t.Helper()
		if status != wantStatus || code != wantCode {
			t.Errorf("%s = %d %q, want %d %q", what, status, code, wantStatus, wantCode)
		}
	}

	id := txn(here, -700, 0)
	s, code := move(id, there)
	is("move", s, code, http.StatusNoContent, "")
	if a, b := accountTotal(t, c, wid, here), accountTotal(t, c, wid, there); a != 0 || b != 1 {
		t.Errorf("%d rows here and %d there, want 0 and 1", a, b)
	}
	s, code = move(id, there)
	is("to the same account", s, code, http.StatusBadRequest, "same_account")
	s, code = move(id, 999)
	is("to no account", s, code, http.StatusBadRequest, "invalid_account")
	s, code = move(999, there)
	is("no such row", s, code, http.StatusNotFound, "not_found")

	usd := c.do(http.MethodPost, base+"/currencies", map[string]any{"isoCode": "USD"}, true)
	cur := int64(decodeTxn(t, usd)["id"].(float64))
	foreign := decodeAccount(t, c.do(http.MethodPost, base+"/accounts", map[string]any{"name": "D", "type": "checking", "currencyId": cur}, true)).ID
	s, code = move(id, foreign)
	is("another currency", s, code, http.StatusBadRequest, "currency_mismatch")

	closed := decodeAccount(t, c.do(http.MethodPost, base+"/accounts", map[string]any{"name": "C", "type": "checking", "closed": true}, true)).ID
	s, code = move(id, closed)
	is("a closed account", s, code, http.StatusBadRequest, "account_closed")

	resp := c.do(http.MethodPost, base+"/transfers", map[string]any{"fromAccountId": here, "toAccountId": there, "date": "2026-01-05", "fromAmount": 500}, true)
	s, code = move(int64(decodeTxn(t, resp)["txnToId"].(float64)), here)
	is("onto the other side", s, code, http.StatusBadRequest, "other_side")

	locked, spare, wrong := txn(here, -100, 2), txn(here, -100, 1), txn(here, -200, 1)
	s, code = move(locked, there)
	is("reconciled, not known", s, code, http.StatusConflict, "touches_reconciled")
	s, code = send(locked, map[string]any{"accountId": there, "replacementId": wrong}, "1")
	is("a replacement of another amount", s, code, http.StatusConflict, "invalid_replacement")
	s, code = send(locked, map[string]any{"accountId": there, "replacementId": spare}, "1")
	is("a replacement", s, code, http.StatusNoContent, "")
	s, code = move(locked, here)
	is("cleared now", s, code, http.StatusNoContent, "")
	s, code = move(spare, there)
	is("the replacement, not known", s, code, http.StatusConflict, "touches_reconciled")
	s, code = send(spare, map[string]any{"accountId": there}, "1")
	is("without another", s, code, http.StatusNoContent, "")
}
