package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
)

// The probably fine pairs come apart from the possible duplicates, with why,
// and "Mark all as not duplicates" marks one of the two lists.
func TestReviewListsProbablyFinePairsApart(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/transactions"
	for _, tx := range []map[string]any{
		{"accountId": acc, "date": "2026-05-01", "amount": -4000, "status": 2},
		{"accountId": acc, "date": "2026-05-02", "amount": -4000, "status": 2},
		{"accountId": acc, "date": "2026-05-01", "amount": -5000},
		{"accountId": acc, "date": "2026-05-02", "amount": -5000},
	} {
		r := c.do(http.MethodPost, base, tx, true)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("create = %d", r.StatusCode)
		}
	}
	type side struct{ ID, Amount int64 }
	left := func() (list, fine int) {
		t.Helper()
		r := c.do(http.MethodGet, base+"/review", nil, false)
		defer func() { _ = r.Body.Close() }()
		var got struct {
			Duplicates   []struct{ A, B side }
			ProbablyFine []struct {
				A, B   side
				Reason string
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatal(err)
		}
		if got.Duplicates == nil || got.ProbablyFine == nil {
			t.Fatal("a list is null, want an empty array")
		}
		for _, p := range got.ProbablyFine {
			if p.Reason != "reconciled" || p.A.Amount != -4000 || p.B.Amount != -4000 {
				t.Errorf("probably fine pair = %+v", p)
			}
		}
		return len(got.Duplicates), len(got.ProbablyFine)
	}
	if list, fine := left(); list != 1 || fine != 1 {
		t.Fatalf("pairs = %d and %d probably fine, want 1 and 1", list, fine)
	}
	dismissAll := func(body any) {
		t.Helper()
		r := c.do(http.MethodPost, base+"/duplicates/dismiss-all", body, true)
		defer func() { _ = r.Body.Close() }()
		var got struct{ Dismissed int }
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil || r.StatusCode != http.StatusOK || got.Dismissed != 1 {
			t.Fatalf("dismiss all = %d, %+v (%v), want one", r.StatusCode, got, err)
		}
	}
	dismissAll(nil) // no body: the possible duplicates, as before
	if list, fine := left(); list != 0 || fine != 1 {
		t.Fatalf("after the list = %d and %d, want 0 and 1", list, fine)
	}
	dismissAll(map[string]any{"probablyFine": true})
	if list, fine := left(); list != 0 || fine != 0 {
		t.Fatalf("after the group = %d and %d, want 0 and 0", list, fine)
	}
}
