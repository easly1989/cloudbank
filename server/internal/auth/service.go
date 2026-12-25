package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Sentinel errors returned by the service. The HTTP layer maps these to status
// codes; messages are deliberately generic to avoid user enumeration.
var (
	ErrInvalidCredentials = errors.New("auth: invalid credentials")
	ErrSetupNotAllowed    = errors.New("auth: setup already completed")
	ErrRateLimited        = errors.New("auth: too many attempts")
	ErrUnauthorized       = errors.New("auth: unauthorized")
	ErrNotFound           = errors.New("auth: not found")
	// ErrTOTPRequired means the password was correct but a second factor is
	// needed to finish logging in.
	ErrTOTPRequired = errors.New("auth: two-factor code required")
	// ErrTOTPEnabled / ErrTOTPNotEnabled guard the enrollment transitions.
	ErrTOTPEnabled    = errors.New("auth: two-factor already enabled")
	ErrTOTPNotEnabled = errors.New("auth: two-factor not enabled")
	// ErrStalePreferences means the settings were saved since the revision
	// the caller started from (#576).
	ErrStalePreferences = errors.New("auth: preferences saved since")
)

// sessionTTL is the default sliding lifetime of a session; each authenticated
// request extends it.
const sessionTTL = 7 * 24 * time.Hour

// User is the public representation of an account — never includes the hash.
type User struct {
	ID          int64
	Username    string
	Email       string
	IsAdmin     bool
	Locale      string
	Theme       string
	Preferences string // opaque JSON blob of UI preferences
	// PreferencesRevision goes up with every save of the settings (#576).
	PreferencesRevision int64
	Disabled            bool
	TwoFactorEnabled    bool
	CreatedAt           string
}

func toUser(u db.User) User {
	prefs := u.Preferences
	if prefs == "" {
		prefs = "{}"
	}
	return User{
		ID:                  u.ID,
		Username:            u.Username,
		Email:               u.Email,
		IsAdmin:             u.IsAdmin != 0,
		Locale:              u.Locale,
		Theme:               u.Theme,
		Preferences:         prefs,
		PreferencesRevision: u.PreferencesRev,
		Disabled:            u.Disabled != 0,
		TwoFactorEnabled:    u.TotpEnabled != 0,
		CreatedAt:           u.CreatedAt,
	}
}

// UpdateSettings updates the current user's locale, theme and preferences blob,
// whatever was saved in between.
func (s *Service) UpdateSettings(ctx context.Context, userID int64, locale, theme, preferences string) (User, error) {
	return s.UpdateSettingsAt(ctx, userID, locale, theme, preferences, nil)
}

// UpdateSettingsAt is UpdateSettings for a caller that read the settings at
// revision rev: when they have been saved since, nothing is written and
// ErrStalePreferences comes back, so the caller can start again from the
// stored ones (#576). A nil rev writes regardless, as before revisions.
func (s *Service) UpdateSettingsAt(ctx context.Context, userID int64, locale, theme, preferences string, rev *int64) (User, error) {
	if preferences == "" {
		preferences = "{}"
	}
	at := sql.NullInt64{}
	if rev != nil {
		at = sql.NullInt64{Int64: *rev, Valid: true}
	}
	n, err := s.q.UpdateUserSettings(ctx, db.UpdateUserSettingsParams{
		Locale: locale, Theme: theme, Preferences: preferences, ID: userID, Rev: at,
	})
	if err != nil {
		return User{}, err
	}
	if n == 0 {
		return User{}, ErrStalePreferences
	}
	u, err := s.q.GetUserByID(ctx, userID)
	if err != nil {
		return User{}, err
	}
	return toUser(u), nil
}

// Service implements authentication, the first-run setup, and user management.
type Service struct {
	q       *db.Queries
	limiter *rateLimiter
	now     func() time.Time
	ttl     time.Duration
	// firstUser keeps two SSO sign-ins on an empty installation from both
	// becoming its first administrator: the count and the insert are two
	// statements, so they are made one under this lock.
	firstUser sync.Mutex
	// notify announces the security events; nil announces nothing.
	notify Notifier
	// ceremonies holds the passkey challenges between begin and finish;
	// begins bounds how many sign-in challenges one address asks for. links
	// holds the phones whose app has yet to exchange its code.
	ceremonies *ceremonyStore
	adds       *ceremonyStore
	links      *ceremonyStore
	begins     *rateLimiter
}

