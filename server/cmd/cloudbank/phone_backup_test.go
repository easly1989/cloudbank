//go:build android || phone

package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math/rand/v2"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/phone"
	"github.com/easly1989/cloudbank/server/internal/store"
)

// phoneClient asks one run of a phone's server.
type phoneClient struct {
	*testing.T
	*child
	url string
}

func running(t *testing.T, dir string, env ...string) *phoneClient {
	t.Helper()
	c := startApp(t, dir, env...)
	return &phoneClient{t, c, c.address(t)}
}

// ask fails the test for a status other than want.
func (p *phoneClient) ask(method, path, kind string, body io.Reader, want int) []byte {
	p.Helper()
	req, err := http.NewRequest(method, p.url+"/api/v1"+path, body)
	if err != nil {
		p.Fatal(err)
	}
	req.Header.Set("Content-Type", kind)
	req.Header.Set("X-Requested-With", "test")
	req.AddCookie(&http.Cookie{Name: "cb_app", Value: testSecret})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		p.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	out, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != want {
		p.Fatalf("%s %s = %d %s, %v; want %d", method, path, resp.StatusCode, out, err, want)
	}
	return out
}

func (p *phoneClient) json(method, path, body string, want int) map[string]any {
	p.Helper()
	var out map[string]any
	_ = json.Unmarshal(p.ask(method, path, "application/json", strings.NewReader(body), want), &out)
	return out
}

// settle gives a new phone a wallet with one transaction, a photo of 3 MB and an
// AI key. It returns the paths of the wallet and of the photo.
func (p *phoneClient) settle(title string) (wallet, photo string) {
	p.Helper()
	p.json("POST", "/app/start", `{}`, 204)
	id := func(m map[string]any) string { return fmt.Sprintf("%.0f", m["id"]) }
	wallet = "/wallets/" + id(p.json("POST", "/wallets", `{"title":"`+title+`","baseCurrency":"EUR"}`, 201))
	account := id(p.json("POST", wallet+"/accounts", `{"name":"Cash","type":"cash"}`, 201))
	txn := id(p.json("POST", wallet+"/transactions", `{"accountId":`+account+`,"date":"2026-12-24","amount":-1250,"memo":"Bread"}`, 201))
	var form bytes.Buffer
	w := multipart.NewWriter(&form)
	_ = w.WriteField("transactionId", txn)
	f, _ := w.CreateFormFile("file", "receipt.jpg")
	_, _ = f.Write(bytes.Repeat([]byte(title), 3<<20/len(title)))
	_ = w.Close()
	var made map[string]any
	_ = json.Unmarshal(p.ask("POST", wallet+"/attachments", w.FormDataContentType(), &form, 201), &made)
	p.json("PUT", "/ai/settings", `{"enabled":true,"baseUrl":"http://127.0.0.1:1/v1","model":"m","apiKey":"sk-typed-by-hand"}`, 200)
	return wallet, wallet + "/attachments/" + id(made)
}

