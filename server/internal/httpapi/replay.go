package httpapi

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/assetvaluation"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/budget"
	"github.com/easly1989/cloudbank/server/internal/category"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/goal"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/integrity"
	"github.com/easly1989/cloudbank/server/internal/payee"
	"github.com/easly1989/cloudbank/server/internal/pin"
	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/tag"
	"github.com/easly1989/cloudbank/server/internal/template"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
	"github.com/easly1989/cloudbank/server/internal/vehicle"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

// The requests a linked phone recorded offline run here (#986), each in an op
// of its own (store.Ops): what it does, the answer to give if it is sent again
// and the rows its new ones became are committed together, or none of them is.
// Between two of them everyone else can write.

const (
	replayPath = appSyncPath + "/replay"
	// maxJSONBody is what decodeJSON reads at most.
	maxJSONBody = 1 << 20
	// maxReplayBody lets in the largest attachment, in base64.
	maxReplayBody     = 16 << 20
	maxReplayRequests = 500
	maxReplayForget   = 5000
	// maxReplayCreated is more than a real request makes. The largest is an
	// import: the page sends at least 125 bytes for each row, so 1 MiB holds some
	// 8,000, each a transaction with, at worst, a payee and a category of its own.
	maxReplayCreated = 30_000
	// maxReplayList is how many rows one request may name. Each takes up to a
	// millisecond, in which nobody else can write.
	maxReplayList  = 2000
	maxReplayToken = 128
)

// Replay runs requests through the handlers of the API, on services that work
// only inside an op. They have no rate provider, so that nothing goes online
// while the database is held, and no loop of the server's may ever use them.
type Replay struct {
	ops  *store.Ops
	auth *auth.Service
	h    http.Handler
	time time.Duration // a batch starts no request after this

	// Of the large batches: those in memory, the users who have one, and how long
	// one may take to arrive, stay silent (or wait for its turn) and be answered.
	large                chan struct{}
	sending              sync.Map
	arrive, idle, answer time.Duration
}

// NewReplay builds the services on the write pool. files is where the
// attachments are.
func NewReplay(write *sql.DB, files string, logger *slog.Logger) *Replay {
	ops := store.NewOps(write)
	d := ops.DB()
	accounts, rules := account.NewService(d), assignment.NewService(d)
	txns, transfers := transaction.NewService(d), transfer.NewService(d)
	attachments := attachment.NewService(d, files)
	attachments.SetOps(ops)
	txns.SetAttachmentPurger(attachments.PurgeTransactions)
	p := &Replay{ops: ops, auth: auth.NewService(db.New(d)), time: 20 * time.Second,
		large: make(chan struct{}, 2), arrive: 5 * time.Minute, idle: 30 * time.Second, answer: 2 * time.Minute}
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Route("/api/v1", func(r chi.Router) {
		r.Patch("/auth/me", (&authHandlers{svc: p.auth}).updateMe)
		(&walletHandlers{
			svc: wallet.NewService(d), currencies: currency.NewService(d), accounts: accounts,
			assetVals: assetvaluation.NewService(d), categories: category.NewService(d), payees: payee.NewService(d),
			transactions: txns, tags: tag.NewService(d), vehicles: vehicle.NewService(d), goals: goal.NewService(d),
			transfers: transfers, pins: pin.NewService(d), templates: template.NewService(d),
			schedules: schedule.NewService(d, txns, transfers, logger), assignments: rules, budgets: budget.NewService(d),
			csv: importio.NewService(d, txns, rules, accounts), integrity: integrity.NewService(d), attachments: attachments,
		}).routes(r)
	})
	p.h = r
	return p
}

type replayFile struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Data []byte `json:"data"`
}

// madeRow is a row the request made on the phone. Name and ParentID find the
// server's own of the same name.
type madeRow struct {
	Table    string `json:"table"`
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	ParentID int64  `json:"parentId"`
}

type replayRequest struct {
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Path    string          `json:"path"`
	Body    json.RawMessage `json:"body"`
	File    *replayFile     `json:"file"`
	Created []madeRow       `json:"created"`
	Token   string          `json:"token"`
	NextDue string          `json:"nextDue"`
	// PreferenceKeys are the preferences that the user changed.
	PreferenceKeys []string `json:"preferenceKeys"`

	hash     string
	tooLarge bool // for the handler, or more than it could make
}

