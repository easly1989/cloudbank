package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/appsync"
	"github.com/easly1989/cloudbank/server/internal/currency"
)

// What the reviews of the replay found (#986), each as the case that showed it.

// said is what a result comes to, in one line.
func said(r replayResult) string {
	out := r.Result
	if r.Code != "" {
		out += " " + r.Code
	}
	if r.Adopted {
		out += " adopted"
	}
	if r.Dropped {
		out += " dropped"
	}
	if r.WaitingFor != nil {
		out += " " + strings.Join(r.WaitingFor, ",")
	}
	return out
}

func answers(t *testing.T, res []replayResult, want ...string) {
	t.Helper()
	for i, r := range res {
		if said(r) != want[i] {
			t.Errorf("result %d = %+v, want %s", i, r, want[i])
		}
	}
}

// strangers are a wallet of the admin's and giulia, who is no member of it.
func strangers(t *testing.T) (admin, giulia *recorder, secret int64) {
	t.Helper()
	skipInOps(t)
	base := seedBase(t)
	status(t, base, http.MethodPost, "/api/v1/admin/users", obj{"username": "giulia", "password": "supersecret"})
	g := base.fork()
	status(t, g, http.MethodPost, "/api/v1/auth/login", obj{"username": "giulia", "password": "supersecret"})
	admin = &recorder{testClient: base}
	return admin, &recorder{testClient: g}, admin.send("POST", "/wallets", obj{"title": "Admin's", "baseCurrency": "EUR"})
}

func TestReplayAdoptsOnlyWhatItsRouteMakes(t *testing.T) {
	t.Parallel()
	admin, giulia, secret := strangers(t)
	hers := fmt.Sprintf("/wallets/%d", giulia.send("POST", "/wallets", obj{"title": "G", "baseCurrency": "EUR"}))
	cat := giulia.send("POST", hers+"/categories", obj{"name": "Mine"})
	giulia.send("POST", hers+"/payees", obj{"name": "Dup"})
	victim := admin.send("POST", fmt.Sprintf("/wallets/%d/payees", secret), obj{"name": "Doctor"})
	admin.setSequence("tags", victim-1)
	if tag := giulia.send("POST", hers+"/tags", obj{"name": "t"}); tag != victim {
		t.Fatalf("tag %d, payee %d", tag, victim)
	}
	credential := link(t, giulia.testClient)
	q := replayRequest{ID: "x", Method: "POST", Path: "/api/v1" + hers + "/payees", Body: fmt.Appendf(nil, `{"name":"Dup","defaultCategoryId":%d,"defaultPaymentMode":7}`, cat)}
	before := contents(t, admin.testClient)
	for i, made := range [][]madeRow{
		{{Table: "tags", ID: appsync.Block("tags"), Name: "t"}},
		{{Table: "payees", ID: appsync.Block("payees"), Name: "Dup"}, {Table: "tags", ID: appsync.Block("tags"), Name: "t"}},
		nil,
	} {
		q.ID, q.Created = fmt.Sprint(i), made
		answers(t, replay(t, giulia.testClient, credential, cursor(t, giulia.testClient, credential), q), "refused duplicate")
	}
	sameContents(t, "refused", contents(t, admin.testClient), before)
}

// Whatever is there, someone who is no member gets what the handler says of a
// wallet that is not.
func TestReplayTellsAStrangerNothing(t *testing.T) {
	t.Parallel()
	admin, giulia, secret := strangers(t)
	w := fmt.Sprintf("/wallets/%d", secret)
	landlord := admin.send("POST", w+"/payees", obj{"name": "Landlord"})
	acc := admin.send("POST", w+"/accounts", obj{"name": "S", "type": "cash"})
	tpl := admin.send("POST", w+"/templates", obj{"name": "Rent", "accountId": acc, "amount": -5, "payeeId": landlord})
	plan := admin.send("POST", w+"/schedules", obj{"templateId": tpl, "unit": "month", "everyN": 1, "nextDue": "2027-03-14"})
	admin.send("POST", w+"/payees/cleanup", obj{"groups": []obj{{"name": "L", "payeeIds": []int64{landlord}}}})
	credential := link(t, giulia.testClient)
	local := appsync.Block("transactions")
	for i, q := range []replayRequest{
		{Method: "POST", Path: fmt.Sprintf("%s/schedules/%d/post", w, plan), NextDue: "2000-01-01"},
		{Method: "POST", Path: fmt.Sprintf("%s/schedules/%d/skip", w, plan), NextDue: "2027-03-14"},
		{Method: "POST", Path: fmt.Sprintf("%s/schedules/%d/skip", w, plan+1), NextDue: "2000-01-01"},
		{Method: "POST", Path: w + "/transactions/bulk-delete", Body: []byte(`{"ids":[999]}`)},
		{Method: "POST", Path: w + "/transactions/bulk-delete", Body: fmt.Appendf(nil, `{"ids":[%d]}`, local)},
		{Method: "DELETE", Path: w + "/transactions/merge?token=abc"},
		{Method: "DELETE", Path: w + "/payees/cleanup", Token: "2026-01-01T00:00:00.000Z"},
		{Method: "DELETE", Path: w + "/payees/cleanup"},
		{Method: "POST", Path: w + "/payees", Body: []byte(`{"name":"L"}`), Created: []madeRow{{Table: "payees", ID: appsync.Block("payees"), Name: "L"}}},
		{Method: "POST", Path: "/wallets/999/payees", Body: []byte(`{"name":"L"}`)},
	} {
		q.ID, q.Path = fmt.Sprint(i), "/api/v1"+q.Path
		res := replay(t, giulia.testClient, credential, cursor(t, giulia.testClient, credential), q)[0]
		res.ID = ""
		if want := refusal(http.StatusNotFound, "not_found", "wallet not found"); fmt.Sprint(res) != fmt.Sprint(want) {
			t.Errorf("%s %s = %+v, want %+v", q.Method, q.Path, res, want)
		}
	}
}

