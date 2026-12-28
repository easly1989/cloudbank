package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/locale"
	"github.com/easly1989/cloudbank/server/internal/provenance"
)

const sessionCookie = "cb_session"
const sessionMaxAge = 7 * 24 * 60 * 60 // seconds, matches auth.sessionTTL

type ctxKey int

const userCtxKey ctxKey = iota

// viaTokenCtxKey marks a request authenticated by a personal API token (rather
// than a session cookie). A distinct base keeps it clear of userCtxKey (0) and
// walletCtxKey (1).
const viaTokenCtxKey ctxKey = iota + 10

// bearerToken extracts the token from an "Authorization: Bearer <token>" header,
// or "" when absent.
func bearerToken(r *http.Request) string {
	const p = "Bearer "
	h := r.Header.Get("Authorization")
	if len(h) > len(p) && strings.EqualFold(h[:len(p)], p) {
		return strings.TrimSpace(h[len(p):])
	}
	return ""
}

// isSafeMethod reports whether m only reads (so a read-scoped token may use it).
func isSafeMethod(m string) bool {
	switch m {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	return false
}

// authViaToken reports whether the request was authenticated by an API token.
func authViaToken(ctx context.Context) bool {
	v, _ := ctx.Value(viaTokenCtxKey).(bool)
	return v
}

// authHandlers groups the auth/setup/admin HTTP handlers and middleware.
type authHandlers struct {
	svc    *auth.Service
	secure bool
	// demo leaves out what a throwaway demo account has no use for: API
	// tokens, two-factor and user administration.
	demo bool
	// phone: the server inside the Android app has one person, signed in by the
	// app, and says so in the setup status (#1003).
	phone bool
	// ssoOnly: the password login is off (#620). The password, setup and
	// two-factor endpoints answer password_login_off, users are created with an
	// email to match on, and access recovery codes take their place.
	ssoOnly bool
}

// userResponse is the JSON shape returned for an account. It never contains the
// password hash.
type userResponse struct {
	ID          int64           `json:"id"`
	Username    string          `json:"username"`
	Email       string          `json:"email"`
	IsAdmin     bool            `json:"isAdmin"`
	Locale      string          `json:"locale"`
	Theme       string          `json:"theme"`
	Preferences json.RawMessage `json:"preferences"`
	// PreferencesRevision is sent back on PATCH /auth/me as the revision the
	// change started from (#576).
	PreferencesRevision int64  `json:"preferencesRevision"`
	Disabled            bool   `json:"disabled"`
	TwoFactorEnabled    bool   `json:"twoFactorEnabled"`
	CreatedAt           string `json:"createdAt"`
	// SignsInWithSSO is set on GET /auth/me only: the password card tells an
	// SSO user that the password may not be one they know.
	SignsInWithSSO bool `json:"signsInWithSso,omitempty"`
	// PasskeyCount is set on GET /admin/users only (#798).
	PasskeyCount int64 `json:"passkeyCount,omitempty"`
}

func toUserResponse(u auth.User) userResponse {
	prefs := json.RawMessage(u.Preferences)
	if len(prefs) == 0 {
		prefs = json.RawMessage("{}")
	}
	return userResponse{
		ID: u.ID, Username: u.Username, Email: u.Email, IsAdmin: u.IsAdmin,
		Locale: u.Locale, Theme: u.Theme, Preferences: prefs, PreferencesRevision: u.PreferencesRevision,
		Disabled:         u.Disabled,
		TwoFactorEnabled: u.TwoFactorEnabled, CreatedAt: u.CreatedAt,
	}
}

// publicRoutes registers the unauthenticated auth/setup endpoints.
func (h *authHandlers) publicRoutes(r chi.Router) {
	r.Get("/setup/status", h.setupStatus)
	if h.phone {
		return
	}
	if h.ssoOnly {
		// The first SSO sign-in sets the server up (see oidcHandlers).
		r.Post("/setup", passwordLoginOff)
		r.Post("/auth/login", passwordLoginOff)
		r.Post("/auth/recovery", h.recoveryLogin)
		return
	}
	r.Post("/setup", h.setup)
	r.Post("/auth/login", h.login)
	h.passkeyPublicRoutes(r)
}

// protectedRoutes registers endpoints that require an authenticated session;
// it must be mounted inside a group that applies h.requireAuth.
func (h *authHandlers) protectedRoutes(r chi.Router) {
	r.Get("/auth/me", h.me)
	r.Patch("/auth/me", h.updateMe)
	if h.phone {
		return
	}
	r.Post("/auth/logout", h.logout)
	if h.demo {
		return
	}
	h.tokenRoutes(r)
	h.phoneRoutes(r)
	if h.ssoOnly {
		h.accessCodeRoutes(r)
		r.Post("/auth/2fa/setup", passwordLoginOff)
		r.Post("/auth/2fa/enable", passwordLoginOff)
		r.Post("/auth/2fa/disable", passwordLoginOff)
		r.Post("/auth/me/password", passwordLoginOff)
	} else {
		h.twoFactorRoutes(r)
		r.Post("/auth/me/password", h.changePassword)
		h.passkeyRoutes(r)
	}

	r.Group(func(r chi.Router) {
		r.Use(h.requireAdmin)
		r.Get("/admin/users", h.listUsers)
		r.Post("/admin/users", h.createUser)
		r.Post("/admin/users/{id}/disable", h.disableUser)
		if h.ssoOnly {
			r.Post("/admin/users/{id}/password", passwordLoginOff)
		} else {
			r.Post("/admin/users/{id}/password", h.resetPassword)
			r.Delete("/admin/users/{id}/passkeys", h.deleteUserPasskeys)
		}
	})
}

func (h *authHandlers) setupStatus(w http.ResponseWriter, r *http.Request) {
	need, err := h.svc.NeedsSetup(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not read setup status")
		return
	}
	out := map[string]bool{"needsSetup": need}
	if h.phone {
		out["app"] = true
	}
	writeJSON(w, http.StatusOK, out)
}

type credentials struct {
	Username string `json:"username"`
	Email    string `json:"email"`
	Password string `json:"password"`
	TotpCode string `json:"totpCode"`
}

func (h *authHandlers) setup(w http.ResponseWriter, r *http.Request) {
	var in credentials
	if !decodeJSON(w, r, &in) {
		return
	}
	if msg := validateCredentials(in.Username, in.Password); msg != "" {
		writeError(w, http.StatusBadRequest, "invalid", msg)
		return
	}
	u, token, err := h.svc.Setup(r.Context(), strings.TrimSpace(in.Username), in.Email, in.Password, r.UserAgent())
	if errors.Is(err, auth.ErrSetupNotAllowed) {
		writeError(w, http.StatusConflict, "setup_done", "setup has already been completed")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not complete setup")
		return
	}
	h.setSessionCookie(w, token)
	writeJSON(w, http.StatusCreated, toUserResponse(u))
}

func (h *authHandlers) login(w http.ResponseWriter, r *http.Request) {
	var in credentials
	if !decodeJSON(w, r, &in) {
		return
	}
	u, token, err := h.svc.Login(r.Context(), clientIP(r), strings.TrimSpace(in.Username), in.Password, strings.TrimSpace(in.TotpCode), r.UserAgent())
	switch {
	case errors.Is(err, auth.ErrRateLimited):
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many attempts, try again later")
		return
	case errors.Is(err, auth.ErrTOTPRequired):
		// The password was correct; the client must supply the second factor and
		// resubmit. No session is opened yet.
		writeJSON(w, http.StatusOK, map[string]any{"totpRequired": true})
		return
	case errors.Is(err, auth.ErrInvalidCredentials):
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "invalid username or password")
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not log in")
		return
	}
	h.setSessionCookie(w, token)
	writeJSON(w, http.StatusOK, toUserResponse(u))
}

