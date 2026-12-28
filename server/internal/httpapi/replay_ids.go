package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Which requests a phone may send, and the ids in them (#986). An id is known
// by where it stands, never by how it looks: a card number in a note can have
// the same digits. The tests replay every route offlineRoutes queues, and fail
// for a line below that none of them needs.

const (
	routeProfile    = "PATCH /auth/me"
	routePins       = "POST /wallets/{walletId}/dashboard/pins"
	routeAttach     = "POST /wallets/{walletId}/attachments"
	routeBulk       = "POST /wallets/{walletId}/transactions/bulk"
	routeBulkDelete = "POST /wallets/{walletId}/transactions/bulk-delete"
	routeUndoMerge  = "DELETE /wallets/{walletId}/transactions/merge"
	routeSnooze     = "PUT /wallets/{walletId}/transactions/{transactionId}/snooze"
	routePost       = "POST /wallets/{walletId}/schedules/{scheduleId}/post"
	routeSkip       = "POST /wallets/{walletId}/schedules/{scheduleId}/skip"
	routeCurrency   = "POST /wallets/{walletId}/currencies"
	routeBase       = "POST /wallets/{walletId}/currencies/{currencyId}/base"
	routePayee      = "POST /wallets/{walletId}/payees"
	routeMerge      = "POST /wallets/{walletId}/transactions/merge"
	routeCleanup    = "POST /wallets/{walletId}/payees/cleanup"
	routeUndoClean  = "DELETE /wallets/{walletId}/payees/cleanup"
	routeEditRepeat = "PATCH /wallets/{walletId}/goals/{goalId}/repeats/{repeatId}"

	// Not tables: a report's query string, and an object by wallet id.
	inReport  = "?"
	inWallets = "{}"
)

// pathIDs are the tables of the ids in a pattern.
var pathIDs = map[string]string{
	"{walletId}": "wallets", "{accountId}": "accounts", "{valuationId}": "asset_valuations",
	"{assignmentId}": "assignments", "{attachmentId}": "attachments", "{categoryId}": "categories",
	"{currencyId}": "currencies", "{pinId}": "dashboard_pins", "{goalId}": "goals",
	"{contribId}": "goal_contributions", "{repeatId}": "goal_repeats", "{mappingId}": "csv_mappings",
	"{payeeId}": "payees", "{scheduleId}": "schedules", "{tagId}": "tags", "{templateId}": "templates",
	"{transactionId}": "transactions", "{transferId}": "transfers", "{vehicleId}": "vehicles",
}

// queryKeys are the only query parameters a queued route takes; "" is no id.
var queryKeys = map[string]map[string]string{
	"DELETE /wallets/{walletId}/categories/{categoryId}": {"reassignTo": "categories"},
	"DELETE /wallets/{walletId}/budgets/{categoryId}":    {"year": ""},
	routeUndoMerge: {"token": ""},
}

// bodyIDs are the fields that hold an id, or a list of them, in any body.
var bodyIDs = map[string]string{
	"accountId": "accounts", "fromAccountId": "accounts", "toAccountId": "accounts", "matchAccountId": "accounts",
	"currencyId": "currencies",
	"payeeId":    "payees", "setPayeeId": "payees", "payeeIds": "payees",
	"categoryId": "categories", "defaultCategoryId": "categories", "parentId": "categories",
	"setCategoryId": "categories", "billsCategoryId": "categories",
	"vehicleId": "vehicles", "templateId": "templates", "goalId": "goals", "assignmentId": "assignments",
	"transactionId": "transactions", "updateId": "transactions", "ids": "transactions",
	"keepId": "transactions", "dropId": "transactions", "mailId": "transactions", "bankId": "transactions",
	"aId": "transactions", "bId": "transactions", "replacementId": "transactions",
}

// routeIDs are the fields that mean something else, or only something, there.
var routeIDs = map[string]map[string]string{
	routeProfile: {
		"defaultAccountId": "accounts", "sidebarAccountIds": "accounts", "walletId": "wallets",
		"search": inReport, "lastBackupAt": inWallets,
	},
	routePins: {"report": inReport},
	"POST /wallets/{walletId}/accounts/reorder":              {"id": "accounts"},
	"POST /wallets/{walletId}/assignments/reorder":           {"ids": "assignments"},
	"POST /wallets/{walletId}/categories/{categoryId}/merge": {"targetId": "categories"},
	"POST /wallets/{walletId}/payees/{payeeId}/merge":        {"targetId": "payees"},
	"POST /wallets/{walletId}/tags/{tagId}/merge":            {"targetId": "tags"},
	"POST /wallets/{walletId}/transactions/bulk-categorize":  {"id": "transactions"},
}

// bulkIDs says when a bulk edit's value is an id: by the field it sets.
var bulkIDs = map[string]string{"category": "categories", "payee": "payees"}

// reportIDs are the parameters with ids in a report's query string, as the
// Reports page writes it (reportState.ts, registerFilterModel.ts).
var reportIDs = map[string]string{"acc": "accounts", "v": "vehicles", "cat": "categories", "pe": "payees"}

// adoptedBy is the table of the one row a route creates, where the row can be
// there already under its name.
var adoptedBy = map[string]string{
	routePayee: "payees", routeCurrency: "currencies",
	"POST /wallets/{walletId}/categories": "categories", "POST /wallets/{walletId}/tags": "tags",
}

// endsRow are the routes that take the row in their path away.
var endsRow = []string{
	"DELETE /wallets/{walletId}/payees/{payeeId}", "POST /wallets/{walletId}/payees/{payeeId}/merge",
	"DELETE /wallets/{walletId}/categories/{categoryId}", "POST /wallets/{walletId}/categories/{categoryId}/merge",
	"DELETE /wallets/{walletId}/tags/{tagId}", "POST /wallets/{walletId}/tags/{tagId}/merge",
	"DELETE /wallets/{walletId}/currencies/{currencyId}",
}

// call is a request matched to its route.
type call struct {
	route string
	path  []string // the pattern's segments, ids in place
	ids   map[string]int64
	query url.Values
	body  []byte

	dropped bool   // it would take away a row that was here before the phone's
	adopted bool   // a cleanup of payees names one of those
	last    string // for an undo, what names the last one here
	token   string // and the one the phone means
}

func (c call) target() string {
	t := "/api/v1/" + strings.Join(c.path, "/")
	if len(c.query) > 0 {
		t += "?" + c.query.Encode()
	}
	return t
}

// matchQueued finds the route of a request among those the app may queue. Each
// segment is either the pattern's own text or a plain number, so there is no
// path that means one thing here and another to the router: call.target writes
// it again from the pattern.
func matchQueued(method, target string) (call, bool) {
	path, rawQuery, _ := strings.Cut(target, "?")
	path, ok := strings.CutPrefix(path, "/api/v1/")
	query, err := url.ParseQuery(rawQuery)
	if !ok || err != nil {
		return call{}, false
	}
	got := strings.Split(path, "/")
	for route, mode := range offlineRoutes {
		m, pattern, _ := strings.Cut(route, " /")
		want := strings.Split(pattern, "/")
		if mode != offlineQueue || m != method || len(want) != len(got) {
			continue
		}
		c := call{route: route, path: slices.Clone(got), ids: map[string]int64{}, query: query}
		if slices.EqualFunc(want, got, func(want, got string) bool {
			if pathIDs[want] == "" {
				return want == got
			}
			n, err := strconv.ParseInt(got, 10, 64)
			c.ids[want] = n
			return err == nil && n > 0 && strconv.FormatInt(n, 10) == got
		}) {
			for key, values := range query {
				if _, ok := queryKeys[route][key]; !ok || len(values) != 1 {
					return call{}, false
				}
			}
			return c, true
		}
	}
	return call{}, false
}

// maxMissing is how many of the numbers it waits for an answer names.
const maxMissing = 100

// phoneRow is a number of the phone's.
type phoneRow struct {
	table string
	id    int64
}

// translation puts the server's ids in place of one phone's own.
type translation struct {
	ctx     context.Context
	d       *sql.DB
	q       *db.Queries
	phone   int64
	route   string
	rows    map[phoneRow]int64 // those looked up so far; 0 for no row here
	adopted map[phoneRow]bool  // those that were here before the phone's
	gather  map[string][]int64 // while set, id only notes them here, by table
	changed bool
	missing []string // the first ids no row here goes by
	err     error

	repeat db.GoalRepeat // the one a request edits, as it was

	names map[nameKey]int64 // of the wallet, for byName
	named map[string]bool   // the tables that are in it
}

func newTranslation(ctx context.Context, d *sql.DB, phone int64) *translation {
	return &translation{ctx: ctx, d: d, q: db.New(d), phone: phone, rows: map[phoneRow]int64{}, adopted: map[phoneRow]bool{}}
}

// load looks up all of ids at once: a request can name thousands.
func (t *translation) load(table string, ids []int64) {
	var ask []int64
	for _, n := range ids {
		if _, known := t.rows[phoneRow{table, n}]; !known && appsync.IsLocalID(n) {
			t.rows[phoneRow{table, n}] = 0
			ask = append(ask, n)
		}
	}
	if len(ask) == 0 || t.err != nil {
		return
	}
	list, err := json.Marshal(ask)
	if err != nil {
		t.err = err
		return
	}
	rows, err := t.d.QueryContext(t.ctx, `SELECT phone_row, server_row, adopted FROM sync_aliases WHERE phone_id = ? AND tbl = ? AND phone_row IN (SELECT value FROM json_each(?))`, t.phone, table, string(list))
	if err != nil {
		t.err = err
		return
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var from, to int64
		var adopted bool
		if t.err = rows.Scan(&from, &to, &adopted); t.err != nil {
			return
		}
		t.rows[phoneRow{table, from}], t.adopted[phoneRow{table, from}] = to, adopted
	}
	t.err = rows.Err()
}

// row is the server's id of one of the phone's own, if it has one.
func (t *translation) row(table string, n int64) (int64, bool) {
	t.load(table, []int64{n})
	to := t.rows[phoneRow{table, n}]
	return to, to != 0
}

func (t *translation) id(table string, n int64) int64 {
	if !appsync.IsLocalID(n) || t.err != nil {
		return n
	}
	if t.gather != nil {
		t.gather[table] = append(t.gather[table], n)
		return n
	}
	to, ok := t.row(table, n)
	if !ok {
		if s := strconv.FormatInt(n, 10); len(t.missing) < maxMissing && !slices.Contains(t.missing, s) {
			t.missing = append(t.missing, s)
		}
		return n
	}
	t.changed = true
	return to
}

func (t *translation) text(table, s string) string {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return s
	}
	if to := t.id(table, n); to != n {
		return strconv.FormatInt(to, 10)
	}
	return s
}

