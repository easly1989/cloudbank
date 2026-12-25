package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/currency"
)

// Linked phones (#980). A signed-in user links, lists, renames and unlinks them
// under /auth/phones; the phone's own credential works only under /app-sync/.
// The demo build mounts neither.

const appSyncPath = "/api/v1/app-sync"

type phoneResponse struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	CreatedAt  string `json:"createdAt"`
	LastSeenAt string `json:"lastSeenAt"`
}

// phoneRoutes registers the user's own phones, inside requireAuth.
func (h *authHandlers) phoneRoutes(r chi.Router) {
	r.Get("/auth/phones", h.listPhones)
	r.Post("/auth/phones/link", h.newPhoneCode)
	r.Patch("/auth/phones/{phoneId}", h.renamePhone)
	r.Delete("/auth/phones/{phoneId}", h.unlinkPhone)
}

func (h *authHandlers) listPhones(w http.ResponseWriter, r *http.Request) {
	if !h.requireSession(w, r) {
		return
	}
	list, err := h.svc.ListPhones(r.Context(), userFromContext(r.Context()).ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list the phones")
		return
	}
	out := make([]phoneResponse, 0, len(list))
	for _, p := range list {
		out = append(out, phoneResponse(p))
	}
	writeJSON(w, http.StatusOK, out)
}

// newPhoneCode is the user's "Link": it answers the code that the page hands to
// the app.
func (h *authHandlers) newPhoneCode(w http.ResponseWriter, r *http.Request) {
	if !h.requireSession(w, r) {
		return
	}
	var in struct {
		Name      string `json:"name"`
		Challenge string `json:"challenge"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	code, err := h.svc.NewPhoneCode(r.Context(), userFromContext(r.Context()).ID, in.Name, in.Challenge)
	switch {
	case errors.Is(err, auth.ErrBadChallenge):
		writeError(w, http.StatusBadRequest, "invalid", "challenge must be a base64url SHA-256")
	case errors.Is(err, auth.ErrPhoneLimit):
		writeError(w, http.StatusConflict, "phone_limit", "unlink a phone to link another")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not link the phone")
	default:
		writeJSON(w, http.StatusCreated, map[string]string{"code": code})
	}
}

func phoneID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "phoneId"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid", "invalid phone id")
		return 0, false
	}
	return id, true
}

func (h *authHandlers) renamePhone(w http.ResponseWriter, r *http.Request) {
	if !h.requireSession(w, r) {
		return
	}
	id, ok := phoneID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	phoneChanged(w, h.svc.RenamePhone(r.Context(), userFromContext(r.Context()).ID, id, in.Name))
}

func (h *authHandlers) unlinkPhone(w http.ResponseWriter, r *http.Request) {
	if !h.requireSession(w, r) {
		return
	}
	id, ok := phoneID(w, r)
	if !ok {
		return
	}
	phoneChanged(w, h.svc.UnlinkPhone(r.Context(), userFromContext(r.Context()).ID, id))
}

func phoneChanged(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, auth.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "no such phone")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not change the phone")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// appSyncHandlers serves the phones themselves.
type appSyncHandlers struct {
	svc     *auth.Service
	data    *appsync.Service // nil mounts no data
	version string
	replay  *Replay // nil runs nothing
	// For the rates of what a replay added, once the database is free.
	currencies *currency.Service
	rates      currency.RateProvider
}

// routes registers /app-sync. No cookie counts here, so it needs no CSRF header.
func (h *appSyncHandlers) routes(r chi.Router) {
	r.Use(noStore)
	r.Post("/link", h.link)
	r.Group(func(r chi.Router) {
		r.Use(h.requirePhone)
		r.Get("/status", h.status)
		if h.data != nil {
			r.Group(func(r chi.Router) {
				r.Use(sameSyncVersion)
				r.Get("/changes", h.changes)
				r.Get("/copy", h.copy)
				if h.replay != nil {
					r.Post("/replay", h.runReplay)
				}
			})
		}
	})
}

// phoneIdentity is who a phone's request comes from. It has a key of its own:
// nothing that asks for a signed-in user finds one in a phone's request.
type phoneIdentity struct {
	phone auth.Phone
	user  auth.User
}

const phoneCtxKey ctxKey = 20

// requirePhone lets in the credential of a linked phone, and nothing else: no
// session cookie, no API token. A phone deletes its copy on phone_unlinked, so
// a failure of the server's own never answers that, nor "unknown".
func (h *appSyncHandlers) requirePhone(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, u, err := h.svc.AuthenticatePhone(r.Context(), bearerToken(r))
		if !writePhoneError(w, err) {
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", "could not check the phone")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), phoneCtxKey, phoneIdentity{p, u})))
	})
}

// writePhoneError answers a phone that may not go on, and returns false then.
func writePhoneError(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, auth.ErrPhoneUnlinked):
		writeError(w, http.StatusGone, "phone_unlinked", "this phone was unlinked")
	case errors.Is(err, auth.ErrUnauthorized):
		writeError(w, http.StatusUnauthorized, "unauthorized", "authentication required")
	default:
		return true
	}
	return false
}

// refusePhones refuses a phone's credential on every route but its own, the
// public ones too. requireAuth does not know the credential either. The router
// matches an escaped path as it was sent, so none of those is the phone's own.
func refusePhones(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		own := r.URL.RawPath == "" && strings.HasPrefix(r.URL.Path, appSyncPath+"/")
		if !own && strings.HasPrefix(bearerToken(r), auth.PhonePrefix) {
			writeError(w, http.StatusUnauthorized, "unauthorized", "authentication required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type phoneUser struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
}

type phoneName struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

func (h *appSyncHandlers) link(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code     string `json:"code"`
		Verifier string `json:"verifier"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	p, u, credential, err := h.svc.LinkPhone(r.Context(), clientIP(r), in.Code, in.Verifier)
	switch {
	case errors.Is(err, auth.ErrRateLimited):
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many attempts, try again later")
	case errors.Is(err, auth.ErrInvalidCredentials):
		writeError(w, http.StatusBadRequest, "link_failed", "the code is not valid; start linking again")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not link the phone")
	default:
		writeJSON(w, http.StatusCreated, map[string]any{
			"credential": credential,
			"phone":      phoneName{p.ID, p.Name},
			"user":       phoneUser{u.ID, u.Username},
		})
	}
}

func (h *appSyncHandlers) status(w http.ResponseWriter, r *http.Request) {
	who, _ := r.Context().Value(phoneCtxKey).(phoneIdentity)
	writeJSON(w, http.StatusOK, map[string]any{
		"version":     h.version,
		"syncVersion": appsync.Version,
		"phone":       phoneName{who.phone.ID, who.phone.Name},
		"user":        phoneUser{who.user.ID, who.user.Username},
	})
}

// sameSyncVersion stops a phone and a server that would misread each other. The
// app updates on the first code, and waits for the server on the second.
func sameSyncVersion(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v, err := strconv.Atoi(r.URL.Query().Get("syncVersion"))
		switch {
		case err != nil:
			writeError(w, http.StatusBadRequest, "invalid", "syncVersion must be the version the app speaks")
		case v < appsync.Version:
			writeError(w, http.StatusConflict, "app_too_old", "the app is too old for this server: update the app")
		case v > appsync.Version:
			writeError(w, http.StatusConflict, "server_too_old", "this server is too old for the app: update CloudBank")
		default:
			next.ServeHTTP(w, r)
		}
	})
}

