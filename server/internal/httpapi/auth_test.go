package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/ai"
	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/assetvaluation"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/bills"
	"github.com/easly1989/cloudbank/server/internal/budget"
	"github.com/easly1989/cloudbank/server/internal/category"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/dashboard"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/importer"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/insight"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/mailingest"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/report"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/tag"
	"github.com/easly1989/cloudbank/server/internal/template"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
	"github.com/easly1989/cloudbank/server/internal/updates"
	"github.com/easly1989/cloudbank/server/internal/vehicle"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

// stubRateProvider returns fixed rates against an EUR base for the currency
// refresh tests (no network).
type stubRateProvider struct{}

func (stubRateProvider) Latest(_ context.Context, base string) (map[string]float64, string, error) {
	if base != "EUR" {
		return nil, "", errors.New("unsupported base")
	}
	// USD and GBP are covered; other codes deliberately are not.
	return map[string]float64{"USD": 1.10, "GBP": 0.80}, "2026-06-18", nil
}

type testClient struct {
	t    *testing.T
	base string
	hc   *http.Client
	// st is the server's database, for a test to seed what no endpoint can
	// make (a mailbox needs a Microsoft sign-in).
	st *store.Store
	// kept writes the scheduled backups the scheduler would (#959).
	kept *backup.Kept
	// dir is where the database and the attachments are, and replay what runs a
	// phone's requests on them (#986).
	dir    string
	replay *Replay
}

func newTestAPI(t *testing.T) *testClient {
	t.Helper()
	return openTestAPI(t, t.TempDir())
}

func openTestAPI(t *testing.T, dir string) *testClient {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	// CB_TEST_OP=1 answers every request of the suite inside an op (#976), as
	// the ones a phone queued are.
	read, write := st.Read(), st.Write()
	var ops *store.Ops
	if os.Getenv("CB_TEST_OP") != "" {
		ops = store.NewOps(st.Write())
		t.Cleanup(func() { _ = ops.Close() })
		read, write = ops.DB(), ops.DB()
	}

	svc := auth.NewService(db.New(write))
	wsvc := wallet.NewService(write)
	csvc := currency.NewService(write)
	asvc := account.NewService(write)
	catsvc := category.NewService(write)
	psvc := payee.NewService(write)
	tsvc := transaction.NewService(write)
	tagsvc := tag.NewService(write)
	vehsvc := vehicle.NewService(write)
	goalsvc := goal.NewService(write)
	xsvc := transfer.NewService(write)
	dsvc := dashboard.NewService(write)
	tplsvc := template.NewService(write)
	ssvc := schedule.NewService(write, tsvc, xsvc, nil)
	asvc2 := assignment.NewService(write)
	bsvc := budget.NewService(write)
	rsvc := report.NewService(write)
	impsvc := importer.NewService(write)
	csvsvc := importio.NewService(write, tsvc, asvc2, asvc)
	intsvc := integrity.NewService(write)
	bksvc := backup.NewService(write)
	files := filepath.Join(dir, "attachments")
	attsvc := attachment.NewService(write, files)
	attsvc.SetOps(ops)
	tsvc.SetAttachmentPurger(attsvc.RemoveFiles)
	bksvc.SetAttachments(attsvc)
	// Microsoft is never reached in these tests: the mail endpoints are
	// exercised for their gate (CB_SECRET_KEY) and their wallet scoping.
	// Webhooks are sent for real, to the tests' own httptest servers; no mail server.
	nsvc := notify.NewService(read, write, nil)
	nsvc.SetSender(notify.ChannelWebhook, notify.NewWebhookSender())
	aisvc := ai.NewService(read, write)
	insightsvc := insight.NewService(read, write, aisvc, rsvc, bsvc, ssvc)
	insightsvc.SetNotify(nsvc)
	mailsvc := mailingest.NewService(read, write, mailingest.NewMicrosoft("test-client", "http://127.0.0.1:1", nil))
	kept := backup.NewKept(write, t.TempDir(), st, bksvc, true)
	replay := NewReplay(st.Write(), files, nil)
	handler := New(Options{
		Auth: svc, AppSync: appsync.NewService(read), Replay: replay, Once: replay, Wallets: wsvc, Currencies: csvc, Accounts: asvc, AssetValuations: assetvaluation.NewService(write),
		Categories: catsvc, Payees: psvc, Transactions: tsvc, Tags: tagsvc, Vehicles: vehsvc, Goals: goalsvc, Transfers: xsvc, Dashboard: dsvc, Pins: pin.NewService(write), Bills: bills.NewService(read), Templates: tplsvc, Schedules: ssvc, Assignments: asvc2, Budgets: bsvc, Reports: rsvc, Import: impsvc, CSV: csvsvc, RateProvider: stubRateProvider{},
		Integrity: intsvc, Backup: bksvc, Attachments: attsvc, Mail: mailsvc, Notifications: nsvc, AI: aisvc, Insights: insightsvc, HotBackup: st, DataDir: t.TempDir(), KeptBackups: kept, Health: st,
		// A local build: the check follows no channel, so it never goes online.
		Updates:   updates.New(write, "dev", true),
		noTimeout: ops != nil,
	})
	if ops != nil {
		handler = inOps(ops, handler)
	}
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)

	jar, _ := cookiejar.New(nil)
	return &testClient{t: t, base: srv.URL, hc: &http.Client{Jar: jar}, st: st, kept: kept, dir: dir, replay: replay}
}