// A request that names thousands of numbers, or made thousands of rows, holds
// the database for a moment. These took from 6 seconds to over a minute.
func TestReplayLargeRequests(t *testing.T) {
	skipInOps(t)
	c := seedBase(t)
	sqlExec(t, c.st.Write(), `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO payees (wallet_id, name) SELECT 1, 'p' || i FROM n`)
	credential := link(t, c)
	at := cursor(t, c, credential)
	ids := func(n int, more string) []byte {
		list := make([]int64, n)
		for i := range list {
			list[i] = appsync.Block("transactions") + int64(i)
		}
		body, _ := json.Marshal(obj{"ids": list, "x": more})
		return body
	}
	made := func(n int) []madeRow {
		rows := make([]madeRow, n)
		for i := range rows {
			rows[i] = madeRow{Table: "payees", ID: appsync.Block("payees") + int64(i), Name: "Market"}
		}
		return rows
	}
	bulk := "/api/v1/wallets/1/transactions/bulk-delete"
	var report strings.Builder
	for i := range 55_000 {
		fmt.Fprintf(&report, "%d,", appsync.Block("accounts")+int64(i))
	}
	unknown := replayRequest{ID: "unknown", Method: "POST", Path: "/api/v1/wallets/1/dashboard/pins", Body: fmt.Appendf(nil, `{"kind":"report","report":"acc=%s"}`, report.String())}
	if len(unknown.Body) > maxJSONBody {
		t.Fatalf("a body of %d bytes", len(unknown.Body))
	}
	many := replayRequest{ID: "many", Method: "POST", Path: "/api/v1/wallets/1/payees", Body: []byte(`{"name":"New"}`), Created: made(4000)}
	// What a slow machine takes is told by a small one: they take some 30 times as
	// long, and took over a thousand times.
	start := time.Now()
	replay(t, c, credential, at, replayRequest{ID: "one", Method: "POST", Path: "/api/v1/wallets/1/payees", Body: []byte(`{"name":"One"}`), Created: []madeRow{{Table: "payees", ID: appsync.Block("payees") + 9999, Name: "Market"}}})
	limit := max(3*time.Second, 300*time.Since(start))
	start = time.Now()
	res := replay(t, c, credential, at, unknown, many)
	if took := time.Since(start); took > limit {
		t.Errorf("they took %v, over %v", took, limit)
	}
	if len(res[0].WaitingFor) != maxMissing || res[1].Result != replayDone || len(res[1].Rows) != 4000 {
		t.Errorf("%d numbers waited for, %s with %d rows", len(res[0].WaitingFor), said(res[1]), len(res[1].Rows))
	}
	at = cursor(t, c, credential)
	answers(t, replay(t, c, credential, at,
		replayRequest{ID: "a", Method: "POST", Path: bulk, Body: ids(1, strings.Repeat("x", maxJSONBody))},
		replayRequest{ID: "b", Method: "POST", Path: bulk, Body: ids(maxReplayList+1, "")},
		replayRequest{ID: "c", Method: "POST", Path: "/api/v1/wallets/1/tags", Body: []byte(`{"name":"t"}`), Created: made(maxReplayCreated + 1)},
		replayRequest{ID: "d", Method: "POST", Path: "/api/v1/wallets/1/import/commit", Body: fmt.Appendf(nil, `{"accountId":1,"rows":[{"tags":[%s"x"]}]}`, strings.Repeat(`"x",`, maxReplayList))},
	), "refused too_large", "refused too_large", "refused too_large", "refused too_large")

	// What fits goes on: a bulk edit of so many, and an import of more rows.
	res = replay(t, c, credential, at, replayRequest{ID: "e", Method: "POST", Path: bulk, Body: ids(maxReplayList, "")})
	if res[0].Result != replayWaiting {
		t.Errorf("a list that fits = %s", said(res[0]))
	}
	rows := strings.Repeat(`{"date":"2026-03-01","amount":-1,"payee":"Market"},`, maxReplayList+1)
	into := replayRequest{ID: "f", Method: "POST", Path: "/api/v1/wallets/1/import/commit", Body: fmt.Appendf(nil, `{"accountId":1,"rows":[%s]}`, strings.TrimSuffix(rows, ","))}
	for i := range maxReplayList + 1 {
		into.Created = append(into.Created, madeRow{Table: "transactions", ID: appsync.Block("transactions") + int64(i)})
	}
	allDone(t, []replayRequest{into}, replay(t, c, credential, at, into))
}