type replayRow struct {
	Table  string `json:"table"`
	Phone  int64  `json:"phone"`
	Server int64  `json:"server"`

	adopted bool // it was here before the phone's
}

// replayResult is the answer to one request. What is done or refused is kept,
// but for what no look at the database would answer otherwise.
type replayResult struct {
	ID         string      `json:"id"`
	Result     string      `json:"result"`
	Status     int         `json:"status,omitempty"`
	Code       string      `json:"code,omitempty"`
	Message    string      `json:"message,omitempty"`
	Rows       []replayRow `json:"rows,omitempty"`
	Adopted    bool        `json:"adopted,omitempty"`
	Dropped    bool        `json:"dropped,omitempty"`
	WaitingFor []string    `json:"waitingFor,omitempty"`
	Token      string      `json:"token,omitempty"`
}

const (
	replayDone    = "done"
	replayRefused = "refused"
	replayWaiting = "waiting"
	replayChanges = "changes"
	replayFailed  = "failed"
	replayLater   = "later"
)

func refusal(status int, code, message string) replayResult {
	return replayResult{Result: replayRefused, Status: status, Code: code, Message: message}
}

func (h *appSyncHandlers) runReplay(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Cursor   string            `json:"cursor"`
		Requests []json.RawMessage `json:"requests"`
		Forget   []string          `json:"forget"`
	}
	// A batch of an ordinary size costs what any other request does. Larger ones
	// are read and run two at a time, and one for each user until it is answered:
	// nobody takes the places of all.
	limit, line := int64(maxJSONBody), http.NewResponseController(w)
	body, free := io.Reader(r.Body), func() {}
	if r.ContentLength < 0 || r.ContentLength > limit {
		limit = maxReplayBody
		who, _ := r.Context().Value(phoneCtxKey).(phoneIdentity)
		_, busy := h.replay.sending.LoadOrStore(who.user.ID, true)
		if !busy {
			defer h.replay.sending.Delete(who.user.ID)
			select {
			case h.replay.large <- struct{}{}:
				free = sync.OnceFunc(func() { <-h.replay.large })
				defer free()
			case <-time.After(h.replay.idle):
				busy = true
			}
		}
		if busy {
			// The answer may go out only after what is left of the body.
			_ = line.SetReadDeadline(time.Now().Add(h.replay.idle))
			writeError(w, http.StatusTooManyRequests, "replay_busy", "another large batch is being read; send this one again shortly")
			return
		}
		body = &arriving{body, line, h.replay.idle, time.Now().Add(h.replay.arrive)}
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, io.NopCloser(body), limit))
	dec.DisallowUnknownFields()
	err := dec.Decode(&in)
	if err == nil { // else the answer may wait for what is left of the body
		_ = line.SetReadDeadline(time.Time{}) // it would end the batch as a hang-up does
	}
	if errors.Is(err, os.ErrDeadlineExceeded) {
		writeError(w, http.StatusRequestTimeout, "too_slow", "the batch did not arrive in time; send fewer requests at once, or later")
		return
	}
	var large *http.MaxBytesError
	if errors.As(err, &large) || len(in.Requests) > maxReplayRequests || len(in.Forget) > maxReplayForget {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "send fewer requests at once")
		return
	}
	if err != nil {
		err = errors.New("it is not written as described")
	}
	reqs := make([]replayRequest, len(in.Requests))
	for i := range reqs {
		if err == nil {
			reqs[i], err = readReplay(in.Requests[i])
		}
		if err == nil && slices.Contains(in.Forget, reqs[i].ID) {
			err = fmt.Errorf("%s is to be forgotten and run", reqs[i].ID)
		}
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "not a batch of recorded requests: "+err.Error())
		return
	}
	b := &batch{Replay: h.replay, credential: bearerToken(r), fresh: map[int64]bool{}}
	results, err := b.run(r.Context(), in.Cursor, in.Forget, reqs)
	free()
	// Going online waits for the database to be free, and a phone that hung up
	// changes nothing: a stored answer asks for the rates again.
	for id := range b.fresh {
		_, _ = h.currencies.RefreshRates(context.WithoutCancel(r.Context()), id, h.rates)
	}
	// Nor does a phone that does not read its answer keep it here for ever.
	_ = line.SetWriteDeadline(time.Now().Add(h.replay.answer))
	defer func() {
		_ = line.Flush()
		_ = line.SetWriteDeadline(time.Time{})
	}()
	if err != nil && !writePhoneError(w, err) {
		return
	}
	writeSync(w, r, map[string]any{"results": results}, err)
}

