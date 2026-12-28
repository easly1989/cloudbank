package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// transactionHandlers serves wallet-scoped transaction and tag endpoints
// (mounted inside the walletContext middleware).
type transactionHandlers struct {
	svc *transaction.Service
}

func (h *transactionHandlers) walletRoutes(r chi.Router) {
	r.Get("/transactions", h.list)
	r.Post("/transactions", h.create)
	r.Post("/transactions/bulk", h.bulk)
	r.Post("/transactions/bulk-delete", h.bulkDelete)
	r.Post("/transactions/bulk-tags", h.bulkTags)
	r.Post("/transactions/reconciled", h.reconciled)
	r.Post("/transactions/bulk-categorize", h.bulkCategorize)
	r.Get("/transactions/review", h.review)
	r.Get("/transactions/review/counts", h.reviewCounts)
	r.Post("/transactions/duplicates/dismiss", h.dismissDuplicate)
	r.Post("/transactions/duplicates/dismiss-all", h.dismissAllDuplicates)
	r.Post("/transactions/duplicates/dismiss-probably-fine", h.dismissAllProbablyFine)
	r.Post("/transactions/merge", h.mergeTransactions)
	r.Delete("/transactions/merge", h.undoMerge)
	r.Post("/transactions/merge-mail", h.mergeMail)
	r.Get("/transactions/register", h.register)
	r.Get("/transactions/register/selection", h.registerSelection)
	r.Get("/transactions/register/position", h.registerPosition)
	r.Get("/transactions/search", h.search)
	r.Get("/transactions/duplicates", h.duplicates)
	r.Route("/transactions/{transactionId}", func(r chi.Router) {
		r.Get("/", h.get)
		r.Patch("/", h.update)
		r.Patch("/status", h.setStatus)
		r.Patch("/account", h.moveToAccount)
		r.Delete("/", h.delete)
		r.Put("/snooze", h.snooze)
		r.Delete("/snooze", h.unsnooze)
	})
}

func (h *transactionHandlers) register(w http.ResponseWriter, r *http.Request) {
	accountID, ok := h.requireAccountInWallet(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("limit") != "" {
		h.registerPage(w, r, accountID)
		return
	}
	rows, summary, err := h.svc.Register(r.Context(), accountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load register")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rows": rows, "summary": summary})
}

// registerPage answers one window of the register when a limit is asked for
// (#844); without one the register answers the whole account, as before.
func (h *transactionHandlers) registerPage(w http.ResponseWriter, r *http.Request, accountID int64) {
	q := r.URL.Query()
	bad := func(msg string) { writeError(w, http.StatusBadRequest, "invalid", msg) }
	rq, msg := registerQuery(q)
	if msg != "" {
		bad(msg)
		return
	}
	// small reads a count as an int, so nothing is narrowed later.
	small := func(key string) (*int, bool) {
		v := q.Get(key)
		if v == "" {
			return nil, true
		}
		n, err := strconv.Atoi(v)
		if err != nil {
			bad(key + " must be a whole number")
			return nil, false
		}
		return &n, true
	}
	limit, ok := small("limit")
	if !ok {
		return
	}
	offset, ok := small("offset")
	if !ok {
		return
	}
	if *limit < 1 || *limit > transaction.MaxRegisterLimit {
		bad(fmt.Sprintf("limit must be between 1 and %d", transaction.MaxRegisterLimit))
		return
	}
	rq.Limit = *limit
	if offset != nil {
		if *offset < 0 {
			bad("offset must not be negative")
			return
		}
		rq.Offset = *offset
	}
	page, err := h.svc.RegisterPage(r.Context(), accountID, rq)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load register")
		return
	}
	writeJSON(w, http.StatusOK, page)
}

// registerSelection answers every row the register's filters keep, with what
// a selection needs of each (#846): select-all and a Shift range past the
// loaded pages. It reads the same filters and sort as registerPage.
func (h *transactionHandlers) registerSelection(w http.ResponseWriter, r *http.Request) {
	accountID, ok := h.requireAccountInWallet(w, r)
	if !ok {
		return
	}
	rq, msg := registerQuery(r.URL.Query())
	if msg != "" {
		writeError(w, http.StatusBadRequest, "invalid", msg)
		return
	}
	sel, err := h.svc.RegisterSelection(r.Context(), accountID, rq)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load register")
		return
	}
	writeJSON(w, http.StatusOK, sel)
}