// report is for a report's query string.
func (t *translation) report(s string) string {
	parts := strings.Split(s, "&")
	for i, p := range parts {
		key, v, _ := strings.Cut(p, "=")
		table := reportIDs[strings.TrimPrefix(key, "?")]
		v, err := url.QueryUnescape(v)
		if table == "" || err != nil {
			continue
		}
		ids := strings.Split(v, ",")
		for j := range ids {
			ids[j] = t.text(table, ids[j])
		}
		if to := strings.Join(ids, ","); to != v {
			parts[i] = key + "=" + url.QueryEscape(to)
		}
	}
	return strings.Join(parts, "&")
}

// field is the value of a field that holds ids.
func (t *translation) field(table string, v any) any {
	switch v := v.(type) {
	case json.Number:
		return json.Number(t.text(table, v.String()))
	case string:
		if table == inReport {
			return t.report(v)
		}
	case []any:
		for i := range v {
			v[i] = t.field(table, v[i])
		}
	case map[string]any:
		if table == inWallets {
			out := make(map[string]any, len(v))
			for k, x := range v {
				out[t.text("wallets", k)] = x
			}
			return out
		}
	}
	return v
}

func (t *translation) walk(v any) any {
	switch v := v.(type) {
	case []any:
		for i := range v {
			v[i] = t.walk(v[i])
		}
	case map[string]any:
		for k, x := range v {
			table, ok := routeIDs[t.route][k]
			if !ok {
				table = bodyIDs[k]
			}
			if t.route == routeBulk && k == "value" {
				field, _ := v["field"].(string)
				table = bulkIDs[field]
			}
			if table != "" {
				v[k] = t.field(table, x)
			} else {
				v[k] = t.walk(x)
			}
		}
	}
	return v
}

