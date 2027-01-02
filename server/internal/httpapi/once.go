package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/attachment"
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
// The rates that a change needs are asked for after it, once the database is free.
func (p *Replay) once(next http.Handler, rates *currencyHandlers) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		number := r.Header.Get(saveNumber)
		if number == "" {
			next.ServeHTTP(w, r)
			return
		}
		// Else the sender would believe that it is safe to ask again.
		k, known := matchQueued(r.Method, r.URL.RequestURI())
		if !known || len(number) > 64 {
			writeError(w, http.StatusBadRequest, "no_save_number", "this request takes no number, or not this one")
			return
		}
		limit := int64(maxJSONBody)
		if k.route == routeAttach {
			limit = attachment.DefaultMaxSize + 1<<20 // with the form around it, as upload takes it
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if large := (*http.MaxBytesError)(nil); errors.As(err, &large) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("the request is larger than %d bytes", limit))
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_body", "the request did not come whole")
			return
		}
		user := strconv.FormatInt(userFromContext(r.Context()).ID, 10) // nobody gets the answer to another's save
		sum := sha256.New()
		_, _ = io.WriteString(sum, user+" "+r.Method+" "+r.URL.RequestURI()+"\n")
		_, _ = sum.Write(body) // byte for byte: a form that is made again needs the same boundary
		hash := hex.EncodeToString(sum.Sum(nil))

		rec, ran := httptest.NewRecorder(), false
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
			ran = true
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
		// The answer to a new currency is from before it, so its rate there is still 1.
		if ran && rec.Code < 400 && (k.route == routeCurrency || k.route == routeBase) {
			// If the server ends before it has asked, the next one asks when it starts.
			rates.freshRates(r.WithContext(context.WithoutCancel(r.Context())), k.ids["{walletId}"])
		}
		if t := rec.Header().Get("Content-Type"); t != "" {
			w.Header().Set("Content-Type", t)
		}
		w.WriteHeader(rec.Code)
		_, _ = w.Write(rec.Body.Bytes())
	})
}
