// Package httpapi wires the HTTP router: middleware, the JSON API under
// /api/v1, the health check, and the embedded SPA.
package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/ai"
	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/assetvaluation"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/banksync"
	"github.com/easly1989/cloudbank/server/internal/bills"
	"github.com/easly1989/cloudbank/server/internal/budget"
	"github.com/easly1989/cloudbank/server/internal/category"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/dashboard"
	"github.com/easly1989/cloudbank/server/internal/demo"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/importer"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/insight"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/mailingest"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/oidc"
	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/push"
	"github.com/easly1989/cloudbank/server/internal/report"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/tag"
	"github.com/easly1989/cloudbank/server/internal/template"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
	"github.com/easly1989/cloudbank/server/internal/updates"
	"github.com/easly1989/cloudbank/server/internal/vehicle"
	"github.com/easly1989/cloudbank/server/internal/wallet"
	"github.com/easly1989/cloudbank/server/internal/webui"
)

// HealthChecker reports whether a dependency (e.g. the database) is reachable.
// It is optional: the storage layer provides one in a later milestone.
type HealthChecker interface {
	Ping() error
}

// Options configures the router.
type Options struct {
	Logger *slog.Logger
	// Health, if non-nil, is pinged by /healthz. When nil, /healthz reports OK
	// as long as the process is serving.
	Health HealthChecker
	// Auth, if non-nil, mounts the authentication, setup and admin endpoints.
	Auth *auth.Service
	// AppSync, if non-nil, sends linked phones their copy (requires Auth).
	AppSync *appsync.Service
	// Replay, if non-nil, runs what they recorded offline (requires AppSync and
	// Currencies).
	Replay *Replay
	// Once, if non-nil, takes changes with a number, and runs each at most once
	// (#1098): for the Android app, which asks again when an answer was lost.
	Once *Replay
	// Wallets, if non-nil, mounts the wallet endpoints (requires Auth).
	Wallets *wallet.Service
	// Currencies, if non-nil, mounts the currency endpoints (requires Wallets).
	Currencies *currency.Service
	// RateProvider, if non-nil, enables the "refresh rates" endpoint and the
	// daily background refresh (online exchange rates).
	RateProvider currency.RateProvider
	// Accounts, if non-nil, mounts the account endpoints (requires Wallets).
	Accounts *account.Service
	// AssetValuations, if non-nil, mounts asset-account valuation endpoints
	// (requires Wallets).
	AssetValuations *assetvaluation.Service
	// Categories, if non-nil, mounts the category endpoints (requires Wallets).
	Categories *category.Service
	// Payees, if non-nil, mounts the payee endpoints (requires Wallets).
	Payees *payee.Service
	// Transactions, if non-nil, mounts the transaction endpoints (requires Wallets).
	Transactions *transaction.Service
	// Tags, if non-nil, mounts the tag-management endpoints (requires Wallets).
	Tags *tag.Service
	// Vehicles, if non-nil, mounts the vehicle endpoints (requires Wallets).
	Vehicles *vehicle.Service
	// Goals, if non-nil, mounts the savings-goal endpoints (requires Wallets).
	Goals *goal.Service
	// Transfers, if non-nil, mounts the internal-transfer endpoints (requires Wallets).
	Transfers *transfer.Service
	// Dashboard, if non-nil, mounts the dashboard endpoint (requires Wallets).
	Dashboard *dashboard.Service
	// Pins, if non-nil, mounts the dashboard's pins (#903) (requires Wallets).
	Pins *pin.Service
	// Bills, if non-nil, mounts the Bills view endpoint (requires Wallets).
	Bills *bills.Service
	// Push, if non-nil, mounts the Web Push subscription endpoints.
	Push *push.Service
	// Notifications, if non-nil, mounts the bell and the notification
	// settings (#685).
	Notifications *notify.Service
	// AI, if non-nil, mounts the opt-in AI settings + suggestion endpoints.
	AI *ai.Service
	// Insights, if non-nil with AI, mounts the AI reports under each wallet.
	Insights *insight.Service
	// BankSync, if non-nil, mounts the automatic bank-sync endpoints (requires Wallets).
	BankSync *banksync.Service
	// Mail, if non-nil, mounts the bank-mail reading endpoints (requires
	// Wallets). The demo build never mounts them.
	Mail *mailingest.Service
	// Templates, if non-nil, mounts the template endpoints (requires Wallets).
	Templates *template.Service
	// Schedules, if non-nil, mounts the schedule endpoints (requires Wallets).
	Schedules *schedule.Service
	// Assignments, if non-nil, mounts the assignment-rule endpoints (requires Wallets).
	Assignments *assignment.Service
	// Budgets, if non-nil, mounts the budget endpoints (requires Wallets).
	Budgets *budget.Service
	// Reports, if non-nil, mounts the report endpoints (requires Wallets).
	Reports *report.Service
	// Import, if non-nil, mounts the file-import endpoints (requires Auth).
	Import *importer.Service
	// Integrity, if non-nil, mounts the wallet anomaly-check endpoints (requires Wallets).
	Integrity *integrity.Service
	// Backup, if non-nil, mounts the wallet JSON backup/restore endpoints (requires Auth).
	Backup *backup.Service
	// Attachments, if non-nil, mounts the transaction file-attachment endpoints
	// (requires Wallets).
	Attachments *attachment.Service
	// HotBackup, if non-nil, mounts the admin VACUUM hot-backup endpoint.
	HotBackup HotBackuper
	// DataDir is the writable directory used to stage hot backups.
	DataDir string
	// KeptBackups, if non-nil, mounts the scheduled backups' endpoints (#959):
	// the database's for administrators, a wallet's for its owner. The demo
	// build leaves it nil.
	KeptBackups *backup.Kept
	// CSV, if non-nil, mounts the CSV/QIF/OFX import and CSV/QIF export endpoints
	// (requires Wallets).
	CSV *importio.Service
	// SecureCookies sets the Secure flag on the session cookie.
	SecureCookies bool
	// OIDC, if non-nil, enables OIDC/SSO login (a "Sign in with <provider>" button
	// alongside local login). Nil leaves only local auth.
	OIDC *oidc.Service
	// OIDCAutoProvision creates a local account on first SSO login for an unknown
	// identity (see config.OIDCAutoProvision).
	OIDCAutoProvision bool
	// SSOOnly turns the password login off (#620, CB_PASSWORD_LOGIN=false):
	// sign-in goes through OIDC, the first SSO sign-in on an empty installation
	// becomes its administrator, and access recovery codes stand in for the
	// provider when it is down. It needs OIDC set.
	SSOOnly bool
	// OIDCAdminEmail reserves that first administrator sign-in to the identity
	// with this verified email (CB_OIDC_ADMIN_EMAIL).
	OIDCAdminEmail string
	// OIDCSettings, if non-nil, mounts the admin endpoints that set the
	// provider from Settings › Security (#796). A save swaps the provider in
	// at once; OIDC and the fields above are only the one it starts with.
	OIDCSettings *oidc.Store
	// OIDCEnv is what the CB_OIDC_* variables set, when any is: it wins, and
	// the settings show it read-only.
	OIDCEnv *oidc.Settings
	// Version is the running build version, surfaced at GET /api/v1/version.
	Version string
	// Updates, if non-nil, mounts the admin endpoints of the new-version check
	// (#582). The demo build leaves it nil.
	Updates *updates.Service
	// Demo, if non-nil, makes this the public demo: a one-click start in place
	// of setup and login; no admin, API tokens, two-factor or backup restore;
	// the pretend bank in place of the real providers; and the demo's limits on
	// every write. Only the demo build sets it.
	Demo *demo.Service
	// Phone, if non-nil, makes this the server inside the Android app (#1003):
	// it mounts /api/v1/app, and leaves out signing in and out, administration,
	// linked phones, the notification channels, the calendar address and the
	// service worker. Only the phone build sets it; who may call the server at
	// all is that build's own code (internal/phone).
	Phone func(chi.Router)
	// noTimeout leaves the time limit out: a request answered inside a store op
	// must not be cancelled.
	noTimeout bool
}

