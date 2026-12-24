package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/backup"
)

// The scheduled backups (#959): the database's to administrators only, a
// wallet's to its owner only, and a file only by one of the scope's own names.
func TestKeptBackupsEndpoints(t *testing.T) {
	skipInOps(t)
	admin := newTestAPI(t)
	wid, _ := makeAccount(t, admin)
	wallet := "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/backups"

	call := func(c *testClient, method, path string, body any) (int, map[string]any) {
		t.Helper()
		resp := c.do(method, path, body, true)
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	files := func(out map[string]any) []any { l, _ := out["files"].([]any); return l }

	if code, out := call(admin, http.MethodGet, "/api/v1/admin/backups", nil); code != http.StatusOK ||
		out["schedule"].(map[string]any)["frequency"] != "off" || out["schedule"].(map[string]any)["enabled"] != true || len(files(out)) != 0 {
		t.Fatalf("fresh admin backups = %d %+v", code, out)
	}
	for _, body := range []map[string]any{{"frequency": "hourly", "keep": 7}, {"frequency": "daily", "keep": 91}} {
		if code, _ := call(admin, http.MethodPut, "/api/v1/admin/backups/schedule", body); code != http.StatusBadRequest {
			t.Fatalf("schedule %v = %d, want 400", body, code)
		}
	}
	if code, out := call(admin, http.MethodPut, "/api/v1/admin/backups/schedule", map[string]any{"frequency": "daily", "keep": 3}); code != http.StatusOK ||
		out["schedule"].(map[string]any)["keep"] != float64(3) {
		t.Fatalf("set schedule = %d %+v", code, out)
	}
	if code, _ := call(admin, http.MethodPut, wallet+"/schedule", map[string]any{"frequency": "weekly", "keep": 2}); code != http.StatusOK {
		t.Fatalf("set wallet schedule = %d", code)
	}

	// What the scheduler writes is listed and served.
	ctx := context.Background()
	if err := admin.kept.Backup(ctx, backup.Database, 3); err != nil {
		t.Fatal(err)
	}
	if err := admin.kept.Backup(ctx, wid, 2); err != nil {
		t.Fatal(err)
	}
	_, out := call(admin, http.MethodGet, "/api/v1/admin/backups", nil)
	dbName := files(out)[0].(map[string]any)["name"].(string)
	_, out = call(admin, http.MethodGet, wallet, nil)
	if len(files(out)) != 1 || out["schedule"].(map[string]any)["frequency"] != "weekly" {
		t.Fatalf("wallet backups = %+v", out)
	}
	walletName := files(out)[0].(map[string]any)["name"].(string)

	resp := admin.do(http.MethodGet, "/api/v1/admin/backups/files/"+dbName, nil, false)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(body[:15]) != "SQLite format 3" {
		t.Fatalf("download = %d", resp.StatusCode)
	}
	resp = admin.do(http.MethodGet, wallet+"/files/"+walletName, nil, false)
	var doc map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&doc)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || doc["version"] != float64(1) {
		t.Fatalf("wallet download = %d %+v", resp.StatusCode, doc["version"])
	}
	// No other name reaches a file: another scope's, or one outside the folder.
	for _, path := range []string{
		"/api/v1/admin/backups/files/" + walletName,
		wallet + "/files/" + dbName,
		"/api/v1/admin/backups/files/..%2F..%2Fcloudbank.db",
		"/api/v1/admin/backups/files/cloudbank.db",
	} {
		if code, _ := call(admin, http.MethodGet, path, nil); code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, code)
		}
		if code, _ := call(admin, http.MethodDelete, path, nil); code != http.StatusNotFound {
			t.Errorf("DELETE %s = %d, want 404", path, code)
		}
	}

	// Bob: no administrator; a member of the wallet, not its owner.
	admin.do(http.MethodPost, "/api/v1/admin/users",
		map[string]any{"username": "bob", "password": "bobssecret", "isAdmin": false}, true).Body.Close()
	bob := admin.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if code, _ := call(bob, http.MethodGet, wallet, nil); code != http.StatusNotFound {
		t.Fatalf("non-member = %d, want 404", code)
	}
	if _, err := admin.st.Write().Exec(`INSERT INTO wallet_members (wallet_id, user_id, role)
		SELECT ?, id, 'member' FROM users WHERE username = 'bob'`, wid); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, wallet},
		{http.MethodPut, wallet + "/schedule"},
		{http.MethodGet, wallet + "/files/" + walletName},
		{http.MethodDelete, wallet + "/files/" + walletName},
		{http.MethodGet, "/api/v1/admin/backups"},
		{http.MethodPut, "/api/v1/admin/backups/schedule"},
		{http.MethodGet, "/api/v1/admin/backups/files/" + dbName},
		{http.MethodDelete, "/api/v1/admin/backups/files/" + dbName},
		{http.MethodGet, "/api/v1/admin/integrity"},
	} {
		if code, _ := call(bob, c.method, c.path, map[string]any{"frequency": "off", "keep": 1}); code != http.StatusForbidden {
			t.Errorf("bob %s %s = %d, want 403", c.method, c.path, code)
		}
	}

	if code, _ := call(admin, http.MethodDelete, wallet+"/files/"+walletName, nil); code != http.StatusNoContent {
		t.Fatalf("delete = %d, want 204", code)
	}
	if _, out := call(admin, http.MethodGet, wallet, nil); len(files(out)) != 0 {
		t.Fatalf("after delete = %+v", out)
	}
}

// The check of every wallet says, per wallet, how many of each issue it has.
func TestAdminIntegrityAllWallets(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	c.do(http.MethodPost, "/api/v1/wallets/"+strconv.FormatInt(wid, 10)+"/transactions", map[string]any{
		"accountId": acc, "date": "2099-01-01", "amount": 1000, "status": 2,
	}, true).Body.Close()
	clean, _ := makeAccount(t, c)

	resp := c.do(http.MethodGet, "/api/v1/admin/integrity", nil, false)
	defer resp.Body.Close()
	var out struct {
		Wallets []struct {
			ID     int64  `json:"id"`
			Title  string `json:"title"`
			Issues []struct {
				Type  string `json:"type"`
				Count int    `json:"count"`
			} `json:"issues"`
		} `json:"wallets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("integrity = %d, %v", resp.StatusCode, err)
	}
	found := map[int64]int{}
	for _, w := range out.Wallets {
		for _, i := range w.Issues {
			found[w.ID] += i.Count
		}
		if w.Title == "" {
			t.Errorf("wallet %d has no title", w.ID)
		}
	}
	if len(out.Wallets) != 2 || found[wid] != 1 || found[clean] != 0 {
		t.Fatalf("integrity = %+v", out.Wallets)
	}
}