// Large batches are in memory two at a time, and one for each user; the ordinary
// ones do not wait for them, and one that falls silent gives up its place.
func TestReplayLargeBatchesTakeTurns(t *testing.T) {
	t.Parallel()
	admin, giulia, _ := strangers(t)
	c := admin.testClient
	hers, theirs := link(t, c), link(t, giulia.testClient)
	at := cursor(t, c, hers)
	batch := func(size int) io.Reader {
		body, _ := json.Marshal(obj{"cursor": at, "requests": []obj{{"id": "x", "method": "POST", "path": "/nope", "body": strings.Repeat("a", size)}}})
		return bytes.NewReader(body)
	}
	large := func() io.Reader { return batch(2 << 20) }
	unsized := func(r io.Reader) io.Reader { return io.MultiReader(r) }
	var length int64 // of a body that http does not know the length of
	send := func(credential string, body io.Reader) int {
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
		defer cancel()
		if c, ok := body.(io.Closer); ok { // Do waits for a body that says nothing
			defer context.AfterFunc(ctx, func() { _ = c.Close() })()
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, c.base+syncPath("/replay"), body)
		if length > 0 {
			req.ContentLength = length
		}
		req.Header.Set("Authorization", "Bearer "+credential)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0
		}
		defer func() { _ = resp.Body.Close() }()
		var out obj
		_ = json.NewDecoder(resp.Body).Decode(&out)
		if want := map[int]string{http.StatusTooManyRequests: "replay_busy", http.StatusRequestTimeout: "too_slow"}[resp.StatusCode]; want != "" && codeOf(out) != want || strings.Contains(fmt.Sprint(out), "127.0.0.1") {
			t.Errorf("%d = %v", resp.StatusCode, out)
		}
		return resp.StatusCode
	}
	expect := func(what string, got, want int) {
		t.Helper()
		if got != want {
			t.Errorf("%s = %d, want %d", what, got, want)
		}
	}
	// A user's place is free only some moments after the answer.
	settled := func() {
		t.Helper()
		end := time.Now().Add(time.Minute)
		for busy := true; busy; time.Sleep(time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("the place is never free")
			}
			busy = false
			c.replay.sending.Range(func(any, any) bool { busy = true; return false })
		}
	}

	c.replay.idle = 50 * time.Millisecond
	c.replay.large <- struct{}{}
	c.replay.large <- struct{}{}
	expect("one of no said length, with no place", send(hers, unsized(batch(1))), http.StatusTooManyRequests)
	expect("a small one, with no place", send(hers, batch(1)), http.StatusOK)
	settled()
	silent, w := io.Pipe()
	expect("a silent one, with no place", send(hers, silent), http.StatusTooManyRequests)
	_ = w.Close()
	<-c.replay.large
	<-c.replay.large
	c.replay.idle = time.Hour
	for range 3 { // each gives its place back
		settled()
		expect("a large one", send(hers, large()), http.StatusOK)
	}

	settled()
	stalled, w := io.Pipe()
	ended := make(chan int)
	go func() { ended <- send(hers, stalled) }()
	for end := time.Now().Add(time.Minute); len(c.replay.large) == 0; {
		if time.Now().After(end) {
			t.Fatal("the stalled one never gets a place")
		}
		time.Sleep(time.Millisecond)
	}
	expect("a second of the same user", send(hers, unsized(batch(1))), http.StatusTooManyRequests)
	expect("one of another", send(theirs, large()), http.StatusOK)
	expect("places taken", len(c.replay.large), 1)
	_ = w.CloseWithError(io.ErrUnexpectedEOF) // the connection is lost
	<-ended
	again := 0
	for end := time.Now().Add(10 * time.Second); again != http.StatusOK && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		again = send(hers, unsized(batch(1)))
	}
	expect("sent again shortly", again, http.StatusOK)

	for what, limit := range map[string]*time.Duration{"a silent one": &c.replay.idle, "one that takes for ever": &c.replay.arrive} {
		was := *limit
		*limit = 50 * time.Millisecond
		settled()
		silent, w := io.Pipe()
		expect(what, send(hers, silent), http.StatusRequestTimeout)
		expect("places taken", len(c.replay.large), 0)
		_ = w.Close()
		*limit = was
	}

	settled()
	c.replay.idle, length = 50*time.Millisecond, 2<<20
	short, w := io.Pipe()
	go func() { _, _ = w.Write(bytes.Repeat([]byte(" "), 2<<20-1000)) }()
	expect("one that stops short of its length", send(hers, short), http.StatusRequestTimeout)
	_ = w.Close()
}

// What is not a batch is refused in our own words, not in those of the reader.
func TestReplayRefusesInItsOwnWords(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	for _, body := range []any{"x", obj{"requests": 1}, obj{"requests": []obj{{"id": 1}}}, obj{"requests": []obj{{"id": "a", "file": obj{"data": "?"}}}}, obj{"nope": 1}} {
		status, out, _ := replayStatus(t, c, credential, body)
		if text := fmt.Sprint(out); status != http.StatusBadRequest || codeOf(out) != "invalid" || !strings.Contains(text, "not written as described") || strings.Contains(text, "json") {
			t.Errorf("%v = %d %s", body, status, text)
		}
	}
}

// replayWriter looks at what goes on while an answer is written.
type replayWriter struct {
	*httptest.ResponseRecorder
	limit    time.Time
	noLimit  bool
	inMemory func() int
	taken    int
}

func (w *replayWriter) SetReadDeadline(time.Time) error    { return nil }
func (w *replayWriter) SetWriteDeadline(t time.Time) error { w.limit = t; return nil }
func (w *replayWriter) look() {
	w.noLimit = w.noLimit || w.limit.IsZero()
	w.taken += w.inMemory()
}

func (w *replayWriter) Write(p []byte) (int, error) {
	w.look()
	return w.ResponseRecorder.Write(p)
}

func (w *replayWriter) Flush() {
	w.look()
	w.ResponseRecorder.Flush()
}

type ratesFunc func()

func (f ratesFunc) Latest(context.Context, string) (map[string]float64, string, error) {
	f()
	return map[string]float64{"USD": 2}, "2026-06-18", nil
}

