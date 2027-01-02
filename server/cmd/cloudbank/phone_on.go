//go:build android || phone

package main

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/easly1989/cloudbank/server/internal/config"
	"github.com/easly1989/cloudbank/server/internal/httpapi"
	"github.com/easly1989/cloudbank/server/internal/phone"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

const (
	phoneBuild = true
	// drainTime is how long a stop waits for the requests still running. It is
	// well under the time that the next server waits for this one (phone.Lock).
	drainTime = 2 * time.Second
)

// logOutput is not stdout: the app reads the ready line there, and nothing else.
var logOutput = os.Stderr

// phoneServer is the server inside the Android app (internal/phone).
type phoneServer struct {
	secret string
	close  func()
	gate   func(http.Handler) http.Handler
	data   *phone.Data
	// opened is closed once the app is on the screen.
	opened chan struct{}
}

// closedEnv says that the app starts the server while it is not on the screen,
// for a backup or the morning reminder.
const closedEnv = "CB_APP_CLOSED"

// startPhone comes before anything touches the data folder.
func startPhone(cfg *config.Config) (*phoneServer, error) {
	// When the app dies nobody reads the log any more. Writing to it must fail,
	// not kill the server before it has stopped in the clean way.
	signal.Ignore(syscall.SIGPIPE)
	secret, err := phone.Secret(cfg.Addr)
	if err != nil {
		return nil, err
	}
	if err := phone.UseTimeZone(); err != nil {
		slog.Warn("the phone's time zone is not known", "error", err, "using", time.Local.String())
	}
	release, err := phone.Lock(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	// Before the database is open: a restore may put another in its place.
	data := phone.NewData(cfg.DataDir)
	if err := data.Recover(); err != nil {
		release()
		return nil, err
	}
	cfg.SecureCookies = false // plain HTTP, on this device only
	return &phoneServer{secret: secret, close: release, data: data, opened: make(chan struct{})}, nil
}

// apply leaves out what a phone has no use for, and lets its person in.
func (p *phoneServer) apply(ctx context.Context, st *store.Store, opts *httpapi.Options, sweep func(context.Context, time.Time) error) error {
	opts.AppSync = nil
	opts.Once, opts.Replay = opts.Replay, nil
	opts.OIDC = nil
	opts.OIDCSettings = nil
	opts.OIDCEnv = nil
	opts.SSOOnly = false
	opts.Push = nil
	opts.BankSync = nil
	opts.Mail = nil
	opts.HotBackup = nil
	opts.KeptBackups = nil
	opts.Updates = nil
	opts.AI.AllowLocal()
	opts.AI.SkipUnreadableKey()

	p.data.Store, p.data.Version = st, opts.Version
	open := sync.OnceFunc(func() { close(p.opened) })
	if os.Getenv(closedEnv) == "" {
		open()
	}
	app := &phone.App{
		Secret: p.secret, Auth: opts.Auth, Queries: db.New(st.Write()),
		Schedules: opts.Schedules, Goals: opts.Goals, Notify: opts.Notifications, Sweep: sweep, Data: p.data, Opened: open,
	}
	opts.Phone, p.gate = app.Routes, app.Gate
	if err := app.SignIn(ctx); err != nil {
		return err
	}
	return p.data.Confirm()
}

func (*phoneServer) listen(addr string) (net.Listener, error) { return phone.Listen(addr) }

func (p *phoneServer) ready(ln net.Listener, stop func()) {
	if err := phone.Ready(os.Stdout, ln); err != nil {
		slog.Error("ready line", "error", err)
	}
	go phone.AtEnd(os.Stdin, stop)
	// The app starts it again, and that start finishes the restore.
	go func() { <-p.data.Restart; stop() }()
}

// whenOpen runs what reaches the network, or the AI, only once the app is on the
// screen: a server started for a backup or a reminder sends nothing.
func (p *phoneServer) whenOpen(ctx context.Context, run func()) {
	select {
	case <-p.opened:
		run()
	case <-ctx.Done():
	}
}

func exitCode(err error) int { return phone.ExitCode(err) }