// NewService builds a Service backed by the given querier.
func NewService(q *db.Queries) *Service {
	return &Service{
		q:          q,
		limiter:    newRateLimiter(10, 15*time.Minute),
		now:        time.Now,
		ttl:        sessionTTL,
		ceremonies: newCeremonyStore(),
		adds:       newCeremonyStore(),
		links:      newCeremonyStore(),
		begins:     newRateLimiter(beginsPerMinute, time.Minute),
	}
}

// SetSessionTTL changes how long a session lives without use. The demo build
// shortens it: an idle demo session is what marks its account for deletion.
func (s *Service) SetSessionTTL(d time.Duration) {
	if d > 0 {
		s.ttl = d
	}
}

// NeedsSetup reports whether no users exist yet (first run).
func (s *Service) NeedsSetup(ctx context.Context) (bool, error) {
	n, err := s.q.CountUsers(ctx)
	if err != nil {
		return false, err
	}
	return n == 0, nil
}

// Setup creates the first user as an administrator and opens a session for it.
// It fails with ErrSetupNotAllowed once any user exists.
func (s *Service) Setup(ctx context.Context, username, email, password, userAgent string) (User, string, error) {
	n, err := s.q.CountUsers(ctx)
	if err != nil {
		return User{}, "", err
	}
	if n != 0 {
		return User{}, "", ErrSetupNotAllowed
	}
	u, err := s.createUser(ctx, username, email, password, true)
	if err != nil {
		return User{}, "", err
	}
	token, err := s.openSession(ctx, u.ID, userAgent)
	if err != nil {
		return User{}, "", err
	}
	return toUser(u), token, nil
}

// Login verifies credentials and opens a session. ip scopes the rate limiter.
// When the account has two-factor enabled, a valid totpCode (a TOTP code or a
// one-time recovery code) is also required; an empty code yields
// ErrTOTPRequired after the password is confirmed, so the caller can prompt for
// the second factor.
func (s *Service) Login(ctx context.Context, ip, username, password, totpCode, userAgent string) (User, string, error) {
	key := ip + "|" + username
	if !s.limiter.allow(key) {
		return User{}, "", ErrRateLimited
	}
	u, err := s.q.GetUserByUsername(ctx, username)
	if errors.Is(err, sql.ErrNoRows) {
		s.limiter.record(key)
		return User{}, "", ErrInvalidCredentials
	}
	if err != nil {
		return User{}, "", err
	}
	if u.Disabled != 0 {
		s.limiter.record(key)
		return User{}, "", ErrInvalidCredentials
	}
	ok, err := Verify(u.PasswordHash, password)
	if err != nil {
		return User{}, "", err
	}
	if !ok {
		s.limiter.record(key)
		return User{}, "", ErrInvalidCredentials
	}
	if u.TotpEnabled != 0 {
		if totpCode == "" {
			// Password is correct; the second factor is still needed. This does
			// not consume a rate-limit attempt — the password check passed.
			return User{}, "", ErrTOTPRequired
		}
		valid, err := s.checkSecondFactor(ctx, u, totpCode)
		if err != nil {
			return User{}, "", err
		}
		if !valid {
			s.limiter.record(key)
			return User{}, "", ErrInvalidCredentials
		}
	}
	s.limiter.reset(key)
	token, err := s.openSession(ctx, u.ID, userAgent)
	if err != nil {
		return User{}, "", err
	}
	return toUser(u), token, nil
}