// The place goes back as soon as the batch has run: neither the rates nor a
// phone that does not read its answer keep it, and the answer has a time limit.
func TestReplayAnswersWithoutItsPlace(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone := c.phone()
	phone.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	asked, taken := 0, 0
	h := &appSyncHandlers{
		replay: c.replay, currencies: currency.NewService(c.st.Write()),
		rates: ratesFunc(func() { asked, taken = asked+1, taken+len(c.replay.large) }),
	}
	body, _ := json.Marshal(obj{"cursor": cursor(t, c, credential), "requests": phone.queue})
	r := httptest.NewRequest(http.MethodPost, syncPath("/replay"), bytes.NewReader(body))
	r.ContentLength = -1 // as a large one
	r.Header.Set("Authorization", "Bearer "+credential)
	w := &replayWriter{ResponseRecorder: httptest.NewRecorder(), inMemory: func() int { return len(c.replay.large) }}
	h.runReplay(w, r)
	if w.Code != http.StatusOK || asked == 0 {
		t.Fatalf("%d %s, asked for the rates %d times", w.Code, w.Body, asked)
	}
	if taken+w.taken != 0 {
		t.Errorf("places taken: %d with the rates, %d with the answer", taken, w.taken)
	}
	if w.noLimit || !w.limit.IsZero() {
		t.Errorf("an answer without a limit: %v; the limit after it: %v", w.noLimit, w.limit)
	}
}

// The preferences a request names are as limited as anything else it lists.
func TestReplayPreferenceKeys(t *testing.T) {
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	save := func(id, body string, keys ...string) replayRequest {
		return replayRequest{ID: id, Method: "PATCH", Path: "/api/v1/auth/me", Body: []byte(body), PreferenceKeys: keys}
	}
	many := make([]string, 20_000)
	prefs := obj{}
	for i := range many {
		many[i] = fmt.Sprintf("x%05d", i)
		prefs[fmt.Sprintf("y%05d", i)] = 0
	}
	sqlExec(t, c.st.Write(), `UPDATE users SET preferences = '{"keep":1}'`)
	answers(t, replay(t, c, credential, cursor(t, c, credential),
		save("many", `{"preferences":{"a":1}}`, many[:maxReplayList+1]...),
		save("many of none", `{"preferences":1}`, many[:maxReplayList+1]...),
		save("fits", `{"preferences":{"a":1}}`, many[:maxReplayList]...),
		save("another case", `{"Preferences":{"a":1}}`),
		save("a folded letter", `{"preferenceſ":{"a":1}}`, "a"),
		save("both", `{"preferences":{},"PREFERENCES":{"a":1}}`, "a"),
		save("no such field", `{"isAdmin":true}`),
	), "refused too_large", "refused too_large", "done", "refused invalid_body", "refused invalid_body", "refused invalid_body", "refused invalid_body")
	if got := fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT preferences FROM users`)[0]["preferences"]); strings.TrimSpace(got) != `{"keep":1}` {
		t.Errorf("the preferences are %s", got)
	}
	sqlExec(t, c.st.Write(), `UPDATE users SET preferences = '{"lastBackupAt":{"1":"2026-01-01","2":"2026-04-04","3":"2026-02-02"}}'`)
	answers(t, replay(t, c, credential, cursor(t, c, credential),
		save("backup", `{"preferences":{"lastBackupAt":{"1":"2026-03-01","2":"2026-01-01","4":"2026-01-04"}}}`, "lastBackupAt"),
		save("no backup", `{"preferences":{}}`, "lastBackupAt"),
	), "done", "done")
	if got := fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT preferences FROM users`)[0]["preferences"]); strings.TrimSpace(got) != `{"lastBackupAt":{"1":"2026-03-01","2":"2026-04-04","3":"2026-02-02","4":"2026-01-04"}}` {
		t.Errorf("the dates are %s", got)
	}
	start := time.Now()
	if !pickPreferences(obj{"preferences": prefs}, many) || len(prefs) != 0 {
		t.Errorf("%d are left", len(prefs))
	}
	if took := time.Since(start); took > 500*time.Millisecond {
		t.Errorf("picking took %v", took)
	}
}