func (h *authHandlers) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil {
		_ = h.svc.Logout(r.Context(), c.Value)
	}
	h.clearSessionCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *authHandlers) me(w http.ResponseWriter, r *http.Request) {
	u := userFromContext(r.Context())
	out := toUserResponse(u)
	sso, err := h.svc.SignsInWithSSO(r.Context(), u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load the account")
		return
	}
	out.SignsInWithSSO = sso
	writeJSON(w, http.StatusOK, out)
}

// changePassword lets the signed-in user replace their own password, knowing
// the current one (#530). Every other session of theirs is signed out; this one
// stays. From a browser session only: an API token cannot change a password.
func (h *authHandlers) changePassword(w http.ResponseWriter, r *http.Request) {
	if !h.requireSession(w, r) {
		return
	}
	var in struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if len(in.NewPassword) < 8 {
		writeError(w, http.StatusBadRequest, "invalid", "password must be at least 8 characters")
		return
	}
	token := ""
	if c, err := r.Cookie(sessionCookie); err == nil {
		token = c.Value
	}
	u := userFromContext(r.Context())
	err := h.svc.ChangePassword(r.Context(), u.ID, in.CurrentPassword, in.NewPassword, token)
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		writeError(w, http.StatusForbidden, "invalid_password", "the current password is not correct")
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not change the password")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// updateMe persists the current user's language, theme and UI preferences. A
// client that sends preferencesRevision gets 409 stale_preferences, and no
// write, when another tab or device saved since it read them (#576).
func (h *authHandlers) updateMe(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	var in struct {
		Locale              string          `json:"locale"`
		Theme               string          `json:"theme"`
		Preferences         json.RawMessage `json:"preferences"`
		PreferencesRevision *int64          `json:"preferencesRevision"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	lang := user.Locale
	if in.Locale != "" {
		code, ok := locale.Normalize(in.Locale)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid_locale", "CloudBank does not speak that language")
			return
		}
		lang = code
	}
	theme := in.Theme
	if theme == "" {
		theme = user.Theme
	}
	prefs := string(in.Preferences)
	if prefs == "" {
		prefs = user.Preferences
	}
	updated, err := h.svc.UpdateSettingsAt(r.Context(), user.ID, lang, theme, prefs, in.PreferencesRevision)
	if errors.Is(err, auth.ErrStalePreferences) {
		writeError(w, http.StatusConflict, "stale_preferences", "the preferences were saved elsewhere since; read them again")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not update preferences")
		return
	}
	writeJSON(w, http.StatusOK, toUserResponse(updated))
}

func (h *authHandlers) listUsers(w http.ResponseWriter, r *http.Request) {
	users, err := h.svc.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list users")
		return
	}
	counts, err := h.svc.PasskeyCounts(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list users")
		return
	}
	out := make([]userResponse, 0, len(users))
	for _, u := range users {
		ur := toUserResponse(u)
		ur.PasskeyCount = counts[u.ID]
		out = append(out, ur)
	}
	writeJSON(w, http.StatusOK, out)
}

type createUserRequest struct {
	Username string `json:"username"`
	Email    string `json:"email"`
	Password string `json:"password"`
	IsAdmin  bool   `json:"isAdmin"`
}

func (h *authHandlers) createUser(w http.ResponseWriter, r *http.Request) {
	var in createUserRequest
	if !decodeJSON(w, r, &in) {
		return
	}
	var (
		u   auth.User
		err error
	)
	if h.ssoOnly {
		// No password: the user signs in through the provider, matched by this
		// email once the provider says it is verified.
		email := strings.TrimSpace(in.Email)
		switch {
		case strings.TrimSpace(in.Username) == "":
			writeError(w, http.StatusBadRequest, "invalid", "username is required")
			return
		case !strings.Contains(email, "@"):
			writeError(w, http.StatusBadRequest, "invalid", "an email is required to sign in through SSO")
			return
		}
		u, err = h.svc.CreateSSOUser(r.Context(), strings.TrimSpace(in.Username), email, in.IsAdmin)
	} else {
		if msg := validateCredentials(in.Username, in.Password); msg != "" {
			writeError(w, http.StatusBadRequest, "invalid", msg)
			return
		}
		u, err = h.svc.CreateUser(r.Context(), strings.TrimSpace(in.Username), in.Email, in.Password, in.IsAdmin)
	}
	if err != nil {
		if isUniqueViolation(err) {
			writeError(w, http.StatusConflict, "username_taken", "that username is already taken")
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not create user")
		return
	}
	writeJSON(w, http.StatusCreated, toUserResponse(u))
}

func (h *authHandlers) disableUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if id == userFromContext(r.Context()).ID {
		writeError(w, http.StatusBadRequest, "self", "you cannot disable your own account")
		return
	}
	var in struct {
		Disabled bool `json:"disabled"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := h.svc.SetDisabled(r.Context(), id, in.Disabled); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not update user")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *authHandlers) resetPassword(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if len(in.Password) < 8 {
		writeError(w, http.StatusBadRequest, "invalid", "password must be at least 8 characters")
		return
	}
	if err := h.svc.ResetPassword(r.Context(), id, in.Password); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not reset password")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// requireAuth authenticates the request by an "Authorization: Bearer" personal
// API token if present, otherwise by the session cookie, and stashes the user in
// the context. A read-scoped token may only make safe (GET/HEAD) requests.
func (h *authHandlers) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if bearer := bearerToken(r); bearer != "" {
			u, scope, err := h.svc.AuthenticateToken(r.Context(), bearer)
			if err != nil {
				writeError(w, http.StatusUnauthorized, "unauthorized", "authentication required")
				return
			}
			if scope == auth.ScopeRead && !isSafeMethod(r.Method) {
				writeError(w, http.StatusForbidden, "forbidden", "this API token is read-only")
				return
			}
			ctx := context.WithValue(r.Context(), userCtxKey, u)
			ctx = context.WithValue(ctx, viaTokenCtxKey, true)
			ctx = provenance.WithUser(ctx, u.ID)
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		c, err := r.Cookie(sessionCookie)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "unauthorized", "authentication required")
			return
		}
		u, err := h.svc.Authenticate(r.Context(), c.Value)
		if err != nil {
			h.clearSessionCookie(w)
			writeError(w, http.StatusUnauthorized, "unauthorized", "authentication required")
			return
		}
		ctx := provenance.WithUser(context.WithValue(r.Context(), userCtxKey, u), u.ID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// requireAdmin must run after requireAuth; it rejects non-admin users.
func (h *authHandlers) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !userFromContext(r.Context()).IsAdmin {
			writeError(w, http.StatusForbidden, "forbidden", "administrator access required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *authHandlers) setSessionCookie(w http.ResponseWriter, token string) {
	writeSessionCookie(w, token, h.secure)
}

// writeSessionCookie sets the session cookie; shared by local login and the OIDC
// callback so both issue an identical cookie.
func writeSessionCookie(w http.ResponseWriter, token string, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   sessionMaxAge,
	})
}

func (h *authHandlers) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   h.secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}