// checkSecondFactor accepts either a current TOTP code or an unused recovery
// code (which it consumes).
func (s *Service) checkSecondFactor(ctx context.Context, u db.User, code string) (bool, error) {
	if verifyTOTP(secrets.Open(u.TotpSecret), code, s.now()) {
		return true, nil
	}
	n, err := s.q.ConsumeRecoveryCode(ctx, db.ConsumeRecoveryCodeParams{
		UserID: u.ID, CodeHash: hashToken(normalizeRecoveryCode(code)),
	})
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// Logout revokes the session identified by the given token (a no-op if unknown).
func (s *Service) Logout(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	return s.q.DeleteSession(ctx, hashToken(token))
}

// Authenticate validates a session token and returns its user, extending the
// session's expiry (sliding window). Expired or unknown tokens yield
// ErrUnauthorized; the expired session is cleaned up.
func (s *Service) Authenticate(ctx context.Context, token string) (User, error) {
	if token == "" {
		return User{}, ErrUnauthorized
	}
	id := hashToken(token)
	sess, err := s.q.GetSession(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrUnauthorized
	}
	if err != nil {
		return User{}, err
	}
	exp, err := time.Parse(time.RFC3339, sess.ExpiresAt)
	if err != nil || !s.now().Before(exp) {
		_ = s.q.DeleteSession(ctx, id)
		return User{}, ErrUnauthorized
	}
	u, err := s.q.GetUserByID(ctx, sess.UserID)
	if err != nil {
		return User{}, err
	}
	if u.Disabled != 0 {
		_ = s.q.DeleteSession(ctx, id)
		return User{}, ErrUnauthorized
	}
	_ = s.q.TouchSession(ctx, db.TouchSessionParams{
		ExpiresAt: s.now().Add(s.ttl).UTC().Format(time.RFC3339),
		ID:        id,
	})
	return toUser(u), nil
}

// CreateUser creates a new account (admin action).
func (s *Service) CreateUser(ctx context.Context, username, email, password string, isAdmin bool) (User, error) {
	u, err := s.createUser(ctx, username, email, password, isAdmin)
	if err != nil {
		return User{}, err
	}
	return toUser(u), nil
}

// ListUsers returns all accounts.
func (s *Service) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.q.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	users := make([]User, 0, len(rows))
	for _, u := range rows {
		users = append(users, toUser(u))
	}
	return users, nil
}

// SetDisabled enables/disables an account; disabling also revokes its sessions.
func (s *Service) SetDisabled(ctx context.Context, id int64, disabled bool) error {
	var v int64
	if disabled {
		v = 1
	}
	if err := s.q.SetUserDisabled(ctx, db.SetUserDisabledParams{Disabled: v, ID: id}); err != nil {
		return err
	}
	if disabled {
		return s.q.DeleteUserSessions(ctx, id)
	}
	return nil
}

// ResetPassword sets a new password and revokes the user's existing sessions.
func (s *Service) ResetPassword(ctx context.Context, id int64, password string) error {
	hash, err := Hash(password)
	if err != nil {
		return err
	}
	if err := s.q.UpdateUserPassword(ctx, db.UpdateUserPasswordParams{PasswordHash: hash, ID: id}); err != nil {
		return err
	}
	return s.q.DeleteUserSessions(ctx, id)
}

// ChangePassword sets a user's own new password after checking the current
// one, then signs out every other session of theirs: whoever else knew the old
// password loses access at once. keepToken is the session making the change,
// which stays signed in.
func (s *Service) ChangePassword(ctx context.Context, userID int64, current, next, keepToken string) error {
	u, err := s.q.GetUserByID(ctx, userID)
	if err != nil {
		return err
	}
	ok, err := Verify(u.PasswordHash, current)
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidCredentials
	}
	hash, err := Hash(next)
	if err != nil {
		return err
	}
	if err := s.q.UpdateUserPassword(ctx, db.UpdateUserPasswordParams{PasswordHash: hash, ID: userID}); err != nil {
		return err
	}
	return s.q.DeleteOtherUserSessions(ctx, db.DeleteOtherUserSessionsParams{UserID: userID, ID: hashToken(keepToken)})
}

// CreateSSOUser creates an account that signs in through the identity
// provider only (#620), matched by its verified email on the first sign-in. Its
// local password is random and never shown, so it cannot be used.
func (s *Service) CreateSSOUser(ctx context.Context, username, email string, isAdmin bool) (User, error) {
	randomPw, _, err := newToken()
	if err != nil {
		return User{}, err
	}
	return s.CreateUser(ctx, username, email, randomPw, isAdmin)
}

// SignsInWithSSO reports whether the user has an SSO identity linked. One
// created by SSO on first sign-in has a random password it never saw.
func (s *Service) SignsInWithSSO(ctx context.Context, userID int64) (bool, error) {
	n, err := s.q.CountOIDCIdentitiesForUser(ctx, userID)
	return n > 0, err
}

func (s *Service) createUser(ctx context.Context, username, email, password string, isAdmin bool) (db.User, error) {
	hash, err := Hash(password)
	if err != nil {
		return db.User{}, err
	}
	var admin int64
	if isAdmin {
		admin = 1
	}
	return s.q.CreateUser(ctx, db.CreateUserParams{
		Username:     username,
		Email:        email,
		PasswordHash: hash,
		IsAdmin:      admin,
		Locale:       "en",
		Theme:        "auto",
	})
}

