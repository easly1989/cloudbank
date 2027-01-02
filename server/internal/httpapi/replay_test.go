package httpapi

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/store"
)

// The requests of a linked phone (#986), tried with a phone that is what the app
// is: this server again, on a copy of the database, with ids of its own.

type obj = map[string]any

func sqlAll(t *testing.T, d *sql.DB, q string, args ...any) []obj {
	t.Helper()
	rows, err := d.QueryContext(t.Context(), q, args...)
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	defer func() { _ = rows.Close() }()
	cols, _ := rows.Columns()
	var out []obj
	for rows.Next() {
		vals, ptrs := make([]any, len(cols)), make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		row := obj{}
		for i, c := range cols {
			if b, ok := vals[i].([]byte); ok {
				vals[i] = string(b)
			}
			row[c] = vals[i]
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func sqlExec(t *testing.T, d *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.ExecContext(t.Context(), q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func sqlInt(t *testing.T, c *testClient, q string, args ...any) int64 {
	t.Helper()
	rows := sqlAll(t, c.st.Read(), q, args...)
	if len(rows) != 1 {
		t.Fatalf("%s: %d rows", q, len(rows))
	}
	for _, v := range rows[0] {
		n, _ := v.(int64)
		return n
	}
	return 0
}

// twin is another server on a copy of c's database and files, with the same
// sessions.
func (c *testClient) twin() *testClient {
	c.t.Helper()
	dir := c.t.TempDir()
	if err := c.st.Backup(c.t.Context(), filepath.Join(dir, "cloudbank.db")); err != nil {
		c.t.Fatal(err)
	}
	if err := os.CopyFS(filepath.Join(dir, "attachments"), os.DirFS(filepath.Join(c.dir, "attachments"))); err != nil && !os.IsNotExist(err) {
		c.t.Fatal(err)
	}
	n := openTestAPI(c.t, dir)
	n.hc = c.hc
	return n
}

// recorder is a server that writes down what it is asked, as the app does.
type recorder struct {
	*testClient
	queue []replayRequest
	n     int
}

// phone is a copy of c that gives its rows ids of a phone's own.
func (c *testClient) phone() *recorder {
	c.t.Helper()
	p := &recorder{testClient: c.twin()}
	for _, r := range sqlAll(c.t, p.st.Read(), `SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'`) {
		if first := appsync.Block(r["name"].(string)); first > 0 {
			p.setSequence(r["name"].(string), first-1)
		}
	}
	return p
}

func (p *recorder) setSequence(table string, last int64) {
	p.t.Helper()
	sqlExec(p.t, p.st.Write(), `DELETE FROM sqlite_sequence WHERE name = ?`, table)
	sqlExec(p.t, p.st.Write(), `INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`, table, last)
}

// online sends a recorded request as the web app would.
func (c *testClient) online(q replayRequest) (int, obj) {
	c.t.Helper()
	var resp *http.Response
	if q.File != nil {
		var in struct {
			TransactionID int64 `json:"transactionId"`
		}
		_ = json.Unmarshal(q.Body, &in)
		wid, _ := strconv.ParseInt(strings.Split(q.Path, "/")[4], 10, 64)
		resp = uploadAttachment(c.t, c, wid, in.TransactionID, q.File.Name, q.File.Type, q.File.Data)
	} else {
		req, err := http.NewRequest(q.Method, c.base+q.Path, bytes.NewReader(q.Body))
		if err != nil {
			c.t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Requested-With", "XMLHttpRequest")
		if resp, err = c.hc.Do(req); err != nil {
			c.t.Fatal(err)
		}
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(resp.Body)
	out := obj{}
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

var schedulePath = regexp.MustCompile(`/schedules/(\d+)/(?:post|skip)$`)

// record answers a request here and writes it down with what goes with it.
func (p *recorder) record(q *replayRequest) (int, obj) {
	p.t.Helper()
	if m := schedulePath.FindStringSubmatch(q.Path); m != nil {
		for _, r := range sqlAll(p.t, p.st.Read(), `SELECT next_due FROM schedules WHERE id = ?`, m[1]) {
			q.NextDue = r["next_due"].(string)
		}
	}
	if strings.HasSuffix(q.Path, "/payees/cleanup") && q.Method == http.MethodDelete {
		for _, r := range sqlAll(p.t, p.st.Read(), `SELECT created_at FROM payee_cleanups WHERE wallet_id = ?`, strings.Split(q.Path, "/")[4]) {
			q.Token = r["created_at"].(string)
		}
	}
	if strings.HasSuffix(q.Path, "/auth/me") {
		q.PreferenceKeys = p.changedPreferences(q.Body)
	}
	from := sqlInt(p.t, p.testClient, `SELECT seq FROM sync_state`)
	status, out := p.online(*q)
	if status >= 400 {
		return status, out
	}
	q.Created = nil
	for _, r := range sqlAll(p.t, p.st.Read(), `SELECT tbl, row_id FROM sync_changes WHERE created > ? AND deleted = 0 AND tbl NOT IN ('splits', 'template_splits') ORDER BY tbl, row_id`, from) {
		m := madeRow{Table: r["tbl"].(string), ID: r["row_id"].(int64)}
		if col, ok := map[string]string{"payees": "name, 0", "tags": "name, 0", "categories": "name, COALESCE(parent_id, 0)", "currencies": "iso_code, 0", "goal_contributions": "date, 0"}[m.Table]; ok {
			if err := p.st.Read().QueryRow(`SELECT `+col+` FROM `+m.Table+` WHERE id = ?`, m.ID).Scan(&m.Name, &m.ParentID); err != nil {
				p.t.Fatal(err)
			}
		}
		q.Created = append(q.Created, m)
	}
	if strings.HasSuffix(q.Path, "/transactions/merge") {
		q.Token, _ = out["token"].(string)
	}
	if strings.HasSuffix(q.Path, "/payees/cleanup") && q.Method == http.MethodPost {
		q.Token, _ = out["createdAt"].(string)
	}
	return status, out
}

// changedPreferences are the keys a save of the preferences changes.
func (p *recorder) changedPreferences(body []byte) []string {
	p.t.Helper()
	var was, in struct{ Preferences map[string]json.RawMessage }
	_ = json.Unmarshal(body, &in)
	var now string
	if err := p.st.Read().QueryRow(`SELECT preferences FROM users WHERE id = 1`).Scan(&now); err != nil {
		p.t.Fatal(err)
	}
	_ = json.Unmarshal([]byte(now), &was.Preferences)
	keys := []string{}
	for k, v := range in.Preferences {
		if string(was.Preferences[k]) != string(v) {
			keys = append(keys, k)
		}
	}
	for k := range was.Preferences {
		if _, ok := in.Preferences[k]; !ok {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	return keys
}

// send is a request of the user's that has to succeed, and the id it answers.
func (p *recorder) send(method, path string, body any) int64 {
	p.t.Helper()
	q := replayRequest{Method: method, Path: "/api/v1" + path}
	if body != nil {
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false) // as JSON.stringify
		_ = enc.Encode(body)
		q.Body = bytes.TrimSpace(b.Bytes())
	}
	return p.add(q)
}

func (p *recorder) add(q replayRequest) int64 {
	p.t.Helper()
	p.n++
	q.ID = fmt.Sprintf("%s-%d", p.t.Name(), p.n)
	status, out := p.record(&q)
	if status >= 400 {
		p.t.Fatalf("%s %s %s = %d %v", q.Method, q.Path, q.Body, status, out)
	}
	p.queue = append(p.queue, q)
	id, _ := out["id"].(float64)
	return int64(id)
}

// upload attaches a file.
func (p *recorder) upload(wallet, txn int64, name string, data []byte) int64 {
	p.t.Helper()
	body, _ := json.Marshal(obj{"transactionId": txn})
	return p.add(replayRequest{
		Method: http.MethodPost, Path: fmt.Sprintf("/api/v1/wallets/%d/attachments", wallet), Body: body,
		File: &replayFile{Name: name, Type: "text/plain", Data: data},
	})
}

// link is a phone of the user of c, linked: its credential.
func link(t *testing.T, c *testClient) string {
	t.Helper()
	_, out := app(t, c, http.MethodPost, appSyncPath+"/link", "", obj{"code": linkCode(t, c, "Pixel 8"), "verifier": testVerifier})
	credential, _ := out["credential"].(string)
	if credential == "" {
		t.Fatalf("link = %v", out)
	}
	return credential
}

func syncPath(path string) string {
	return fmt.Sprintf("%s%s?syncVersion=%d", appSyncPath, path, appsync.Version)
}

// cursor is a phone's that has everything.
func cursor(t *testing.T, c *testClient, credential string) string {
	t.Helper()
	status, out := app(t, c, http.MethodGet, syncPath("/changes"), credential, nil)
	s, _ := out["cursor"].(string)
	if status != http.StatusOK || s == "" {
		t.Fatalf("changes = %d %v", status, out)
	}
	return s
}

func replayStatus(t *testing.T, c *testClient, credential string, body any) (int, obj, []replayResult) {
	t.Helper()
	status, out := app(t, c, http.MethodPost, syncPath("/replay"), credential, body)
	var res []replayResult
	raw, _ := json.Marshal(out["results"])
	_ = json.Unmarshal(raw, &res)
	return status, out, res
}

func replay(t *testing.T, c *testClient, credential, cursor string, reqs ...replayRequest) []replayResult {
	t.Helper()
	status, out, res := replayStatus(t, c, credential, obj{"cursor": cursor, "requests": reqs})
	if status != http.StatusOK || len(res) != len(reqs) {
		t.Fatalf("replay = %d %v, %d results for %d requests", status, out, len(res), len(reqs))
	}
	for i := range res {
		if res[i].ID != reqs[i].ID {
			t.Fatalf("result %d is about %q, not %q", i, res[i].ID, reqs[i].ID)
		}
	}
	return res
}

// allDone checks that every request ran.
func allDone(t *testing.T, reqs []replayRequest, res []replayResult) {
	t.Helper()
	for i, r := range res {
		if r.Result != replayDone {
			t.Fatalf("%s %s %s = %+v", reqs[i].Method, reqs[i].Path, reqs[i].Body, r)
		}
	}
}

var (
	// What two servers never write the same: when, and random names.
	moments  = regexp.MustCompile(`\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?`)
	tokens   = regexp.MustCompile(`"token":"[^"]*"`)
	notTwins = regexp.MustCompile(`^(sqlite_|sync_|linked_phones|phone_|sessions$|numbered_saves$)`)
)

// contents is every row of the database, but for the sync's own tables. The
// wallets' revisions are in it: a request must raise them as often as online.
func contents(t *testing.T, c *testClient) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	for _, r := range sqlAll(t, c.st.Read(), `SELECT name FROM sqlite_master WHERE type = 'table'`) {
		table := r["name"].(string)
		if notTwins.MatchString(table) {
			continue
		}
		for _, row := range sqlAll(t, c.st.Read(), `SELECT * FROM `+table) {
			delete(row, "storage_key")
			out[table] = append(out[table], tokens.ReplaceAllString(moments.ReplaceAllString(fmt.Sprint(row), "T"), "TOKEN"))
		}
		slices.Sort(out[table])
	}
	if bad := sqlAll(t, c.st.Read(), `SELECT * FROM pragma_foreign_key_check`); len(bad) > 0 {
		t.Errorf("dangling references: %v", bad)
	}
	return out
}

func sameContents(t *testing.T, what string, got, want map[string][]string) {
	t.Helper()
	for _, table := range slices.Sorted(maps.Keys(want)) {
		if !slices.Equal(got[table], want[table]) {
			t.Errorf("%s: %s\n  has  %.1500v\n  want %.1500v", what, table, got[table], want[table])
		}
	}
	for table, rows := range got {
		if len(want[table]) == 0 && len(rows) > 0 {
			t.Errorf("%s: %s has %v, want nothing", what, table, rows)
		}
	}
}

// files counts the attachments' files.
func files(t *testing.T, c *testClient) int {
	t.Helper()
	n := 0
	if err := filepath.WalkDir(filepath.Join(c.dir, "attachments"), func(_ string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			n++
		}
		return err
	}); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return n
}

// mirror is a phone's copy, made of nothing but what the routes send.
type mirror struct {
	t          *testing.T
	st         *store.Store
	c          *testClient
	credential string
	user       int64
	cursor     string
	has        map[int64]bool // wallets it has whole
}

func newMirror(t *testing.T, c *testClient, credential string, user int64) *mirror {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &mirror{t: t, st: st, c: c, credential: credential, user: user, has: map[int64]bool{}}
}

type syncAnswer struct {
	Cursor, Next string
	More         bool
	Wallets      []int64
	Tables       map[string][][]any
	Deleted      map[string][]int64
	Checks       map[string]appsync.Sum
}

func (m *mirror) ask(path, query string) syncAnswer {
	m.t.Helper()
	req, _ := http.NewRequest(http.MethodGet, m.c.base+syncPath(path)+"&cursor="+url.QueryEscape(m.cursor)+query, nil)
	req.Header.Set("Authorization", "Bearer "+m.credential)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		m.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var out syncAnswer
	dec := json.NewDecoder(resp.Body)
	dec.UseNumber()
	if err := dec.Decode(&out); err != nil || resp.StatusCode != http.StatusOK {
		m.t.Fatalf("%s = %d, %v", path, resp.StatusCode, err)
	}
	m.cursor = out.Cursor
	return out
}

// pull brings the copy up to date and compares its sums with what the server
// says that the user sees.
func (m *mirror) pull() {
	m.t.Helper()
	for {
		out := m.ask("/changes", "&check=true")
		m.apply(out)
		whole := !out.More
		for _, w := range out.Wallets {
			for after := ""; !m.has[w]; whole = false {
				page := m.ask("/copy", fmt.Sprintf("&wallet=%d&after=%s", w, url.QueryEscape(after)))
				m.apply(page)
				after = page.Next
				m.has[w] = after == ""
			}
		}
		if !whole {
			continue
		}
		got, err := appsync.Sums(m.t.Context(), m.st.Read(), m.user)
		if err != nil {
			m.t.Fatal(err)
		}
		if !maps.Equal(got, out.Checks) {
			m.t.Errorf("the copy's sums differ\n  phone  %v\n  server %v", got, out.Checks)
		}
		return
	}
}

// apply puts an answer in the copy: each record goes with all it had, then
// comes back as it is now.
func (m *mirror) apply(out syncAnswer) {
	m.t.Helper()
	conn, err := m.st.Write().Conn(m.t.Context())
	if err != nil {
		m.t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	exec := func(q string, args ...any) {
		m.t.Helper()
		if _, err := conn.ExecContext(m.t.Context(), q, args...); err != nil {
			m.t.Fatalf("mirror: %s %v: %v", q, args, err)
		}
	}
	exec(`PRAGMA foreign_keys = OFF`)
	exec(`BEGIN`)
	for _, r := range out.Tables["users"] {
		exec(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, '') ON CONFLICT (id) DO UPDATE SET username = excluded.username`, r...)
	}
	for _, tbl := range appsync.Tables {
		if tbl.Wallet == "" {
			continue
		}
		ids := slices.Clone(out.Deleted[tbl.Record])
		for _, r := range out.Tables[tbl.Record] {
			n, _ := r[0].(json.Number).Int64()
			ids = append(ids, n)
		}
		list, _ := json.Marshal(ids)
		exec(`DELETE FROM `+tbl.Name+` WHERE `+tbl.By+` IN (SELECT value FROM json_each(?))`, string(list))
	}
	for _, tbl := range appsync.Tables {
		cols, extra := tbl.Columns, ""
		if tbl.Name == "attachments" {
			cols, extra = cols+", storage_key", ", ''"
		}
		for _, r := range out.Tables[tbl.Name] {
			for i, v := range r {
				if n, ok := v.(json.Number); ok {
					if r[i], err = n.Int64(); err != nil {
						r[i], _ = n.Float64()
					}
				}
			}
			marks := "?" + strings.Repeat(", ?", len(r)-1)
			switch {
			case tbl.Name == "user_profile":
				exec(`UPDATE users SET (`+cols+`) = (`+marks+`) WHERE id = ?`, append(r, m.user)...)
			case tbl.Wallet != "":
				exec(`INSERT OR REPLACE INTO `+tbl.Name+` (`+cols+`) VALUES (`+marks+extra+`)`, r...)
			}
		}
	}
	exec(`COMMIT`)
	exec(`PRAGMA foreign_keys = ON`)
}
