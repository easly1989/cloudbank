package httpapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
)

type bootstrapAnswer struct {
	SetupStatus          *struct{ NeedsSetup bool } `json:"setupStatus"`
	Version              *struct{ Version string }  `json:"version"`
	Me                   *struct{ Username string } `json:"me"`
	Wallets              []struct{ Title string }   `json:"wallets"`
	AISettings           json.RawMessage            `json:"aiSettings"`
	NotificationSettings json.RawMessage            `json:"notificationSettings"`
}

func getBootstrap(t *testing.T, c *testClient) (bootstrapAnswer, *http.Response) {
	t.Helper()
	resp := c.do(http.MethodGet, "/api/v1/bootstrap", nil, false)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bootstrap = %d, want 200", resp.StatusCode)
	}
	var b bootstrapAnswer
	if err := json.NewDecoder(resp.Body).Decode(&b); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return b, resp
}

// One call answers the frame's first calls (#836), as each would alone.
func TestBootstrap(t *testing.T) {
	c := newTestAPI(t)

	// Nobody signed in, nobody set up: setup and version only.
	b, _ := getBootstrap(t, c)
	if b.SetupStatus == nil || !b.SetupStatus.NeedsSetup || b.Version == nil || b.Version.Version != "dev" {
		t.Fatalf("before setup = %+v", b)
	}
	if b.Me != nil || b.Wallets != nil || string(b.AISettings) != "null" || string(b.NotificationSettings) != "null" {
		t.Fatalf("signed out, the user's parts should be null: %+v", b)
	}

	// Signed in: the user, their wallets and their settings.
	setupAdmin(c)
	c.do(http.MethodPost, "/api/v1/wallets", map[string]any{"title": "Home"}, true).Body.Close()
	b, _ = getBootstrap(t, c)
	if b.SetupStatus.NeedsSetup || b.Me == nil || b.Me.Username != "admin" {
		t.Fatalf("after setup = %+v", b)
	}
	if len(b.Wallets) != 1 || b.Wallets[0].Title != "Home" {
		t.Fatalf("wallets = %+v", b.Wallets)
	}
	if string(b.AISettings) == "null" || string(b.NotificationSettings) == "null" {
		t.Fatalf("settings missing: ai %s, notifications %s", b.AISettings, b.NotificationSettings)
	}

	// A session that is gone: signed out, and its cookie cleared, as auth/me does.
	c.do(http.MethodPost, "/api/v1/auth/logout", nil, true).Body.Close()
	stale := c.fork()
	base, err := url.Parse(c.base)
	if err != nil {
		t.Fatal(err)
	}
	stale.hc.Jar.SetCookies(base, []*http.Cookie{{Name: sessionCookie, Value: "gone"}})
	b, resp := getBootstrap(t, stale)
	if b.Me != nil || b.Wallets != nil {
		t.Fatalf("stale session = %+v", b)
	}
	cleared := false
	for _, ck := range resp.Cookies() {
		cleared = cleared || (ck.Name == sessionCookie && ck.MaxAge < 0)
	}
	if !cleared {
		t.Fatalf("the stale session cookie was not cleared: %v", resp.Header.Values("Set-Cookie"))
	}
}