// New builds the application's http.Handler.
func New(opts Options) http.Handler {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	// Note: chi's RealIP is intentionally NOT used — it trusts client-supplied
	// X-Forwarded-For / X-Real-IP headers, which are spoofable (GHSA-3fxj-...),
	// so it would let an attacker bypass the login rate limiter or frame another
	// IP. The rate limiter keys on the real TCP peer (r.RemoteAddr) instead.
	r.Use(requestLogger(logger))
	r.Use(middleware.Recoverer)
	r.Use(securityHeaders(opts.SecureCookies))
	r.Use(refusePhones)
	r.Use(compress)
	if !opts.noTimeout {
		r.Use(timeout)
	}

	r.Get("/healthz", healthHandler(opts.Health))

	// Public API documentation: the embedded OpenAPI spec and Swagger UI.
	r.Get("/api/openapi.yaml", serveOpenAPISpec)
	r.Get("/api/docs", serveSwaggerUI)

	version := opts.Version
	if version == "" {
		version = "dev"
	}
	// The finished router, for /bootstrap to send the frame's calls through.
	var root http.Handler

	// JSON API. Concrete resources are mounted by later milestones.
	r.Route("/api/v1", func(r chi.Router) {
		r.Use(noStore)
		r.Use(csrf)
		var dh *demoHandlers
		if opts.Demo != nil {
			dh = &demoHandlers{svc: opts.Demo, secure: opts.SecureCookies}
			r.Use(dh.limitBody)
		}
		r.Get("/ping", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, map[string]string{"message": "pong"})
		})
		r.Get("/version", func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, http.StatusOK, map[string]string{"version": version})
		})
		r.Get("/bootstrap", bootstrap(func() http.Handler { return root }))
		if opts.Auth != nil {
			ah := &authHandlers{svc: opts.Auth, secure: opts.SecureCookies, demo: dh != nil, phone: opts.Phone != nil, ssoOnly: opts.SSOOnly}
			if dh != nil {
				dh.routes(r)
			} else {
				ah.publicRoutes(r)
			}
			// OIDC/SSO login (public, pre-auth). /auth/config is always served so
			// the login page can hide the button when SSO is off.
			oh := &oidcHandlers{
				auth: opts.Auth, secure: opts.SecureCookies, ssoOnly: opts.SSOOnly,
				passkeys: !opts.SSOOnly && dh == nil,
				settings: opts.OIDCSettings, env: opts.OIDCEnv,
			}
			oh.live.Store(&oidcLive{svc: opts.OIDC, policy: auth.OIDCPolicy{
				AutoProvision: opts.OIDCAutoProvision,
				FirstAdmin:    opts.SSOOnly,
				AdminEmail:    opts.OIDCAdminEmail,
			}})
			if opts.Phone == nil {
				oh.routes(r)
			}
			// Authenticated API: one requireAuth group shared by auth-protected
			// endpoints and the wallet endpoints.
			r.Group(func(pr chi.Router) {
				pr.Use(ah.requireAuth)
				if opts.Once != nil {
					rates := &currencyHandlers{svc: opts.Currencies, provider: opts.RateProvider}
					pr.Use(func(next http.Handler) http.Handler { return opts.Once.once(next, rates) })
				}
				ah.protectedRoutes(pr)
				if opts.Import != nil {
					xhb := pr.With()
					if dh != nil {
						xhb = pr.With(dh.newWallet)
					}
					xhb.Post("/import/xhb", (&importHandlers{svc: opts.Import}).xhb)
				}
				if opts.Backup != nil && dh == nil {
					pr.Post("/backup/restore", (&backupHandlers{svc: opts.Backup}).restore)
				}
				if opts.Push != nil {
					(&pushHandlers{svc: opts.Push}).routes(pr)
				}
				if opts.Notifications != nil {
					(&notificationHandlers{svc: opts.Notifications, phone: opts.Phone != nil}).routes(pr)
				}
				if opts.AI != nil {
					(&aiHandlers{svc: opts.AI, insights: opts.Insights}).routes(pr)
				}
				if opts.Updates != nil {
					pr.Group(func(ar chi.Router) {
						ar.Use(ah.requireAdmin)
						(&updateHandlers{svc: opts.Updates}).routes(ar)
					})
				}
				// The provider set from Settings (#796); the demo has no admin.
				if opts.OIDCSettings != nil && dh == nil {
					pr.Group(func(ar chi.Router) {
						ar.Use(ah.requireAdmin)
						oh.settingsRoutes(ar)
					})
				}
				if opts.HotBackup != nil {
					pr.With(ah.requireAdmin).Get("/admin/backup",
						(&backupHandlers{hot: opts.HotBackup, dataDir: opts.DataDir}).hotBackup)
				}
				if opts.KeptBackups != nil {
					pr.Group(func(ar chi.Router) {
						ar.Use(ah.requireAdmin)
						(&keptHandlers{svc: opts.KeptBackups}).adminRoutes(ar)
					})
				}
				if opts.Integrity != nil && opts.Phone == nil {
					pr.With(ah.requireAdmin).Get("/admin/integrity", checkAll(opts.Integrity))
				}
				if opts.Wallets != nil {
					(&walletHandlers{
						version: version,
						svc:     opts.Wallets, currencies: opts.Currencies, accounts: opts.Accounts,
						assetVals:  opts.AssetValuations,
						categories: opts.Categories, payees: opts.Payees, transactions: opts.Transactions,
						tags: opts.Tags, vehicles: opts.Vehicles, goals: opts.Goals, notifications: opts.Notifications,
						transfers: opts.Transfers, dashboard: opts.Dashboard, pins: opts.Pins, bills: opts.Bills, ai: opts.AI, insights: opts.Insights, bankSync: opts.BankSync, mail: opts.Mail, templates: opts.Templates,
						schedules: opts.Schedules, assignments: opts.Assignments, budgets: opts.Budgets,
						reports: opts.Reports, csv: opts.CSV, rateProvider: opts.RateProvider,
						integrity: opts.Integrity, backup: opts.Backup, kept: opts.KeptBackups, attachments: opts.Attachments,
						demo: dh, phone: opts.Phone != nil,
					}).routes(pr)
					if opts.Currencies != nil {
						pr.Get("/catalog/currencies", (&currencyHandlers{svc: opts.Currencies}).catalog)
					}
				}
			})
		}
	})

	// The linked phones' own routes (#980), apart from what a session or an API
	// token opens.
	if opts.Auth != nil && opts.Demo == nil && opts.Phone == nil {
		r.Route(appSyncPath, (&appSyncHandlers{
			svc: opts.Auth, data: opts.AppSync, version: version,
			replay: opts.Replay, currencies: opts.Currencies, rates: opts.RateProvider,
		}).routes)
	}

	// The schedules' calendar at its private address (#694): no session, the
	// token in the path is the credential.
	if opts.Schedules != nil && opts.Phone == nil {
		r.Get("/ical/{feedId}/{token}.ics", feedICS(opts.Schedules))
	}

	if opts.Phone != nil {
		r.With(noStore).Route("/api/v1/app", opts.Phone)
		// The app brings its own pages: a service worker would keep old ones.
		r.Handle("/sw.js", http.NotFoundHandler())
	}

	// Everything else is the single-page app.
	r.Handle("/*", webui.Handler())

	root = r
	return r
}