func (h *appSyncHandlers) changes(w http.ResponseWriter, r *http.Request) {
	who, _ := r.Context().Value(phoneCtxKey).(phoneIdentity)
	q := r.URL.Query()
	out, err := h.data.Changes(r.Context(), who.user.ID, q.Get("cursor"), q.Get("check") == "true")
	writeSync(w, r, out, err)
}

func (h *appSyncHandlers) copy(w http.ResponseWriter, r *http.Request) {
	who, _ := r.Context().Value(phoneCtxKey).(phoneIdentity)
	q := r.URL.Query()
	wallet, err := strconv.ParseInt(q.Get("wallet"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "invalid wallet id")
		return
	}
	out, err := h.data.Copy(r.Context(), who.user.ID, wallet, q.Get("cursor"), q.Get("after"))
	writeSync(w, r, out, err)
}

func writeSync(w http.ResponseWriter, r *http.Request, out any, err error) {
	switch {
	case errors.Is(err, appsync.ErrInvalid):
		writeError(w, http.StatusBadRequest, "invalid", "cursor and after must be ones the server answered")
	case errors.Is(err, appsync.ErrFullCopy):
		writeError(w, http.StatusConflict, "full_copy_required", "the server cannot tell what changed since: delete the whole copy, then start without a cursor")
	case errors.Is(err, appsync.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "no such wallet")
	case err != nil:
		if !errors.Is(r.Context().Err(), context.Canceled) { // the phone hung up
			slog.Error("app sync: could not read the data", "path", r.URL.Path, "error", err)
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not read the data to sync")
	default:
		writeJSON(w, http.StatusOK, out)
	}
}