// IssueSession creates a new session for the given user (the same path local
// login uses) and returns its token. The OIDC callback calls this after mapping
// a verified external identity to a local user.
func (s *Service) IssueSession(ctx context.Context, userID int64, userAgent string) (string, error) {
	return s.openSession(ctx, userID, userAgent)
}

// OIDCClaims is the subset of a verified OIDC ID token the identity mapping needs.
type OIDCClaims struct {
	Issuer        string
	Subject       string
	Email         string
	EmailVerified bool
	Name          string
}

// OIDCPolicy says what an SSO sign-in that matches no linked identity may do.
type OIDCPolicy struct {
	// AutoProvision creates a non-admin account for an unknown identity.
	AutoProvision bool
	// FirstAdmin lets the first SSO sign-in on an installation with no users
	// become its administrator: the setup of a server that signs in through
	// SSO only (#620). Without it, an empty installation refuses SSO until the
	// setup page has created the administrator.
	FirstAdmin bool
	// AdminEmail, when set, reserves that first sign-in to the identity with
	// this verified email.
	AdminEmail string
}

// UpsertOIDCUser resolves a verified OIDC identity to a local user:
//  1. an existing (issuer, subject) link → that user;
//  2. else, on an installation with no users, the first administrator when
//     the policy allows it (FirstAdmin, and AdminEmail if set), refused if not;
//  3. else, when the email is verified and matches exactly one local account,
//     link that account and use it;
//  4. else, only when AutoProvision is set, create a new non-admin account with
//     a random (unusable) local password.
//
// A disabled account, or an ambiguous email (more than one match), is refused
// with ErrUnauthorized rather than guessed.
func (s *Service) UpsertOIDCUser(ctx context.Context, c OIDCClaims, p OIDCPolicy) (User, error) {
	if c.Issuer == "" || c.Subject == "" {
		return User{}, ErrUnauthorized
	}
	// 1. Existing identity link.
	uid, err := s.q.GetUserIDByOIDCIdentity(ctx, db.GetUserIDByOIDCIdentityParams{Issuer: c.Issuer, Subject: c.Subject})
	switch {
	case err == nil:
		return s.enabledUser(ctx, uid)
	case !errors.Is(err, sql.ErrNoRows):
		return User{}, err
	}
	// 2. The first sign-in on an empty installation. Held under the lock up to
	// the insert, so a second sign-in racing this one finds a user and goes on.
	s.firstUser.Lock()
	defer s.firstUser.Unlock()
	users, err := s.q.CountUsers(ctx)
	if err != nil {
		return User{}, err
	}
	if users == 0 {
		if !p.FirstAdmin {
			return User{}, ErrUnauthorized
		}
		if p.AdminEmail != "" && (!c.EmailVerified || !strings.EqualFold(c.Email, p.AdminEmail)) {
			return User{}, ErrUnauthorized
		}
		return s.provisionOIDCUser(ctx, c, true)
	}
	// 3. Link an existing local account by verified email (only when unambiguous).
	if c.Email != "" && c.EmailVerified {
		n, err := s.q.CountUsersByEmail(ctx, c.Email)
		if err != nil {
			return User{}, err
		}
		if n > 1 {
			return User{}, ErrUnauthorized
		}
		if n == 1 {
			u, err := s.q.GetUserByEmail(ctx, c.Email)
			if err != nil {
				return User{}, err
			}
			if u.Disabled != 0 {
				return User{}, ErrUnauthorized
			}
			if err := s.q.LinkOIDCIdentity(ctx, db.LinkOIDCIdentityParams{UserID: u.ID, Issuer: c.Issuer, Subject: c.Subject}); err != nil {
				return User{}, err
			}
			return toUser(u), nil
		}
	}
	// 4. Auto-provision a new account, if enabled.
	if !p.AutoProvision {
		return User{}, ErrUnauthorized
	}
	return s.provisionOIDCUser(ctx, c, false)
}

// provisionOIDCUser creates an account for a verified identity, with a random
// (unusable) local password, and links the identity to it.
func (s *Service) provisionOIDCUser(ctx context.Context, c OIDCClaims, isAdmin bool) (User, error) {
	username, err := s.uniqueUsername(ctx, c)
	if err != nil {
		return User{}, err
	}
	randomPw, _, err := newToken()
	if err != nil {
		return User{}, err
	}
	u, err := s.createUser(ctx, username, c.Email, randomPw, isAdmin)
	if err != nil {
		return User{}, err
	}
	if err := s.q.LinkOIDCIdentity(ctx, db.LinkOIDCIdentityParams{UserID: u.ID, Issuer: c.Issuer, Subject: c.Subject}); err != nil {
		return User{}, err
	}
	return toUser(u), nil
}

