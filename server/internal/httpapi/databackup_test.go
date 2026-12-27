package httpapi

import (
	"bufio"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestPreferencesRoundTrip(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)

	resp := c.do(http.MethodPatch, "/api/v1/auth/me", map[string]any{
		"locale": "it", "theme": "dark",
		"preferences": map[string]any{"dateFormat": "dd/MM/yyyy", "startScreen": "accounts"},
	}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("patch me = %d, want 200", resp.StatusCode)
	}
	resp.Body.Close()

	resp = c.do(http.MethodGet, "/api/v1/auth/me", nil, false)
	defer resp.Body.Close()
	var me struct {
		Locale      string `json:"locale"`
		Theme       string `json:"theme"`
		Preferences struct {
			DateFormat  string `json:"dateFormat"`
			StartScreen string `json:"startScreen"`
		} `json:"preferences"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&me)
	if me.Locale != "it" || me.Theme != "dark" ||
		me.Preferences.DateFormat != "dd/MM/yyyy" || me.Preferences.StartScreen != "accounts" {
		t.Fatalf("me after patch = %+v", me)
	}
}

func TestIntegrityEndpoint(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)

	// A reconciled transaction dated in the future is an anomaly.
	c.do(http.MethodPost, base+"/transactions", map[string]any{
		"accountId": acc, "date": "2099-01-01", "amount": 1000, "status": 2,
	}, true).Body.Close()

	resp := c.do(http.MethodGet, base+"/integrity", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("integrity = %d, want 200", resp.StatusCode)
	}
	var out struct {
		Issues []struct {
			Type    string `json:"type"`
			Count   int    `json:"count"`
			Fixable bool   `json:"fixable"`
		} `json:"issues"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	resp.Body.Close()
	var found bool
	for _, i := range out.Issues {
		if i.Type == "future_reconciled" && i.Count == 1 && i.Fixable {
			found = true
		}
	}
	if !found {
		t.Fatalf("future_reconciled not reported: %+v", out.Issues)
	}

	// Fix it.
	fresp := c.do(http.MethodPost, base+"/integrity/fix", map[string]any{"type": "future_reconciled"}, true)
	if fresp.StatusCode != http.StatusOK {
		t.Fatalf("fix = %d, want 200", fresp.StatusCode)
	}
	var fix struct {
		Fixed int `json:"fixed"`
	}
	_ = json.NewDecoder(fresp.Body).Decode(&fix)
	fresp.Body.Close()
	if fix.Fixed != 1 {
		t.Fatalf("fixed = %d, want 1", fix.Fixed)
	}
}

func TestWalletBackupRestore(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)
	c.do(http.MethodPost, base+"/transactions", map[string]any{
		"accountId": acc, "date": "2026-01-15", "amount": -5000,
	}, true).Body.Close()

	// Download the backup as a JSON document.
	resp := c.do(http.MethodGet, base+"/backup", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("backup = %d, want 200", resp.StatusCode)
	}
	var doc map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		t.Fatalf("decode backup: %v", err)
	}
	resp.Body.Close()

	// Restore it into a new wallet.
	rresp := c.do(http.MethodPost, "/api/v1/backup/restore", doc, true)
	if rresp.StatusCode != http.StatusCreated {
		t.Fatalf("restore = %d, want 201", rresp.StatusCode)
	}
	var restored struct {
		WalletID int64 `json:"walletId"`
	}
	_ = json.NewDecoder(rresp.Body).Decode(&restored)
	rresp.Body.Close()
	if restored.WalletID == wid || restored.WalletID == 0 {
		t.Fatalf("restored wallet id = %d (must be new)", restored.WalletID)
	}

	// The restored wallet has the account and its transaction.
	nbase := "/api/v1/wallets/" + strconv.FormatInt(restored.WalletID, 10)
	aresp := c.do(http.MethodGet, nbase+"/accounts", nil, false)
	var accts []map[string]any
	_ = json.NewDecoder(aresp.Body).Decode(&accts)
	aresp.Body.Close()
	if len(accts) != 1 {
		t.Fatalf("restored accounts = %d, want 1", len(accts))
	}
}

// The page sends the file as it is on the disk. It used to parse it first, which
// skipped a byte order mark and refused a file with text after the document.
func TestRestoreTakesWhatABrowserReads(t *testing.T) {
	c := newTestAPI(t)
	wid, _ := makeAccount(t, c)
	resp := c.do(http.MethodGet, "/api/v1/wallets/"+strconv.FormatInt(wid, 10)+"/backup", nil, false)
	data, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("backup = %d, %v", resp.StatusCode, err)
	}
	doc := string(data)
	const mark = "\xef\xbb\xbf"
	for name, tc := range map[string]struct {
		body string
		want int
	}{
		"as saved":          {doc, http.StatusCreated},
		"byte order mark":   {mark + doc, http.StatusCreated},
		"spaces after it":   {doc + " \r\n\t", http.StatusCreated},
		"two marks":         {mark + mark + doc, http.StatusBadRequest},
		"text after it":     {doc + "x", http.StatusBadRequest},
		"a second document": {doc + doc, http.StatusBadRequest},
		"a bracket after":   {doc + "}", http.StatusBadRequest},
		"cut off":           {doc[:len(doc)/2], http.StatusBadRequest},
		"only a mark":       {mark, http.StatusBadRequest},
		"empty":             {"", http.StatusBadRequest},
	} {
		r := c.doRaw(http.MethodPost, "/api/v1/backup/restore", tc.body)
		answer, _ := io.ReadAll(r.Body)
		r.Body.Close()
		if r.StatusCode != tc.want {
			t.Errorf("%s: %d %s, want %d", name, r.StatusCode, answer, tc.want)
		}
	}
	// What was refused has restored nothing.
	wresp := c.do(http.MethodGet, "/api/v1/wallets", nil, false)
	defer wresp.Body.Close()
	var wallets []any
	_ = json.NewDecoder(wresp.Body).Decode(&wallets)
	if len(wallets) != 4 {
		t.Errorf("wallets = %d, want the first and three restored", len(wallets))
	}
}