// fork returns a second client against the same server with its own cookie jar,
// for testing cross-user isolation.
func (c *testClient) fork() *testClient {
	jar, _ := cookiejar.New(nil)
	return &testClient{t: c.t, base: c.base, hc: &http.Client{Jar: jar}, st: c.st, kept: c.kept, dir: c.dir, replay: c.replay}
}

// do issues a request. When csrf is true the X-Requested-With header is sent.
func (c *testClient) do(method, path string, body any, csrf bool) *http.Response {
	c.t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, c.base+path, rdr)
	if err != nil {
		c.t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if csrf {
		req.Header.Set("X-Requested-With", "XMLHttpRequest")
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	return resp
}

func decodeUser(t *testing.T, resp *http.Response) userResponse {
	t.Helper()
	defer resp.Body.Close()
	var u userResponse
	if err := json.NewDecoder(resp.Body).Decode(&u); err != nil {
		t.Fatalf("decode user: %v", err)
	}
	return u
}

func needsSetup(t *testing.T, c *testClient) bool {
	t.Helper()
	resp := c.do(http.MethodGet, "/api/v1/setup/status", nil, false)
	defer resp.Body.Close()
	var out struct {
		NeedsSetup bool `json:"needsSetup"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return out.NeedsSetup
}

func TestSetupAndAuthFlow(t *testing.T) {
	c := newTestAPI(t)

	if !needsSetup(t, c) {
		t.Fatal("fresh instance should need setup")
	}

	// Complete setup → creates admin and logs in (cookie set on the jar).
	resp := c.do(http.MethodPost, "/api/v1/setup",
		map[string]any{"username": "admin", "email": "a@b.c", "password": "supersecret"}, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup status = %d, want 201", resp.StatusCode)
	}
	admin := decodeUser(t, resp)
	if !admin.IsAdmin {
		t.Fatal("setup user is not admin")
	}

	if needsSetup(t, c) {
		t.Fatal("instance still needs setup after setup")
	}

	// /auth/me returns the logged-in admin.
	resp = c.do(http.MethodGet, "/api/v1/auth/me", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("me status = %d, want 200", resp.StatusCode)
	}
	if u := decodeUser(t, resp); u.Username != "admin" {
		t.Fatalf("me username = %q", u.Username)
	}

	// Setup is one-shot.
	resp = c.do(http.MethodPost, "/api/v1/setup",
		map[string]any{"username": "x", "password": "supersecret"}, true)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("second setup status = %d, want 409", resp.StatusCode)
	}
	resp.Body.Close()

	// Logout → /auth/me is now unauthorized.
	resp = c.do(http.MethodPost, "/api/v1/auth/logout", nil, true)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("logout status = %d, want 204", resp.StatusCode)
	}
	resp.Body.Close()
	resp = c.do(http.MethodGet, "/api/v1/auth/me", nil, false)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("me after logout = %d, want 401", resp.StatusCode)
	}
	resp.Body.Close()

	// Wrong then right login.
	resp = c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "admin", "password": "nope"}, true)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bad login = %d, want 401", resp.StatusCode)
	}
	resp.Body.Close()
	resp = c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "admin", "password": "supersecret"}, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("good login = %d, want 200", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestCSRFRejectsMissingHeader(t *testing.T) {
	c := newTestAPI(t)
	resp := c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "admin", "password": "supersecret"}, false)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("login without X-Requested-With = %d, want 403", resp.StatusCode)
	}
}

func TestNoSelfRegistration(t *testing.T) {
	c := newTestAPI(t)
	// There is no register endpoint; the SPA cannot create accounts.
	resp := c.do(http.MethodPost, "/api/v1/auth/register",
		map[string]any{"username": "x", "password": "supersecret"}, true)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("register endpoint = %d, want 404 (does not exist)", resp.StatusCode)
	}
}

func TestAdminEndpointsRequireAdmin(t *testing.T) {
	c := newTestAPI(t)
	// Admin setup.
	resp := c.do(http.MethodPost, "/api/v1/setup",
		map[string]any{"username": "admin", "password": "supersecret"}, true)
	resp.Body.Close()

	// Admin creates a non-admin user.
	resp = c.do(http.MethodPost, "/api/v1/admin/users",
		map[string]any{"username": "bob", "password": "bobssecret", "isAdmin": false}, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create user = %d, want 201", resp.StatusCode)
	}
	bob := decodeUser(t, resp)

	// Admin lists users (admin + bob).
	resp = c.do(http.MethodGet, "/api/v1/admin/users", nil, false)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list users = %d, want 200", resp.StatusCode)
	}
	resp.Body.Close()

	// Log out admin, log in as bob (non-admin).
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	resp = c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true)
	resp.Body.Close()

	// Bob cannot reach admin endpoints.
	resp = c.do(http.MethodGet, "/api/v1/admin/users", nil, false)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("bob list users = %d, want 403", resp.StatusCode)
	}
	resp.Body.Close()

	// Log back in as admin, disable bob.
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "admin", "password": "supersecret"}, true).Body.Close()
	resp = c.do(http.MethodPost, "/api/v1/admin/users/"+strconv.FormatInt(bob.ID, 10)+"/disable",
		map[string]any{"disabled": true}, true)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("disable bob = %d, want 204", resp.StatusCode)
	}
	resp.Body.Close()

	// Disabled bob can no longer log in.
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	resp = c.do(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"username": "bob", "password": "bobssecret"}, true)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("disabled bob login = %d, want 401", resp.StatusCode)
	}
	resp.Body.Close()
}

func TestAPITokenAuth(t *testing.T) {
	c := newTestAPI(t)
	resp := c.do(http.MethodPost, "/api/v1/setup",
		map[string]any{"username": "admin", "email": "a@b.c", "password": "supersecret"}, true)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", resp.StatusCode)
	}
	resp.Body.Close()

	// Mint read + write tokens (session-authenticated).
	mint := func(name, scope string) string {
		r := c.do(http.MethodPost, "/api/v1/auth/tokens", map[string]any{"name": name, "scope": scope}, true)
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("create %s token = %d", name, r.StatusCode)
		}
		defer r.Body.Close()
		var out struct {
			Token string `json:"token"`
		}
		_ = json.NewDecoder(r.Body).Decode(&out)
		if out.Token == "" {
			t.Fatalf("no plaintext token returned for %s", name)
		}
		return out.Token
	}
	readTok := mint("reader", "read")
	writeTok := mint("writer", "write")

	// A bare client (no session cookie) using only the Bearer header — and
	// deliberately no X-Requested-With, to prove Bearer bypasses CSRF.
	bare := &http.Client{}
	bearer := func(method, path, tok string, body any) *http.Response {
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, c.base+path, rdr)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		r, err := bare.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}

	// Read token: a safe request works.
	if r := bearer(http.MethodGet, "/api/v1/auth/me", readTok, nil); r.StatusCode != http.StatusOK {
		t.Fatalf("read token GET /me = %d, want 200", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Read token: a state-changing request is rejected by scope (403), not CSRF.
	if r := bearer(http.MethodPost, "/api/v1/wallets", readTok, map[string]any{"title": "W"}); r.StatusCode != http.StatusForbidden {
		t.Fatalf("read token POST /wallets = %d, want 403", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// Write token: the same POST succeeds (CSRF bypassed, scope allows).
	if r := bearer(http.MethodPost, "/api/v1/wallets", writeTok, map[string]any{"title": "W"}); r.StatusCode != http.StatusCreated {
		t.Fatalf("write token POST /wallets = %d, want 201", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// A token cannot manage tokens (privilege guard): session-only.
	if r := bearer(http.MethodGet, "/api/v1/auth/tokens", writeTok, nil); r.StatusCode != http.StatusForbidden {
		t.Fatalf("token listing tokens = %d, want 403", r.StatusCode)
	} else {
		r.Body.Close()
	}
	// An unknown token is unauthorized.
	if r := bearer(http.MethodGet, "/api/v1/auth/me", "cbp_bogus", nil); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bogus token = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
