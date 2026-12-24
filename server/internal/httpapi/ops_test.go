package httpapi

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store"
)

// inOps answers each request inside an op, and sends the answer once the op has
// ended. A refused wallet request leaves nothing behind; elsewhere a refusal
// can leave something on purpose, such as a failed sign-in.
func inOps(ops *store.Ops, next http.Handler) http.Handler {
	refused := errors.New("refused")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := httptest.NewRecorder()
		err := ops.Do(r.Context(), func(ctx context.Context) error {
			next.ServeHTTP(rec, r.WithContext(ctx))
			if rec.Code >= 500 || rec.Code >= 400 && strings.Contains(r.URL.Path, "/wallets/") {
				return refused
			}
			return nil
		})
		if err != nil && !errors.Is(err, refused) {
			http.Error(w, "op: "+err.Error(), http.StatusInternalServerError)
			return
		}
		maps.Copy(w.Header(), rec.Header())
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	})
}

// skipInOps skips a test of a route that needs a connection when the suite runs
// in ops (CB_TEST_OP): it uses the database outside a request, which an op
// refuses.
func skipInOps(t *testing.T) {
	t.Helper()
	if os.Getenv("CB_TEST_OP") != "" {
		t.Skip("uses the database outside a request")
	}
}