func (s *Service) enabledUser(ctx context.Context, id int64) (User, error) {
	u, err := s.q.GetUserByID(ctx, id)
	if err != nil {
		return User{}, err
	}
	if u.Disabled != 0 {
		return User{}, ErrUnauthorized
	}
	return toUser(u), nil
}

// uniqueUsername derives a unique local username for an auto-provisioned SSO
// account from its email local-part (or a generic base), appending a numeric
// suffix on collision.
func (s *Service) uniqueUsername(ctx context.Context, c OIDCClaims) (string, error) {
	base := oidcUsernameBase(c)
	name := base
	for n := 2; ; n++ {
		_, err := s.q.GetUserByUsername(ctx, name)
		if errors.Is(err, sql.ErrNoRows) {
			return name, nil
		}
		if err != nil {
			return "", err
		}
		name = fmt.Sprintf("%s%d", base, n)
	}
}

// oidcUsernameBase sanitizes the email local-part to a username base, falling
// back to a generic "sso-user" when nothing usable remains.
func oidcUsernameBase(c OIDCClaims) string {
	src := c.Email
	if i := strings.IndexByte(src, '@'); i > 0 {
		src = src[:i]
	}
	var b strings.Builder
	for _, r := range strings.ToLower(src) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "sso-user"
	}
	return b.String()
}

// API-token scopes.
const (
	ScopeRead  = "read"  // safe methods only (GET/HEAD)
	ScopeWrite = "write" // all methods
)

// ErrInvalidScope is returned when an API token is created with an unknown scope.
var ErrInvalidScope = errors.New("auth: invalid token scope")

// APIToken is the public representation of a personal access token — never the
// token itself, only its metadata.
type APIToken struct {
	ID         string
	Name       string
	Scope      string
	Prefix     string
	CreatedAt  string
	LastUsedAt string // "" until first use
	ExpiresAt  string // "" = never
}

func toAPIToken(t db.ApiToken) APIToken {
	out := APIToken{
		ID: t.ID, Name: t.Name, Scope: t.Scope, Prefix: t.Prefix, CreatedAt: t.CreatedAt,
	}
	if t.LastUsedAt.Valid {
		out.LastUsedAt = t.LastUsedAt.String
	}
	if t.ExpiresAt.Valid {
		out.ExpiresAt = t.ExpiresAt.String
	}
	return out
}

// CreateAPIToken mints a personal access token for the user and returns its
// metadata plus the plaintext token, which is shown once and never recoverable.
// expiresAt is optional (empty = never expires).
func (s *Service) CreateAPIToken(ctx context.Context, userID int64, name, scope, expiresAt string) (APIToken, string, error) {
	if scope != ScopeRead && scope != ScopeWrite {
		return APIToken{}, "", ErrInvalidScope
	}
	token, id, prefix, err := newAPIToken()
	if err != nil {
		return APIToken{}, "", err
	}
	exp := sql.NullString{}
	if expiresAt != "" {
		exp = sql.NullString{String: expiresAt, Valid: true}
	}
	row, err := s.q.InsertAPIToken(ctx, db.InsertAPITokenParams{
		ID: id, UserID: userID, Name: name, Scope: scope, Prefix: prefix, ExpiresAt: exp,
	})
	if err != nil {
		return APIToken{}, "", err
	}
	s.tell(ctx, userID, notify.KindNewAPIToken, func(t alertText) (string, string) {
		access := t.read
		if scope == ScopeWrite {
			access = t.write
		}
		return t.tokenTitle, fmt.Sprintf(t.token, name, access)
	})
	return toAPIToken(row), token, nil
}

// ListAPITokens returns the user's tokens (metadata only), newest first.
func (s *Service) ListAPITokens(ctx context.Context, userID int64) ([]APIToken, error) {
	rows, err := s.q.ListAPITokensForUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]APIToken, 0, len(rows))
	for _, t := range rows {
		out = append(out, toAPIToken(t))
	}
	return out, nil
}

