//go:build android || phone

package phone

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/locale"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

const (
	appCookie     = "cb_app"
	sessionCookie = "cb_session" // httpapi's
	username      = "phone"
	// deviceName is always the same, so no start looks like a new sign-in.
	deviceName = "CloudBank"
)

// App is the way in for the app, and for its one person.
type App struct {
	Secret    string
	Auth      *auth.Service
	Queries   *db.Queries // on the write pool
	Schedules *schedule.Service
	Goals     *goal.Service
	Notify    *notify.Service
	Sweep     func(ctx context.Context, now time.Time) error // the money watch, once
	Data      *Data
	// Opened, if not nil, is called at each catch-up: the app is on the screen.
	Opened func()

	making  sync.Mutex             // one Start at a time, so one person
	session atomic.Pointer[string] // nil until there is a person
}

// SignIn opens this run's session for the person, if there is one yet.
func (a *App) SignIn(ctx context.Context) error {
	users, err := a.Auth.ListUsers(ctx)
	if err != nil || len(users) == 0 {
		return err
	}
	if len(users) > 1 {
		return errors.New("the data folder has more than one user: it is not a phone's")
	}
	if err := a.Queries.DeleteUserSessions(ctx, users[0].ID); err != nil {
		return err
	}
	// It ends with this run of the server, not by itself.
	a.Auth.SetSessionTTL(10 * 365 * 24 * time.Hour)
	token, err := a.Auth.IssueSession(ctx, users[0].ID, deviceName)
	if err != nil {
		return err
	}
	a.session.Store(&token)
	return nil
}

// Gate refuses every request without the app's secret, and signs the person in
// on the others. One with the secret of the server before this one gets no
// answer: that server may have done it already, and the browser sends a request
// again by itself when its connection breaks. So the page sees what it sees when
// a server is gone: it asks again for what it reads, and says what is not saved.
func (a *App) Gate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(appCookie)
		if err == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(a.Secret)) != 1 {
			panic(http.ErrAbortHandler) // closes the connection
		}
		if err != nil {
			// Do not wait for a body: it may never come, and hold the connection.
			_ = http.NewResponseController(w).SetReadDeadline(time.Now())
			w.Header().Set("Connection", "close")
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"error":{"code":"app_only","message":"only the CloudBank app can use this server"}}`)
			return
		}
		r = r.Clone(r.Context())
		// The person's session is the only way to be signed in here.
		r.Header.Del("Authorization")
		r.Header.Del("Cookie")
		if token := a.session.Load(); token != nil {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: *token})
		}
		next.ServeHTTP(w, r)
	})
}

// Routes are /api/v1/app. They need no X-Requested-With, which the app does not
// send: no other page has the cookie that the gate asks for.
func (a *App) Routes(r chi.Router) {
	r.Post("/start", a.start)
	r.Post("/catch-up", a.catchUp)
	r.Post("/reminders", a.postReminders)
	r.Post("/reminders/seen", a.seenReminders)
	r.Post("/backup", a.Data.handle(a.Data.postBackup))
	r.Get("/restore", a.Data.handle(a.Data.getRestore))
	r.Put("/restore", a.Data.handle(a.Data.putRestore))
	r.Delete("/restore", a.Data.handle(a.Data.deleteRestore))
	r.Post("/restore/apply", a.Data.handle(a.Data.applyRestore))
}

// start makes the person, who is no administrator. Asked again, it does nothing.
func (a *App) start(w http.ResponseWriter, r *http.Request) {
	a.making.Lock()
	defer a.making.Unlock()
	if a.session.Load() == nil {
		// Not cut short by a page that goes away.
		ctx := context.WithoutCancel(r.Context())
		if err := a.makePerson(ctx, locale.FromAcceptLanguage(r.Header.Get("Accept-Language"))); err != nil {
			fail(w, "could not start", err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) makePerson(ctx context.Context, lang string) error {
	need, err := a.Auth.NeedsSetup(ctx)
	if err != nil {
		return err
	}
	if need {
		// As with single sign-on, nobody ever sees the password.
		u, err := a.Auth.CreateSSOUser(ctx, username, "", false)
		if err != nil {
			return err
		}
		if _, err := a.Auth.UpdateSettings(ctx, u.ID, lang, u.Theme, u.Preferences); err != nil {
			return err
		}
	}
	return a.SignIn(ctx)
}

// catchUp does what the timers would have done while Android held the server
// still. Each part is safe to run together with them and with itself.
func (a *App) catchUp(w http.ResponseWriter, r *http.Request) {
	if a.Opened != nil {
		a.Opened()
	}
	// Not cut short when the app goes away.
	if err := a.runDue(context.WithoutCancel(r.Context())); err != nil {
		fail(w, "could not catch up", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) runDue(ctx context.Context) error {
	now := time.Now().UTC()
	_, posted := a.Schedules.RunDue(ctx, now)
	_, repeated := a.Goals.RunDue(ctx, now)
	return errors.Join(posted, repeated, a.Notify.RunBillsReminders(ctx, now))
}

func fail(w http.ResponseWriter, msg string, err error) {
	slog.Error("app: "+msg, "error", err)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusInternalServerError)
	_, _ = io.WriteString(w, `{"error":{"code":"internal","message":"`+msg+`"}}`)
}
