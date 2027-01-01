// Command cloudbank is the CloudBank server: a single binary that serves the
// JSON API and the embedded web UI.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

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
	"github.com/easly1989/cloudbank/server/internal/config"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/dashboard"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/httpapi"
	"github.com/easly1989/cloudbank/server/internal/importer"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/insight"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/mailingest"
	"github.com/easly1989/cloudbank/server/internal/moneyalert"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/oidc"
	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/push"
	"github.com/easly1989/cloudbank/server/internal/report"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/secrets"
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

// version is overridden at build time via -ldflags "-X main.version=...".
var version = "dev"

func main() {
	// `cloudbank healthcheck` performs a one-shot health probe and exits. It is
	// used by the container HEALTHCHECK, since the distroless image has no shell
	// or curl. It targets the local server using CB_ADDR.
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	// `cloudbank recovery-codes <username>` prints new access recovery codes
	// for one account: the last way in on an SSO-only server (#620).
	if len(os.Args) > 1 && os.Args[1] == "recovery-codes" {
		os.Exit(recoveryCodes(os.Args[2:], os.Stdout, os.Stderr))
	}
	if err := run(); err != nil {
		slog.Error("fatal", "error", err)
		os.Exit(exitCode(err))
	}
}

func healthcheck() int {
	cfg := config.Load()
	host, port, err := net.SplitHostPort(cfg.Addr)
	if err != nil {
		host, port = "", "8080"
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://" + net.JoinHostPort(host, port) + "/healthz")
	if err != nil {
		fmt.Fprintln(os.Stderr, "healthcheck:", err)
		return 1
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintln(os.Stderr, "healthcheck: status", resp.StatusCode)
		return 1
	}
	return 0
}

func run() error {
	cfg := config.Load()

	logger := slog.New(slog.NewJSONHandler(logOutput, &slog.HandlerOptions{
		Level: parseLevel(cfg.LogLevel),
	}))
	slog.SetDefault(logger)
	logger.Info("starting cloudbank", "version", version, "addr", cfg.Addr, "data_dir", cfg.DataDir, "demo", demoBuild)
	if limit := setMemoryLimit(); limit > 0 {
		logger.Info("memory limit from the container", "go_limit_mb", limit>>20)
	} else {
		logger.Info("no container memory limit read; Go uses its defaults or GOMEMLIMIT")
	}

	// Inside the Android app: refuse a bad start, and keep a second server off
	// the data. In any other build this does nothing.
	app, err := startPhone(&cfg)
	if err != nil {
		return err
	}
	defer app.close()

	// Configure at-rest encryption for reversible secrets. Empty CB_SECRET_KEY
	// keeps secrets in plaintext (the default, backward compatible).
	cipher, err := secrets.New(cfg.SecretKey)
	if err != nil {
		return err
	}
	secrets.Configure(cipher)
	logger.Info("secret encryption", "at_rest", secrets.Enabled())

	st, err := store.Open(cfg.DataDir)
	if err != nil {
		return err
	}
	defer func() {
		if cerr := st.Close(); cerr != nil {
			logger.Error("closing database", "error", cerr)
		}
	}()
	logger.Info("database ready", "path", filepath.Join(cfg.DataDir, "cloudbank.db"))

	// Writes (including auth and wallets) go through the single write connection.
	authSvc := auth.NewService(db.New(st.Write()))

	// OIDC/SSO login is optional: the CB_OIDC_* variables set it when any is
	// set, otherwise the provider saved in Settings (#796) does. Discovery
	// reaches the provider at startup only to report on it: a provider that
	// does not answer yet is tried again at the next sign-in, so it never
	// blocks boot.
	oidcStore := oidc.NewStore(st.Write())
	var oidcEnv, oidcActive *oidc.Settings
	if cfg.OIDCFromEnv {
		oidcEnv = &oidc.Settings{
			Config: oidc.Config{
				Issuer: cfg.OIDCIssuer, ClientID: cfg.OIDCClientID, ClientSecret: cfg.OIDCClientSecret,
				RedirectURL: cfg.OIDCRedirectURL, Scopes: cfg.OIDCScopes, Name: cfg.OIDCName,
			},
			AutoProvision: cfg.OIDCAutoProvision, AdminEmail: cfg.OIDCAdminEmail,
		}
		if cfg.OIDCEnabled() {
			oidcActive = oidcEnv
		} else {
			logger.Warn("oidc: a CB_OIDC_* variable is set but not all of CB_OIDC_ISSUER, CB_OIDC_CLIENT_ID, CB_OIDC_CLIENT_SECRET and CB_OIDC_REDIRECT_URL; single sign-on stays off and Settings cannot set it until the variables are removed")
		}
	} else if !phoneBuild { // a phone has no sign-in, and a restored file may name any provider
		saved, ok, err := oidcStore.Load(context.Background())
		if err != nil {
			return err
		}
		if ok && saved.ClientSecret == "" {
			logger.Error("oidc: the provider saved in Settings needs the CB_SECRET_KEY it was saved with; single sign-on stays off", "issuer", saved.Issuer)
		} else if ok {
			oidcActive = &saved
		}
	}
	var oidcSvc *oidc.Service
	var oidcAutoProvision bool
	var oidcAdminEmail string
	if oidcActive != nil {
		oidcAutoProvision, oidcAdminEmail = oidcActive.AutoProvision, oidcActive.AdminEmail
		oidcSvc = oidc.New(oidcActive.Config)
		dctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		if err := oidcSvc.Discover(dctx); err != nil {
			logger.Error("oidc: provider not reachable yet, retried at the next sign-in", "issuer", oidcActive.Issuer, "error", err)
		}
		cancel()
		logger.Info("oidc: enabled", "issuer", oidcActive.Issuer, "provider", oidcActive.Name,
			"from_env", oidcEnv != nil, "auto_provision", oidcActive.AutoProvision, "sso_only", cfg.SSOOnly)
	}
	// Without the password form, SSO is the only way in (#620): refuse to start
	// rather than serve a login page nobody can get past.
	if cfg.SSOOnly && oidcSvc == nil {
		return errors.New("CB_PASSWORD_LOGIN=false needs OIDC: set CB_OIDC_ISSUER, CB_OIDC_CLIENT_ID, CB_OIDC_CLIENT_SECRET and CB_OIDC_REDIRECT_URL, or set single sign-on in Settings first")
	}
	walletSvc := wallet.NewService(st.Write())
	currencySvc := currency.NewServiceWithRead(st.Read(), st.Write())
	accountSvc := account.NewServiceWithRead(st.Read(), st.Write())
	assetValuationSvc := assetvaluation.NewServiceWithRead(st.Read(), st.Write())
	categorySvc := category.NewServiceWithRead(st.Read(), st.Write())
	payeeSvc := payee.NewServiceWithRead(st.Read(), st.Write())
	transactionSvc := transaction.NewServiceWithRead(st.Read(), st.Write())
	tagSvc := tag.NewServiceWithRead(st.Read(), st.Write())
	vehicleSvc := vehicle.NewServiceWithRead(st.Read(), st.Write())
	goalSvc := goal.NewServiceWithRead(st.Read(), st.Write())
	transferSvc := transfer.NewService(st.Write())
	// The dashboard and report services are read-only (no writes), so they run on
	// the multi-connection read pool instead of the single write connection —
	// their heavy aggregation queries no longer serialize behind writers (WAL
	// allows concurrent readers).
	dashboardSvc := dashboard.NewService(st.Read())
	pinSvc := pin.NewServiceWithRead(st.Read(), st.Write())
	billsSvc := bills.NewService(st.Read())
	aiSvc := ai.NewService(st.Read(), st.Write())
	templateSvc := template.NewServiceWithRead(st.Read(), st.Write())
	scheduleSvc := schedule.NewServiceWithRead(st.Read(), st.Write(), transactionSvc, transferSvc, logger)
	assignmentSvc := assignment.NewServiceWithRead(st.Read(), st.Write())
	budgetSvc := budget.NewServiceWithRead(st.Read(), st.Write())
	reportSvc := report.NewService(st.Read())
	importSvc := importer.NewService(st.Write())
	csvSvc := importio.NewService(st.Write(), transactionSvc, assignmentSvc, accountSvc)
	bankSyncSvc := banksync.NewService(st.Read(), st.Write(), csvSvc)
	// Bank-mail reading (#654). Without an application id there is no
	// Microsoft provider; without CB_SECRET_KEY the service refuses to store a
	// mailbox credential at all.
	var microsoft *mailingest.Microsoft
	if cfg.MicrosoftClientID != "" {
		if err := mailingest.CheckAuthority(cfg.MicrosoftAuthority); err != nil {
			return fmt.Errorf("CB_MS_AUTHORITY: %w", err)
		}
		microsoft = mailingest.NewMicrosoft(cfg.MicrosoftClientID, cfg.MicrosoftAuthority, nil)
	}
	mailSvc := mailingest.NewService(st.Read(), st.Write(), microsoft)
	// Only the end-to-end tests point Microsoft elsewhere (a pretend one).
	if cfg.MicrosoftIMAP != "" {
		ep, err := mailingest.EndpointFor(cfg.MicrosoftIMAP)
		if err != nil {
			return fmt.Errorf("CB_MS_IMAP: %w", err)
		}
		mailSvc.SetOutlook(ep)
	}
	if cfg.MicrosoftAuthority != "" || cfg.MicrosoftIMAP != "" {
		logger.Warn("mail: Microsoft is reached elsewhere, as in the end-to-end tests",
			"authority", cfg.MicrosoftAuthority, "imap", cfg.MicrosoftIMAP)
	}
	if cfg.LocalIMAP != "" {
		if err := mailSvc.SetLocalIMAP(cfg.LocalIMAP); err != nil {
			return fmt.Errorf("CB_MAIL_LOCAL_IMAP: %w", err)
		}
		logger.Warn("mail: an IMAP server on this machine is allowed without TLS, as in the end-to-end tests",
			"imap", cfg.LocalIMAP)
	}
	// A bank mail a pattern reads becomes a transaction the way an import does.
	mailSvc.SetImporter(csvSvc)
	// The AI of whoever connected a mailbox can read what no pattern reads (#659).
	mailSvc.SetAI(aiSvc)
	rateProvider := &currency.Frankfurter{BaseURL: cfg.RateProviderURL}
	integritySvc := integrity.NewServiceWithRead(st.Read(), st.Write())
	backupSvc := backup.NewService(st.Write())
	attachmentsDir := filepath.Join(cfg.DataDir, "attachments")
	attachmentSvc := attachment.NewService(st.Write(), attachmentsDir)
	// Remove an attachment's file when its transaction is deleted (rows cascade).
	transactionSvc.SetAttachmentPurger(attachmentSvc.RemoveFiles)
	// Include attachment files in wallet backup/restore.
	backupSvc.SetAttachments(attachmentSvc)

	// Web Push: optional. A failure to prepare the VAPID keypair disables push
	// but must not stop the server.
	var pushSvc *push.Service
	if ps, err := push.NewService(st.Read(), st.Write(), cfg.VAPIDSubject, logger); err != nil {
		logger.Warn("web push disabled: could not prepare VAPID keys", "error", err)
	} else {
		pushSvc = ps
	}
	// Everything CloudBank tells a person goes through one dispatcher (#685):
	// the bell, and push where it is on.
	notifySvc := notify.NewService(st.Read(), st.Write(), logger)
	notifySvc.SetBills(billsSvc)
	// A bank mailbox that stops working, or mails nobody could read, are
	// announced to whoever connected it (#656).
	mailSvc.SetNotify(func(ctx context.Context, userID int64, kind, ref, title, body, url string) error {
		return notifySvc.Notify(ctx, userID, notify.Event{Kind: notify.Kind(kind), Ref: ref, Title: title, Body: body, URL: url})
	})
	// Security, bank and update events (#690).
	authSvc.SetNotify(notifySvc)
	bankSyncSvc.SetNotify(notifySvc)
	updatesSvc := updates.New(st.Write(), version, cfg.UpdateCheck)
	updatesSvc.SetNotify(notifySvc)
	// Large expenses, low balances, budgets and goals (#691).
	moneySvc := moneyalert.New(st.Read(), st.Write(), moneyalert.Deps{
		Budgets: budgetSvc, Goals: goalSvc, Reports: reportSvc, Bills: billsSvc, Waiting: transactionSvc,
	}, notifySvc, logger)

	// The AI's reports, asked for or scheduled (#696, #697).
	insightSvc := insight.NewService(st.Read(), st.Write(), aiSvc, reportSvc, budgetSvc, scheduleSvc)
	insightSvc.SetNotify(notifySvc)
	insightSvc.SetGoals(goalSvc)
	insightSvc.SetRules(assignmentSvc)

	opts := httpapi.Options{
		Logger:            logger,
		Health:            st,
		Auth:              authSvc,
		AppSync:           appsync.NewService(st.Read()),
		Replay:            httpapi.NewReplay(st.Write(), attachmentsDir, logger),
		Wallets:           walletSvc,
		Currencies:        currencySvc,
		Accounts:          accountSvc,
		AssetValuations:   assetValuationSvc,
		Categories:        categorySvc,
		Payees:            payeeSvc,
		Transactions:      transactionSvc,
		Tags:              tagSvc,
		Vehicles:          vehicleSvc,
		Goals:             goalSvc,
		Transfers:         transferSvc,
		Dashboard:         dashboardSvc,
		Pins:              pinSvc,
		Bills:             billsSvc,
		Push:              pushSvc,
		Notifications:     notifySvc,
		AI:                aiSvc,
		Insights:          insightSvc,
		BankSync:          bankSyncSvc,
		Mail:              mailSvc,
		Templates:         templateSvc,
		Schedules:         scheduleSvc,
		Assignments:       assignmentSvc,
		Budgets:           budgetSvc,
		Reports:           reportSvc,
		Import:            importSvc,
		CSV:               csvSvc,
		RateProvider:      rateProvider,
		Integrity:         integritySvc,
		Backup:            backupSvc,
		Attachments:       attachmentSvc,
		HotBackup:         st,
		DataDir:           cfg.DataDir,
		KeptBackups:       backup.NewKept(st.Write(), cfg.DataDir, st, backupSvc, cfg.BackupInterval > 0),
		Version:           version,
		Updates:           updatesSvc,
		SecureCookies:     cfg.SecureCookies,
		OIDC:              oidcSvc,
		OIDCAutoProvision: oidcAutoProvision,
		SSOOnly:           cfg.SSOOnly,
		OIDCAdminEmail:    oidcAdminEmail,
		OIDCSettings:      oidcStore,
		OIDCEnv:           oidcEnv,
	}
	// The demo build switches parts of the server off; any other build leaves
	// opts as they are.
	runDemo, err := applyDemo(context.Background(), cfg, st, &opts, logger)
	if err != nil {
		return err
	}
	if err := app.apply(context.Background(), st, &opts, moneySvc.Sweep); err != nil {
		return err
	}
	// After the demo had its say: the demo build has no push, and no channel
	// that sends to an address a visitor types in.
	if opts.Push != nil {
		ps := opts.Push
		notifySvc.SetSender(notify.ChannelPush, notify.SenderFunc(func(ctx context.Context, to notify.Recipient, e notify.Event) error {
			return ps.SendToUser(ctx, to.UserID, push.Payload{Title: e.Title, Body: e.Body, URL: e.URL, Tag: string(e.Kind)})
		}))
	}
	if opts.Demo == nil && opts.Phone == nil {
		// Email only where the administrator configured a server (#686).
		smtp := notify.SMTPConfig{
			Host: cfg.SMTP.Host, Port: cfg.SMTP.Port, Username: cfg.SMTP.Username,
			Password: cfg.SMTP.Password, From: cfg.SMTP.From, TLS: cfg.SMTP.TLS,
		}
		if mail := notify.NewEmailSender(smtp); mail != nil {
			notifySvc.SetSender(notify.ChannelEmail, mail)
		}
		notifySvc.SetSender(notify.ChannelWebhook, notify.NewWebhookSender())
		var bot *notify.MatrixBot
		if cfg.MatrixHomeserver != "" && cfg.MatrixToken != "" {
			bot = &notify.MatrixBot{Homeserver: cfg.MatrixHomeserver, Token: cfg.MatrixToken}
		}
		notifySvc.SetSender(notify.ChannelMatrix, notify.NewMatrixSender(bot))
		notifySvc.SetSender(notify.ChannelTelegram, notify.NewTelegramSender(cfg.TelegramAPI, cfg.TelegramToken))
		notifySvc.SetSender(notify.ChannelDiscord, notify.NewDiscordSender())
		notifySvc.SetSender(notify.ChannelSlack, notify.NewSlackSender())
		notifySvc.SetSender(notify.ChannelNtfy, notify.NewNtfySender())
		notifySvc.SetSender(notify.ChannelGotify, notify.NewGotifySender())
		notifySvc.SetHourlyLimit(cfg.NotifyHourlyLimit)
	}
	handler := httpapi.New(opts)

	ln, err := app.listen(cfg.Addr)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           app.gate(handler),
		ReadHeaderTimeout: 10 * time.Second,
		// A keep-alive connection left idle is closed after two minutes instead
		// of holding a socket forever (#543).
		IdleTimeout: 2 * time.Minute,
		// The phone's gate answers "OPTIONS *" too, which net/http would do alone.
		DisableGeneralOptionsHandler: phoneBuild,
	}

	// Run the server until a termination signal arrives.
	errCh := make(chan error, 1)
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	go returnMemory(ctx)
	defer stop()
	app.ready(ln, stop)

	// Post any schedules due now (startup catch-up after downtime), then keep
	// auto-posting on a ticker until shutdown.
	go runScheduler(ctx, scheduleSvc, goalSvc, logger)

	// Refresh online exchange rates at startup, then once a day.
	go app.whenOpen(ctx, func() { runRateRefresh(ctx, currencySvc, rateProvider, logger) })

	// Send bills reminders and clear the bell's old entries at startup, then
	// once a day.
	go notifySvc.Run(ctx)
	if cfg.MoneyInterval > 0 {
		go moneySvc.Run(ctx, cfg.MoneyInterval)
	}
	// The scheduled AI reports; never in the demo, which has no AI.
	if opts.Insights != nil && cfg.AIReportsInterval > 0 {
		go app.whenOpen(ctx, func() { opts.Insights.Run(ctx, cfg.AIReportsInterval, logger) })
	}
	// Unusual transactions (#700) are told as soon as the money events are.
	if opts.Insights != nil && cfg.MoneyInterval > 0 {
		go app.whenOpen(ctx, func() { opts.Insights.RunUnusualEvery(ctx, cfg.MoneyInterval, logger) })
	}

	// The demo's accounts: idle ones deleted every few minutes, all of them
	// every night.
	if runDemo != nil {
		go runDemo(ctx)
	}

	// Look for a newer CloudBank a minute after start, then once a day (#582).
	if opts.Updates != nil {
		go opts.Updates.Run(ctx, logger)
	}

	// The scheduled backups into <data dir>/backups (#959); never in the demo.
	if opts.KeptBackups != nil && cfg.BackupInterval > 0 {
		go opts.KeptBackups.Run(ctx, cfg.BackupInterval, logger)
	}

	// Background bank sync: keep auto-sync connections up to date on a schedule.
	if opts.BankSync != nil && cfg.BankSyncInterval > 0 {
		go runBankSync(ctx, opts.BankSync, cfg.BankSyncInterval, logger)
	}

	// Listen to the connected bank mailboxes (#656). Shutting down waits for
	// their connections to close, so none is left half open.
	mailDone := make(chan struct{})
	if opts.Mail != nil {
		go func() {
			defer close(mailDone)
			opts.Mail.Run(ctx, logger)
		}()
	} else {
		close(mailDone)
	}

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		logger.Info("shutdown signal received, draining connections")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), drainTime)
		defer cancel()
		err := srv.Shutdown(shutdownCtx)
		if phoneBuild && err != nil {
			// The app's next server is waiting for the data folder.
			_ = srv.Close()
			err = nil
		}
		select {
		case <-mailDone:
		case <-shutdownCtx.Done():
		}
		return err
	}
}

