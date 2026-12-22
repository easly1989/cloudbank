// Package config loads CloudBank's runtime configuration from the environment.
package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// DefaultMicrosoftClientID is CloudBank's application registration with
// Microsoft, used to read mail from Outlook.com mailboxes (#654).
const DefaultMicrosoftClientID = "498ba2ab-b8df-4d0e-a008-8c91e931256b"

// Config holds the server's runtime configuration. All values come from
// environment variables so the container is zero-config by default.
type Config struct {
	// Addr is the TCP address the HTTP server listens on (e.g. ":8080").
	Addr string
	// DataDir is the directory holding the SQLite database and backups.
	DataDir string
	// LogLevel is one of "debug", "info", "warn", "error".
	LogLevel string
	// SecureCookies controls the Secure flag on session cookies. Set false
	// for plain-HTTP LAN installs that do not terminate TLS.
	SecureCookies bool
	// RateProviderURL overrides the online exchange-rate API root (default
	// frankfurter.app). Useful for a self-hosted mirror or for testing.
	RateProviderURL string
	// VAPIDSubject is the Web Push contact (a mailto: or https: URL) sent in the
	// VAPID JWT. Defaults to a placeholder; set it to a real contact in
	// production so push services can reach the operator.
	VAPIDSubject string
	// SecretKey, when set, encrypts reversible secrets at rest (bank credentials,
	// AI API keys, 2FA secrets, the VAPID key). Empty leaves them stored in
	// plaintext (the default). It must stay stable — losing it makes previously
	// encrypted secrets unrecoverable.
	SecretKey string
	// BankSyncInterval is how often the background job wakes to check for bank
	// connections that are due to sync. Each connection's own interval (default
	// daily, configurable per connection) decides when it is actually re-synced,
	// so this only bounds how promptly a due connection is picked up. Zero disables
	// background bank sync entirely (manual "Sync now" still works).
	BankSyncInterval time.Duration
	// MicrosoftClientID is the application id CloudBank signs in to Microsoft
	// with, to read a bank's notification mails from an Outlook.com mailbox
	// (#654). It is not a secret: the device-code flow uses no client secret.
	// The default is the project's own registration; CB_MS_CLIENT_ID lets an
	// installation use its own.
	MicrosoftClientID string
	// MicrosoftAuthority and MicrosoftIMAP send the Outlook.com sign-in and
	// its IMAP connection to another server. They exist for the end-to-end
	// tests, which run a pretend Microsoft on the same machine
	// (CB_MS_AUTHORITY, CB_MS_IMAP); an installation leaves them unset.
	MicrosoftAuthority string
	MicrosoftIMAP      string
	// LocalIMAP is one IMAP server on this machine (a loopback host:port) that
	// mailboxes connected with an app password may use, without TLS. Every
	// other server must be on the public internet and encrypted. It exists for
	// the end-to-end tests' pretend server (CB_MAIL_LOCAL_IMAP); an
	// installation leaves it unset.
	LocalIMAP string
	// UpdateCheck lets the server look, once a day, for a newer CloudBank and
	// tell admins (#582). CB_UPDATE_CHECK=false turns it off for the whole
	// installation, whatever an admin chooses in Settings.
	UpdateCheck bool
	// SMTP is the mail server notifications are emailed through (#686),
	// CB_SMTP_HOST, CB_SMTP_PORT (default 587), CB_SMTP_USERNAME,
	// CB_SMTP_PASSWORD, CB_SMTP_FROM and CB_SMTP_TLS (starttls, the default;
	// tls for implicit TLS on 465; none for a relay on a trusted network).
	// Without a host and a from address there is no email channel.
	SMTP SMTP
	// MatrixHomeserver and MatrixToken are an optional shared Matrix bot
	// (#687), CB_MATRIX_HOMESERVER and CB_MATRIX_TOKEN: with both set, a person
	// gives only the room to be notified there. Without them, each person uses
	// a bot of their own.
	MatrixHomeserver, MatrixToken string
	// TelegramToken is an optional shared Telegram bot (#688),
	// CB_TELEGRAM_TOKEN: with it, a person gives only their chat. TelegramAPI
	// (CB_TELEGRAM_API, testing only) points the Bot API elsewhere.
	TelegramToken, TelegramAPI string
	// NotifyHourlyLimit caps how many notifications each person gets in an
	// hour on each channel that goes through the installation's own resources
	// (its mail server, its shared bots), CB_NOTIFY_HOURLY_LIMIT, default 30;
	// the rest wait for the next hour (#716). 0 turns the cap off.
	NotifyHourlyLimit int
	// MoneyInterval is how often the money events look at the money (#691),
	// CB_MONEY_INTERVAL, default 5m; 0 turns them off.
	MoneyInterval time.Duration
	// AIReportsInterval is how often the scheduled AI reports are looked for
	// (#697); only the end-to-end tests shorten it.
	AIReportsInterval time.Duration
	// BackupInterval is how often CloudBank looks for scheduled backups that
	// are due (#959), CB_BACKUP_INTERVAL, default 5m; 0 turns them off.
	BackupInterval time.Duration

	// OIDC/SSO login. When Issuer, ClientID, ClientSecret and RedirectURL are all
	// set (see OIDCEnabled), a "Sign in with <OIDCName>" button is offered on the
	// login page alongside the local username/password form.
	OIDCIssuer       string
	OIDCClientID     string
	OIDCClientSecret string
	// OIDCRedirectURL is the absolute callback URL registered with the provider,
	// e.g. https://cloudbank.example.com/api/v1/auth/oidc/callback.
	OIDCRedirectURL string
	// OIDCScopes is the space-separated scope list (must include "openid").
	OIDCScopes string
	// OIDCName is the provider label shown on the sign-in button.
	OIDCName string
	// OIDCAutoProvision, when true, creates a local (non-admin) account on first
	// SSO login for an unknown identity; otherwise the account must pre-exist
	// (matched by verified email) or login is refused.
	OIDCAutoProvision bool
	// SSOOnly is CB_PASSWORD_LOGIN=false: no username/password form, sign-in
	// through OIDC only (#620). It needs OIDC configured, the first SSO sign-in
	// becomes the administrator, and each user keeps one-time access recovery
	// codes for when the provider is down.
	SSOOnly bool
	// OIDCAdminEmail, when set, reserves that first administrator sign-in to the
	// SSO identity with this verified email.
	OIDCAdminEmail string
	// OIDCFromEnv is true when any CB_OIDC_* variable is set: the variables
	// then win over the provider saved in Settings (#796), which shows them
	// read-only.
	OIDCFromEnv bool

	// Demo tunes the public demo build (the `demo` build tag). A normal build
	// reads it and never uses it.
	Demo Demo
}