// The token of a request is kept where an undo asks for it, and nowhere else.
func TestReplayKeepsOnlyTokensOfAnUndo(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	phone.send("POST", "/wallets/1/tags", obj{"name": "t"})
	phone.queue[0].Token = "x"
	phone.send("POST", "/wallets/1/transactions/merge", obj{"keepId": 1, "dropId": 2, "take": []string{}})
	phone.send("DELETE", "/wallets/1/transactions/merge?token="+phone.queue[1].Token, nil)
	web.send("DELETE", "/wallets/1/transactions/2", nil)
	tag, merge, undo := phone.queue[0], phone.queue[1], phone.queue[2]
	answers(t, replay(t, c, credential, cursor(t, c, credential), tag, merge, undo), "done", "refused not_found", "waiting "+merge.Token)
	if n := sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts WHERE phone_token = 'x'`); n != 0 {
		t.Error("the token of a tag is kept")
	}
	// Made again, of another pair, with the token it had.
	merge.ID, merge.Body = "again", json.RawMessage(`{"keepId":1,"dropId":3,"take":[]}`)
	undo.Created = []madeRow{{Table: "transactions", ID: 3}}
	answers(t, replay(t, c, credential, cursor(t, c, credential), merge, undo), "done", "done")
}

// What a large upload leaves in the temp folder goes with the request.
func TestUploadLeavesNoTempFile(t *testing.T) {
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	tmp := t.TempDir()
	for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
		t.Setenv(name, tmp)
	}
	left := func(what string) {
		t.Helper()
		if files, _ := os.ReadDir(tmp); len(files) > 0 {
			t.Errorf("%s left %d files", what, len(files))
		}
	}
	data := bytes.Repeat([]byte("x"), 5<<20)
	resp := uploadAttachment(t, c, 1, 1, "a.txt", "text/plain", data)
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	left(fmt.Sprint("an upload that answered ", resp.StatusCode))
	up := func(id string, txn int) replayRequest {
		return replayRequest{ID: id, Method: "POST", Path: "/api/v1/wallets/1/attachments", Body: fmt.Appendf(nil, `{"transactionId":%d}`, txn),
			File: &replayFile{Name: "a.txt", Type: "text/plain", Data: data}, Created: []madeRow{{Table: "attachments", ID: appsync.Block("attachments")}}}
	}
	answers(t, replay(t, c, credential, cursor(t, c, credential), up("a", 1)), "done")
	answers(t, replay(t, c, credential, cursor(t, c, credential), up("b", 999)), "refused not_found")
	left("a replay")
}

// Going online for the rates is for a member, and does not stop with the phone.
func TestReplayAsksForRates(t *testing.T) {
	t.Parallel()
	admin, giulia, _ := strangers(t)
	sqlExec(t, admin.st.Write(), `INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 2)`)
	g := giulia.testClient
	credential := link(t, g)
	phone := g.phone()
	phone.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	rate := func() string {
		return fmt.Sprint(sqlAll(t, g.st.Read(), `SELECT rate FROM currencies WHERE iso_code = 'USD'`))
	}

	// The phone hangs up while its currency is added: the rate comes anyway.
	body, _ := json.Marshal(obj{"cursor": cursor(t, g, credential), "requests": phone.queue})
	ctx, hangUp := context.WithCancel(t.Context())
	plain := g.replay.h
	g.after(func(*http.Request) {
		hangUp()
		time.Sleep(20 * time.Millisecond)
	})
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, g.base+syncPath("/replay"), bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+credential)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		_ = resp.Body.Close()
		t.Fatal("it did not hang up")
	}
	g.replay.h = plain
	made := phone.twin()
	for end := time.Now().Add(5 * time.Second); rate() == "[]" || rate() == fmt.Sprint(sqlAll(t, made.st.Read(), `SELECT 1.0 AS rate`)); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("the rate is %s", rate())
		}
	}

	sqlExec(t, admin.st.Write(), `DELETE FROM wallet_members WHERE user_id = 2`)
	admin.send("PATCH", fmt.Sprintf("/wallets/1/currencies/%d", sqlInt(t, g, `SELECT id FROM currencies WHERE iso_code = 'USD'`)), obj{"rate": 0.123})
	manual := rate()
	answers(t, replay(t, g, credential, cursor(t, g, credential), phone.queue...), "done")
	if rate() != manual {
		t.Errorf("someone who left changed the rate from %s to %s", manual, rate())
	}
}

// Only the preferences the user changed are saved, on those the server has now.
func TestReplayPreferences(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	web := &recorder{testClient: c}
	save := func(r *recorder, prefs obj) {
		r.send("PATCH", "/auth/me", obj{"preferences": prefs, "preferencesRevision": sqlInt(t, r.testClient, `SELECT preferences_rev FROM users WHERE id = 1`)})
	}
	save(web, obj{"dateFormat": "old", "gone": 1, "kept": "è<b>", "big": decoy})
	phone := c.phone()
	acc := phone.send("POST", "/wallets/1/accounts", obj{"name": "Cash", "type": "cash"})
	save(phone, obj{"dateFormat": "old", "gone": 1, "kept": "è<b>", "big": decoy, "sidebarAccountIds": []int64{acc, 1}})
	save(phone, obj{"dateFormat": "old", "kept": "è<b>", "big": decoy, "sidebarAccountIds": []int64{acc}})
	// An account that is no more, in a preference the user did not touch.
	stale := phone.queue[2]
	stale.ID = "stale"
	stale.Body = json.RawMessage(strings.Replace(string(stale.Body), `"dateFormat"`, fmt.Sprintf(`"defaultAccountId":%d,"dateFormat"`, acc+7), 1))
	// As many saves as the phone: the revisions are the same by accident.
	save(web, obj{"dateFormat": "new", "gone": 1, "kept": "è<b>", "big": decoy})
	save(web, obj{"dateFormat": "new", "gone": 1, "kept": "è<b>", "big": decoy, "views": []string{"web"}})
	m := newMirror(t, c, credential, 1)
	m.pull()
	res := replay(t, c, credential, m.cursor, append(slices.Clone(phone.queue), stale)...)
	allDone(t, append(slices.Clone(phone.queue), stale), res)
	got := fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT preferences FROM users`)[0]["preferences"])
	want := fmt.Sprintf(`{"big":%d,"dateFormat":"new","kept":"è<b>","sidebarAccountIds":[%d],"views":["web"]}`, decoy, res[0].Rows[0].Server)
	if strings.TrimSpace(got) != want {
		t.Errorf("preferences = %s\nwant %s", got, want)
	}
	m.pull()

	unsaid := phone.queue[1]
	unsaid.ID, unsaid.PreferenceKeys = "unsaid", nil
	theme := replayRequest{ID: "theme", Method: "PATCH", Path: "/api/v1/auth/me", Body: []byte(`{"theme":"dark","preferencesRevision":1}`)}
	none := replayRequest{ID: "none", Method: "PATCH", Path: "/api/v1/auth/me", Body: []byte(`{"preferences":null}`), PreferenceKeys: []string{"views"}}
	answers(t, replay(t, c, credential, cursor(t, c, credential), unsaid, theme, none), "refused no_preference_keys", "done", "refused no_preference_keys")
	if now := fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT preferences FROM users`)[0]["preferences"]); now != got || sqlInt(t, c, `SELECT COUNT(*) FROM users WHERE theme = 'dark'`) != 1 {
		t.Errorf("then they are %s", now)
	}
}

// A repeat of a goal made some days ago, or at its end when it gets here.
func TestReplayGoalRepeats(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	goal := (&recorder{testClient: c}).send("POST", "/wallets/1/goals", obj{"name": "Bike", "targetAmount": 100000})
	credential := link(t, c)
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	path := fmt.Sprintf("/api/v1/wallets/1/goals/%d", goal)
	repeats, bits := appsync.Block("goal_repeats"), appsync.Block("goal_contributions")
	repeat := func(id, method, path, date string, made ...madeRow) replayRequest {
		return replayRequest{ID: id, Method: method, Path: path, Body: fmt.Appendf(nil, `{"date":%q,"amount":5,"unit":"day","everyN":1}`, date), Created: made}
	}
	bit := func(n int64, date int) madeRow {
		return madeRow{Table: "goal_contributions", ID: bits + n, Name: day(date)}
	}
	last := repeat("ends", "POST", path+"/repeats", day(-1), madeRow{Table: "goal_repeats", ID: repeats + 1}, bit(1, -1))
	last.Body = fmt.Appendf(nil, `{"date":%q,"amount":7,"unit":"day","everyN":1,"endDate":%q}`, day(-1), day(0))
	res := replay(t, c, credential, cursor(t, c, credential),
		repeat("daily", "POST", path+"/repeats", day(-1), madeRow{Table: "goal_repeats", ID: repeats}, bit(0, -1)),
		repeat("edit", "PATCH", fmt.Sprintf("%s/repeats/%d", path, repeats), day(-2)),
		replayRequest{ID: "bit", Method: "DELETE", Path: fmt.Sprintf("%s/contributions/%d", path, bits)},
		last,
		repeat("its edit", "PATCH", fmt.Sprintf("%s/repeats/%d", path, repeats+1), day(3)),
		replayRequest{ID: "its end", Method: "DELETE", Path: fmt.Sprintf("%s/repeats/%d", path, repeats+1)},
	)
	answers(t, res, "done", "done", "done", "done", "refused not_found", "refused not_found")
	if got := fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT date, amount FROM goal_contributions ORDER BY amount, date`)); strings.Count(got, "amount:7") != 2 || strings.Count(got, "amount:5") != 4 {
		t.Errorf("contributions = %s", got)
	}
}