// readBody reads a body for translation.call, before the database is held.
func readBody(body []byte) any {
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber() // a float64 would do up to 2^53, and not write it the same
	var v any
	if dec.Decode(&v) != nil {
		return nil
	}
	return v
}

// call translates a request, of which v is the body as read and token names what
// it undoes. One that names nothing of the phone's keeps its body to the byte;
// what is no JSON is for the handler to refuse.
func (t *translation) call(c call, body []byte, v any, token string) (call, error) {
	t.route = c.route
	want := strings.Split(c.route, "/")[1:]
	for i, param := range want {
		if table := pathIDs[param]; table != "" {
			_, _ = t.row(table, c.ids[param])
			c.dropped = c.dropped || t.adopted[phoneRow{table, c.ids[param]}] && slices.Contains(endsRow, c.route)
			c.ids[param] = t.id(table, c.ids[param])
			c.path[i] = strconv.FormatInt(c.ids[param], 10)
		}
	}
	for key, table := range queryKeys[c.route] {
		if v := c.query.Get(key); v != "" && table != "" {
			c.query.Set(key, t.text(table, v))
		}
	}
	if c.route == routeUndoMerge {
		token = c.query.Get("token")
	}
	if (c.route == routeUndoMerge || c.route == routeUndoClean) && token != "" {
		var err error
		if c.token, c.last, err = t.undoes(c, token); err != nil {
			return c, err
		}
		if c.route == routeUndoMerge {
			c.query.Set("token", c.token)
		}
	}
	c.body = body
	t.gather = map[string][]int64{}
	v = t.walk(v)
	for table, ids := range t.gather {
		t.load(table, ids)
	}
	c.adopted = c.route == routeCleanup && slices.ContainsFunc(t.gather["payees"], func(n int64) bool { return t.adopted[phoneRow{"payees", n}] })
	t.gather, t.changed = nil, false
	if v = t.walk(v); t.changed && len(t.missing) == 0 {
		var err error
		if c.body, err = writeBody(v); err != nil {
			return c, err
		}
	}
	return c, t.err
}