// arriving is a body that may not stay silent for long, nor take for ever.
type arriving struct {
	io.Reader
	line *http.ResponseController
	idle time.Duration
	end  time.Time
}

func (a *arriving) Read(p []byte) (int, error) {
	next := time.Now().Add(a.idle)
	if next.After(a.end) {
		next = a.end
	}
	_ = a.line.SetReadDeadline(next)
	return a.Reader.Read(p)
}

func readReplay(raw json.RawMessage) (replayRequest, error) {
	var q replayRequest
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil {
		return q, errors.New("a request is not written as described")
	}
	if q.ID == "" || len(q.ID) > 64 || len(q.Token) > maxReplayToken {
		return q, fmt.Errorf("a request needs an id of 1 to 64 characters, and a token has at most %d", maxReplayToken)
	}
	once := map[phoneRow]bool{}
	for _, c := range q.Created {
		if appsync.Block(c.Table) == 0 || c.ID <= 0 || c.ID >= appsync.FirstLocalID && !appsync.InBlock(c.Table, c.ID) || once[phoneRow{c.Table, c.ID}] {
			return q, fmt.Errorf("%d is no id of a row of %q, or is there twice", c.ID, c.Table)
		}
		once[phoneRow{c.Table, c.ID}] = true
	}
	q.Created = slices.DeleteFunc(q.Created, func(c madeRow) bool { return unnamed(c.Table) })
	if string(q.Body) == "null" {
		q.Body = nil
	}
	q.tooLarge = len(q.Body) > maxJSONBody || len(q.Created) > maxReplayCreated || len(q.PreferenceKeys) > maxReplayList
	var same bytes.Buffer
	if err := json.Compact(&same, raw); err != nil {
		return q, err
	}
	sum := sha256.Sum256(same.Bytes())
	q.hash = hex.EncodeToString(sum[:])
	return q, nil
}

// batch is one call's requests.
type batch struct {
	*Replay
	credential string
	// since is how far the phone, or this batch itself, knows what changed.
	since   int64
	changed bool
	fresh   map[int64]bool // wallets that need their rates
}

// run answers the requests in order. An error ends the batch; what ran stays,
// and is answered when the phone sends the batch again.
func (b *batch) run(ctx context.Context, cursor string, forget []string, reqs []replayRequest) ([]replayResult, error) {
	end := time.Now().Add(b.time)
	if err := b.ops.Do(ctx, func(ctx context.Context) error {
		q := db.New(b.ops.DB())
		phone, _, err := b.auth.AuthenticatePhone(ctx, b.credential)
		if err != nil {
			return err
		}
		if b.since, err = appsync.Since(ctx, q, cursor); err != nil {
			return err
		}
		return q.ForgetSyncReceipts(ctx, db.ForgetSyncReceiptsParams{PhoneID: phone.ID, Ids: forget})
	}); err != nil {
		return nil, err
	}
	out := make([]replayResult, 0, len(reqs))
	stopped := false
	for _, q := range reqs {
		if stopped = stopped || time.Now().After(end); stopped {
			out = append(out, replayResult{ID: q.ID, Result: replayLater})
			continue
		}
		var res replayResult
		var seq int64
		var body any
		if !q.tooLarge {
			body = readBody(q.Body)
			q.tooLarge = longList(body)
		}
		err := b.ops.Do(ctx, func(ctx context.Context) (err error) {
			res, seq, err = b.one(ctx, q, body)
			return err
		})
		switch {
		case err == nil:
			// The receipts say the same: this only saves the next request from
			// going through all that the batch did.
			b.since = max(b.since, seq)
		case ctx.Err() != nil || errors.Is(err, auth.ErrPhoneUnlinked) || errors.Is(err, auth.ErrUnauthorized):
			return nil, err
		default:
			slog.Error("app sync: a request of a phone failed", "method", q.Method, "path", q.Path, "error", err)
			res, stopped = replayResult{Result: replayFailed}, true
		}
		res.ID = q.ID
		out = append(out, res)
	}
	return out, nil
}