// registerPosition answers where one row sits in the register under its filters
// and sort (#847), or that they hide it: a link to one row (?txn=) lands on it
// with the pages around it not loaded. A row that is not the account's is a 404.
func (h *transactionHandlers) registerPosition(w http.ResponseWriter, r *http.Request) {
	accountID, ok := h.requireAccountInWallet(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	id, err := strconv.ParseInt(q.Get("transactionId"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid", "transactionId is required")
		return
	}
	rq, msg := registerQuery(q)
	if msg != "" {
		writeError(w, http.StatusBadRequest, "invalid", msg)
		return
	}
	at, kept, err := h.svc.RegisterPosition(r.Context(), accountID, id, rq)
	switch {
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "internal", "could not load register")
	case !kept:
		writeJSON(w, http.StatusOK, map[string]any{"index": nil})
	default:
		writeJSON(w, http.StatusOK, map[string]any{"index": at})
	}
}

// registerQuery reads the register's filters and sort, the same for a window
// and for the selection so the two cannot keep different rows; the message
// says what is wrong, empty when nothing is.
func registerQuery(q url.Values) (transaction.RegisterQuery, string) {
	badFlag := ""
	flag := func(key string) bool {
		switch q.Get(key) {
		case "", "false", "0":
			return false
		case "true", "1":
			return true
		}
		badFlag = key
		return false
	}
	rq := transaction.RegisterQuery{
		Sort:           q.Get("sort"),
		Desc:           flag("desc"),
		Today:          q.Get("today"),
		From:           q.Get("from"),
		To:             q.Get("to"),
		Tags:           slices.DeleteFunc(slices.Clone(q["tag"]), func(t string) bool { return t == "" }),
		Text:           q.Get("q"),
		HideFuture:     flag("hideFuture"),
		Transfers:      q.Get("transfers"),
		NoFlags:        flag("noFlags"),
		Uncategorised:  flag("uncategorised"),
		HideReconciled: flag("hideReconciled"),
	}
	if badFlag != "" {
		return rq, badFlag + " must be true or false"
	}
	if rq.Sort != "" {
		if _, ok := transaction.RegisterSorts[rq.Sort]; !ok {
			return rq, "unknown sort"
		}
	}
	if rq.Transfers != "" && rq.Transfers != transaction.TransfersOnly && rq.Transfers != transaction.TransfersNone {
		return rq, "transfers must be only or none"
	}
	for _, d := range []string{rq.Today, rq.From, rq.To} {
		if d != "" && !isCivilDate(d) {
			return rq, "dates must be YYYY-MM-DD"
		}
	}
	if utf8.RuneCountInString(rq.Text) > 200 {
		return rq, "q must be at most 200 characters"
	}
	if len(rq.Tags) > 50 || slices.ContainsFunc(rq.Tags, func(t string) bool { return utf8.RuneCountInString(t) > 100 }) {
		return rq, "at most 50 tags of at most 100 characters"
	}
	// The status is a code, read as an int so nothing is narrowed later.
	if v := q.Get("status"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return rq, "status must be a whole number"
		}
		rq.Status = &n
	}
	for key, dst := range map[string]**int64{
		"payeeId": &rq.PayeeID, "categoryId": &rq.CategoryID,
		"amountMin": &rq.AmountMin, "amountMax": &rq.AmountMax,
	} {
		v := q.Get(key)
		if v == "" {
			continue
		}
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return rq, key + " must be a whole number"
		}
		*dst = &n
	}
	if v := q.Get("keep"); v != "" {
		ids := strings.Split(v, ",")
		if len(ids) > transaction.MaxRegisterKeep {
			return rq, "keep must be at most 500 ids"
		}
		for _, s := range ids {
			id, err := strconv.ParseInt(s, 10, 64)
			if err != nil {
				return rq, "keep must be ids separated by commas"
			}
			rq.Keep = append(rq.Keep, id)
		}
	}
	return rq, ""
}

