package httpapi

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/integrity"
)

// integrityHandlers serves the wallet anomaly-check endpoints (mounted inside
// the walletContext middleware).
type integrityHandlers struct {
	svc *integrity.Service
}

func (h *integrityHandlers) walletRoutes(r chi.Router) {
	r.Get("/integrity", h.check)
	r.Post("/integrity/fix", h.fix)
	r.Post("/integrity/resolve", h.resolve)
}

func (h *integrityHandlers) check(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	issues, err := h.svc.Check(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not run the integrity check")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"issues": issues})
}

func (h *integrityHandlers) fix(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var in struct {
		Type string `json:"type"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	fixed, err := h.svc.Fix(r.Context(), wl.ID, in.Type)
	if refusedReconciled(w, err) {
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "not_fixable", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"fixed": fixed})
}

// resolve acts on the rows the user ticked under one problem (#958).
func (h *integrityHandlers) resolve(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var in struct {
		Type   string  `json:"type"`
		Action string  `json:"action"`
		IDs    []int64 `json:"ids"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	n, err := h.svc.Resolve(r.Context(), wl.ID, in.Type, in.Action, in.IDs)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]int{"changed": n})
	case errors.Is(err, integrity.ErrInvalid):
		writeError(w, http.StatusBadRequest, "invalid", "unknown type or action, or no ids")
	case errors.Is(err, integrity.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case errors.Is(err, integrity.ErrNotApplicable):
		writeError(w, http.StatusConflict, "not_applicable", "a transaction does not have this problem")
	case refusedReconciled(w, err):
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not resolve the issue")
	}
}
