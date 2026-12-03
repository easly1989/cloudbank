package httpapi

import (
	"io"
	"net/http"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// getWith sends a GET with an If-None-Match, as the web client does (#830).
func (c *testClient) getWith(path, etag string) *http.Response {
	c.t.Helper()
	req, err := http.NewRequest(http.MethodGet, c.base+path, nil)
	if err != nil {
		c.t.Fatal(err)
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	return resp
}

func TestWalletConditionalGet(t *testing.T) {
	admin := newTestAPI(t)
	wid, acc := makeAccount(t, admin)
	base := "/api/v1/wallets/" + strconv.FormatInt(wid, 10)

	first := admin.getWith(base+"/accounts", "")
	first.Body.Close()
	tag := first.Header.Get("ETag")
	if first.StatusCode != http.StatusOK || tag == "" {
		t.Fatalf("first GET = %d, ETag %q", first.StatusCode, tag)
	}

	t.Run("unchanged answers 304, with no body", func(t *testing.T) {
		r := admin.getWith(base+"/accounts", tag)
		body, _ := io.ReadAll(r.Body)
		r.Body.Close()
		if r.StatusCode != http.StatusNotModified || len(body) != 0 {
			t.Fatalf("= %d with %d bytes, want 304 and none", r.StatusCode, len(body))
		}
	})

	t.Run("reading changes nothing", func(t *testing.T) {
		// The pages a reader keeps open: none of their GETs may write.
		for _, p := range []string{
			"/accounts", "/dashboard", "/transactions/review/counts",
			"/transactions/register?accountId=" + strconv.FormatInt(acc, 10) + "&limit=200",
			"/categories", "/payees", "/tags", "/budgets/report?month=2026-12", "/schedules",
		} {
			a := admin.getWith(base+p, "")
			a.Body.Close()
			b := admin.getWith(base+p, a.Header.Get("ETag"))
			b.Body.Close()
			if a.StatusCode != http.StatusOK || b.StatusCode != http.StatusNotModified {
				t.Errorf("%s: %d then %d, want 200 then 304", p, a.StatusCode, b.StatusCode)
			}
		}
	})

	t.Run("a write answers in full again", func(t *testing.T) {
		admin.do(http.MethodPost, base+"/transactions", map[string]any{
			"accountId": acc, "date": "2026-12-01", "amount": -500,
		}, true).Body.Close()
		r := admin.getWith(base+"/accounts", tag)
		r.Body.Close()
		if r.StatusCode != http.StatusOK || r.Header.Get("ETag") == tag {
			t.Fatalf("= %d, ETag %q, want 200 and a new one", r.StatusCode, r.Header.Get("ETag"))
		}
	})

	t.Run("a non-member still gets 404", func(t *testing.T) {
		admin.do(http.MethodPost, "/api/v1/admin/users",
			map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
		bob := admin.fork()
		bob.do(http.MethodPost, "/api/v1/auth/login",
			map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
		for _, etag := range []string{"", "*", tag} {
			r := bob.getWith(base+"/accounts", etag)
			r.Body.Close()
			if r.StatusCode != http.StatusNotFound || r.Header.Get("ETag") != "" {
				t.Errorf("If-None-Match %q: %d, ETag %q; want 404 and none", etag, r.StatusCode, r.Header.Get("ETag"))
			}
		}
	})
}

// The tag shows nothing (the shared revision moves when other users act), and
// a tag a proxy marked weak still matches (#830 review).
func TestETagIsOpaqueAndComparedWeakly(t *testing.T) {
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	tag := walletETag(4, 9, 2, "3.14.0", now)
	if !regexp.MustCompile(`^"[0-9a-f]{32}"$`).MatchString(tag) {
		t.Fatalf("tag %s, want 32 hex digits in quotes", tag)
	}
	if walletETag(4, 10, 2, "3.14.0", now) == tag {
		t.Error("the shared revision moved, the tag did not")
	}
	for _, h := range []string{tag, "W/" + tag, `"x", W/` + tag, "*"} {
		if !etagMatches(h, tag) {
			t.Errorf("If-None-Match %s does not match", h)
		}
	}
	if etagMatches(`"x"`, tag) {
		t.Error("another tag matches")
	}
}

// Answers that move without a write are never 304 (#830).
func TestLiveAnswersAreNotValidated(t *testing.T) {
	base := "/api/v1/wallets/3"
	for _, p := range []string{"/mail", "/mail/mailboxes/2/folders", "/bank/connections/9/accounts",
		"/bank/enablebanking/aspsps", "/insights/proposals", "/insights/unusual", "/backup",
		"/schedules/calendar.ics"} {
		if !isLive(base + p) {
			t.Errorf("%s is validated, want always in full", p)
		}
	}
	for _, p := range []string{"/accounts", "/schedules/proposals", "/mail/mailboxes/2/messages",
		"/dashboard", "/bank/connections"} {
		if isLive(base + p) {
			t.Errorf("%s is never validated, want 304 when unchanged", p)
		}
	}
}