// timeout ends a request after a minute, but for a replay: that one bounds
// itself, and a phone on a slow line can take longer to send it. Nor does it end
// what the Android app asks of its own server, such as a large backup.
func timeout(next http.Handler) http.Handler {
	limited := middleware.Timeout(60 * time.Second)(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == replayPath || strings.HasPrefix(r.URL.Path, "/api/v1/app/") {
			next.ServeHTTP(w, r)
			return
		}
		limited.ServeHTTP(w, r)
	})
}

func healthHandler(h HealthChecker) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		if h != nil {
			if err := h.Ping(); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{
					"status": "unhealthy",
					"error":  err.Error(),
				})
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(emptyLists(v))
}

// requestLogger logs one line per request at debug level.
func requestLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			logger.Debug("http request",
				"method", r.Method,
				"path", logPath(r.URL.Path),
				"status", ww.Status(),
				"bytes", ww.BytesWritten(),
				"duration", time.Since(start).String(),
			)
		})
	}
}

// logPath is a request path fit for the log: a calendar address's token is
// its whole credential (#694), so it is left out.
func logPath(p string) string {
	if rest, ok := strings.CutPrefix(p, "/ical/"); ok {
		if id, _, found := strings.Cut(rest, "/"); found {
			return "/ical/" + id + "/[token]"
		}
	}
	return p
}