// undoes finds what a phone's token names, and says what names the last one
// here. A token nobody here knows is of one that did not run.
func (t *translation) undoes(c call, token string) (server, last string, err error) {
	if wallet := c.ids["{walletId}"]; c.route == routeUndoClean {
		var row db.PayeeCleanup
		row, err = t.q.GetPayeeCleanup(t.ctx, wallet)
		last = row.CreatedAt
	} else {
		var row db.TransactionMerge
		row, err = t.q.GetTransactionMerge(t.ctx, wallet)
		var undo struct {
			Token string `json:"token"`
		}
		_ = json.Unmarshal([]byte(row.Undo), &undo)
		last = undo.Token
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", "", err
	}
	to, err := t.q.GetSyncToken(t.ctx, db.GetSyncTokenParams{PhoneID: t.phone, PhoneToken: sql.NullString{String: token, Valid: true}})
	switch {
	case err == nil:
		return to.String, last, nil
	case !errors.Is(err, sql.ErrNoRows):
		return "", "", err
	case last != token:
		t.missing = append(t.missing, token)
	}
	return token, last, nil
}

// knownProfile says whether a profile's body has only its fields, letter by
// letter. The handler takes "Preferences" for preferences, which would pass by
// pickPreferences and replace them all.
func knownProfile(v any) bool {
	in, _ := v.(map[string]any)
	for k := range in {
		if !slices.Contains([]string{"locale", "theme", "preferences", "preferencesRevision"}, k) {
			return false
		}
	}
	return true
}

// pickPreferences leaves in a profile's body the preferences the user changed,
// by their keys, or says that it cannot tell which those are.
func pickPreferences(v any, keys []string) bool {
	in, _ := v.(map[string]any)
	prefs, sent := in["preferences"]
	if !sent {
		return true
	}
	picked, ok := prefs.(map[string]any)
	changed := make(map[string]bool, len(keys))
	for _, k := range keys {
		changed[k] = true
	}
	maps.DeleteFunc(picked, func(k string, _ any) bool { return !changed[k] })
	return ok && keys != nil
}

// putPreferences puts the picked preferences in those the user has now. A key
// that the phone no longer had goes. One kept for each wallet (PER_ENTRY in the
// web's preferences.ts) holds dates, and the later one stays. The revision was
// the phone's: the server's own has moved, or is the same by accident.
func putPreferences(body []byte, keys []string, now string) ([]byte, error) {
	in, _ := readBody(body).(map[string]any)
	if in == nil {
		return body, nil // for the handler to refuse
	}
	delete(in, "preferencesRevision")
	picked, sent := in["preferences"].(map[string]any)
	if !sent {
		return writeBody(in)
	}
	all, _ := readBody([]byte(now)).(map[string]any)
	if all == nil {
		all = map[string]any{}
	}
	for _, k := range keys {
		if routeIDs[routeProfile][k] == inWallets {
			mine, _ := picked[k].(map[string]any)
			theirs, _ := all[k].(map[string]any)
			for wallet, at := range theirs {
				was, _ := at.(string)
				if is, _ := mine[wallet].(string); mine != nil && was > is {
					mine[wallet] = at
				}
			}
			if mine != nil {
				all[k] = mine
			}
			continue
		}
		if v, ok := picked[k]; ok {
			all[k] = v
		} else {
			delete(all, k)
		}
	}
	in["preferences"] = all
	return writeBody(in)
}

func writeBody(v any) ([]byte, error) {
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return out.Bytes(), err
}
