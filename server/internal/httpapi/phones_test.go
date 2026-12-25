package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

const testVerifier = "a-verifier-only-the-app-knows-0123456789abcdef"

func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// app sends a request as the phone's app does: no cookie, no X-Requested-With.
func app(t *testing.T, c *testClient, method, path, bearer string, body any) (int, map[string]any) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	}
	req, _ := http.NewRequest(method, c.base+path, rd)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

// linkCode is the user's "Link" on the page.
func linkCode(t *testing.T, c *testClient, name string) string {
	t.Helper()
	resp := c.do(http.MethodPost, "/api/v1/auth/phones/link", map[string]any{"name": name, "challenge": challengeOf(testVerifier)}, true)
	defer resp.Body.Close()
	var out struct {
		Code string `json:"code"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != http.StatusCreated || out.Code == "" {
		t.Fatalf("link code = %d", resp.StatusCode)
	}
	return out.Code
}

func status(t *testing.T, c *testClient, method, path string, body any) int {
	t.Helper()
	resp := c.do(method, path, body, true)
	resp.Body.Close()
	return resp.StatusCode
}

func TestLinkRenameAndUnlinkAPhone(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)

	exchange := map[string]any{"code": linkCode(t, c, " Pixel 8 "), "verifier": testVerifier}
	got, out := app(t, c, http.MethodPost, "/api/v1/app-sync/link", "", exchange)
	credential, _ := out["credential"].(string)
	if got != http.StatusCreated || !strings.HasPrefix(credential, "cbd_") || len(credential) != 47 {
		t.Fatalf("link = %d, a credential of %d characters", got, len(credential))
	}
	if got, out := app(t, c, http.MethodPost, "/api/v1/app-sync/link", "", exchange); got != http.StatusBadRequest || codeOf(out) != "link_failed" {
		t.Errorf("the same code again = %d %v", got, out)
	}

	got, out = app(t, c, http.MethodGet, "/api/v1/app-sync/status", credential, nil)
	phone, _ := out["phone"].(map[string]any)
	user, _ := out["user"].(map[string]any)
	if got != http.StatusOK || out["syncVersion"] != 1.0 || out["version"] != "dev" || phone["name"] != "Pixel 8" || user["username"] != "admin" || len(user) != 2 {
		t.Fatalf("status = %d %v", got, out)
	}
	path := fmt.Sprintf("/api/v1/auth/phones/%v", phone["id"])

	// Someone else's phone does not exist, and an API token manages none.
	if got := status(t, c, http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "giulia", "password": "supersecret"}); got != http.StatusCreated {
		t.Fatalf("create user = %d", got)
	}
	g := c.fork()
	status(t, g, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "giulia", "password": "supersecret"})
	if got := status(t, g, http.MethodPatch, path, map[string]any{"name": "mine"}); got != http.StatusNotFound {
		t.Errorf("rename someone else's phone = %d, want 404", got)
	}
	if got := status(t, g, http.MethodDelete, path, nil); got != http.StatusNotFound {
		t.Errorf("unlink someone else's phone = %d, want 404", got)
	}
	listed := func(c *testClient) string {
		resp := c.do(http.MethodGet, "/api/v1/auth/phones", nil, false)
		defer resp.Body.Close()
		list, _ := io.ReadAll(resp.Body)
		return strings.TrimSpace(string(list))
	}
	if got := listed(g); got != "[]" {
		t.Errorf("someone else sees %s", got)
	}
	if got := listed(c); !strings.Contains(got, `"Pixel 8"`) || strings.Contains(got, "credential") {
		t.Errorf("the owner sees %s", got)
	}
	resp := c.do(http.MethodPost, "/api/v1/auth/tokens", map[string]any{"name": "script", "scope": "write"}, true)
	var tok struct {
		Token string `json:"token"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tok)
	resp.Body.Close()
	for _, r := range [][2]string{
		{http.MethodGet, "/api/v1/auth/phones"}, {http.MethodPost, "/api/v1/auth/phones/link"},
		{http.MethodPatch, path}, {http.MethodDelete, path},
	} {
		if got, _ := app(t, c, r[0], r[1], tok.Token, nil); got != http.StatusForbidden {
			t.Errorf("%s %s with an API token = %d, want 403", r[0], r[1], got)
		}
	}

	if got := status(t, c, http.MethodPatch, path, map[string]any{"name": "Work"}); got != http.StatusNoContent {
		t.Errorf("rename = %d", got)
	}
	if _, out := app(t, c, http.MethodGet, "/api/v1/app-sync/status", credential, nil); out["phone"].(map[string]any)["name"] != "Work" {
		t.Errorf("after the rename: %v", out)
	}

	// Unlinked and unknown are two answers: a phone deletes its copy on the first.
	if got := status(t, c, http.MethodDelete, path, nil); got != http.StatusNoContent {
		t.Fatalf("unlink = %d", got)
	}
	if got, out := app(t, c, http.MethodGet, "/api/v1/app-sync/status", credential, nil); got != http.StatusGone || codeOf(out) != "phone_unlinked" {
		t.Errorf("an unlinked phone = %d %v", got, out)
	}
	if got, out := app(t, c, http.MethodGet, "/api/v1/app-sync/status", credential+"x", nil); got != http.StatusUnauthorized || codeOf(out) != "unauthorized" {
		t.Errorf("an unknown credential = %d %v", got, out)
	}
	if got := status(t, c, http.MethodDelete, path, nil); got != http.StatusNotFound {
		t.Errorf("unlink twice = %d, want 404", got)
	}
	if got := listed(c); got != "[]" {
		t.Errorf("the list still has %s", got)
	}
}

