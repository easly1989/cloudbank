package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

// keptHandlers serves the backups CloudBank writes on a schedule (#959): the
// whole database's to administrators, a wallet's to its owner. A file is only
// ever named by what backup.Kept accepts as one of the scope's own backups.
type keptHandlers struct {
	svc *backup.Kept
}

// adminRoutes are mounted behind requireAdmin.
func (h *keptHandlers) adminRoutes(r chi.Router) {
	db := func(next func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) { next(w, r, backup.Database) }
	}
	r.Get("/admin/backups", db(h.state))
	r.Put("/admin/backups/schedule", db(h.setSchedule))
	r.Get("/admin/backups/files/{name}", db(h.download))
	r.Delete("/admin/backups/files/{name}", db(h.remove))
}

// walletRoutes are mounted inside walletContext; only the owner gets through.
func (h *keptHandlers) walletRoutes(r chi.Router) {
	own := func(next func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			wl, _ := walletFromContext(r.Context())
			if wl.Role != wallet.RoleOwner {
				writeError(w, http.StatusForbidden, "forbidden", "only the wallet owner can manage its backups")
				return
			}
			next(w, r, wl.ID)
		}
	}
	r.Get("/backups", own(h.state))
	r.Put("/backups/schedule", own(h.setSchedule))
	r.Get("/backups/files/{name}", own(h.download))
	r.Delete("/backups/files/{name}", own(h.remove))
}

type keptState struct {
	Schedule backup.KeptSchedule `json:"schedule"`
	Files    []backup.File       `json:"files"`
}

func (h *keptHandlers) state(w http.ResponseWriter, r *http.Request, scope int64) {
	s, err := h.svc.Schedule(r.Context(), scope)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not read the backup schedule")
		return
	}
	files, err := h.svc.List(r.Context(), scope)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list the backups")
		return
	}
	writeJSON(w, http.StatusOK, keptState{Schedule: s, Files: files})
}

func (h *keptHandlers) setSchedule(w http.ResponseWriter, r *http.Request, scope int64) {
	var in struct {
		Frequency string `json:"frequency"`
		Keep      int    `json:"keep"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := h.svc.SetSchedule(r.Context(), scope, in.Frequency, in.Keep); err != nil {
		if errors.Is(err, backup.ErrInvalidSchedule) {
			writeError(w, http.StatusBadRequest, "invalid", err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not save the backup schedule")
		return
	}
	h.state(w, r, scope)
}

func (h *keptHandlers) download(w http.ResponseWriter, r *http.Request, scope int64) {
	name := chi.URLParam(r, "name")
	f, err := h.svc.Open(r.Context(), scope, name)
	if errors.Is(err, backup.ErrNoFile) {
		writeError(w, http.StatusNotFound, "not_found", "backup not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not read the backup")
		return
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not read the backup")
		return
	}
	ctype := "application/octet-stream"
	if strings.HasSuffix(name, ".json") {
		ctype = "application/json"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", "attachment; filename=\""+name+"\"")
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func (h *keptHandlers) remove(w http.ResponseWriter, r *http.Request, scope int64) {
	err := h.svc.Delete(r.Context(), scope, chi.URLParam(r, "name"))
	if errors.Is(err, backup.ErrNoFile) {
		writeError(w, http.StatusNotFound, "not_found", "backup not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not delete the backup")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// checkAll runs the integrity check on every wallet (administrators, #959).
func checkAll(svc *integrity.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		reports, err := svc.CheckAll(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal", "could not run the integrity check")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"wallets": reports})
	}
}
