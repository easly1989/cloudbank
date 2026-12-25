package httpapi

import (
	"encoding/json"
	"fmt"
	"maps"
	"math/rand/v2"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

// Random queues, sent to a server that others change meanwhile, cut and sent
// again. What it has to come to is said by a second server, which is asked once,
// as the web app would, for each request the first says it ran or refused.

// anyRequest makes up a request on wallet 1 as c has it, or none.
func anyRequest(r *rand.Rand, c *testClient) *replayRequest {
	c.t.Helper()
	ids := func(q string) (out []int64) {
		for _, row := range sqlAll(c.t, c.st.Read(), q+` ORDER BY id`) {
			out = append(out, row["id"].(int64))
		}
		r.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
		return out
	}
	do := func(method, path string, body obj) *replayRequest {
		q := &replayRequest{Method: method, Path: "/api/v1/wallets/1" + path}
		if body != nil {
			q.Body, _ = json.Marshal(body)
		}
		return q
	}
	accounts, payees := ids(`SELECT id FROM accounts WHERE wallet_id = 1`), ids(`SELECT id FROM payees WHERE wallet_id = 1`)
	cats, txns := ids(`SELECT id FROM categories WHERE wallet_id = 1`), ids(`SELECT id FROM transactions WHERE wallet_id = 1`)
	date := fmt.Sprintf("2026-01-%02d", 1+r.IntN(28))
	name := []string{"Bar", "bar", "Café", "CAFÉ", "Shop", "Hotel"}[r.IntN(6)]
	some := txns[:min(len(txns), 1+r.IntN(3))]
	fields := func() obj {
		body := obj{
			"accountId": accounts[0], "date": date, "amount": -int64(1 + r.IntN(9999)), "status": r.IntN(3),
			"memo": fmt.Sprint("memo ", r.IntN(1000)), "tags": []string{"home", name}[:r.IntN(3)],
		}
		if len(payees) > 0 && r.IntN(3) > 0 {
			body["payeeId"] = payees[0]
		}
		if len(cats) > 1 && r.IntN(3) == 0 {
			body["amount"], body["splits"] = -300, []obj{{"categoryId": cats[0], "amount": -100}, {"categoryId": cats[1], "amount": -200}}
		} else if len(cats) > 0 {
			body["categoryId"] = cats[0]
		}
		return body
	}
	switch kind := r.IntN(26); {
	case kind < 4 || len(txns) < 4:
		return do("POST", "/transactions", fields())
	case kind < 7:
		return do("PATCH", fmt.Sprint("/transactions/", txns[0]), fields())
	case kind == 7:
		return do("DELETE", fmt.Sprint("/transactions/", txns[0]), nil)
	case kind == 8:
		return do("POST", "/transactions/bulk-delete", obj{"ids": some})
	case kind == 9:
		return do("POST", "/transactions/bulk", obj{"ids": some, "field": "status", "value": r.IntN(3)})
	case kind == 10:
		return do("POST", "/transactions/bulk-tags", obj{"ids": some, "tags": []string{name}, "replace": r.IntN(2) == 0})
	case kind == 11 && len(accounts) > 1:
		return do("POST", "/transfers", obj{"fromAccountId": accounts[0], "toAccountId": accounts[1], "date": date, "fromAmount": 1 + r.IntN(999)})
	case kind == 12 || kind == 22 || kind == 23:
		return do("POST", "/payees", obj{"name": name, "defaultPaymentMode": r.IntN(5)})
	case kind == 13 || kind == 24:
		body := obj{"name": name}
		if len(cats) > 0 && r.IntN(2) == 0 {
			body["parentId"] = cats[0]
		}
		return do("POST", "/categories", body)
	case kind == 14 && len(payees) > 1:
		if r.IntN(3) == 0 {
			return do("DELETE", fmt.Sprint("/payees/", payees[0]), nil)
		}
		return do("PATCH", fmt.Sprint("/payees/", payees[0]), obj{"name": name})
	case kind == 15 && len(payees) > 2:
		return do("POST", fmt.Sprintf("/payees/%d/merge", payees[0]), obj{"targetId": payees[1]})
	case kind == 16:
		return do("POST", "/accounts", obj{"name": name, "type": "cash"})
	case kind == 17:
		q := do("POST", "/attachments", obj{"transactionId": txns[0]})
		q.File = &replayFile{Name: name, Type: "text/plain", Data: []byte(name)}
		return q
	case kind == 18:
		if s := ids(`SELECT id FROM schedules`); len(s) > 0 {
			return do("POST", fmt.Sprintf("/schedules/%d/%s", s[0], []string{"post", "post", "skip"}[r.IntN(3)]), nil)
		}
	case kind == 19:
		if row := sqlAll(c.t, c.st.Read(), `SELECT json_extract(undo, '$.token') AS token FROM transaction_merges WHERE wallet_id = 1`); len(row) > 0 {
			return do("DELETE", fmt.Sprint("/transactions/merge?token=", row[0]["token"]), nil)
		}
	default:
		return do("POST", "/transactions/merge", obj{"keepId": txns[0], "dropId": txns[1], "take": []string{"memo", "tags"}[:r.IntN(3)]})
	}
	return nil
}

// words says what the ids and tokens of one side are on another. Nothing else
// in these requests looks like one.
type words map[string]string

var word = regexp.MustCompile(`[0-9a-f]{16,}`)

func (w words) in(q replayRequest) replayRequest {
	to := func(s string) string {
		return word.ReplaceAllStringFunc(s, func(s string) string {
			if to, ok := w[s]; ok {
				return to
			}
			return s
		})
	}
	q.Path = to(q.Path)
	if q.Body != nil {
		q.Body = json.RawMessage(to(string(q.Body)))
	}
	return q
}

func TestReplayRandomQueues(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	// Two that between them come to every answer; CB_REPLAY_RUNS tries more.
	seeds := []int{5, 74}
	if n, err := strconv.Atoi(os.Getenv("CB_REPLAY_RUNS")); err == nil {
		seeds = nil
		for seed := range n {
			seeds = append(seeds, seed)
		}
	}
	base := seedBase(t)
	web := &recorder{testClient: base}
	tpl := web.send("POST", "/wallets/1/templates", obj{"name": "Rent", "accountId": 1, "amount": -800, "payeeId": 1})
	web.send("POST", "/wallets/1/schedules", obj{"templateId": tpl, "unit": "month", "everyN": 1, "nextDue": "2026-02-01"})
	web.send("POST", "/wallets/1/accounts", obj{"name": "Savings", "type": "savings"})
	credential := link(t, base)
	total := map[string]int{}
	for _, seed := range seeds {
		t.Run(fmt.Sprint("seed ", seed), func(t *testing.T) {
			base.t = t
			(&randomRun{
				t: t, r: rand.New(rand.NewPCG(uint64(seed), 986)), srv: base.twin(), online: base.twin(), phone: base.phone(), credential: credential,
				here: words{}, there: words{}, settled: map[string]string{}, refused: map[string]bool{}, adopted: map[string]bool{}, total: total,
			}).run()
		})
	}
	base.t = t
	t.Log(total)
	for _, what := range []string{"done", "adopted", "refused", "waiting", "changes", "lost", "twice", "occurrence_moved", "sent again", "given up", "dropped"} {
		if total[what] == 0 && os.Getenv("CB_REPLAY_RUNS") == "" {
			t.Errorf("no %s: choose other seeds", what)
		}
	}
}

type randomRun struct {
	t           *testing.T
	r           *rand.Rand
	srv, online *testClient
	phone       *recorder
	credential  string
	m           *mirror
	cursor      string
	queue       []replayRequest
	n           int
	here, there words             // what the phone's ids and tokens are on srv, and online
	settled     map[string]string // the answers so far, by request
	refused     map[string]bool   // what the refused ones would have created
	adopted     map[string]bool   // the phone's numbers of what was there already
	total       map[string]int
}

func (x *randomRun) newID() string { x.n++; return fmt.Sprint("request ", x.n) }

// tick lets a millisecond pass: an undo compares when its row was written.
func tick() { time.Sleep(time.Millisecond) }

func (x *randomRun) run() {
	x.srv.after(func(*http.Request) { tick() })
	x.m = newMirror(x.t, x.srv, x.credential, 1)
	x.pull()
	for range 4 {
		for range 12 {
			if q := anyRequest(x.r, x.phone.testClient); q != nil {
				q.ID = x.newID()
				if status, _ := x.phone.record(q); status < 400 {
					x.queue = append(x.queue, *q)
				}
				tick()
			}
		}
		x.others()
		for turn := 0; len(x.queue) > 0; turn++ {
			if turn > 300 {
				x.t.Fatalf("no end to %+v", x.queue)
			}
			x.push(slices.Clone(x.queue[:1+x.r.IntN(len(x.queue))]))
		}
		sameContents(x.t, "the server", contents(x.t, x.srv), contents(x.t, x.online))
		if a, b := files(x.t, x.srv), files(x.t, x.online); a != b {
			x.t.Errorf("%d files, %d online", a, b)
		}
		x.rebase()
		if x.t.Failed() {
			x.t.FailNow()
		}
	}
}

func (x *randomRun) pull() {
	x.t.Helper()
	x.m.pull()
	x.cursor = x.m.cursor
}

// others change the server from the web, or do not.
func (x *randomRun) others() {
	x.t.Helper()
	for range x.r.IntN(5) {
		q := anyRequest(x.r, x.srv)
		if q == nil {
			continue
		}
		a, out := x.srv.online(*q)
		o := x.there.in(*q)
		b, twin := x.online.online(o)
		if a != b {
			x.t.Fatalf("others: %s %s %s = %d %v here, %d %v there", q.Method, q.Path, q.Body, a, out, b, twin)
		}
		if token, ok := out["token"].(string); ok {
			x.there[token], _ = twin["token"].(string)
		}
		x.total["by others"]++
		tick()
	}
}

// push sends a batch, perhaps losing the answer or sending it twice at once,
// and takes its answers out of the queue.
func (x *randomRun) push(batch []replayRequest) {
	x.t.Helper()
	switch x.r.IntN(5) {
	case 0:
		x.total["lost"]++
		some := batch[:1+x.r.IntN(len(batch))]
		x.settle(some, replay(x.t, x.srv, x.credential, x.cursor, some...))
		if x.r.IntN(3) == 0 {
			x.others()
		}
	case 1:
		x.total["twice"]++
		done := make(chan []replayResult)
		go func() {
			_, _, res := replayStatus(x.t, x.srv, x.credential, obj{"cursor": x.cursor, "requests": batch})
			done <- res
		}()
		res := replay(x.t, x.srv, x.credential, x.cursor, batch...)
		x.settle(batch, res)
		x.settle(batch, <-done)
	}
	res := replay(x.t, x.srv, x.credential, x.cursor, batch...)
	x.settle(batch, res)
	whole := len(batch) == len(x.queue)
	is := func(what ...string) bool {
		return slices.ContainsFunc(res, func(r replayResult) bool { return slices.Contains(what, r.Result) })
	}
	x.queue = slices.DeleteFunc(x.queue, func(q replayRequest) bool { return x.settled[q.ID] != "" })
	switch {
	case is(replayChanges):
		x.rebase()
	case whole && !is(replayDone, replayRefused):
		x.giveUp(res)
	}
}

// names are what a request creates, as waitingFor says it.
func names(q replayRequest) []string {
	out := []string{q.Token}
	for _, c := range q.Created {
		out = append(out, fmt.Sprint(c.ID))
	}
	return out
}

// giveUp goes by the contract when the whole queue waits: what waits for
// something that nothing in the queue creates, nor anything refused, is refused
// too. Then the user gives up what was refused, and that has to be all of it.
func (x *randomRun) giveUp(results []replayResult) {
	x.t.Helper()
	waits := map[string][]string{}
	for _, r := range results {
		waits[r.ID] = r.WaitingFor
	}
	for _, step := range []string{"nobody creates it", "given up"} {
		for before := -1; before != len(x.queue); {
			before = len(x.queue)
			known := map[string]bool{}
			if step == "nobody creates it" {
				maps.Copy(known, x.refused)
			}
			for _, q := range x.queue {
				for _, name := range names(q) {
					known[name] = true
				}
			}
			x.queue = slices.DeleteFunc(x.queue, func(q replayRequest) bool {
				return slices.ContainsFunc(waits[q.ID], func(name string) bool { return !known[name] })
			})
			x.total[step] += before - len(x.queue)
		}
	}
	if len(x.queue) > 0 {
		x.t.Fatalf("no end to %+v, which waits for %v", x.queue, waits)
	}
}

// settle does online what the results say was done, once.
func (x *randomRun) settle(batch []replayRequest, results []replayResult) {
	x.t.Helper()
	for i, res := range results {
		q, said := batch[i], fmt.Sprint(results[i])
		if res.Result != replayDone && res.Result != replayRefused {
			if x.total[res.Result]++; res.Result != replayWaiting && res.Result != replayChanges || x.settled[q.ID] != "" {
				x.t.Fatalf("%s %s %s = %+v, before %s", q.Method, q.Path, q.Body, res, x.settled[q.ID])
			}
			continue
		}
		if before := x.settled[q.ID]; before != "" {
			if x.total["sent again"]++; before != said {
				x.t.Fatalf("%s was %s, now %s", q.ID, before, said)
			}
			continue
		}
		x.settled[q.ID] = said
		x.total[res.Result]++
		if res.Result == replayRefused {
			for _, name := range names(q) {
				x.refused[name] = true
			}
		}
		x.once(q, res)
	}
}

func (x *randomRun) once(q replayRequest, res replayResult) {
	x.t.Helper()
	for _, row := range res.Rows {
		phone, server := fmt.Sprint(row.Phone), fmt.Sprint(row.Server)
		x.here[phone], x.there[phone] = server, server
	}
	if res.Code == "occurrence_moved" || res.Code == "result_differs" {
		x.total[res.Code]++
		return // online it runs
	}
	if res.Dropped {
		x.total["dropped"]++
		if id := strings.Split(q.Path, "/")[6]; !x.adopted[id] {
			x.t.Fatalf("%s %s = %+v, and %s was not there before the phone's", q.Method, q.Path, res, id)
		}
		return
	}
	o := x.there.in(q)
	if strings.HasSuffix(o.Path, "/bulk-delete") {
		var in struct{ IDs []int64 }
		_ = json.Unmarshal(o.Body, &in)
		in.IDs = slices.DeleteFunc(in.IDs, func(id int64) bool {
			return sqlInt(x.t, x.online, `SELECT COUNT(*) FROM transactions WHERE id = ?`, id) == 0
		})
		if o.Body, _ = json.Marshal(obj{"ids": in.IDs}); len(in.IDs) == 0 {
			return
		}
	}
	status, out := x.online.online(o)
	tick()
	if token, ok := out["token"].(string); ok {
		x.here[q.Token], x.there[q.Token], x.there[res.Token] = res.Token, token, token
	}
	want := res.Status
	if res.Adopted {
		x.total["adopted"]++
		x.adopted[fmt.Sprint(res.Rows[0].Phone)] = true
		want = http.StatusConflict
		var in struct{ DefaultPaymentMode int64 }
		if _ = json.Unmarshal(q.Body, &in); strings.HasSuffix(q.Path, "/payees") {
			sqlExec(x.t, x.online.st.Write(), `UPDATE payees SET default_payment_mode = ? WHERE id = ? AND default_payment_mode IS NULL`, in.DefaultPaymentMode, res.Rows[0].Server)
		}
	}
	if want == 0 && status >= 400 || want != 0 && status != want {
		x.t.Fatalf("%s %s %s = %+v, online %s %s = %d %v", q.Method, q.Path, q.Body, res, o.Path, o.Body, status, out)
	}
}

// rebase is the phone after it asked for the changes: what the server has, and
// its waiting requests on top. One that comes out different is a new one.
func (x *randomRun) rebase() {
	x.t.Helper()
	x.pull()
	last := sqlAll(x.t, x.phone.st.Read(), `SELECT name, seq FROM sqlite_sequence`)
	x.phone = x.srv.phone()
	local := maps.Clone(x.here)
	for i := range x.queue {
		q := x.queue[i]
		was := fmt.Sprintf("%s %s %v", q.Path, q.Token, q.Created)
		// It takes the numbers it had: each table goes on from just before them.
		first := map[string]int64{}
		for _, c := range q.Created {
			if appsync.IsLocalID(c.ID) && x.here[fmt.Sprint(c.ID)] == "" && (first[c.Table] == 0 || c.ID < first[c.Table]) {
				first[c.Table] = c.ID
			}
		}
		for table, id := range first {
			x.phone.setSequence(table, id-1)
		}
		on := local.in(q)
		if status, _ := x.phone.record(&on); status >= 400 {
			continue // the server will say no as well
		}
		tick()
		if on.Token != q.Token {
			local[q.Token] = on.Token
		}
		// NextDue stays the one the user saw.
		if q.Token, q.Created = on.Token, on.Created; strings.Contains(q.Path, "token=") {
			q.Path = on.Path
		}
		if fmt.Sprintf("%s %s %v", q.Path, q.Token, q.Created) != was {
			q.ID = x.newID()
		}
		x.queue[i] = q
	}
	for _, row := range last {
		if seq := row["seq"].(int64); appsync.IsLocalID(seq) {
			x.phone.setSequence(row["name"].(string), seq)
		}
	}
}