func userFromContext(ctx context.Context) auth.User {
	u, _ := ctx.Value(userCtxKey).(auth.User)
	return u
}

// csrf rejects state-changing requests that lack the X-Requested-With header.
// Combined with SameSite=Lax session cookies, requiring a custom header that
// browsers will not attach to cross-site form posts or navigations defeats CSRF
// without per-request tokens. The SPA's fetch client always sends it.
func csrf(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			// A Bearer-authenticated request is inherently CSRF-safe: a custom
			// Authorization header is never attached to cross-site form posts or
			// navigations, so it needs no X-Requested-With.
			if bearerToken(r) == "" && r.Header.Get("X-Requested-With") == "" {
				writeError(w, http.StatusForbidden, "csrf", "missing X-Requested-With header")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// --- helpers ---

func validateCredentials(username, password string) string {
	if strings.TrimSpace(username) == "" {
		return "username is required"
	}
	if len(password) < 8 {
		return "password must be at least 8 characters"
	}
	return ""
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "request body is not valid JSON")
		return false
	}
	return true
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid", "invalid user id")
		return 0, false
	}
	return id, true
}

func clientIP(r *http.Request) string {
	// Uses the real TCP peer address (RealIP is deliberately not used — see
	// router.go). Behind a trusted reverse proxy this is the proxy's address.
	host := r.RemoteAddr
	if i := strings.LastIndex(host, ":"); i != -1 {
		host = host[:i]
	}
	return host
}

func isUniqueViolation(err error) bool {
	// Both SQLite drivers surface constraint violations in the error text.
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "unique")
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}
