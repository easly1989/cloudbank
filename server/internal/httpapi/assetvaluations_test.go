package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

// A valuation of an asset account is added, changed and deleted; any other
// account refuses one.
func TestAssetValuations(t *testing.T) {
	c := newTestAPI(t)
	wallet, checking := makeAccount(t, c)
	accounts := fmt.Sprintf("/api/v1/wallets/%d/accounts", wallet)
	type row struct {
		ID         int64  `json:"id"`
		CurrencyID int64  `json:"currencyId"`
		Date       string `json:"date"`
		Value      int64  `json:"value"`
	}
	call := func(method, path string, body any, want int, out any) {
		t.Helper()
		resp := c.do(method, path, body, true)
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != want {
			t.Fatalf("%s %s = %d, want %d", method, path, resp.StatusCode, want)
		}
		if out != nil {
			if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
				t.Fatal(err)
			}
		}
	}
	value := map[string]any{"date": "2026-01-31", "value": 25000000}
	call(http.MethodPost, fmt.Sprintf("%s/%d/valuations", accounts, checking), value, http.StatusBadRequest, nil)

	var all []row
	call(http.MethodGet, accounts, nil, http.StatusOK, &all)
	var house, v row
	call(http.MethodPost, accounts, map[string]any{"name": "House", "type": "asset", "currencyId": all[0].CurrencyID}, http.StatusCreated, &house)
	valuations := fmt.Sprintf("%s/%d/valuations", accounts, house.ID)
	call(http.MethodPost, valuations, value, http.StatusCreated, &v)
	one := fmt.Sprintf("%s/%d", valuations, v.ID)
	call(http.MethodPatch, one, map[string]any{"date": "2026-02-28", "value": 26000000}, http.StatusOK, nil)
	var list []row
	call(http.MethodGet, valuations, nil, http.StatusOK, &list)
	if len(list) != 1 || list[0].Value != 26000000 || list[0].Date != "2026-02-28" {
		t.Fatalf("after the change: %+v", list)
	}
	call(http.MethodDelete, one, nil, http.StatusNoContent, nil)
	call(http.MethodGet, valuations, nil, http.StatusOK, &list)
	if len(list) != 0 {
		t.Fatalf("after the delete: %+v", list)
	}
}
