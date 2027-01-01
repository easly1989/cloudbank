//go:build android || phone

package phone

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/easly1989/cloudbank/server/internal/locale"
	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// remindedKey keeps the newest entry of the bell that the person has been
// reminded of. It is in the data, so a restore brings the one that goes with it.
const remindedKey = "app_reminded"

// reminder is what the app's morning notification says.
type reminder struct {
	// UpTo is what to send to seen once it is shown.
	UpTo  int64  `json:"upTo"`
	Title string `json:"title"`
	Body  string `json:"body"`
	// Entry is the bell's entry, when it is only one.
	Entry int64 `json:"entry,omitempty"`
}

// openTitles are the events whose title anyone near the phone may read. Every
// other one, also a new one, goes by noticeTitles until somebody adds it here.
var openTitles = map[notify.Kind]bool{
	notify.KindBills: true, notify.KindReviewWaiting: true, notify.KindAIReport: true,
	notify.KindSummaryWeekly: true, notify.KindSummaryMonthly: true,
	notify.KindNewDevice: true, notify.KindTwoFactorOff: true, notify.KindNewAPIToken: true,
}

var noticeTitles = map[string]string{
	"en":    "A notice from CloudBank",
	"it":    "Un avviso da CloudBank",
	"de":    "Ein Hinweis von CloudBank",
	"fr":    "Un message de CloudBank",
	"es":    "Un aviso de CloudBank",
	"pt-BR": "Um aviso do CloudBank",
}

// postReminders does what is due, like catchUp and the money watch together, and
// answers with what is new in the bell since the last reminder, if anything is.
func (a *App) postReminders(w http.ResponseWriter, r *http.Request) {
	ctx := context.WithoutCancel(r.Context())
	// What could not be done is no reason to keep quiet about the rest.
	if err := errors.Join(a.runDue(ctx), a.Sweep(ctx, time.Now())); err != nil {
		slog.Error("app: could not do all that is due before the reminder", "error", err)
	}
	out, err := a.reminder(ctx)
	if err != nil {
		fail(w, "could not read the reminders", err)
		return
	}
	if out == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	answer(w, http.StatusOK, out)
}

func (a *App) reminder(ctx context.Context) (*reminder, error) {
	users, err := a.Auth.ListUsers(ctx)
	if err != nil || len(users) == 0 {
		return nil, err
	}
	told, err := a.Queries.GetInstanceSetting(ctx, remindedKey)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	mark, _ := strconv.ParseInt(told, 10, 64)
	entries, _, err := a.Notify.List(ctx, users[0].ID)
	if err != nil {
		return nil, err
	}
	wallets, err := a.Queries.ListWalletsForUser(ctx, users[0].ID)
	if err != nil {
		return nil, err
	}
	names := map[int64]string{}
	for _, w := range wallets {
		names[w.ID] = w.Title
	}
	var events []notify.Event
	var entry int64
	for _, e := range entries {
		if e.ID <= mark {
			break
		}
		if !e.Read {
			// A locked phone shows this too, so nothing about how much money there is
			// and no payee. The entry's own text may have both.
			title := e.Title
			if !openTitles[e.Kind] {
				title = locale.Pick(noticeTitles, users[0].Locale)
			}
			events = append(events, notify.Event{Title: title, Body: names[e.WalletID]})
			entry = e.ID
		}
	}
	e, ok := notify.Digest(events, users[0].Locale)
	if !ok {
		return nil, nil
	}
	if len(events) > 1 {
		entry = 0
	}
	return &reminder{UpTo: entries[0].ID, Title: e.Title, Body: e.Body, Entry: entry}, nil
}

// seenReminders takes note that the person has seen the bell up to an entry.
func (a *App) seenReminders(w http.ResponseWriter, r *http.Request) {
	var in struct {
		UpTo int64 `json:"upTo"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil {
		answer(w, http.StatusBadRequest, map[string]any{"error": map[string]string{"code": "bad_request", "message": "upTo is missing"}})
		return
	}
	if err := reminded(context.WithoutCancel(r.Context()), a.Queries, in.UpTo); err != nil {
		fail(w, "could not keep what was seen", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// remindedOfAll sets the mark to the newest entry. What a backup has there may
// be beyond its bell, which would keep the reminders quiet for ever. It writes
// nothing when that is right already: each write makes another data revision.
func remindedOfAll(ctx context.Context, q *db.Queries) error {
	top, err := q.MaxNotificationID(ctx)
	if err != nil {
		return err
	}
	mark := strconv.FormatInt(top, 10)
	if was, err := q.GetInstanceSetting(ctx, remindedKey); err == nil && was == mark {
		return nil
	}
	return q.SetInstanceSetting(ctx, db.SetInstanceSettingParams{Key: remindedKey, Value: mark})
}

// reminded keeps the mark, never beyond what is in the bell: a later entry would
// not be told.
func reminded(ctx context.Context, q *db.Queries, upTo int64) error {
	top, err := q.MaxNotificationID(ctx)
	if err != nil {
		return err
	}
	return q.RaiseInstanceSetting(ctx, db.RaiseInstanceSettingParams{Key: remindedKey, Value: strconv.FormatInt(min(upTo, top), 10)})
}