// longList says whether a body has a list longer than one request may bring,
// such as the ids of a bulk edit. An import's rows are for its size to limit.
func longList(v any) bool {
	switch v := v.(type) {
	case []any:
		return len(v) > maxReplayList || slices.ContainsFunc(v, longList)
	case map[string]any:
		for k, x := range v {
			if rows, ok := x.([]any); ok && k == "rows" {
				if slices.ContainsFunc(rows, longList) {
					return true
				}
			} else if longList(x) {
				return true
			}
		}
	}
	return false
}

// one answers a request, inside its op. body is its body as read. seq is how
// far the counter got, if the request wrote something.
func (b *batch) one(ctx context.Context, q replayRequest, body any) (res replayResult, seq int64, err error) {
	d := db.New(b.ops.DB())
	// Whoever is behind the credential is looked up again for each request.
	phone, user, err := b.auth.AuthenticatePhone(ctx, b.credential)
	if err != nil {
		return res, 0, err
	}
	c, known := matchQueued(q.Method, q.Path)
	t := newTranslation(ctx, b.ops.DB(), phone.ID)
	// Nothing is looked up in a wallet, nor asked online for it, before this says
	// that it is the user's: what a stranger gets is the handler's 404.
	wallet, inWallet := c.ids["{walletId}"]
	member := !inWallet
	if inWallet {
		if to, ok := t.row("wallets", wallet); ok {
			wallet = to
		}
		_, err := d.GetWalletMembership(ctx, db.GetWalletMembershipParams{WalletID: wallet, UserID: user.ID})
		if err = cmp.Or(t.err, err); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return res, 0, err
		}
		member = err == nil
	}
	defer func() {
		if err == nil && member && res.Result == replayDone && (c.route == routeCurrency || c.route == routeBase) {
			b.fresh[wallet] = true
		}
	}()
	receipt, err := d.GetSyncReceipt(ctx, db.GetSyncReceiptParams{PhoneID: phone.ID, RequestID: q.ID})
	switch {
	case err == nil && receipt.RequestHash != q.hash:
		return refusal(http.StatusConflict, "id_reused", "another request ran under this id"), 0, nil
	case err == nil:
		return res, 0, json.Unmarshal([]byte(receipt.Answer), &res)
	case !errors.Is(err, sql.ErrNoRows):
		return res, 0, err
	}
	if !b.changed {
		n, err := d.SyncChangedByOthers(ctx, db.SyncChangedByOthersParams{Since: b.since, UserID: user.ID, PhoneID: phone.ID})
		if err != nil {
			return res, 0, err
		}
		b.changed = n != 0
	}
	if b.changed {
		return replayResult{Result: replayChanges}, 0, nil
	}

	// These are said without a look at the database, and need no receipt.
	if !known {
		return refusal(http.StatusForbidden, "not_allowed", "this request is never sent from a phone's queue"), 0, nil
	}
	if q.tooLarge {
		return refusal(http.StatusRequestEntityTooLarge, "too_large", "the request is larger than the server takes"), 0, nil
	}
	if c.route == routeProfile {
		if !knownProfile(body) {
			return refusal(http.StatusBadRequest, "invalid_body", "the body has a field the profile has not"), 0, nil
		}
		if !pickPreferences(body, q.PreferenceKeys) {
			return refusal(http.StatusBadRequest, "no_preference_keys", "the request must say which preferences the user changed"), 0, nil
		}
	}
	from, err := d.GetSyncSeq(ctx)
	if err != nil {
		return res, 0, err
	}
	if !member && !appsync.IsLocalID(wallet) {
		res, _, err = b.serve(ctx, user, c, q)
	} else if c, err = t.call(c, q.Body, body, q.Token); err == nil {
		if len(t.missing) > 0 {
			return replayResult{Result: replayWaiting, WaitingFor: t.missing}, 0, nil
		}
		res, err = b.dispatch(ctx, t, user, c, q, from)
	}
	if err != nil {
		return res, 0, err
	}
	if seq, err = d.GetSyncSeq(ctx); err != nil {
		return res, 0, err
	}
	answer, err := json.Marshal(res)
	if err != nil {
		return res, 0, err
	}
	if err := d.AddSyncReceipt(ctx, db.AddSyncReceiptParams{
		PhoneID: phone.ID, RequestID: q.ID, RequestHash: q.hash, Answer: string(answer), SeqFrom: from, SeqTo: seq,
		PhoneToken:  sql.NullString{String: q.Token, Valid: q.Token != "" && (c.route == routeMerge || c.route == routeCleanup)},
		ServerToken: sql.NullString{String: res.Token, Valid: res.Token != ""},
	}); err != nil {
		return res, 0, err
	}
	for _, r := range res.Rows {
		if err := d.AddSyncAlias(ctx, db.AddSyncAliasParams{
			PhoneID: phone.ID, Tbl: r.Table, PhoneRow: r.Phone, ServerRow: r.Server, Adopted: dbconv.B2i(r.adopted), RequestID: q.ID,
		}); err != nil {
			return res, 0, err
		}
	}
	return res, seq, nil
}