// runScheduler does a startup catch-up and then, every hour until the context is
// cancelled, auto-posts due schedules and adds due goal repeats.
func runScheduler(ctx context.Context, svc *schedule.Service, goals *goal.Service, logger *slog.Logger) {
	post := func() {
		if _, err := svc.RunDue(ctx, time.Now().UTC()); err != nil {
			logger.Error("scheduler run failed", "error", err)
		}
		if _, err := goals.RunDue(ctx, time.Now().UTC()); err != nil {
			logger.Error("goal repeats failed", "error", err)
		}
	}
	post()
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			post()
		}
	}
}

// runRateRefresh refreshes every wallet's online exchange rates at startup and
// then once every 24 hours. Provider failures degrade gracefully (manual rates
// are kept) and are logged at warn level, never fatal.
func runRateRefresh(ctx context.Context, svc *currency.Service, provider currency.RateProvider, logger *slog.Logger) {
	refresh := func() {
		err := svc.RefreshAll(ctx, provider, func(walletID int64, res currency.RefreshResult, err error) {
			switch {
			case err != nil:
				logger.Error("rate refresh failed", "wallet", walletID, "error", err)
			case res.ProviderError != "":
				logger.Warn("rate provider unavailable, keeping manual rates",
					"wallet", walletID, "reason", res.ProviderError)
			case len(res.Updated) > 0:
				logger.Info("rates refreshed", "wallet", walletID,
					"updated", len(res.Updated), "unsupported", len(res.Unsupported), "date", res.Date)
			}
		})
		if err != nil {
			logger.Error("rate refresh job failed", "error", err)
		}
	}
	refresh()
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			refresh()
		}
	}
}

// runBankSync keeps the auto-sync bank connections up to date.
func runBankSync(ctx context.Context, svc *banksync.Service, interval time.Duration, logger *slog.Logger) {
	// Wake at most hourly (or every interval, if shorter); SyncDue only re-syncs
	// connections whose last sync is older than their own configured interval, so
	// most checks are cheap no-ops.
	check := time.Hour
	if interval < check {
		check = interval
	}
	run := func() {
		if err := svc.WarnExpiringConsents(ctx, time.Now()); err != nil && ctx.Err() == nil {
			logger.Error("bank consent warnings failed", "error", err)
		}
		res, err := svc.SyncDue(ctx)
		if err != nil {
			if ctx.Err() == nil {
				logger.Error("bank sync job failed", "error", err)
			}
			return
		}
		if res.Connections > 0 || res.Skipped > 0 || res.Errors > 0 {
			logger.Info("bank sync",
				"connections", res.Connections, "imported", res.Imported,
				"skipped", res.Skipped, "errors", res.Errors)
		}
	}
	run()
	ticker := time.NewTicker(check)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}

func parseLevel(s string) slog.Level {
	switch s {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}