// SMTP is the mail server notifications are emailed through.
type SMTP struct {
	Host, Username, Password, From, TLS string
	Port                                int
}

// Demo holds the public demo's limits.
type Demo struct {
	// Idle is how long a demo account lives without use before it is deleted.
	Idle time.Duration
	// MaxUsers caps the demo accounts alive at once.
	MaxUsers int
	// SessionsPerHour caps the demo accounts one address may start in an hour.
	SessionsPerHour int
	// ProxyHops says which X-Forwarded-For entry is the visitor: 0 ignores the
	// header (the TCP peer is the visitor), 1 takes the last entry (the one the
	// nearest proxy appended), and so on. Entries further left are the client's
	// own word and never trusted.
	ProxyHops int
	// MaxTransactions caps the transactions in one demo wallet.
	MaxTransactions int
	// MaxWallets caps the wallets one demo account may hold.
	MaxWallets int
	// MaxBody caps any request body, uploads and imports included, in bytes.
	MaxBody int64
}

// OIDCEnabled reports whether OIDC/SSO login is fully configured.
func (c Config) OIDCEnabled() bool {
	return c.OIDCIssuer != "" && c.OIDCClientID != "" && c.OIDCClientSecret != "" && c.OIDCRedirectURL != ""
}

// Load reads the configuration from the environment, applying defaults.
func Load() Config {
	return Config{
		Addr:               getenv("CB_ADDR", ":8080"),
		DataDir:            getenv("CB_DATA_DIR", "/data"),
		LogLevel:           getenv("CB_LOG_LEVEL", "info"),
		SecureCookies:      getBoolEnv("CB_SECURE_COOKIES", true),
		RateProviderURL:    getenv("CB_RATE_URL", ""),
		VAPIDSubject:       getenv("CB_VAPID_SUBJECT", "mailto:cloudbank@localhost"),
		SecretKey:          getenv("CB_SECRET_KEY", ""),
		BankSyncInterval:   getDurationEnv("CB_BANK_SYNC_INTERVAL", time.Hour),
		MicrosoftClientID:  getenv("CB_MS_CLIENT_ID", DefaultMicrosoftClientID),
		MicrosoftAuthority: strings.TrimSpace(getenv("CB_MS_AUTHORITY", "")),
		MicrosoftIMAP:      strings.TrimSpace(getenv("CB_MS_IMAP", "")),
		LocalIMAP:          strings.TrimSpace(getenv("CB_MAIL_LOCAL_IMAP", "")),
		UpdateCheck:        getBoolEnv("CB_UPDATE_CHECK", true),
		SMTP: SMTP{
			Host:     strings.TrimSpace(getenv("CB_SMTP_HOST", "")),
			Port:     getIntEnv("CB_SMTP_PORT", 587),
			Username: getenv("CB_SMTP_USERNAME", ""),
			Password: getenv("CB_SMTP_PASSWORD", ""),
			From:     strings.TrimSpace(getenv("CB_SMTP_FROM", "")),
			TLS:      strings.ToLower(strings.TrimSpace(getenv("CB_SMTP_TLS", "starttls"))),
		},
		MatrixHomeserver:  strings.TrimRight(strings.TrimSpace(getenv("CB_MATRIX_HOMESERVER", "")), "/"),
		MatrixToken:       strings.TrimSpace(getenv("CB_MATRIX_TOKEN", "")),
		TelegramToken:     strings.TrimSpace(getenv("CB_TELEGRAM_TOKEN", "")),
		TelegramAPI:       strings.TrimSpace(getenv("CB_TELEGRAM_API", "https://api.telegram.org")),
		NotifyHourlyLimit: getIntEnv("CB_NOTIFY_HOURLY_LIMIT", 30),
		MoneyInterval:     getDurationEnv("CB_MONEY_INTERVAL", 5*time.Minute),
		AIReportsInterval: getDurationEnv("CB_AI_REPORTS_INTERVAL", time.Hour),
		BackupInterval:    getDurationEnv("CB_BACKUP_INTERVAL", 5*time.Minute),

		OIDCIssuer:        getenv("CB_OIDC_ISSUER", ""),
		OIDCClientID:      getenv("CB_OIDC_CLIENT_ID", ""),
		OIDCClientSecret:  getenv("CB_OIDC_CLIENT_SECRET", ""),
		OIDCRedirectURL:   getenv("CB_OIDC_REDIRECT_URL", ""),
		OIDCScopes:        getenv("CB_OIDC_SCOPES", "openid profile email"),
		OIDCName:          getenv("CB_OIDC_NAME", "SSO"),
		OIDCAutoProvision: getBoolEnv("CB_OIDC_AUTO_PROVISION", false),
		SSOOnly:           !getBoolEnv("CB_PASSWORD_LOGIN", true),
		OIDCAdminEmail:    strings.TrimSpace(getenv("CB_OIDC_ADMIN_EMAIL", "")),
		OIDCFromEnv:       oidcFromEnv(),

		Demo: Demo{
			Idle:            getDurationEnv("CB_DEMO_IDLE", 2*time.Hour),
			MaxUsers:        getIntEnv("CB_DEMO_MAX_USERS", 200),
			SessionsPerHour: getIntEnv("CB_DEMO_SESSIONS_PER_HOUR", 10),
			ProxyHops:       getIntEnv("CB_DEMO_PROXY_HOPS", 0),
			MaxTransactions: getIntEnv("CB_DEMO_MAX_TRANSACTIONS", 5000),
			MaxWallets:      getIntEnv("CB_DEMO_MAX_WALLETS", 3),
			MaxBody:         int64(getIntEnv("CB_DEMO_MAX_BODY", 1<<20)),
		},
	}
}