// RevokeAPIToken deletes one of the user's tokens. Revoking an unknown token (or
// one owned by someone else) yields ErrNotFound.
func (s *Service) RevokeAPIToken(ctx context.Context, userID int64, id string) error {
	n, err := s.q.DeleteAPIToken(ctx, db.DeleteAPITokenParams{ID: id, UserID: userID})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// AuthenticateToken validates a personal API token and returns its user and
// scope. Unknown, expired, or disabled-owner tokens yield ErrUnauthorized (an
// expired token is deleted). Last-used is recorded on success.
func (s *Service) AuthenticateToken(ctx context.Context, token string) (User, string, error) {
	if token == "" {
		return User{}, "", ErrUnauthorized
	}
	id := hashToken(token)
	t, err := s.q.GetAPIToken(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, "", ErrUnauthorized
	}
	if err != nil {
		return User{}, "", err
	}
	if t.ExpiresAt.Valid {
		exp, perr := time.Parse(time.RFC3339, t.ExpiresAt.String)
		if perr != nil || !s.now().Before(exp) {
			_, _ = s.q.DeleteAPIToken(ctx, db.DeleteAPITokenParams{ID: id, UserID: t.UserID})
			return User{}, "", ErrUnauthorized
		}
	}
	u, err := s.q.GetUserByID(ctx, t.UserID)
	if err != nil {
		return User{}, "", err
	}
	if u.Disabled != 0 {
		return User{}, "", ErrUnauthorized
	}
	_ = s.q.TouchAPIToken(ctx, id)
	return toUser(u), t.Scope, nil
}

// recoveryCodeCount is how many one-time recovery codes are issued at enrollment.
const recoveryCodeCount = 10

// Begin2FASetup generates a fresh TOTP secret (not yet persisted) and the
// otpauth:// provisioning URI for the user to scan. Enable2FA confirms it.
func (s *Service) Begin2FASetup(ctx context.Context, userID int64) (secret, uri string, err error) {
	u, err := s.q.GetUserByID(ctx, userID)
	if err != nil {
		return "", "", err
	}
	if u.TotpEnabled != 0 {
		return "", "", ErrTOTPEnabled
	}
	secret, err = generateTOTPSecret()
	if err != nil {
		return "", "", err
	}
	return secret, otpauthURI(u.Username, secret), nil
}

// Enable2FA confirms enrollment: it verifies a code against the pending secret,
// persists the secret, turns 2FA on, and returns a fresh set of one-time
// recovery codes (shown once). Any previous recovery codes are replaced.
func (s *Service) Enable2FA(ctx context.Context, userID int64, secret, code string) ([]string, error) {
	u, err := s.q.GetUserByID(ctx, userID)
	if err != nil {
		return nil, err
	}
	if u.TotpEnabled != 0 {
		return nil, ErrTOTPEnabled
	}
	if !verifyTOTP(secret, code, s.now()) {
		return nil, ErrInvalidCredentials
	}
	if err := s.q.SetUserTOTP(ctx, db.SetUserTOTPParams{TotpSecret: secrets.Seal(secret), TotpEnabled: 1, ID: userID}); err != nil {
		return nil, err
	}
	if err := s.q.DeleteRecoveryCodes(ctx, userID); err != nil {
		return nil, err
	}
	return issueRecoveryCodes(func(hash string) error {
		return s.q.InsertRecoveryCode(ctx, db.InsertRecoveryCodeParams{UserID: userID, CodeHash: hash})
	})
}

// issueRecoveryCodes makes recoveryCodeCount fresh one-time codes, hands the
// hash of each to store, and returns them as shown to the user, once.
func issueRecoveryCodes(store func(hash string) error) ([]string, error) {
	codes := make([]string, 0, recoveryCodeCount)
	for i := 0; i < recoveryCodeCount; i++ {
		display, canonical, err := newRecoveryCode()
		if err != nil {
			return nil, err
		}
		if err := store(hashToken(canonical)); err != nil {
			return nil, err
		}
		codes = append(codes, display)
	}
	return codes, nil
}

// Disable2FA turns two-factor off after re-authenticating with the password,
// clearing the secret and all recovery codes.
func (s *Service) Disable2FA(ctx context.Context, userID int64, password string) error {
	u, err := s.q.GetUserByID(ctx, userID)
	if err != nil {
		return err
	}
	if u.TotpEnabled == 0 {
		return ErrTOTPNotEnabled
	}
	ok, err := Verify(u.PasswordHash, password)
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidCredentials
	}
	// From here on a client that hangs up cannot leave it off and unannounced.
	ctx = context.WithoutCancel(ctx)
	if err := s.q.ClearUserTOTP(ctx, userID); err != nil {
		return err
	}
	if err := s.q.DeleteRecoveryCodes(ctx, userID); err != nil {
		return err
	}
	s.tell(ctx, userID, notify.KindTwoFactorOff, func(t alertText) (string, string) { return t.twoFATitle, t.twoFA })
	return nil
}