func (h *transactionHandlers) search(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	q := r.URL.Query()
	optInt := func(key string) *int64 {
		if v := q.Get(key); v != "" {
			if n, err := strconv.ParseInt(v, 10, 64); err == nil {
				return &n
			}
		}
		return nil
	}
	sq := transaction.SearchQuery{
		Query:     q.Get("q"),
		From:      q.Get("from"),
		To:        q.Get("to"),
		Status:    optInt("status"),
		AmountMin: optInt("amountMin"),
		AmountMax: optInt("amountMax"),
	}
	if v := optInt("account"); v != nil {
		sq.AccountID = *v
	}
	if v := optInt("limit"); v != nil {
		sq.Limit = *v
	}
	if v := optInt("offset"); v != nil {
		sq.Offset = *v
	}
	res, err := h.svc.Search(r.Context(), wl.ID, sq)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not run search")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *transactionHandlers) bulk(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		IDs   []int64 `json:"ids"`
		Field string  `json:"field"`
		Value *int64  `json:"value"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "invalid", "ids is required")
		return
	}
	n, err := h.svc.BulkUpdate(r.Context(), wl.ID, body.IDs, body.Field, body.Value)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]int{"updated": n})
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction, category or payee not found")
	case refusedReconciled(w, err):
	case errors.Is(err, transaction.ErrInvalidBulkField):
		writeError(w, http.StatusBadRequest, "invalid_field", "invalid bulk field")
	case errors.Is(err, transaction.ErrInvalidStatus):
		writeError(w, http.StatusBadRequest, "invalid_status", "invalid status")
	case errors.Is(err, transaction.ErrInvalidPaymentMode):
		writeError(w, http.StatusBadRequest, "invalid_payment_mode", "invalid payment mode")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not apply bulk edit")
	}
}

func (h *transactionHandlers) bulkDelete(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "invalid", "ids is required")
		return
	}
	n, err := h.svc.BulkDelete(r.Context(), wl.ID, body.IDs)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]int{"deleted": n})
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case refusedReconciled(w, err):
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not delete transactions")
	}
}

func (h *transactionHandlers) bulkTags(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		IDs     []int64  `json:"ids"`
		Tags    []string `json:"tags"`
		Replace bool     `json:"replace"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "invalid", "ids is required")
		return
	}
	n, err := h.svc.BulkSetTags(r.Context(), wl.ID, body.IDs, body.Tags, body.Replace)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]int{"updated": n})
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case refusedReconciled(w, err):
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not update tags")
	}
}

// reconciled counts the reconciled transactions a change would touch, for the
// question asked before it is sent. It changes nothing.
func (h *transactionHandlers) reconciled(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	found, err := h.svc.Reconciled(r.Context(), wl.ID, body.IDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not count the reconciled transactions")
		return
	}
	writeJSON(w, http.StatusOK, found)
}

func (h *transactionHandlers) bulkCategorize(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		Rows []transaction.Categorized `json:"rows"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.Rows) == 0 || len(body.Rows) > 500 {
		writeError(w, http.StatusBadRequest, "invalid", "rows takes 1 to 500 transactions")
		return
	}
	n, err := h.svc.BulkCategorize(r.Context(), wl.ID, body.Rows)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]int{"updated": n})
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction, category or payee not found")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not apply the categories")
	}
}

func (h *transactionHandlers) review(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	res, err := h.svc.Review(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not build the review")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// reviewCounts says how many rows the review holds, without them (#832).
func (h *transactionHandlers) reviewCounts(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	res, err := h.svc.ReviewCounts(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not count the review")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *transactionHandlers) dismissDuplicate(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		AID int64 `json:"aId"`
		BID int64 `json:"bId"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.AID == 0 || body.BID == 0 || body.AID == body.BID {
		writeError(w, http.StatusBadRequest, "invalid", "two distinct transaction ids are required")
		return
	}
	err := h.svc.DismissDuplicate(r.Context(), wl.ID, body.AID, body.BID)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not dismiss the pair")
	}
}

func (h *transactionHandlers) dismissAllDuplicates(w http.ResponseWriter, r *http.Request) {
	h.dismissPairs(w, r, false)
}

// A route of its own, not a field in a body: an older server would ignore the
// field and mark the main list.
func (h *transactionHandlers) dismissAllProbablyFine(w http.ResponseWriter, r *http.Request) {
	h.dismissPairs(w, r, true)
}

func (h *transactionHandlers) dismissPairs(w http.ResponseWriter, r *http.Request, fine bool) {
	wl, _ := walletFromContext(r.Context())
	n, err := h.svc.DismissAllDuplicates(r.Context(), wl.ID, fine)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not dismiss the pairs")
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"dismissed": n})
}