// The whole way with real servers: a backup on one phone, and back on another
// that has its own data and its own key.
func TestPhoneBackupAndRestore(t *testing.T) {
	from, to := t.TempDir(), t.TempDir()
	const firstKey, nextKey = "CB_SECRET_KEY=the-first-phone's", "CB_SECRET_KEY=the-next-phone's"
	const quiet = "CB_MONEY_INTERVAL=0" // it notes in the data how far it has looked
	a := running(t, from, firstKey, quiet)
	wallet, photo := a.settle("Casa")
	receipt := a.ask("GET", photo, "", nil, 200)
	made := a.json("POST", "/app/backup", "", 200)
	if made["attachments"] != 1.0 || made["version"] != version || fmt.Sprint(made["retype"]) != "[]" {
		t.Errorf("backup = %v", made)
	}
	file, err := os.ReadFile(filepath.Join(from, "backup", "cloudbank.zip"))
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(r)
		for _, secret := range []string{testSecret, "the-first-phone's", "sk-typed-by-hand"} {
			if bytes.Contains(data, []byte(secret)) {
				t.Errorf("%s in the backup has %s", f.Name, secret)
			}
		}
	}

	// Nothing new while the data stays as it is, also for the next run of the server.
	unless := "/app/backup?unless=" + url.QueryEscape(made["state"].(string))
	a.ask("GET", photo, "", nil, 200)
	a.json("POST", unless, "", 204)
	_ = a.stdin.Close()
	a.code(t)
	a = running(t, from, firstKey, quiet)
	a.json("POST", unless, "", 204)
	if again, err := os.ReadFile(filepath.Join(from, "backup", "cloudbank.zip")); err != nil || !bytes.Equal(again, file) {
		t.Errorf("another backup was made of the same data: %v", err)
	}
	a.json("PATCH", "/auth/me", `{"theme":"dark"}`, 200)
	if again := a.json("POST", unless, "", 200); again["state"] == made["state"] {
		t.Errorf("the state is still %v", again["state"])
	}

	b := running(t, to, nextKey)
	b.settle("Other")
	if got := b.json("GET", "/app/restore", "", 200); got["outcome"] != "none" || fmt.Sprint(got["retype"]) != "[]" {
		t.Errorf("before = %v", got)
	}
	b.json("POST", "/app/restore/apply", "", 409)
	seen := map[string]any{}
	_ = json.Unmarshal(b.ask("PUT", "/app/restore", "application/zip", bytes.NewReader(file), 200), &seen)
	if fmt.Sprint(seen["wallets"]) != "[map[title:Casa transactions:1]]" || fmt.Sprint(seen["retype"]) != "[ai]" ||
		seen["createdAt"] != made["createdAt"] || seen["size"] != made["size"] {
		t.Errorf("checked = %v, made = %v", seen, made)
	}
	b.json("DELETE", "/app/restore", "", 204)
	b.json("POST", "/app/restore/apply", "", 409)
	b.ask("PUT", "/app/restore", "application/zip", bytes.NewReader(file), 200)
	// The page of a new phone asks for this: nothing may be here that would be lost.
	if got := b.json("POST", "/app/restore/apply?ifEmpty=true", "", 409); fmt.Sprint(got["error"].(map[string]any)["code"]) != "in_use" {
		t.Errorf("over a wallet = %v", got)
	}
	b.json("POST", "/app/restore/apply", "", 204)
	// It stops by itself, in the clean way.
	if code := b.code(t); code != 0 {
		t.Fatalf("exit %d\n%s", code, b.stderr.String())
	}

	b = running(t, to, nextKey)
	if got := b.json("GET", "/app/restore", "", 200); got["outcome"] != "done" || fmt.Sprint(got["retype"]) != "[ai]" ||
		fmt.Sprint(got["restored"]) != fmt.Sprint(seen) {
		t.Errorf("after = %v, want %v in it", got, seen)
	}
	if got := b.json("GET", wallet, "", 200); got["title"] != "Casa" {
		t.Errorf("wallet = %v", got)
	}
	if got := b.ask("GET", photo, "", nil, 200); !bytes.Equal(got, receipt) {
		t.Errorf("the receipt has %d bytes, not the %d of before", len(got), len(receipt))
	}
	if got := b.json("GET", "/ai/settings", "", 200); got["hasKey"] != false || got["model"] != "m" {
		t.Errorf("AI settings = %v", got)
	}
	b.json("PUT", "/ai/settings", `{"enabled":true,"baseUrl":"http://127.0.0.1:1/v1","model":"m","apiKey":"sk-again"}`, 200)
	if got := b.json("GET", "/app/restore", "", 200); fmt.Sprint(got["retype"]) != "[]" {
		t.Errorf("with the key typed again = %v", got)
	}
	b.json("DELETE", "/app/restore", "", 204) // the person has seen it
	if got := b.json("GET", "/app/restore", "", 200); got["outcome"] != "none" || got["restored"] != nil {
		t.Errorf("once seen = %v", got)
	}
	b.ask("PUT", "/app/restore", "application/zip", strings.NewReader("no zip"), 422)
	b.json("POST", "/app/backup", "", 200)

	// On a phone that nobody has used.
	c := running(t, t.TempDir(), nextKey)
	c.ask("PUT", "/app/restore", "application/zip", bytes.NewReader(file), 200)
	c.json("POST", "/app/restore/apply?ifEmpty=true", "", 204)
	if code := c.code(t); code != 0 {
		t.Fatalf("exit %d\n%s", code, c.stderr.String())
	}
}