func TestAdminHotBackup(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)

	resp := c.do(http.MethodGet, "/api/v1/admin/backup", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin backup = %d, want 200", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	// A SQLite file starts with the "SQLite format 3\0" magic header.
	if len(body) < 16 || string(body[:15]) != "SQLite format 3" {
		t.Fatalf("backup body is not a SQLite file (len=%d)", len(body))
	}

	// A non-admin user cannot download it.
	c.do(http.MethodPost, "/api/v1/admin/users",
		map[string]any{"username": "bob", "password": "bobssecret", "isAdmin": false}, true).Body.Close()
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	resp = c.do(http.MethodGet, "/api/v1/admin/backup", nil, false)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("bob admin backup = %d, want 403", resp.StatusCode)
	}
}

func TestAdminUpdateCheck(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)

	read := func(resp *http.Response) map[string]any {
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}
	st := read(c.do(http.MethodGet, "/api/v1/admin/updates", nil, false))
	if st["enabled"] != true || st["current"] != "dev" || st["channel"] != "" || st["available"] != false {
		t.Fatalf("status = %v", st)
	}
	st = read(c.do(http.MethodPut, "/api/v1/admin/updates", map[string]any{"enabled": false}, true))
	if st["enabled"] != false {
		t.Fatalf("after turning off = %v", st)
	}
	st = read(c.do(http.MethodPost, "/api/v1/admin/updates/check", nil, true))
	if st["enabled"] != false || st["checkedAt"] != nil {
		t.Fatalf("a check while off = %v", st)
	}

	// Only an admin can update the server, so only an admin is told.
	c.do(http.MethodPost, "/api/v1/admin/users",
		map[string]any{"username": "bob", "password": "bobssecret", "isAdmin": false}, true).Body.Close()
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	for _, m := range []string{http.MethodGet, http.MethodPut} {
		resp := c.do(m, "/api/v1/admin/updates", map[string]any{"enabled": true}, m != http.MethodGet)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("bob %s = %d, want 403", m, resp.StatusCode)
		}
	}
}

// A file that cannot be read once the answer has begun cuts the connection:
// the client must not take what it got for a whole backup.
func TestBackupCutShortIsNotWhole(t *testing.T) {
	c := newTestAPI(t)
	wid, acc := makeAccount(t, c)
	uploadAttachment(t, c, wid, makeTxn(t, c, wid, acc), "a.pdf", "application/pdf", []byte("data")).Body.Close()
	files, err := filepath.Glob(filepath.Join(c.dir, "attachments", "*", "*"))
	if err != nil || len(files) != 1 {
		t.Fatalf("files = %v, %v", files, err)
	}
	url := c.base + "/api/v1/wallets/" + strconv.FormatInt(wid, 10) + "/backup"
	resp, body := getHTTP10(t, c, url)
	if resp.StatusCode != http.StatusOK || resp.ContentLength != int64(len(body)) || !json.Valid(body) {
		t.Fatalf("HTTP/1.0 = %d, length %d for %d bytes: %s", resp.StatusCode, resp.ContentLength, len(body), body)
	}
	// A folder in its place can be opened but not read.
	if err := os.Remove(files[0]); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(files[0], 0o750); err != nil {
		t.Fatal(err)
	}
	if resp, body := getHTTP10(t, c, url); resp.StatusCode != http.StatusInternalServerError {
		t.Errorf("a cut backup over HTTP/1.0 = %d %s, want 500", resp.StatusCode, body)
	}
	resp, err = c.hc.Get(url)
	if err != nil {
		return // cut before the header was sent
	}
	defer resp.Body.Close()
	if body, err := io.ReadAll(resp.Body); err == nil {
		t.Fatalf("a cut backup arrived as a whole one: %d %s", resp.StatusCode, body)
	}
}

// getHTTP10 asks as nginx does by default. Go's own client cannot.
func getHTTP10(t *testing.T, c *testClient, url string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	var cookies []string
	for _, k := range c.hc.Jar.Cookies(req.URL) {
		cookies = append(cookies, k.Name+"="+k.Value)
	}
	conn, err := net.Dial("tcp", req.URL.Host)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if _, err := io.WriteString(conn, "GET "+req.URL.Path+" HTTP/1.0\r\nHost: "+req.URL.Host+
		"\r\nCookie: "+strings.Join(cookies, "; ")+
		"\r\nX-Requested-With: CloudBank\r\nAccept-Encoding: gzip\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(conn), req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, body
}