// RecoveryCodesRemaining reports how many unused recovery codes the user has.
func (s *Service) RecoveryCodesRemaining(ctx context.Context, userID int64) (int64, error) {
	return s.q.CountUnusedRecoveryCodes(ctx, userID)
}

// NewAccessCodes replaces the user's access recovery codes (#620) with a fresh
// set of one-time codes, returned once. The old ones stop working.
func (s *Service) NewAccessCodes(ctx context.Context, userID int64) ([]string, error) {
	if err := s.q.DeleteAccessRecoveryCodes(ctx, userID); err != nil {
		return nil, err
	}
	return issueRecoveryCodes(func(hash string) error {
		return s.q.InsertAccessRecoveryCode(ctx, db.InsertAccessRecoveryCodeParams{UserID: userID, CodeHash: hash})
	})
}

// NewAccessCodesByUsername is NewAccessCodes for the account with this
// username: the `cloudbank recovery-codes` command, the last way in for
// whoever runs the server when a user has lost both the provider and their
// codes. ErrNotFound when there is no such account.
func (s *Service) NewAccessCodesByUsername(ctx context.Context, username string) ([]string, error) {
	u, err := s.q.GetUserByUsername(ctx, username)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.NewAccessCodes(ctx, u.ID)
}

// AccessCodesRemaining reports how many unused access recovery codes the user has.
func (s *Service) AccessCodesRemaining(ctx context.Context, userID int64) (int64, error) {
	return s.q.CountUnusedAccessRecoveryCodes(ctx, userID)
}

// LoginWithAccessCode opens a session with one of the user's access recovery
// codes, which it consumes: the way in when the identity provider is down
// (#620). It returns how many codes are still unused. Attempts are rate
// limited like the password login, keyed apart from it.
func (s *Service) LoginWithAccessCode(ctx context.Context, ip, username, code, userAgent string) (User, string, int64, error) {
	key := "access|" + ip + "|" + username
	if !s.limiter.allow(key) {
		return User{}, "", 0, ErrRateLimited
	}
	u, err := s.q.GetUserByUsername(ctx, username)
	if errors.Is(err, sql.ErrNoRows) {
		s.limiter.record(key)
		return User{}, "", 0, ErrInvalidCredentials
	}
	if err != nil {
		return User{}, "", 0, err
	}
	if u.Disabled != 0 {
		s.limiter.record(key)
		return User{}, "", 0, ErrInvalidCredentials
	}
	n, err := s.q.ConsumeAccessRecoveryCode(ctx, db.ConsumeAccessRecoveryCodeParams{
		UserID: u.ID, CodeHash: hashToken(normalizeRecoveryCode(code)),
	})
	if err != nil {
		return User{}, "", 0, err
	}
	if n == 0 {
		s.limiter.record(key)
		return User{}, "", 0, ErrInvalidCredentials
	}
	s.limiter.reset(key)
	left, err := s.q.CountUnusedAccessRecoveryCodes(ctx, u.ID)
	if err != nil {
		return User{}, "", 0, err
	}
	token, err := s.openSession(ctx, u.ID, userAgent)
	if err != nil {
		return User{}, "", 0, err
	}
	return toUser(u), token, left, nil
}

func (s *Service) openSession(ctx context.Context, userID int64, userAgent string) (string, error) {
	token, id, err := newToken()
	if err != nil {
		return "", err
	}
	if err := s.q.CreateSession(ctx, db.CreateSessionParams{
		ID:        id,
		UserID:    userID,
		ExpiresAt: s.now().Add(s.ttl).UTC().Format(time.RFC3339),
		UserAgent: userAgent,
		// Set here rather than by the column default, so the passkey rule
		// "signed in within the last 10 minutes" runs on the service's clock.
		CreatedAt: s.now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}); err != nil {
		return "", err
	}
	s.rememberDevice(ctx, userID, userAgent)
	return token, nil
}