// A contribution is known by its date, however many the repeat added here and on
// the phone, and by then the server's own loop.
func TestReplayPairsContributionsByDate(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	base := seedBase(t)
	web := &recorder{testClient: base}
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	goal := web.send("POST", "/wallets/1/goals", obj{"name": "Bike", "targetAmount": 1000})
	repeats := fmt.Sprintf("/wallets/1/goals/%d/repeats", goal)
	daily := obj{"date": day(-2), "amount": 5, "unit": "day", "everyN": 1}
	rep := web.send("POST", repeats, daily)
	web.send("POST", repeats, obj{"date": day(-2), "amount": 8, "unit": "day", "everyN": 1}) // another one, on the same days
	credential := link(t, base)
	// until is where the loop has got to, in days from the first.
	until := func(c *testClient, done int) {
		sqlExec(t, c.st.Write(), `DELETE FROM goal_contributions WHERE date >= ?`, day(done-2))
		sqlExec(t, c.st.Write(), `UPDATE goal_repeats SET done = ?`, done)
	}
	left := func(c *testClient) string {
		return fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT date, amount FROM goal_contributions WHERE amount <> 8 ORDER BY date, amount`))
	}
	row := func(date, amount int) obj { return obj{"amount": int64(amount), "date": day(date)} }
	remove := func(p *recorder, date int) {
		id := sqlInt(t, p.testClient, fmt.Sprintf(`SELECT MAX(id) FROM goal_contributions WHERE date = '%s' AND amount <> 8`, day(date)))
		p.send("DELETE", fmt.Sprintf("/wallets/1/goals/%d/contributions/%d", goal, id), nil)
	}
	for _, tc := range []struct {
		what         string
		phone, here  int // where the loop has got to
		target       int // of the goal on the phone; here it is another
		edit         obj
		method, path string
		remove       []int
		want         []string
		left         []obj
	}{
		{"the loop did it all", 1, 3, 9999, obj{"date": day(-1), "amount": 6, "unit": "day", "everyN": 1}, "PATCH", fmt.Sprint(repeats, "/", rep), []int{-1}, []string{"done", "done"}, []obj{row(-2, 5), row(0, 5)}},
		{"the loop did a part", 1, 2, 9999, obj{"date": day(-1), "amount": 6, "unit": "day", "everyN": 1}, "PATCH", fmt.Sprint(repeats, "/", rep), []int{-1}, []string{"done", "done"}, []obj{row(-2, 5), row(0, 6)}},
		{"and not that part", 1, 2, 9999, obj{"date": day(-1), "amount": 6, "unit": "day", "everyN": 1}, "PATCH", fmt.Sprint(repeats, "/", rep), []int{0}, []string{"done", "done"}, []obj{row(-2, 5), row(-1, 5)}},
		{"one more on the same day", 1, 3, 9999, obj{"date": day(-1), "amount": 6, "unit": "day", "everyN": 2}, "PATCH", fmt.Sprint(repeats, "/", rep), []int{-1}, []string{"done", "done"}, []obj{row(-2, 5), row(-1, 5), row(0, 5)}},
		{"a goal that is reached later here", 1, 1, 900, obj{"date": day(-1), "amount": 990, "unit": "day", "everyN": 1, "untilReached": true}, "POST", repeats, []int{-1}, []string{"done", "done"}, []obj{row(-2, 5), row(0, 990)}},
		{"a goal that is reached sooner here", 1, 1, 9999, obj{"date": day(-1), "amount": 990, "unit": "day", "everyN": 1, "untilReached": true}, "POST", repeats, []int{0, -1}, []string{"done", "waiting", "done"}, []obj{row(-2, 5)}},
	} {
		s, phone := base.twin(), base.phone()
		until(phone.testClient, tc.phone)
		until(s, tc.here)
		sqlExec(t, phone.st.Write(), `UPDATE goals SET target_amount = ?`, tc.target)
		if tc.target == 900 {
			sqlExec(t, s.st.Write(), `UPDATE goals SET target_amount = 9999`)
		}
		phone.send(tc.method, tc.path, tc.edit)
		for _, date := range tc.remove {
			remove(phone, date)
		}
		res := replay(t, s, credential, cursor(t, s, credential), phone.queue...)
		for i, r := range res {
			if r.Result != tc.want[i] {
				t.Errorf("%s: %d = %+v, want %s", tc.what, i, r, tc.want[i])
			}
		}
		if got := left(s); got != fmt.Sprint(tc.left) {
			t.Errorf("%s: %s are left, want %v", tc.what, got, tc.left)
		}
	}

	// Two equal repeats: each contribution stands for one of the phone's.
	twice := web.send("POST", repeats, daily)
	phone := base.phone()
	until(phone.testClient, 1)
	for _, id := range []int64{rep, twice} {
		phone.send("PATCH", fmt.Sprint(repeats, "/", id), obj{"date": day(-1), "amount": 6, "unit": "day", "everyN": 1})
	}
	to := map[int64]int{}
	for _, r := range replay(t, base, credential, cursor(t, base, credential), phone.queue...) {
		for _, row := range r.Rows {
			to[row.Server]++
		}
	}
	if len(to) != 4 {
		t.Errorf("four contributions became %v", to)
	}
}

// The undo of a cleanup is of that cleanup, and one that cannot be is refused.
func TestReplayUndoesItsOwnCleanup(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	web := &recorder{testClient: c}
	payee := func(r *recorder, name string) int64 { return r.send("POST", "/wallets/1/payees", obj{"name": name}) }
	clean := func(r *recorder, name string, ids ...int64) {
		r.send("POST", "/wallets/1/payees/cleanup", obj{"groups": []obj{{"name": name, "payeeIds": ids}}})
	}
	kiosk := payee(web, "KIOSK 1")
	phone := c.phone()
	clean(phone, "Kiosk", kiosk)
	phone.send("DELETE", "/wallets/1/payees/cleanup", nil)
	mine, undo := phone.queue[0], phone.queue[1]
	unsaid := undo
	unsaid.ID, unsaid.Token = "unsaid", ""

	// The phone's is refused; the last one is someone else's.
	s := c.twin()
	theirs := &recorder{testClient: s}
	clean(theirs, "Clean", payee(theirs, "OLD A"), payee(theirs, "OLD B"))
	theirs.send("DELETE", fmt.Sprintf("/wallets/1/payees/%d", kiosk), nil)
	before := contents(t, s)
	answers(t, replay(t, s, credential, cursor(t, s, credential), mine, undo, unsaid), "refused invalid", "waiting "+mine.Token, "refused undo_stale")
	sameContents(t, "theirs", contents(t, s), before)

	// It ran, and someone else's came after.
	s = c.twin()
	theirs = &recorder{testClient: s}
	answers(t, replay(t, s, credential, cursor(t, s, credential), mine), "done")
	undo.Token = mine.Token
	clean(theirs, "Clean", payee(theirs, "OLD A"), payee(theirs, "OLD B"))
	answers(t, replay(t, s, credential, cursor(t, s, credential), undo), "refused undo_stale")

	// Someone else undid them all.
	theirs.send("DELETE", "/wallets/1/payees/cleanup", nil)
	undo.ID = "late"
	answers(t, replay(t, s, credential, cursor(t, s, credential), undo), "refused not_found")

	// One of the web's that the phone knows of, by its own name.
	clean(web, "Kiosk", kiosk)
	phone = c.phone()
	phone.send("DELETE", "/wallets/1/payees/cleanup", nil)
	other := phone.queue[0]
	other.ID = "taken"
	s = c.twin()
	answers(t, replay(t, s, credential, cursor(t, s, credential), other), "done")
	// A name it would bring back is taken: no payee of that name stands for it.
	payee(web, "KIOSK 1")
	answers(t, replay(t, c, credential, cursor(t, c, credential), other), "refused undo_conflict")
}

// A row that was here before the phone's is not the phone's to take away.
func TestReplayLeavesWhatItAdopted(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	p := phone.send("POST", "/wallets/1/payees", obj{"name": "Shop"})
	q := phone.send("POST", "/wallets/1/payees", obj{"name": "Stall"})
	g := phone.send("POST", "/wallets/1/tags", obj{"name": "trip"})
	h := phone.send("POST", "/wallets/1/tags", obj{"name": "tour"})
	k := phone.send("POST", "/wallets/1/categories", obj{"name": "Fun"})
	l := phone.send("POST", "/wallets/1/categories", obj{"name": "Play"})
	u := phone.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	phone.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -5, "tags": []string{"deal"}})
	d := sqlInt(t, phone.testClient, `SELECT id FROM tags WHERE name = 'deal'`)
	phone.send("PUT", fmt.Sprintf("/wallets/1/budgets/%d", k), obj{"year": 2026, "mode": "same", "same": 9})
	n := len(phone.queue)
	for _, r := range [][2]any{
		{"DELETE", fmt.Sprintf("payees/%d", p)}, {"POST", fmt.Sprintf("payees/%d/merge", q)},
		{"DELETE", fmt.Sprintf("tags/%d", g)}, {"POST", fmt.Sprintf("tags/%d/merge", h)}, {"DELETE", fmt.Sprintf("tags/%d", d)},
		{"DELETE", fmt.Sprintf("budgets/%d?year=2026", k)}, // the budget is the phone's
		{"DELETE", fmt.Sprintf("categories/%d", k)}, {"POST", fmt.Sprintf("categories/%d/merge", l)},
		{"DELETE", fmt.Sprintf("currencies/%d", u)},
	} {
		var body any
		if r[0] == "POST" {
			body = obj{"targetId": 1}
		}
		phone.send(r[0].(string), "/wallets/1/"+r[1].(string), body)
	}

	for name, kind := range map[string]string{"Shop": "payees", "Stall": "payees", "Fun": "categories", "Play": "categories"} {
		id := web.send("POST", "/wallets/1/"+kind, obj{"name": name})
		field := map[string]string{"payees": "payeeId", "categories": "categoryId"}[kind]
		web.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -9, field: id, "tags": []string{"trip", "tour", "deal"}})
	}
	web.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	use := func() string {
		return fmt.Sprint(sqlAll(t, c.st.Read(), `SELECT t.id, t.payee_id, t.category_id, (SELECT group_concat(tag_id) FROM transaction_tags x WHERE x.transaction_id = t.id) AS tags FROM transactions t WHERE amount = -9`),
			sqlInt(t, c, `SELECT COUNT(*) FROM currencies WHERE iso_code = 'USD'`), sqlInt(t, c, `SELECT COUNT(*) FROM budgets`))
	}
	before := use()
	at := cursor(t, c, credential)
	allDone(t, phone.queue, replay(t, c, credential, at, phone.queue[:n]...))
	want := slices.Repeat([]string{"done dropped"}, 9)
	want[5] = "done"
	answers(t, replay(t, c, credential, cursor(t, c, credential), phone.queue[n:]...), want...)
	answers(t, replay(t, c, credential, cursor(t, c, credential), replayRequest{ID: "clean", Method: "POST", Path: "/api/v1/wallets/1/payees/cleanup",
		Body: fmt.Appendf(nil, `{"groups":[{"name":"Market","payeeIds":[1,%d]}]}`, p)}), "refused payee_adopted")
	if got := use(); got != before {
		t.Errorf("before %s\nafter  %s", before, got)
	}
}

// What someone deleted meanwhile is no error of the server's, which would come
// again each time and hold up the others.
func TestReplayRefusesWhatCanNeverRun(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	web := &recorder{testClient: c}
	cat := web.send("POST", "/wallets/1/categories", obj{"name": "Gone"})
	x, y := web.send("POST", "/wallets/1/payees", obj{"name": "Kiosk 2"}), web.send("POST", "/wallets/1/payees", obj{"name": "KIOSK 1", "defaultCategoryId": cat})
	a := web.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -5})
	b := web.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -5, "categoryId": cat})
	acc := web.send("POST", "/wallets/1/accounts", obj{"name": "Second", "type": "cash"})
	tpl := web.send("POST", "/wallets/1/templates", obj{"name": "Rent", "accountId": acc, "amount": -800, "payeeId": 1})
	plan := web.send("POST", "/wallets/1/schedules", obj{"templateId": tpl, "unit": "month", "everyN": 1, "nextDue": "2026-02-01"})
	web.send("POST", "/wallets/1/payees/cleanup", obj{"groups": []obj{{"name": "Kiosk", "payeeIds": []int64{x, y}}}})
	_, out := c.online(replayRequest{Method: "POST", Path: "/api/v1/wallets/1/transactions/merge", Body: fmt.Appendf(nil, `{"keepId":%d,"dropId":%d,"take":[]}`, a, b)})
	credential := link(t, c)
	phone := c.phone()
	phone.send("POST", fmt.Sprintf("/wallets/1/schedules/%d/post", plan), nil)
	phone.send("DELETE", fmt.Sprint("/wallets/1/transactions/merge?token=", out["token"]), nil)
	phone.send("DELETE", "/wallets/1/payees/cleanup", nil)
	phone.send("POST", "/wallets/1/tags", obj{"name": "t"})
	web.send("DELETE", fmt.Sprintf("/wallets/1/accounts/%d", acc), nil)
	web.send("DELETE", fmt.Sprintf("/wallets/1/categories/%d", cat), nil)
	answers(t, replay(t, c, credential, cursor(t, c, credential), phone.queue...), "refused template_no_account", "done", "done", "done")
	if n := sqlInt(t, c, `SELECT COUNT(*) FROM payees WHERE id IN (?, ?) AND default_category_id IS NULL`, x, y); n != 2 {
		t.Errorf("%d of the two payees are back", n)
	}
}

// A change by someone else counts even when the phone's own requests came after.
func TestReplayOldCursor(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	phone.send("POST", "/wallets/1/payees", obj{"name": "A"})
	phone.send("POST", "/wallets/1/payees", obj{"name": "B"})
	old := cursor(t, c, credential)
	web.send("POST", "/wallets/1/tags", obj{"name": "HOME"})
	answers(t, replay(t, c, credential, cursor(t, c, credential), phone.queue[0]), "done")
	answers(t, replay(t, c, credential, old, phone.queue[1]), "changes")
	// Tags tell capitals apart, and so does what stands for one.
	q := replayRequest{ID: "tag", Method: "POST", Path: "/api/v1/wallets/1/tags", Body: []byte(`{"name":"new"}`), Created: []madeRow{{Table: "tags", ID: appsync.Block("tags"), Name: "hOmE"}}}
	answers(t, replay(t, c, credential, cursor(t, c, credential), q), "refused result_differs")
}

func TestReplayHasNoMinute(t *testing.T) {
	t.Parallel()
	for path, want := range map[string]bool{replayPath: false, "/api/v1/app/backup": false, "/api/v1/wallets": true, replayPath + "/x": true} {
		timeout(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			if _, got := r.Context().Deadline(); got != want {
				t.Errorf("%s has a deadline: %v", path, got)
			}
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, path, nil))
	}
}
