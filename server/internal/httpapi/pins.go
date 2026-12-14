package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// pinHandlers serve the signed-in user's dashboard pins in a wallet (#903),
// mounted inside the walletContext middleware.
type pinHandlers struct {
	svc *pin.Service
}

func (h *pinHandlers) walletRoutes(r chi.Router) {
	r.Get("/dashboard/pins", h.list)
	r.Post("/dashboard/pins", h.create)
	r.Delete("/dashboard/pins/{pinId}", h.delete)
}

type pinInput struct {
	Kind       string `json:"kind"`
	AccountID  *int64 `json:"accountId"`
	CategoryID *int64 `json:"categoryId"`
	GoalID     *int64 `json:"goalId"`
	Report     string `json:"report"`
}

func writePinError(w http.ResponseWriter, err error) bool {
	return mapError(w, err, "could not save pin",
		errCase{pin.ErrNotFound, http.StatusNotFound, "not_found", "pin not found"},
		errCase{pin.ErrInvalid, http.StatusBadRequest, "invalid", "a pin names one account, budget line, goal or report"},
		errCase{walletref.ErrForeign, http.StatusBadRequest, "invalid_reference", "a referenced record does not belong to this wallet"},
		errCase{pin.ErrFull, http.StatusConflict, "pins_full", "the dashboard holds 6 pins; unpin one first"},
	)
}

func (h *pinHandlers) list(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	user := userFromContext(r.Context())
	out, err := h.svc.List(r.Context(), wl.ID, user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list pins")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *pinHandlers) create(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	user := userFromContext(r.Context())
	var in pinInput
	if !decodeJSON(w, r, &in) {
		return
	}
	p, created, err := h.svc.Add(r.Context(), wl.ID, user.ID, pin.Input{
		Kind: in.Kind, AccountID: in.AccountID, CategoryID: in.CategoryID, GoalID: in.GoalID, Report: in.Report,
	})
	if !writePinError(w, err) {
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, p)
}

func (h *pinHandlers) delete(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	user := userFromContext(r.Context())
	id, ok := idParam(w, r, "pinId", "pin not found")
	if !ok {
		return
	}
	if !writePinError(w, h.svc.Remove(r.Context(), wl.ID, user.ID, id)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