func (h *transactionHandlers) mergeTransactions(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		KeepID int64 `json:"keepId"`
		DropID int64 `json:"dropId"`
		// Take, when present, makes it the register's merge (#786): the fields
		// the kept row takes from the dropped one, undone by DELETE.
		Take *[]string `json:"take"`
		// Keep names what the kept row keeps of its own though the other differs.
		Keep []string `json:"keep"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.KeepID == 0 || body.DropID == 0 || body.KeepID == body.DropID {
		writeError(w, http.StatusBadRequest, "invalid", "two distinct transaction ids are required")
		return
	}
	var err error
	token := ""
	if body.Take != nil {
		token, err = h.svc.MergeRows(r.Context(), wl.ID, body.KeepID, body.DropID, *body.Take, body.Keep)
	} else {
		err = h.svc.Merge(r.Context(), wl.ID, body.KeepID, body.DropID)
	}
	switch {
	case err == nil && token != "":
		writeJSON(w, http.StatusOK, map[string]string{"token": token})
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case errors.Is(err, transaction.ErrMergeAccounts):
		writeError(w, http.StatusBadRequest, "different_accounts", "the rows are on different accounts")
	case errors.Is(err, transaction.ErrMergeKind):
		writeError(w, http.StatusBadRequest, "not_mergeable", "a transfer or a split cannot be merged")
	case errors.Is(err, transaction.ErrMergeField):
		writeError(w, http.StatusBadRequest, "invalid_field", "unknown merge field")
	case errors.Is(err, transaction.ErrMergeUnsettled):
		writeError(w, http.StatusConflict, "fields_differ", "the two rows differ in info, payment mode or vehicle: reload the page to choose which one stays")
	case errors.Is(err, transaction.ErrMergeLocked):
		writeError(w, http.StatusConflict, "reconciled_fields", "one of the two is reconciled: take its date, amount and status")
	case errors.Is(err, transaction.ErrMergeReconciled):
		writeError(w, http.StatusConflict, "reconciled_transaction", "the merge would delete a reconciled transaction")
	case refusedReconciled(w, err):
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not merge")
	}
}

// undoMerge puts the wallet's last register merge back (#786), the one the
// token its merge returned names.
func (h *transactionHandlers) undoMerge(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	token := r.URL.Query().Get("token")
	if token == "" {
		writeError(w, http.StatusBadRequest, "invalid", "token is required")
		return
	}
	err := h.svc.UndoMerge(r.Context(), wl.ID, token)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNoMerge):
		writeError(w, http.StatusNotFound, "not_found", "no merge to undo")
	case errors.Is(err, transaction.ErrUndoChanged):
		writeError(w, http.StatusConflict, "undo_conflict", "the merged row has changed since the merge")
	case errors.Is(err, transaction.ErrUndoStale):
		writeError(w, http.StatusConflict, "undo_stale", "a later merge replaced this one")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not undo the merge")
	}
}

// mergeMail folds a row read from a bank mail into the bank row that booked
// it (#660).
func (h *transactionHandlers) mergeMail(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var body struct {
		MailID int64 `json:"mailId"`
		BankID int64 `json:"bankId"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	err := h.svc.MergeMail(r.Context(), wl.ID, body.MailID, body.BankID)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case errors.Is(err, transaction.ErrNotMailPair):
		writeError(w, http.StatusBadRequest, "not_mail_pair", "merge a row from a mail into a bank row of the same account")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not merge")
	}
}