// oidcEnv lists the variables that set the SSO provider.
var oidcEnv = []string{
	"CB_OIDC_ISSUER", "CB_OIDC_CLIENT_ID", "CB_OIDC_CLIENT_SECRET", "CB_OIDC_REDIRECT_URL",
	"CB_OIDC_SCOPES", "CB_OIDC_NAME", "CB_OIDC_AUTO_PROVISION", "CB_OIDC_ADMIN_EMAIL",
}

// oidcFromEnv reports whether any of them is set, as getenv reads them: an
// empty value counts as unset.
func oidcFromEnv() bool {
	for _, k := range oidcEnv {
		if getenv(k, "") != "" {
			return true
		}
	}
	return false
}

func getenv(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return fallback
}

// getDurationEnv parses a Go duration (e.g. "12h", "30m"). "0", "off", "false" or
// "disabled" mean zero (feature disabled); an invalid value falls back.
func getDurationEnv(key string, fallback time.Duration) time.Duration {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "0", "off", "false", "disabled":
		return 0
	}
	d, err := time.ParseDuration(strings.TrimSpace(v))
	if err != nil || d < 0 {
		return fallback
	}
	return d
}

// getIntEnv parses a non-negative integer; anything else falls back.
func getIntEnv(key string, fallback int) int {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil || n < 0 {
		return fallback
	}
	return n
}

func getBoolEnv(key string, fallback bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok || v == "" {
		return fallback
	}
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return fallback
	}
	return b
}
