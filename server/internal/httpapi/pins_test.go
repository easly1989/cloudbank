package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"testing"
)

// Pins (#903) are the signed-in user's, in one wallet: another user gets 404
// for the wallet, and a member who is not the pin's owner sees none and
// cannot remove it. The seventh is refused with 409 pins_full.
func TestDashboardPins(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	pins := "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/dashboard/pins"

	status := func(c *testClient, method, path string, body any) (int, map[string]any) {
		t.Helper()
		resp := c.do(method, path, body, true)
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	list := func(c *testClient) []map[string]any {
		t.Helper()
		resp := c.do(http.MethodGet, pins, nil, false)
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("list = %d", resp.StatusCode)
		}
		var out []map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	if got := list(admin); len(got) != 0 {
		t.Fatalf("fresh pins = %+v, want []", got)
	}
	code, p := status(admin, http.MethodPost, pins, map[string]any{"kind": "account", "accountId": acc})
	if code != http.StatusCreated || p["kind"] != "account" {
		t.Fatalf("pin = %d %+v, want 201", code, p)
	}
	pinID := int64(p["id"].(float64))
	if code, _ := status(admin, http.MethodPost, pins, map[string]any{"kind": "account", "accountId": acc}); code != http.StatusOK {
		t.Fatalf("pin again = %d, want 200", code)
	}
	if code, out := status(admin, http.MethodPost, pins, map[string]any{"kind": "account"}); code != http.StatusBadRequest {
		t.Fatalf("pin without target = %d %+v, want 400", code, out)
	}
	// Another wallet's account, category or goal is not this wallet's to pin.
	otherW, otherAcc := makeAccount(t, admin)
	var otherCat, otherGoal int64
	if err := admin.st.Write().QueryRow(`INSERT INTO categories (wallet_id, name) VALUES (?, 'Food') RETURNING id`, otherW).Scan(&otherCat); err != nil {
		t.Fatal(err)
	}
	if err := admin.st.Write().QueryRow(`INSERT INTO goals (wallet_id, name, target_amount) VALUES (?, 'Trip', 1000) RETURNING id`, otherW).Scan(&otherGoal); err != nil {
		t.Fatal(err)
	}
	for _, body := range []map[string]any{
		{"kind": "account", "accountId": otherAcc},
		{"kind": "budget", "categoryId": otherCat},
		{"kind": "goal", "goalId": otherGoal},
	} {
		code, out := status(admin, http.MethodPost, pins, body)
		if e, _ := out["error"].(map[string]any); code != http.StatusBadRequest || e["code"] != "invalid_reference" {
			t.Fatalf("foreign %v = %d %+v, want 400 invalid_reference", body["kind"], code, out)
		}
	}
	// A report with a key the Reports page does not write is refused.
	if code, _ := status(admin, http.MethodPost, pins, map[string]any{"kind": "report", "report": "tab=spending&x=1"}); code != http.StatusBadRequest {
		t.Fatalf("report with unknown key = %d, want 400", code)
	}

	// Bob, not a member: the wallet does not exist for him.
	admin.do(http.MethodPost, "/api/v1/admin/users",
		map[string]any{"username": "bob", "password": "bobssecret", "isAdmin": false}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{http.MethodGet, pins, nil},
		{http.MethodPost, pins, map[string]any{"kind": "account", "accountId": acc}},
		{http.MethodDelete, pins + "/" + strconv.FormatInt(pinID, 10), nil},
	} {
		if code, _ := status(bob, c.method, c.path, c.body); code != http.StatusNotFound {
			t.Fatalf("bob %s %s = %d, want 404", c.method, c.path, code)
		}
	}

	// Bob made a member: his own pins only, and the admin's pin is not his to remove.
	var bobID int64
	if err := admin.st.Read().QueryRow(`SELECT id FROM users WHERE username = 'bob'`).Scan(&bobID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.st.Write().Exec(`INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (?, ?, 'member')`, wid, bobID); err != nil {
		t.Fatal(err)
	}
	if got := list(bob); len(got) != 0 {
		t.Fatalf("bob sees %+v, want none", got)
	}
	if code, _ := status(bob, http.MethodDelete, pins+"/"+strconv.FormatInt(pinID, 10), nil); code != http.StatusNotFound {
		t.Fatalf("bob removes admin's pin = %d, want 404", code)
	}

	// Five more fill the admin's six; the seventh is refused. Bob still has room.
	for i := range 5 {
		if code, out := status(admin, http.MethodPost, pins, map[string]any{"kind": "report", "report": fmt.Sprintf("tab=spending&at=2026-0%d-01", i+1)}); code != http.StatusCreated {
			t.Fatalf("pin %d = %d %+v", i+2, code, out)
		}
	}
	code, out := status(admin, http.MethodPost, pins, map[string]any{"kind": "report", "report": "tab=cashflow"})
	if e, _ := out["error"].(map[string]any); code != http.StatusConflict || e["code"] != "pins_full" {
		t.Fatalf("7th pin = %d %+v, want 409 pins_full", code, out)
	}
	if code, _ := status(bob, http.MethodPost, pins, map[string]any{"kind": "account", "accountId": acc}); code != http.StatusCreated {
		t.Fatalf("bob's first pin = %d, want 201", code)
	}

	// Unpinned, the admin has room again.
	if code, _ := status(admin, http.MethodDelete, pins+"/"+strconv.FormatInt(pinID, 10), nil); code != http.StatusNoContent {
		t.Fatalf("unpin = %d, want 204", code)
	}
	if code, _ := status(admin, http.MethodDelete, pins+"/"+strconv.FormatInt(pinID, 10), nil); code != http.StatusNotFound {
		t.Fatalf("unpin twice = %d, want 404", code)
	}
	if got := list(admin); len(got) != 5 {
		t.Fatalf("admin pins after unpin = %d, want 5", len(got))
	}
}