func TestLinkingIsRateLimited(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)
	if got := status(t, c, http.MethodPost, "/api/v1/auth/phones/link", map[string]any{"name": "x", "challenge": "short"}); got != http.StatusBadRequest {
		t.Errorf("a bad challenge = %d, want 400", got)
	}
	good := map[string]any{"code": linkCode(t, c, "Pixel 8"), "verifier": testVerifier}
	body := map[string]any{"code": "wrong", "verifier": testVerifier}
	for range 30 {
		if got, out := app(t, c, http.MethodPost, "/api/v1/app-sync/link", "", body); got != http.StatusBadRequest || codeOf(out) != "link_failed" {
			t.Fatalf("a wrong code = %d %v", got, out)
		}
	}
	if got, _ := app(t, c, http.MethodPost, "/api/v1/app-sync/link", "", body); got != http.StatusTooManyRequests {
		t.Errorf("the 31st wrong code in a minute = %d, want 429", got)
	}
	// Behind a proxy they may be anyone's: a right code still links.
	b, _ := json.Marshal(good)
	resp, err := http.Post(c.base+"/api/v1/app-sync/link", "application/json", strings.NewReader(string(b)))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated || resp.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("a right code after them = %d, Cache-Control %q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
}

// A phone's credential opens nothing outside /app-sync/, and nothing else opens
// what is inside it, whatever route is added.
func TestPhoneCredentialWorksOnlyUnderAppSync(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := auth.NewService(db.New(st.Write()))
	u, session, err := svc.Setup(ctx, "admin", "", "supersecret", "")
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := svc.CreateAPIToken(ctx, u.ID, "script", auth.ScopeWrite, "")
	if err != nil {
		t.Fatal(err)
	}
	code, err := svc.NewPhoneCode(ctx, u.ID, "Pixel 8", challengeOf(testVerifier))
	if err != nil {
		t.Fatal(err)
	}
	_, _, credential, err := svc.LinkPhone(ctx, "", code, testVerifier)
	if err != nil {
		t.Fatal(err)
	}

	param := regexp.MustCompile(`\{[^}]+\}`)
	opts := everyService(Options{Auth: svc, Logger: slog.New(slog.DiscardHandler)})
	for _, ssoOnly := range []bool{false, true} {
		opts.SSOOnly = ssoOnly
		h := New(opts)
		inside, outside := 0, 0
		if err := chi.Walk(h.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
			ask := func(bearer, cookie string) int {
				path := strings.TrimSuffix(param.ReplaceAllString(route, "1"), "*")
				req := httptest.NewRequest(method, path, strings.NewReader("{}"))
				req.Header.Set("X-Requested-With", "XMLHttpRequest")
				if bearer != "" {
					req.Header.Set("Authorization", "Bearer "+bearer)
				}
				if cookie != "" {
					req.AddCookie(&http.Cookie{Name: sessionCookie, Value: cookie})
				}
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				return rec.Code
			}
			switch {
			case route == appSyncPath+"/link": // needs no credential
			case strings.HasPrefix(route, appSyncPath+"/"):
				inside++
				if got := ask(credential, ""); got == http.StatusUnauthorized {
					t.Errorf("%s %s refuses the phone", method, route)
				}
				for name, got := range map[string]int{
					"a session": ask("", session), "an API token": ask(token, ""), "nothing": ask("", ""),
					"a phone's credential as a session": ask("", credential),
				} {
					if got != http.StatusUnauthorized {
						t.Errorf("%s %s with %s = %d, want 401", method, route, name, got)
					}
				}
			default:
				outside++
				// A signed-in browser beside it changes nothing.
				for _, cookie := range []string{"", session} {
					if got := ask(credential, cookie); got != http.StatusUnauthorized {
						t.Errorf("%s %s with a phone's credential = %d, want 401", method, route, got)
					}
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		// The router matches the escaped path: this one is not under /app-sync/.
		req := httptest.NewRequest(http.MethodGet, "/api%2fv1/app-sync/x", nil)
		req.Header.Set("Authorization", "Bearer "+credential)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("an escaped path with a phone's credential = %d, want 401", rec.Code)
		}
		if inside == 0 || outside < 200 {
			t.Fatalf("only %d routes inside and %d outside", inside, outside)
		}
	}
	// A failure of the server's own is neither "unknown" nor "unlinked": a phone
	// deletes its copy on the second.
	_ = st.Close()
	req := httptest.NewRequest(http.MethodGet, appSyncPath+"/status", nil)
	req.Header.Set("Authorization", "Bearer "+credential)
	rec := httptest.NewRecorder()
	New(opts).ServeHTTP(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("with the database closed = %d, want 500", rec.Code)
	}
}

func TestTheDemoLinksNoPhones(t *testing.T) {
	c, _ := newDemoAPI(t, demoLimits())
	if got := status(t, c, http.MethodPost, appSyncPath+"/link", map[string]any{"code": "x"}); got != http.StatusNotFound {
		t.Errorf("link in the demo = %d, want 404", got)
	}
	if got, out := app(t, c, http.MethodGet, appSyncPath+"/status", "", nil); got != http.StatusNotFound {
		t.Errorf("status in the demo = %d %v, want 404", got, out)
	}
}
