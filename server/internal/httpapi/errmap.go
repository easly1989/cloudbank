package httpapi

import (
	"errors"
	"net/http"

	"github.com/easly1989/cloudbank/server/internal/demo"
	"github.com/easly1989/cloudbank/server/internal/reconciled"
)

// errCase maps a domain sentinel error to the HTTP response it should produce.
type errCase struct {
	target  error
	status  int
	code    string
	message string
}

// mapError renders an HTTP error response for err. The first case whose target
// matches (errors.Is) wins; a non-nil error that matches nothing becomes a 500
// with fallbackMsg. It returns true when err is nil (nothing written) and false
// otherwise, so handlers can early-return with `if !mapError(...) { return }`.
func mapError(w http.ResponseWriter, err error, fallbackMsg string, cases ...errCase) bool {
	if err == nil {
		return true
	}
	if demo.IsLimit(err) {
		writeLimit(w, "of these")
		return false
	}
	if refusedReconciled(w, err) {
		return false
	}
	for _, c := range cases {
		if errors.Is(err, c.target) {
			writeError(w, c.status, c.code, c.message)
			return false
		}
	}
	writeError(w, http.StatusInternalServerError, "internal", fallbackMsg)
	return false
}

// reconciledLimitHeader is how many reconciled transactions the sender of a
// change knows it touches: more, and the change is refused. Being a header, a
// phone's recorded requests never have it, and an older server ignores it.
const reconciledLimitHeader = "X-Reconciled-Limit"

// refusedReconciled answers a change refused for the reconciled transactions it
// touches, with how many and where, and says whether err was that.
func refusedReconciled(w http.ResponseWriter, err error) bool {
	var refused *reconciled.Refused
	if !errors.As(err, &refused) {
		return false
	}
	writeJSON(w, http.StatusConflict, map[string]any{
		"error":      map[string]string{"code": "touches_reconciled", "message": refused.Error()},
		"reconciled": refused.Found,
	})
	return true
}
