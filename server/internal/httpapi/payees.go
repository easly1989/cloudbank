package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/report"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

type payeeHandlers struct {
	svc *payee.Service
	// rep, when set, serves the payees' activity (#554).
	rep *report.Service
}

type payeeResponse struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	DefaultCategoryID  *int64 `json:"defaultCategoryId,omitempty"`
	DefaultPaymentMode *int64 `json:"defaultPaymentMode,omitempty"`
}

func toPayeeResponse(p payee.Payee) payeeResponse {
	return payeeResponse{
		ID: p.ID, Name: p.Name,
		DefaultCategoryID: p.DefaultCategoryID, DefaultPaymentMode: p.DefaultPaymentMode,
	}
}

func (h *payeeHandlers) walletRoutes(r chi.Router) {
	r.Get("/payees", h.list)
	r.Post("/payees", h.create)
	if h.rep != nil {
		r.Get("/payees/activity", h.activity)
	}
	r.Get("/payees/cleanup", h.lastCleanup)
	r.Post("/payees/cleanup", h.cleanup)
	r.Delete("/payees/cleanup", h.undoCleanup)
	r.Route("/payees/{payeeId}", func(r chi.Router) {
		r.Get("/last", h.last)
		r.Patch("/", h.update)
		r.Delete("/", h.delete)
		r.Post("/merge", h.merge)
	})
}

func (h *payeeHandlers) list(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	payees, err := h.svc.List(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list payees")
		return
	}
	out := make([]payeeResponse, 0, len(payees))
	for _, p := range payees {
		out = append(out, toPayeeResponse(p))
	}
	writeJSON(w, http.StatusOK, out)
}

type payeeInput struct {
	Name               string `json:"name"`
	DefaultCategoryID  *int64 `json:"defaultCategoryId"`
	DefaultPaymentMode *int64 `json:"defaultPaymentMode"`
}

func (h *payeeHandlers) create(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var in payeeInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.Name == "" {
		writeError(w, http.StatusBadRequest, "invalid", "name is required")
		return
	}
	p, err := h.svc.Create(r.Context(), wl.ID, in.Name, in.DefaultCategoryID, in.DefaultPaymentMode)
	if !writePayeeError(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, toPayeeResponse(p))
}

func (h *payeeHandlers) update(w http.ResponseWriter, r *http.Request) {
	p, ok := h.payeeFromPath(w, r)
	if !ok {
		return
	}
	var in payeeInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.Name == "" {
		writeError(w, http.StatusBadRequest, "invalid", "name is required")
		return
	}
	updated, err := h.svc.Update(r.Context(), p.ID, in.Name, in.DefaultCategoryID, in.DefaultPaymentMode)
	if !writePayeeError(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, toPayeeResponse(updated))
}

// activity is what each payee held between from and to: its transactions,
// their sum in the base currency, the date of its latest one, and the
// category and payment mode it is usually given (#554).
func (h *payeeHandlers) activity(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
	if !isCivilDate(from) || !isCivilDate(to) || from > to {
		writeError(w, http.StatusBadRequest, "invalid_range", "from and to must be dates (YYYY-MM-DD), from no later than to")
		return
	}
	out, err := h.rep.PayeeActivity(r.Context(), wl.ID, from, to)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not compute payee activity")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// last is the payee's latest transaction on or before to, for the entry
// sheet's "Last time" line (#819); null when it has none.
func (h *payeeHandlers) last(w http.ResponseWriter, r *http.Request) {
	p, ok := h.payeeFromPath(w, r)
	if !ok {
		return
	}
	to := r.URL.Query().Get("to")
	if !isCivilDate(to) {
		writeError(w, http.StatusBadRequest, "invalid_date", "to must be a date (YYYY-MM-DD)")
		return
	}
	last, err := h.svc.Last(r.Context(), p.WalletID, p.ID, to)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load the payee's last transaction")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"last": last})
}

func (h *payeeHandlers) delete(w http.ResponseWriter, r *http.Request) {
	p, ok := h.payeeFromPath(w, r)
	if !ok {
		return
	}
	wl, _ := walletFromContext(r.Context())
	if err := h.svc.Delete(r.Context(), wl.ID, p.ID); !writePayeeError(w, err) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *payeeHandlers) merge(w http.ResponseWriter, r *http.Request) {
	p, ok := h.payeeFromPath(w, r)
	if !ok {
		return
	}
	wl, _ := walletFromContext(r.Context())
	var in struct {
		TargetID int64 `json:"targetId"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := h.svc.Merge(r.Context(), wl.ID, p.ID, in.TargetID); !writePayeeError(w, err) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// The payee cleanup (#708): apply the groups, read and undo the last one.

func (h *payeeHandlers) cleanup(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var in struct {
		Groups []payee.CleanupGroup `json:"groups"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if len(in.Groups) > 1000 {
		writeError(w, http.StatusBadRequest, "invalid", "too many groups")
		return
	}
	sum, err := h.svc.Cleanup(r.Context(), wl.ID, in.Groups)
	if errors.Is(err, payee.ErrBadCleanup) {
		writeError(w, http.StatusBadRequest, "invalid", "each group needs a name and payees of this wallet, each payee in one group")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not clean the payees up")
		return
	}
	writeJSON(w, http.StatusOK, sum)
}

func (h *payeeHandlers) lastCleanup(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	sum, err := h.svc.LastCleanup(r.Context(), wl.ID)
	if errors.Is(err, payee.ErrNoCleanup) {
		writeJSON(w, http.StatusOK, map[string]any{"cleanup": nil})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load the last cleanup")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleanup": sum})
}

func (h *payeeHandlers) undoCleanup(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	switch err := h.svc.UndoCleanup(r.Context(), wl.ID); {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, payee.ErrNoCleanup):
		writeError(w, http.StatusNotFound, "not_found", "no cleanup to undo")
	case errors.Is(err, payee.ErrUndoConflict):
		writeError(w, http.StatusConflict, "undo_conflict", "a payee now has one of the names to bring back; rename it first")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not undo the cleanup")
	}
}

func (h *payeeHandlers) payeeFromPath(w http.ResponseWriter, r *http.Request) (payee.Payee, bool) {
	wl, _ := walletFromContext(r.Context())
	id, err := strconv.ParseInt(chi.URLParam(r, "payeeId"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, "not_found", "payee not found")
		return payee.Payee{}, false
	}
	p, err := h.svc.Get(r.Context(), id)
	if errors.Is(err, payee.ErrNotFound) || (err == nil && p.WalletID != wl.ID) {
		writeError(w, http.StatusNotFound, "not_found", "payee not found")
		return payee.Payee{}, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load payee")
		return payee.Payee{}, false
	}
	return p, true
}

func writePayeeError(w http.ResponseWriter, err error) bool {
	var dup *payee.DuplicateError
	if errors.As(err, &dup) {
		writeError(w, http.StatusConflict, "duplicate", fmt.Sprintf("a payee named “%s” already exists", dup.Existing))
		return false
	}
	return mapError(w, err, "could not save payee",
		errCase{payee.ErrNotFound, http.StatusNotFound, "not_found", "payee not found"},
		errCase{walletref.ErrForeign, http.StatusBadRequest, "invalid_reference", "a referenced record does not belong to this wallet"},
		errCase{payee.ErrDuplicate, http.StatusConflict, "duplicate", "a payee with that name already exists"},
		errCase{payee.ErrSelfReference, http.StatusBadRequest, "self", "cannot merge a payee into itself"},
		errCase{payee.ErrBadTarget, http.StatusBadRequest, "bad_target", "invalid target payee"},
	)
}
