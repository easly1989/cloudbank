package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

const (
	// saveNumber is the header with the number that the app gives a change when
	// its form opens, and keeps with the draft (#1098).
	saveNumber = "X-Save-Number"
	// keptSaves is how many answers are kept. The app has one draft at a time.
	keptSaves = 1000
)

// errRefused rolls a change back whose answer is not a success.
var errRefused = errors.New("refused")

// once runs a change that has a number at most one time: what it does and the
// answer are committed together, and asked again it gives that answer. A refused
// change leaves its number free. Without a number a request goes on as ever.
func (p *Replay) once(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		number := r.Header.Get(saveNumber)
		if number == "" {
			next.ServeHTTP(w, r)
			return
		}
		// Else the sender would believe that it is safe to ask again.
		if _, known := matchQueued(r.Method, r.URL.RequestURI()); !known || len(number) > 64 {
			writeError(w, http.StatusBadRequest, "no_save_number", "this request takes no number, or not this one")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBody))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_body", "the request did not come whole, or is too large")
			return
		}
		user := strconv.FormatInt(userFromContext(r.Context()).ID, 10) // nobody gets the answer to another's save
		sum := sha256.Sum256([]byte(user + " " + r.Method + " " + r.URL.RequestURI() + "\n" + string(body)))
		hash := hex.EncodeToString(sum[:])

		rec := httptest.NewRecorder()
		err = p.ops.Do(r.Context(), func(ctx context.Context) error {
			q := db.New(p.ops.DB())
			was, err := q.GetNumberedSave(ctx, number)
			if err == nil {
				if was.Hash != hash {
					writeError(rec, http.StatusConflict, "number_reused", "another change was saved under this number")
					return nil
				}
				rec.Header().Set("Content-Type", "application/json; charset=utf-8")
				rec.WriteHeader(int(was.Status))
				_, _ = rec.WriteString(was.Answer)
				return nil
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			inner := r.Clone(context.WithValue(ctx, chi.RouteCtxKey, (*chi.Context)(nil))) // routed from the top
			inner.Body = io.NopCloser(bytes.NewReader(body))
			p.h.ServeHTTP(rec, inner)
			if rec.Code >= 400 {
				return errRefused
			}
			seq, err := q.AddNumberedSave(ctx, db.AddNumberedSaveParams{Number: number, Hash: hash, Status: int64(rec.Code), Answer: rec.Body.String()})
			if err != nil {
				return err
			}
			return q.ForgetNumberedSaves(ctx, seq-keptSaves)
		})
		if err != nil && !errors.Is(err, errRefused) {
			slog.Error("a numbered save failed", "method", r.Method, "path", r.URL.Path, "error", err)
			writeError(w, http.StatusInternalServerError, "internal", "could not save")
			return
		}
		if t := rec.Header().Get("Content-Type"); t != "" {
			w.Header().Set("Content-Type", t)
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	})
}