// snooze puts a row of the review's "not confirmed by the bank" list off until
// a day, for everyone in the wallet (#775).
func (h *transactionHandlers) snooze(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	id, _ := strconv.ParseInt(chi.URLParam(r, "transactionId"), 10, 64)
	var body struct {
		Until string `json:"until"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	err := h.svc.Snooze(r.Context(), wl.ID, id, body.Until, time.Now().UTC())
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case errors.Is(err, transaction.ErrInvalidSnooze):
		writeError(w, http.StatusBadRequest, "invalid_until", "until must be a YYYY-MM-DD date from today on")
	case errors.Is(err, transaction.ErrNotMailRow):
		writeError(w, http.StatusBadRequest, "not_mail_row", "only a row read from a mail can be snoozed")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not snooze")
	}
}

// unsnooze brings a snoozed row back into the review now.
func (h *transactionHandlers) unsnooze(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	id, _ := strconv.ParseInt(chi.URLParam(r, "transactionId"), 10, 64)
	err := h.svc.Unsnooze(r.Context(), wl.ID, id)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not bring the row back")
	}
}

func (h *transactionHandlers) setStatus(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	t, ok := h.transactionFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		Status int `json:"status"`
		// ReplacementID is reconciled in this one's place.
		ReplacementID *int64 `json:"replacementId"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	var err error
	if body.ReplacementID != nil {
		err = h.svc.ReplaceReconciled(r.Context(), wl.ID, t.ID, body.Status, *body.ReplacementID)
	} else {
		err = h.svc.SetStatus(r.Context(), t.ID, body.Status)
	}
	if err != nil {
		if errors.Is(err, transaction.ErrReplacement) {
			writeError(w, http.StatusConflict, "invalid_replacement", "that transaction cannot be reconciled in place of this one")
			return
		}
		if errors.Is(err, transaction.ErrInvalidStatus) {
			writeError(w, http.StatusBadRequest, "invalid_status", "invalid status")
			return
		}
		if refusedReconciled(w, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not update status")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// moveToAccount puts a transaction on another account of the wallet.
func (h *transactionHandlers) moveToAccount(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	t, ok := h.transactionFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		AccountID int64 `json:"accountId"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	err := h.svc.MoveToAccount(r.Context(), wl.ID, t.ID, body.AccountID)
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, transaction.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
	case errors.Is(err, transaction.ErrMoveReconciled):
		writeError(w, http.StatusConflict, "reconciled", "a reconciled transaction cannot be moved")
	case errors.Is(err, transaction.ErrInvalidAccount):
		writeError(w, http.StatusBadRequest, "invalid_account", "account does not belong to this wallet")
	case errors.Is(err, transaction.ErrMoveSameAccount):
		writeError(w, http.StatusBadRequest, "same_account", "the transaction is on that account already")
	case errors.Is(err, transaction.ErrMoveClosed):
		writeError(w, http.StatusBadRequest, "account_closed", "the account is closed")
	case errors.Is(err, transaction.ErrMoveCurrency):
		writeError(w, http.StatusBadRequest, "currency_mismatch", "the account has another currency")
	case errors.Is(err, transaction.ErrMoveOtherSide):
		writeError(w, http.StatusBadRequest, "other_side", "the other side of the transfer is on that account")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "could not move the transaction")
	}
}

// requireAccountInWallet validates the accountId query param against the wallet.
func (h *transactionHandlers) requireAccountInWallet(w http.ResponseWriter, r *http.Request) (int64, bool) {
	wl, _ := walletFromContext(r.Context())
	accountID, err := strconv.ParseInt(r.URL.Query().Get("accountId"), 10, 64)
	if err != nil || accountID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid", "accountId is required")
		return 0, false
	}
	ok, err := h.svc.AccountInWallet(r.Context(), wl.ID, accountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not check account")
		return 0, false
	}
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", "account not found")
		return 0, false
	}
	return accountID, true
}

func (h *transactionHandlers) list(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 100)
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	if r.URL.Query().Get("accountId") == "" {
		h.listLatest(w, r, limit)
		return
	}
	accountID, ok := h.requireAccountInWallet(w, r)
	if !ok {
		return
	}
	offset := queryInt(r, "offset", 0)
	txns, total, err := h.svc.List(r.Context(), accountID, limit, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list transactions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"transactions": txns, "total": total})
}

// listLatest serves the list without an accountId: the wallet's latest
// transactions across all its accounts, up to the to date (default: today in
// UTC), for the dashboard (#814).
func (h *transactionHandlers) listLatest(w http.ResponseWriter, r *http.Request, limit int64) {
	wl, _ := walletFromContext(r.Context())
	to := r.URL.Query().Get("to")
	if to == "" {
		to = time.Now().UTC().Format("2006-01-02")
	} else if _, err := time.Parse("2006-01-02", to); err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "to must be YYYY-MM-DD")
		return
	}
	txns, total, err := h.svc.ListLatest(r.Context(), wl.ID, to, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not list transactions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"transactions": txns, "total": total})
}

func (h *transactionHandlers) duplicates(w http.ResponseWriter, r *http.Request) {
	accountID, ok := h.requireAccountInWallet(w, r)
	if !ok {
		return
	}
	date := r.URL.Query().Get("date")
	amount, err := strconv.ParseInt(r.URL.Query().Get("amount"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid", "amount is required")
		return
	}
	dups, err := h.svc.FindDuplicates(r.Context(), accountID, date, amount, 3)
	if errors.Is(err, transaction.ErrInvalidDate) {
		writeError(w, http.StatusBadRequest, "invalid", "invalid date")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not check duplicates")
		return
	}
	writeJSON(w, http.StatusOK, dups)
}

type transactionInput struct {
	AccountID   int64               `json:"accountId"`
	Date        string              `json:"date"`
	Amount      int64               `json:"amount"`
	PaymentMode int                 `json:"paymentMode"`
	Status      int                 `json:"status"`
	Info        string              `json:"info"`
	PayeeID     *int64              `json:"payeeId"`
	CategoryID  *int64              `json:"categoryId"`
	VehicleID   *int64              `json:"vehicleId"`
	Memo        string              `json:"memo"`
	Tags        []string            `json:"tags"`
	Splits      []transaction.Split `json:"splits"`
	// TemplateID: the template it was filled in from, on create only.
	TemplateID *int64 `json:"templateId"`
}

func (in transactionInput) toServiceInput() transaction.Input {
	return transaction.Input{
		AccountID: in.AccountID, Date: in.Date, Amount: in.Amount, PaymentMode: in.PaymentMode,
		Status: in.Status, Info: in.Info, PayeeID: in.PayeeID, CategoryID: in.CategoryID,
		VehicleID: in.VehicleID, Memo: in.Memo, Tags: in.Tags, Splits: in.Splits,
		TemplateID: in.TemplateID,
	}
}

func (h *transactionHandlers) create(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	var in transactionInput
	if !decodeJSON(w, r, &in) {
		return
	}
	t, err := h.svc.Create(r.Context(), wl.ID, in.toServiceInput())
	if !writeTransactionError(w, err) {
		return
	}
	writeJSON(w, http.StatusCreated, t)
}

func (h *transactionHandlers) get(w http.ResponseWriter, r *http.Request) {
	t, ok := h.transactionFromPath(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (h *transactionHandlers) update(w http.ResponseWriter, r *http.Request) {
	current, ok := h.transactionFromPath(w, r)
	if !ok {
		return
	}
	wl, _ := walletFromContext(r.Context())
	var in transactionInput
	if !decodeJSON(w, r, &in) {
		return
	}
	t, err := h.svc.Update(r.Context(), wl.ID, current.ID, in.toServiceInput())
	if !writeTransactionError(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (h *transactionHandlers) delete(w http.ResponseWriter, r *http.Request) {
	t, ok := h.transactionFromPath(w, r)
	if !ok {
		return
	}
	if err := h.svc.Delete(r.Context(), t.ID); err != nil {
		if refusedReconciled(w, err) {
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not delete transaction")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// transactionFromPath loads {transactionId} and verifies it belongs to the
// wallet in context (else 404).
func (h *transactionHandlers) transactionFromPath(w http.ResponseWriter, r *http.Request) (transaction.Transaction, bool) {
	wl, _ := walletFromContext(r.Context())
	id, err := strconv.ParseInt(chi.URLParam(r, "transactionId"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
		return transaction.Transaction{}, false
	}
	walletID, err := h.svc.WalletOf(r.Context(), id)
	if errors.Is(err, transaction.ErrNotFound) || (err == nil && walletID != wl.ID) {
		writeError(w, http.StatusNotFound, "not_found", "transaction not found")
		return transaction.Transaction{}, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load transaction")
		return transaction.Transaction{}, false
	}
	t, err := h.svc.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not load transaction")
		return transaction.Transaction{}, false
	}
	return t, true
}

func queryInt(r *http.Request, name string, def int64) int64 {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return def
	}
	return n
}

func writeTransactionError(w http.ResponseWriter, err error) bool {
	return mapError(w, err, "could not save transaction",
		errCase{transaction.ErrNotFound, http.StatusNotFound, "not_found", "transaction not found"},
		errCase{walletref.ErrForeign, http.StatusBadRequest, "invalid_reference", "a referenced record does not belong to this wallet"},
		errCase{transaction.ErrInvalidAccount, http.StatusBadRequest, "invalid_account", "account does not belong to this wallet"},
		errCase{transaction.ErrInvalidPaymentMode, http.StatusBadRequest, "invalid_payment_mode", "invalid payment mode"},
		errCase{transaction.ErrInvalidStatus, http.StatusBadRequest, "invalid_status", "invalid status"},
		errCase{transaction.ErrInvalidDate, http.StatusBadRequest, "invalid_date", "invalid date (want YYYY-MM-DD)"},
		errCase{transaction.ErrSplitMismatch, http.StatusBadRequest, "split_mismatch", "split amounts must sum to the transaction amount"},
	)
}
