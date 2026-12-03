package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"

	"github.com/go-chi/chi/v5"
)

// bootstrapParts are the calls GET /bootstrap answers in one (#836): what the
// app frame reads before it draws anything. Every part after "me" is the
// signed-in user's and is asked for only when "me" answered; otherwise it is
// null. A part whose call answers anything but 200 is null too (the demo has
// no AI settings).
var bootstrapParts = []struct{ key, path string }{
	{"setupStatus", "/api/v1/setup/status"},
	{"version", "/api/v1/version"},
	{"me", "/api/v1/auth/me"},
	{"wallets", "/api/v1/wallets"},
	{"aiSettings", "/api/v1/ai/settings"},
	{"notificationSettings", "/api/v1/notifications/settings"},
}

// bootstrap answers the frame's first calls in one round trip. Each part is the
// router's own answer to that call, made with this request's credentials, so
// setup, sign-in, SSO-only, API tokens and the demo behave exactly as the
// separate calls do. root returns the finished router.
func bootstrap(root func() http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		out := make(map[string]json.RawMessage, len(bootstrapParts))
		signedIn, userPart := false, false
		for _, p := range bootstrapParts {
			if userPart && !signedIn {
				out[p.key] = json.RawMessage("null")
				continue
			}
			rec := httptest.NewRecorder()
			root().ServeHTTP(rec, subRequest(r, p.path))
			// A stale session is cleared by auth/me's answer: pass that on.
			for _, c := range rec.Result().Header.Values("Set-Cookie") {
				w.Header().Add("Set-Cookie", c)
			}
			userPart = userPart || p.key == "me"
			// Nobody signed in is a null user; any other failure of auth/me fails
			// the whole call, so the app asks each endpoint and shows the error
			// as it would, never the sign-in page by mistake.
			if p.key == "me" && rec.Code != http.StatusOK && rec.Code != http.StatusUnauthorized {
				writeError(w, http.StatusBadGateway, "bootstrap_failed", "could not read the signed-in user")
				return
			}
			if rec.Code != http.StatusOK {
				out[p.key] = json.RawMessage("null")
				continue
			}
			out[p.key] = json.RawMessage(rec.Body.Bytes())
			signedIn = signedIn || p.key == "me"
		}
		writeJSON(w, http.StatusOK, out)
	}
}

// subRequest is a GET of path with r's cookies and headers. Its context holds
// no chi route context, so the router routes it from the top, and it asks for
// no compression: the body is embedded as it is.
func subRequest(r *http.Request, path string) *http.Request {
	ctx := context.WithValue(r.Context(), chi.RouteCtxKey, (*chi.Context)(nil))
	sub := r.Clone(ctx)
	sub.Method = http.MethodGet
	sub.URL.Path, sub.URL.RawPath, sub.URL.RawQuery = path, "", ""
	sub.RequestURI = path
	sub.Body, sub.ContentLength = http.NoBody, 0
	sub.Header.Del("Accept-Encoding")
	return sub
}