// Android kills the server at any moment of a restore: whatever starts next has
// one of the two phones' data, whole.
func TestPhoneKilledDuringRestore(t *testing.T) {
	from, base := t.TempDir(), t.TempDir()
	a := running(t, from)
	a.settle("New")
	a.json("POST", "/app/backup", "", 200)
	file, err := os.ReadFile(filepath.Join(from, "backup", "cloudbank.zip"))
	if err != nil {
		t.Fatal(err)
	}
	b := running(t, base)
	b.settle("Old")
	_ = b.stdin.Close()
	b.code(t)

	for i := range 8 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			dir := t.TempDir()
			if err := os.CopyFS(dir, os.DirFS(base)); err != nil {
				t.Fatal(err)
			}
			p := running(t, dir)
			p.json("PATCH", "/auth/me", `{"theme":"dark"}`, 200) // the last write is in the WAL
			want := "New"                                        // from the answer to apply on
			if i < 4 {
				want = "Old"
				go func() {
					req, _ := http.NewRequest("PUT", p.url+"/api/v1/app/restore", bytes.NewReader(file))
					req.AddCookie(&http.Cookie{Name: "cb_app", Value: testSecret})
					if resp, err := http.DefaultClient.Do(req); err == nil {
						_ = resp.Body.Close()
					}
				}()
			} else {
				p.ask("PUT", "/app/restore", "application/zip", bytes.NewReader(file), 200)
				p.json("POST", "/app/restore/apply", "", 204)
			}
			time.Sleep(rand.N(400 * time.Millisecond))
			_ = p.Process.Kill()
			_ = p.Wait()
			if i >= 4 { // and its first start too
				first := startApp(t, dir)
				time.Sleep(rand.N(800 * time.Millisecond))
				_ = first.Process.Kill()
				_ = first.Wait()
			}

			p = running(t, dir)
			var wallets []struct {
				ID    int64
				Title string
			}
			if err := json.Unmarshal(p.ask("GET", "/wallets", "", nil, 200), &wallets); err != nil || len(wallets) != 1 || wallets[0].Title != want {
				t.Fatalf("wallets = %v, %v; want %s", wallets, err, want)
			}
			if got := p.ask("GET", fmt.Sprintf("/wallets/%d/attachments/1", wallets[0].ID), "", nil, 200); !bytes.HasPrefix(got, []byte(want+want)) {
				t.Errorf("%s has the other's photo", want)
			}
			if got := p.json("GET", "/auth/me", "", 200)["theme"] == "dark"; got != (want == "Old") {
				t.Errorf("%s: the last write is there: %v", want, got)
			}
			if got := p.json("GET", "/ai/settings", "", 200)["enabled"]; got != (want == "Old") {
				t.Errorf("%s: the AI is on: %v", want, got)
			}
		})
	}
}