// errOtherRows means that the request made other rows here than on the phone.
var errOtherRows = errors.New("the request would make other rows than it did on the phone")

// dispatch sends a request to its handler. One that is refused leaves nothing.
func (b *batch) dispatch(ctx context.Context, t *translation, user auth.User, c call, q replayRequest, from int64) (replayResult, error) {
	id := c.ids["{walletId}"]
	if c.dropped {
		return replayResult{Result: replayDone, Dropped: true}, nil
	}
	allGone := false
	switch c.route {
	case routeProfile:
		var err error
		if c.body, err = putPreferences(c.body, q.PreferenceKeys, user.Preferences); err != nil {
			return replayResult{}, err
		}
	case routeCleanup:
		if c.adopted {
			return refusal(http.StatusConflict, "payee_adopted", "a payee it would merge or rename was here before the phone's, and others use it"), nil
		}
	case routeEditRepeat:
		var err error
		if t.repeat, err = t.q.GetGoalRepeat(ctx, c.ids["{repeatId}"]); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return replayResult{}, err
		}
	case routeUndoClean:
		// The handler undoes the last one, whichever it is.
		if q.Token == "" || c.last != "" && c.last != c.token {
			return refusal(http.StatusConflict, "undo_stale", "a later cleanup replaced this one"), nil
		}
	case routePost, routeSkip:
		s, err := t.q.GetSchedule(ctx, c.ids["{scheduleId}"])
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return replayResult{}, err
		}
		if err == nil && s.WalletID == id && s.NextDue != q.NextDue { // another wallet's is for the handler
			return refusal(http.StatusConflict, "occurrence_moved", "the schedule is no longer at that occurrence"), nil
		}
	case routeBulkDelete:
		var err error
		if c.body, allGone, err = b.stillThere(ctx, id, c.body); err != nil {
			return replayResult{}, err
		}
	}

	tx, err := b.ops.DB().BeginTx(ctx, nil)
	if err != nil {
		return replayResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	res, body, err := b.serve(ctx, user, c, q)
	if err != nil {
		return replayResult{}, err
	}
	if res.Result == replayRefused {
		if err := tx.Rollback(); err != nil {
			return replayResult{}, err
		}
		switch {
		case res.Status == http.StatusConflict:
			return b.adopt(ctx, t, id, c, q, res)
		case c.route == routeSnooze && res.Code == "invalid_until" && isDate(c.body):
			return replayResult{Result: replayDone, Dropped: true}, nil
		case allGone && res.Status == http.StatusBadRequest: // no ids are left
			return replayResult{Result: replayDone}, nil
		}
		return res, nil
	}
	made, err := t.q.ListSyncCreated(ctx, from)
	if err != nil {
		return replayResult{}, err
	}
	var out struct {
		ID        int64  `json:"id"`
		Token     string `json:"token"`
		CreatedAt string `json:"createdAt"`
	}
	_ = json.Unmarshal(body, &out)
	if c.route == routeCleanup {
		out.Token = out.CreatedAt
	}
	rows, err := t.pair(id, q.Created, made, out.ID)
	if errors.Is(err, errOtherRows) {
		return refusal(http.StatusConflict, "result_differs", err.Error()), nil
	}
	if err != nil {
		return replayResult{}, err
	}
	return replayResult{Result: replayDone, Rows: rows, Token: out.Token}, tx.Commit()
}