// What goes to the AI, and with which key, is for the person to say when the
// address comes from a file (#1060). A webhook in it has no sender on a phone.
func TestPhoneAsksNoRestoredAI(t *testing.T) {
	asked := make(chan string, 100)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked <- r.URL.Path + " " + r.Header.Get("Authorization")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"Food"}}]}`)
	}))
	defer provider.Close()

	from, to := t.TempDir(), t.TempDir()
	a := running(t, from)
	wallet, _ := a.settle("Casa")
	a.json("PUT", "/ai/settings", `{"enabled":false,"baseUrl":"`+provider.URL+`/v1","model":"m","apiKey":"sk-typed-by-hand"}`, 200)
	a.json("POST", wallet+"/categories", `{"name":"Food"}`, 201)
	for _, days := range []int{-7, -31} { // the last week's report, or the last month's
		date := time.Now().AddDate(0, 0, days).Format(time.DateOnly)
		a.json("POST", wallet+"/transactions", `{"accountId":1,"date":"`+date+`","amount":-1250}`, 201)
	}
	_ = a.stdin.Close()
	a.code(t)
	// As in a changed file. The app itself would ask as soon as the AI is on.
	st, err := store.Open(from)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`UPDATE ai_settings SET enabled = 1, reports_on = 1, weekly_on = 1, suggest_on = 1`,
		`INSERT INTO notification_channels (user_id, channel, target, local_ok, verified) SELECT id, 'webhook', '` + provider.URL + `/hook', 1, 1 FROM users`,
		`INSERT INTO notification_deliveries (user_id, channel, payload, next_at) SELECT id, 'webhook', '{}', '2026-01-01T00:00:00.000Z' FROM users`,
	} {
		if _, err := st.Write().Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	d := phone.NewData(from)
	d.Store = st
	if _, err := d.Backup(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	file, err := os.ReadFile(filepath.Join(from, "backup", "cloudbank.zip"))
	if err != nil {
		t.Fatal(err)
	}

	b := running(t, to)
	b.ask("PUT", "/app/restore", "application/zip", bytes.NewReader(file), 200)
	b.json("POST", "/app/restore/apply?ifEmpty=true", "", 204)
	b.code(t)
	b = running(t, to)
	got := b.json("GET", "/app/restore", "", 200)["restored"].(map[string]any)
	if want := provider.URL + "/v1"; got["aiAddress"] != want {
		t.Errorf("the page names %v, want %s", got["aiAddress"], want)
	}
	const suggest = `{"payee":"Market"}`
	b.json("POST", wallet+"/ai/suggest-category", suggest, 400)
	b.json("POST", "/app/catch-up", "", 204)
	time.Sleep(time.Second) // the reports come by themselves
	if len(asked) > 0 {
		t.Fatalf("before the person said yes, it was asked: %s", <-asked)
	}

	settings := b.json("GET", "/ai/settings", "", 200)
	if settings["enabled"] != false || settings["hasKey"] != true || settings["baseUrl"] != provider.URL+"/v1" {
		t.Errorf("AI settings = %v", settings)
	}
	b.json("PUT", "/ai/settings", `{"enabled":true,"baseUrl":"`+provider.URL+`/v1","model":"m"}`, 200)
	b.json("POST", wallet+"/ai/suggest-category", suggest, 200)
	if len(asked) == 0 {
		t.Error("after the person said yes, it was not asked")
	}
	// The page may come once more, after the address was changed in Settings.
	b.json("PUT", "/ai/settings", `{"enabled":false,"baseUrl":"https://other.example/v1","model":"m"}`, 200)
	got = b.json("GET", "/app/restore", "", 200)["restored"].(map[string]any)
	if got["aiAddress"] != "other.example/v1" {
		t.Errorf("the page names %v, want the address that it turns on", got["aiAddress"])
	}
	for range len(asked) {
		if got := <-asked; got != "/v1/chat/completions Bearer sk-typed-by-hand" {
			t.Errorf("asked for %s", got)
		}
	}
}

// A restored file may name a single sign-on provider: no start may ask it.
func TestPhoneAsksNoSavedProvider(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	asked := make(chan string, 10)
	provider := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { asked <- r.URL.Path }))
	defer provider.Close()
	if _, err := st.Write().Exec(`INSERT INTO oidc_settings (id, issuer, client_id, client_secret, redirect_url, scopes, name)
		VALUES (1, ?, 'x', 'x', 'http://localhost/', '', 'x')`, provider.URL); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	running(t, dir).json("GET", "/app/restore", "", 200)
	if len(asked) > 0 {
		t.Errorf("it was asked for %s", <-asked)
	}
}