// serve is the request as the router would get it, from the user behind the
// phone. Who that is goes in the context, which nothing the phone sends reaches.
func (b *batch) serve(ctx context.Context, user auth.User, c call, q replayRequest) (replayResult, []byte, error) {
	body, contentType := c.body, "application/json"
	if c.route == routeAttach && q.File != nil {
		var err error
		if body, contentType, err = attachmentForm(c.body, *q.File); err != nil {
			return replayResult{}, nil, err
		}
	}
	ctx = context.WithValue(ctx, chi.RouteCtxKey, (*chi.Context)(nil)) // routed from the top
	ctx = provenance.WithUser(context.WithValue(ctx, userCtxKey, user), user.ID)
	r, err := http.NewRequestWithContext(ctx, q.Method, c.target(), bytes.NewReader(body))
	if err != nil {
		return replayResult{}, nil, err
	}
	r.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()
	b.h.ServeHTTP(rec, r)
	if rec.Code >= 500 {
		return replayResult{}, nil, fmt.Errorf("the handler answered %d", rec.Code)
	}
	if rec.Code < 400 {
		return replayResult{Result: replayDone}, rec.Body.Bytes(), nil
	}
	var out struct {
		Error struct{ Code, Message string } `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return refusal(rec.Code, out.Error.Code, out.Error.Message), nil, nil
}

// attachmentForm is the upload the attachments route takes.
func attachmentForm(body []byte, f replayFile) ([]byte, string, error) {
	var in struct {
		TransactionID json.Number `json:"transactionId"`
	}
	_ = json.Unmarshal(body, &in) // without it the handler refuses
	if _, _, err := mime.ParseMediaType(f.Type); err != nil {
		f.Type = "application/octet-stream"
	}
	var out bytes.Buffer
	form := multipart.NewWriter(&out)
	if err := form.WriteField("transactionId", in.TransactionID.String()); err != nil {
		return nil, "", err
	}
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {multipart.FileContentDisposition("file", f.Name)}, "Content-Type": {f.Type},
	})
	if err != nil {
		return nil, "", err
	}
	if _, err := part.Write(f.Data); err != nil {
		return nil, "", err
	}
	err = form.Close() // writes the end of the form
	return out.Bytes(), form.FormDataContentType(), err
}

// stillThere leaves out of a bulk delete the transactions that are gone, and
// says if that is all of them.
func (b *batch) stillThere(ctx context.Context, wallet int64, body []byte) ([]byte, bool, error) {
	var in struct {
		IDs []int64 `json:"ids"`
	}
	if json.Unmarshal(body, &in) != nil || len(in.IDs) == 0 {
		return body, false, nil // for the handler to refuse
	}
	list, err := json.Marshal(in.IDs)
	if err != nil {
		return nil, false, err
	}
	rows, err := b.ops.DB().QueryContext(ctx, `SELECT id FROM transactions WHERE wallet_id = ? AND id IN (SELECT value FROM json_each(?))`, wallet, string(list))
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = rows.Close() }()
	left := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, false, err
		}
		left = append(left, id)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	body, err = json.Marshal(map[string][]int64{"ids": left})
	return body, len(left) == 0, err
}

func isDate(body []byte) bool {
	var in struct {
		Until string `json:"until"`
	}
	_ = json.Unmarshal(body, &in)
	_, err := time.Parse(time.DateOnly, in.Until)
	return err == nil
}

// adopt looks whether what a request could not create is there already by name:
// then the phone's row is that one, and a payee gets the phone's defaults where
// it has none. An account or a vehicle of the same name may be another one: that
// stays refused, as any other conflict does, and so does a currency that was to
// become the base, which a match by name would not make it.
func (b *batch) adopt(ctx context.Context, t *translation, wallet int64, c call, q replayRequest, refused replayResult) (replayResult, error) {
	var in struct {
		DefaultCategoryID  *int64 `json:"defaultCategoryId"`
		DefaultPaymentMode *int64 `json:"defaultPaymentMode"`
		MakeBase           bool   `json:"makeBase"`
	}
	_ = json.Unmarshal(c.body, &in)
	if in.MakeBase || len(q.Created) != 1 || q.Created[0].Table != adoptedBy[c.route] {
		return refused, nil
	}
	r := q.Created[0]
	id, err := t.byName(wallet, r)
	if errors.Is(err, errOtherRows) {
		return refused, nil
	}
	res := replayResult{Result: replayDone, Adopted: true, Rows: []replayRow{{r.Table, r.ID, id, true}}}
	if err != nil {
		return res, err
	}
	if c.route == routePayee {
		// The handler looks whose the category is before it looks at the name.
		_, err := b.ops.DB().ExecContext(ctx, `UPDATE payees SET default_category_id = COALESCE(default_category_id, ?1), default_payment_mode = COALESCE(default_payment_mode, ?2)
			WHERE id = ?3 AND wallet_id = ?4 AND (default_category_id IS NULL AND ?1 IS NOT NULL OR default_payment_mode IS NULL AND ?2 IS NOT NULL)`,
			in.DefaultCategoryID, in.DefaultPaymentMode, id, wallet)
		return res, err
	}
	return res, nil
}

// named says whether a table's rows are known by their name: what a request
// would have created is the one that is there.
func named(table string) bool {
	return slices.Contains([]string{"payees", "tags", "categories", "currencies"}, table)
}

// nameKey is a name in the wallet, or under a parent. The services compare
// without capitals, but for tags.
type nameKey struct {
	table, name string
	parent      int64
	fold        bool
}

// fold gives two names that are equal but for capitals (strings.EqualFold) the
// same text.
func fold(s string) string {
	return strings.Map(func(r rune) rune {
		least := r
		for f := unicode.SimpleFold(r); f != r; f = unicode.SimpleFold(f) {
			least = min(least, f)
		}
		return least
	}, s)
}

// byName finds the wallet's row that a row of the phone's stands for: the same
// letters first, then as the services compare. The wallet's names are read once
// for a request.
func (t *translation) byName(wallet int64, r madeRow) (int64, error) {
	if t.names == nil {
		t.names = map[nameKey]int64{}
	}
	if !t.named[r.Table] {
		add := func(id, parent int64, name string) {
			name = strings.TrimSpace(name)
			for _, k := range []nameKey{{r.Table, name, parent, false}, {r.Table, fold(name), parent, true}} {
				if _, taken := t.names[k]; !taken {
					t.names[k] = id
				}
			}
		}
		switch r.Table {
		case "payees":
			rows, err := t.q.ListPayeesForWallet(t.ctx, wallet)
			if err != nil {
				return 0, err
			}
			for _, p := range rows {
				add(p.ID, 0, p.Name)
			}
		case "tags":
			rows, err := t.q.ListTagsForWallet(t.ctx, wallet)
			if err != nil {
				return 0, err
			}
			for _, g := range rows {
				add(g.ID, 0, g.Name)
			}
		case "currencies":
			rows, err := t.q.ListCurrenciesForWallet(t.ctx, wallet)
			if err != nil {
				return 0, err
			}
			for _, c := range rows {
				add(c.ID, 0, c.IsoCode)
			}
		case "categories":
			rows, err := t.q.ListCategoriesForWallet(t.ctx, wallet)
			if err != nil {
				return 0, err
			}
			for _, c := range rows {
				add(c.ID, c.ParentID.Int64, c.Name)
			}
		}
		if t.named == nil {
			t.named = map[string]bool{}
		}
		t.named[r.Table] = true
	}
	k := nameKey{table: r.Table, name: strings.TrimSpace(r.Name)}
	if r.Table == "categories" {
		k.parent = r.ParentID
		if to, ok := t.row(r.Table, r.ParentID); ok {
			k.parent = to
		}
		if t.err != nil {
			return 0, t.err
		}
	}
	id, ok := t.names[k]
	if !ok && r.Table != "tags" {
		k.name, k.fold = fold(k.name), true
		id, ok = t.names[k]
	}
	if !ok {
		return 0, errOtherRows
	}
	return id, nil
}

// pair says which row here each row the request made on the phone became. By
// name where that says it: one may have been here already, or be made here and
// not there. A contribution by its date: a repeat adds what is due by now, which
// may be more than on the phone, or less, or here already. The others are made
// in the same order on both sides, or the request did something else. answered is the id in the handler's answer.
func (t *translation) pair(wallet int64, phone []madeRow, here []db.ListSyncCreatedRow, answered int64) ([]replayRow, error) {
	left := map[string][]int64{}
	for _, r := range here {
		left[r.Tbl] = append(left[r.Tbl], r.RowID)
		if r.Tbl == "wallets" {
			wallet = r.RowID
		}
	}
	slices.SortFunc(phone, func(a, b madeRow) int { return cmp.Compare(a.ID, b.ID) })
	ids := map[string][]int64{}
	for _, r := range phone {
		ids[r.Table] = append(ids[r.Table], r.ID)
	}
	for table := range ids {
		t.load(table, ids[table])
	}
	if t.err != nil {
		return nil, t.err
	}
	var out []replayRow
	made, back := map[string][]madeRow{}, map[phoneRow]bool{}
	for _, r := range phone {
		// One that has a row already was put back by an undo, under its id.
		id := r.ID
		if appsync.IsLocalID(id) {
			var ok bool
			if id, ok = t.row(r.Table, id); !ok {
				made[r.Table] = append(made[r.Table], r)
				continue
			}
		}
		back[phoneRow{r.Table, id}] = true
	}
	for table := range left {
		left[table] = slices.DeleteFunc(left[table], func(id int64) bool {
			was := back[phoneRow{table, id}]
			delete(back, phoneRow{table, id})
			return was
		})
	}
	if len(back) > 0 {
		return nil, errOtherRows
	}
	for table, rows := range made {
		ids := left[table]
		switch {
		case named(table):
			created := map[int64]bool{}
			for _, id := range ids {
				created[id] = true
			}
			for _, r := range rows {
				id, err := t.byName(wallet, r)
				if err != nil {
					return nil, err
				}
				t.rows[phoneRow{table, r.ID}] = id // it may be the next one's parent
				out = append(out, replayRow{table, r.ID, id, !created[id]})
			}
		case table == "goal_contributions":
			dates, err := t.contributions(ids)
			if err != nil {
				return nil, err
			}
			for _, r := range rows {
				if id, ok := dates[r.Name]; ok {
					out = append(out, replayRow{Table: table, Phone: r.ID, Server: id})
				}
			}
		case len(rows) == len(ids):
			for i, r := range rows {
				out = append(out, replayRow{Table: table, Phone: r.ID, Server: ids[i]})
			}
		// Saved over the one that was here; or a repeat that came to its end, whose
		// id leads to nothing, as it does here.
		case (table == "dashboard_pins" || table == "csv_mappings" || table == "goal_repeats") && len(rows) == 1 && len(ids) == 0 && answered > 0:
			out = append(out, replayRow{Table: table, Phone: rows[0].ID, Server: answered})
		default:
			return nil, errOtherRows
		}
		delete(left, table)
	}
	for table, ids := range left {
		if len(ids) > 0 && !named(table) && !unnamed(table) && table != "goal_contributions" && table != "goal_repeats" {
			return nil, errOtherRows
		}
	}
	return out, nil
}

// contributions finds, by date, those a request made. For the edit of a repeat
// also those the server's own loop had added by then: what is equal to one of
// them in all but its id may stand for it.
func (t *translation) contributions(made []int64) (map[string]int64, error) {
	list, err := json.Marshal(made)
	if err != nil {
		return nil, err
	}
	// The request's own are the last ones, and win.
	rows, err := t.d.QueryContext(t.ctx, `SELECT date, id FROM goal_contributions WHERE id IN (SELECT value FROM json_each(?1))
		OR goal_id = ?2 AND scheduled = 1 AND amount = ?3 AND note = ?4
		AND id NOT IN (SELECT server_row FROM sync_aliases WHERE phone_id = ?5 AND tbl = 'goal_contributions') ORDER BY id`,
		string(list), t.repeat.GoalID, t.repeat.Amount, t.repeat.Note, t.phone)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	dates := map[string]int64{}
	for rows.Next() {
		var date string
		var id int64
		if err := rows.Scan(&date, &id); err != nil {
			return nil, err
		}
		dates[date] = id
	}
	return dates, rows.Err()
}

// unnamed says whether no request ever names a table's rows: a phone's own
// numbers for them mean nothing here.
func unnamed(table string) bool {
	return slices.Contains([]string{"budgets", "exchange_rates", "duplicate_dismissals"}, table)
}
