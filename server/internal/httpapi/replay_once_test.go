package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

// after runs f when a request's handler has answered, before its op ends.
func (c *testClient) after(f func(r *http.Request)) {
	next := c.replay.h
	c.t.Cleanup(func() { c.replay.h = next })
	c.replay.h = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		f(r)
	})
}

// trip is a short queue in which each request needs the ones before.
func trip(p *recorder) {
	acc := p.send("POST", "/wallets/1/accounts", obj{"name": "Cash", "type": "cash"})
	cafe := p.send("POST", "/wallets/1/payees", obj{"name": "Café"})
	a := p.send("POST", "/wallets/1/transactions", obj{"accountId": acc, "date": "2026-02-01", "amount": -5, "payeeId": cafe, "tags": []string{"trip"}})
	b := p.send("POST", "/wallets/1/transactions", obj{"accountId": acc, "date": "2026-02-01", "amount": -5})
	p.send("POST", "/wallets/1/transactions/merge", obj{"keepId": a, "dropId": b, "take": []string{}})
	p.send("DELETE", "/wallets/1/transactions/merge?token="+p.queue[len(p.queue)-1].Token, nil)
	p.upload(1, a, "receipt.txt", []byte("bread"))
	p.send("POST", "/wallets/1/transfers", obj{"fromAccountId": 1, "toAccountId": acc, "date": "2026-02-02", "fromAmount": 70})
	p.send("DELETE", fmt.Sprintf("/wallets/1/transactions/%d", b), nil)
}

// A batch sent once is what every other way of sending it has to give.
func TestReplayExactlyOnce(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	at := cursor(t, c, credential)
	phone := c.phone()
	trip(phone)
	once := c.twin()
	allDone(t, phone.queue, replay(t, once, credential, at, phone.queue...))
	want := contents(t, once)
	check := func(t *testing.T, what string, s *testClient) {
		t.Helper()
		allDone(t, phone.queue, replay(t, s, credential, at, phone.queue...))
		sameContents(t, what, contents(t, s), want)
		if n := files(t, s); n != 1 {
			t.Errorf("%s: %d files, want 1", what, n)
		}
	}

	t.Run("one by one, each twice", func(t *testing.T) {
		s := c.twin()
		for _, q := range phone.queue {
			first := replay(t, s, credential, at, q)
			if again := replay(t, s, credential, at, q); fmt.Sprint(again) != fmt.Sprint(first) {
				t.Errorf("answered %v, then %v", first, again)
			}
		}
		check(t, "one by one", s)
	})

	t.Run("the phone hangs up", func(t *testing.T) {
		for cut := range phone.queue {
			s := c.twin()
			ctx, hangUp := context.WithCancel(t.Context())
			n := 0
			s.after(func(*http.Request) {
				if n++; n == cut+1 {
					hangUp()
					time.Sleep(20 * time.Millisecond) // for the server to notice
				}
			})
			body, _ := json.Marshal(obj{"cursor": at, "requests": phone.queue})
			req, _ := http.NewRequestWithContext(ctx, http.MethodPost, s.base+syncPath("/replay"), strings.NewReader(string(body)))
			req.Header.Set("Authorization", "Bearer "+credential)
			if resp, err := http.DefaultClient.Do(req); err == nil {
				_ = resp.Body.Close()
				if cut < len(phone.queue)-1 {
					t.Errorf("cut at %d and answered %d", cut, resp.StatusCode)
				}
			}
			sqlExec(t, s.st.Write(), `UPDATE sync_state SET seq = seq`) // after the op it was in
			time.Sleep(20 * time.Millisecond)
			if got := sqlInt(t, s, `SELECT COUNT(*) FROM sync_receipts`); got != int64(cut+1) {
				t.Errorf("cut at %d, and %d ran", cut, got)
			}
			check(t, fmt.Sprint("cut at ", cut), s)
		}
	})

	// What is on the disk while a request is not committed yet is what a server
	// that dies there starts again from.
	t.Run("the server is killed", func(t *testing.T) {
		s := c.twin()
		var dead []string
		s.after(func(*http.Request) {
			dir := t.TempDir()
			for _, name := range []string{"cloudbank.db", "cloudbank.db-wal"} {
				raw, err := os.ReadFile(filepath.Join(s.dir, name))
				if err != nil {
					t.Error(err)
				}
				if err := os.WriteFile(filepath.Join(dir, name), raw, 0o600); err != nil {
					t.Error(err)
				}
			}
			dead = append(dead, dir)
		})
		allDone(t, phone.queue, replay(t, s, credential, at, phone.queue...))
		if len(dead) != len(phone.queue) {
			t.Fatalf("killed %d times", len(dead))
		}
		for i, dir := range dead {
			n := openTestAPI(t, dir)
			n.hc = c.hc
			if got := sqlInt(t, n, `SELECT COUNT(*) FROM sync_receipts`); got != int64(i) {
				t.Errorf("killed in request %d: %d receipts", i, got)
			}
			allDone(t, phone.queue, replay(t, n, credential, at, phone.queue...))
			sameContents(t, fmt.Sprint("killed at ", i), contents(t, n), want)
		}
	})

	t.Run("twice at the same time", func(t *testing.T) {
		s := c.twin()
		var wg sync.WaitGroup
		for range 4 {
			wg.Go(func() {
				status, out, res := replayStatus(t, s, credential, obj{"cursor": at, "requests": phone.queue})
				if status != http.StatusOK || len(res) != len(phone.queue) || slices.ContainsFunc(res, func(r replayResult) bool { return r.Result != replayDone }) {
					t.Errorf("replay = %d %v", status, out)
				}
			})
		}
		wg.Wait()
		check(t, "at the same time", s)
	})

	// The receipt cannot be written: then neither is what the request did.
	t.Run("no receipt, no effect", func(t *testing.T) {
		s := c.twin()
		for i, q := range phone.queue {
			before, there := contents(t, s), files(t, s)
			sqlExec(t, s.st.Write(), `CREATE TRIGGER full BEFORE INSERT ON sync_receipts BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
			res := replay(t, s, credential, at, q, phone.queue[(i+1)%len(phone.queue)])
			if res[0].Result != replayFailed || res[1].Result != replayLater {
				t.Fatalf("%s %s = %+v", q.Method, q.Path, res)
			}
			sqlExec(t, s.st.Write(), `DROP TRIGGER full`)
			sameContents(t, "failed "+q.Path, contents(t, s), before)
			if n := files(t, s); n != there {
				t.Errorf("failed %s: %d files, there were %d", q.Path, n, there)
			}
			allDone(t, []replayRequest{q}, replay(t, s, credential, at, q))
		}
		check(t, "after failures", s)
	})
}

func TestReplayFilesGoOnlyWithTheirRow(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone := c.phone()
	file := phone.upload(1, 1, "a.txt", []byte("a"))
	phone.send("DELETE", fmt.Sprintf("/wallets/1/attachments/%d", file), nil)
	at := cursor(t, c, credential)
	up, del := phone.queue[0], phone.queue[1]
	wrong := up
	wrong.ID, wrong.Created = "wrong", append(slices.Clone(up.Created), madeRow{Table: "vehicles", ID: appsync.Block("vehicles")})
	if res := replay(t, c, credential, at, wrong)[0]; res.Code != "result_differs" || files(t, c) != 0 {
		t.Fatalf("an upload undone = %+v and %d files", res, files(t, c))
	}
	allDone(t, []replayRequest{up}, replay(t, c, credential, at, up))
	sqlExec(t, c.st.Write(), `CREATE TRIGGER full BEFORE INSERT ON sync_receipts BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
	if res := replay(t, c, credential, at, del)[0]; res.Result != replayFailed || files(t, c) != 1 {
		t.Errorf("a delete undone = %+v and %d files", res, files(t, c))
	}
	sqlExec(t, c.st.Write(), `DROP TRIGGER full`)
	if res := replay(t, c, credential, at, del)[0]; res.Result != replayDone || files(t, c) != 0 {
		t.Errorf("a delete = %+v and %d files", res, files(t, c))
	}
	// Nor does it stay when its transaction goes.
	phone.queue = nil
	phone.upload(1, 1, "b.txt", []byte("b"))
	phone.send("DELETE", "/wallets/1/transactions/1", nil)
	allDone(t, phone.queue, replay(t, c, credential, cursor(t, c, credential), phone.queue...))
	if n := files(t, c); n != 0 {
		t.Errorf("%d files of a deleted transaction", n)
	}
}

func TestReplayForgetsAndUnlinks(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential, other := link(t, c), link(t, c)
	phone := c.phone()
	acc := phone.send("POST", "/wallets/1/accounts", obj{"name": "Cash", "type": "cash"})
	add := func() replayRequest {
		phone.send("POST", "/wallets/1/transactions", obj{"accountId": acc, "date": "2026-02-01", "amount": -5})
		return phone.queue[len(phone.queue)-1]
	}
	first, second, third := add(), add(), add()
	replay(t, c, credential, cursor(t, c, credential), phone.queue[0], first)

	// Another phone has numbers of its own, and they are not these.
	if res := replay(t, c, other, cursor(t, c, other), second)[0]; res.Result != replayWaiting || !slices.Equal(res.WaitingFor, []string{fmt.Sprint(acc)}) {
		t.Errorf("another phone's = %+v", res)
	}
	changed := first
	changed.Body = json.RawMessage(strings.Replace(string(first.Body), "-5", "-6", 1))
	if res := replay(t, c, credential, cursor(t, c, credential), changed)[0]; res.Result != replayRefused || res.Code != "id_reused" {
		t.Errorf("another request under the same id = %+v", res)
	}
	forget := func(ids ...string) {
		t.Helper()
		if status, out, _ := replayStatus(t, c, credential, obj{"cursor": cursor(t, c, credential), "requests": []obj{}, "forget": ids}); status != http.StatusOK {
			t.Fatalf("forget = %d %v", status, out)
		}
	}
	// Nor does it forget for this one.
	if status, out, _ := replayStatus(t, c, other, obj{"cursor": cursor(t, c, other), "requests": []obj{}, "forget": []string{first.ID, phone.queue[0].ID}}); status != http.StatusOK || sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts`) != 2 {
		t.Errorf("another phone's forget = %d %v, and the receipts are not two", status, out)
	}
	forget(first.ID, "never was")
	if n, m := sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts`), sqlInt(t, c, `SELECT COUNT(*) FROM sync_aliases`); n != 1 || m != 1 {
		t.Errorf("%d receipts and %d aliases left, want the account's", n, m)
	}
	allDone(t, []replayRequest{second}, replay(t, c, credential, cursor(t, c, credential), second))
	forget(phone.queue[0].ID)
	// Too early: what still has the number waits, and is never put anywhere else.
	if res := replay(t, c, credential, cursor(t, c, credential), third)[0]; res.Result != replayWaiting {
		t.Errorf("after the account was forgotten = %+v", res)
	}

	id := sqlInt(t, c, `SELECT MIN(id) FROM linked_phones`)
	if status := status(t, c, http.MethodDelete, fmt.Sprintf("/api/v1/auth/phones/%d", id), nil); status != http.StatusNoContent {
		t.Fatalf("unlink = %d", status)
	}
	if n, m := sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts`), sqlInt(t, c, `SELECT COUNT(*) FROM sync_aliases`); n+m != 0 {
		t.Errorf("%d receipts and %d aliases of an unlinked phone", n, m)
	}
}

func TestReplayRefusesWaitsAndGoesOn(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone := c.phone()
	acc := phone.send("POST", "/wallets/1/accounts", obj{"name": "Cash", "type": "cash"})                                       // refused: the name is taken
	txn := phone.send("POST", "/wallets/1/transactions", obj{"accountId": acc, "date": "2026-02-01", "amount": -1})             // waits for it
	phone.send("DELETE", fmt.Sprintf("/wallets/1/transactions/%d", txn), nil)                                                   // and this for that
	phone.send("POST", "/wallets/1/dashboard/pins", obj{"kind": "report", "report": fmt.Sprintf("tab=trend&acc=1%%2C%d", acc)}) // waits, by its text
	phone.send("POST", "/wallets/1/transactions/merge", obj{"keepId": 6, "dropId": 5, "take": []string{}})                      // refused: one is gone
	undo := phone.queue[len(phone.queue)-1].Token
	phone.send("DELETE", "/wallets/1/transactions/merge?token="+undo, nil)                                                                 // waits for it
	phone.send("PATCH", "/auth/me", obj{"preferences": obj{"lastBackupAt": map[string]string{fmt.Sprint(appsync.Block("wallets")): "x"}}}) // a wallet that never was
	phone.send("POST", "/wallets/1/vehicles", obj{"name": "Car"})                                                                          // refused: the name is taken
	phone.send("POST", "/wallets/1/transactions/bulk-delete", obj{"ids": []int64{1, 2, 3}})                                                // one is gone
	phone.send("POST", "/wallets/1/transactions/bulk-delete", obj{"ids": []int64{4}})                                                      // all are
	phone.send("DELETE", "/wallets/1/transactions/5", nil)                                                                                 // refused: gone
	phone.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": decoy})                              // free

	web := &recorder{testClient: c}
	web.send("POST", "/wallets/1/accounts", obj{"name": "Cash", "type": "cash", "initialBalance": 7})
	web.send("POST", "/wallets/1/vehicles", obj{"name": "Car"})
	for _, id := range []int{2, 4, 5} {
		web.send("DELETE", fmt.Sprintf("/wallets/1/transactions/%d", id), nil)
	}
	expect := func(res []replayResult, want ...string) {
		t.Helper()
		for i, r := range res {
			got := r.Result
			if r.Code != "" {
				got += " " + r.Code
			}
			if r.WaitingFor != nil {
				got += " " + strings.Join(r.WaitingFor, ",")
			}
			if got != want[i] {
				t.Errorf("result %d = %+v, want %s", i, r, want[i])
			}
		}
	}
	waits := func(id int64) string { return fmt.Sprint("waiting ", id) }
	want := []string{
		"refused duplicate", waits(acc), waits(txn), waits(acc), "refused not_found", "waiting " + undo, waits(appsync.Block("wallets")), "refused conflict", "done", "done", "refused not_found", "done",
	}
	before := contents(t, c)
	expect(replay(t, c, credential, cursor(t, c, credential), phone.queue...), want...)
	now := contents(t, c)
	for _, table := range []string{"accounts", "vehicles", "dashboard_pins", "users"} {
		if !slices.Equal(now[table], before[table]) {
			t.Errorf("%s: %v, want %v", table, now[table], before[table])
		}
	}
	if n := sqlInt(t, c, `SELECT COUNT(*) FROM transactions WHERE id IN (1, 2, 3, 4, 5) OR amount = ?`, decoy); n != 1 || len(now["transactions"]) != 2 {
		t.Errorf("transactions = %v", now["transactions"])
	}
	expect(replay(t, c, credential, cursor(t, c, credential), phone.queue...), want...)

	// The user gives the account another name: a new request, the same numbers.
	again := phone.queue[0]
	again.ID, again.Body = "renamed", json.RawMessage(`{"name":"Cash 2","type":"cash"}`)
	expect(replay(t, c, credential, cursor(t, c, credential), append([]replayRequest{again}, phone.queue[1:4]...)...), "done", "done", "done", "done")
}

func TestReplayAdoptsByName(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	food := phone.send("POST", "/wallets/1/categories", obj{"name": "Bars", "parentId": 1})
	cafe := phone.send("POST", "/wallets/1/payees", obj{"name": "CAFÉ ", "defaultCategoryId": food, "defaultPaymentMode": 4})
	bare := phone.send("POST", "/wallets/1/payees", obj{"name": "Bare"})
	tag := phone.send("POST", "/wallets/1/tags", obj{"name": "trip"})
	usd := phone.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	phone.send("PATCH", fmt.Sprintf("/wallets/1/tags/%d", tag), obj{"name": "trips"})
	phone.send("POST", "/wallets/1/accounts", obj{"name": "Dollars", "type": "cash", "currencyId": usd})
	phone.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -1, "payeeId": bare, "categoryId": food})

	theirs := map[string]int64{
		"bars": web.send("POST", "/wallets/1/categories", obj{"name": "bars", "parentId": 1}),
		"bar":  web.send("POST", "/wallets/1/categories", obj{"name": "Bars"}), // the same name elsewhere
	}
	theirs["cafe"] = web.send("POST", "/wallets/1/payees", obj{"name": "Café", "defaultPaymentMode": 2})
	theirs["bare"] = web.send("POST", "/wallets/1/payees", obj{"name": "bare", "defaultCategoryId": 1})
	theirs["tag"] = web.send("POST", "/wallets/1/tags", obj{"name": "trip"})
	theirs["usd"] = web.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})

	res := replay(t, c, credential, cursor(t, c, credential), phone.queue...)
	allDone(t, phone.queue, res)
	for i, want := range []int64{theirs["bars"], theirs["cafe"], theirs["bare"], theirs["tag"], theirs["usd"]} {
		if !res[i].Adopted || len(res[i].Rows) != 1 || res[i].Rows[0].Server != want || res[i].Rows[0].Phone != phone.queue[i].Created[0].ID {
			t.Errorf("%s = %+v, want row %d", phone.queue[i].Path, res[i], want)
		}
	}
	for q, want := range map[string]int64{
		`SELECT default_category_id FROM payees WHERE name = 'Café'`:                                                 theirs["bars"], // was empty
		`SELECT default_payment_mode FROM payees WHERE name = 'Café'`:                                                2,              // was not
		`SELECT default_category_id FROM payees WHERE name = 'bare'`:                                                 1,
		`SELECT COUNT(*) FROM payees WHERE name IN ('CAFÉ', 'CAFÉ ', 'Bare')`:                                        0,
		`SELECT COUNT(*) FROM tags WHERE name = 'trips'`:                                                             1,
		`SELECT currency_id FROM accounts WHERE name = 'Dollars'`:                                                    theirs["usd"],
		`SELECT payee_id * 1000 + category_id FROM transactions WHERE amount = -1`:                                   theirs["bare"]*1000 + theirs["bars"],
		`SELECT COUNT(*) FROM exchange_rates WHERE currency_id = (SELECT id FROM currencies WHERE iso_code = 'USD')`: 1,
	} {
		if got := sqlInt(t, c, q); got != want {
			t.Errorf("%s = %d, want %d", q, got, want)
		}
	}
	if cafe == 0 {
		t.Fatal("no payee")
	}

	base := replayRequest{ID: "base", Method: "POST", Path: "/api/v1/wallets/1/currencies", Body: []byte(`{"isoCode":"USD","makeBase":true}`),
		Created: []madeRow{{Table: "currencies", ID: appsync.Block("currencies") + 900, Name: "USD"}}}
	if res := replay(t, c, credential, cursor(t, c, credential), base)[0]; res.Result != replayRefused || res.Code != "duplicate" {
		t.Errorf("a base currency that is there = %+v", res)
	}

	// A category that is another wallet's fills nothing.
	other := web.send("POST", "/wallets", obj{"title": "Other", "baseCurrency": "EUR"})
	foreign := web.send("POST", fmt.Sprintf("/wallets/%d/categories", other), obj{"name": "Theirs"})
	web.send("POST", "/wallets/1/payees", obj{"name": "Empty"})
	bad := replayRequest{ID: "foreign", Method: "POST", Path: "/api/v1/wallets/1/payees", Body: fmt.Appendf(nil, `{"name":"Empty","defaultCategoryId":%d}`, foreign),
		Created: []madeRow{{Table: "payees", ID: appsync.Block("payees") + 900, Name: "Empty"}}}
	if res := replay(t, c, credential, cursor(t, c, credential), bad)[0]; res.Result != replayRefused || res.Code != "invalid_reference" {
		t.Errorf("a default category of another wallet = %+v", res)
	}
}

func TestReplayTimeHasPassed(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	web := &recorder{testClient: c}
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	web.send("POST", "/wallets/1/import/commit", obj{"accountId": 1, "rows": []obj{{"date": day(-7), "amount": -1, "memo": "x", "importRef": "mail:1"}}})
	mail := sqlInt(t, c, `SELECT MAX(id) FROM transactions`)
	tpl := web.send("POST", "/wallets/1/templates", obj{"name": "Rent", "accountId": 1, "amount": -800, "payeeId": 1})
	plan := web.send("POST", "/wallets/1/schedules", obj{"templateId": tpl, "unit": "month", "everyN": 1, "nextDue": "2026-02-01"})

	phone := c.phone()
	phone.send("POST", fmt.Sprintf("/wallets/1/schedules/%d/post", plan), obj{"nextDue": "2026-02-01"})
	phone.send("POST", fmt.Sprintf("/wallets/1/schedules/%d/skip", plan), obj{"nextDue": "2026-03-01"})
	phone.send("PUT", fmt.Sprintf("/wallets/1/transactions/%d/snooze", mail), obj{"until": day(3)})
	late := phone.queue[2]
	late.Body = json.RawMessage(fmt.Sprintf(`{"until":%q}`, day(-2)))
	broken := late
	broken.ID, broken.Body = "broken", json.RawMessage(`{"until":"someday"}`)
	unsaid := phone.queue[0]
	unsaid.ID, unsaid.NextDue = "unsaid", ""
	web.send("POST", fmt.Sprintf("/wallets/1/schedules/%d/post", plan), nil)

	n := len(contents(t, c)["transactions"])
	res := replay(t, c, credential, cursor(t, c, credential), phone.queue[0], late, broken, unsaid)
	if res[0].Result != replayRefused || res[0].Status != http.StatusConflict || res[0].Code != "occurrence_moved" || res[3].Code != "occurrence_moved" {
		t.Errorf("an occurrence someone posted = %+v, one that is not said %+v", res[0], res[3])
	}
	if res[1].Result != replayDone || !res[1].Dropped || res[2].Result != replayRefused {
		t.Errorf("a snooze of the past = %+v, a broken one %+v", res[1], res[2])
	}
	if got := contents(t, c); len(got["transactions"]) != n || len(got["review_snoozes"]) != 0 {
		t.Errorf("%d transactions, want %d; snoozes %v", len(got["transactions"]), n, got["review_snoozes"])
	}
	// The next one was skipped on the phone, and it is where the server is.
	allDone(t, phone.queue[1:2], replay(t, c, credential, cursor(t, c, credential), phone.queue[1]))
}

func TestReplayAsksForTheChangesFirst(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential, other := link(t, c), link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	for i := range 4 {
		phone.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -i - 10})
	}
	results := func(res []replayResult) string {
		var out []string
		for _, r := range res {
			out = append(out, r.Result)
		}
		return strings.Join(out, " ")
	}
	q := phone.queue
	at := cursor(t, c, credential)
	if got := results(replay(t, c, credential, at, q[0])); got != "done" {
		t.Fatal(got)
	}
	// Its own request moved the wallet: the cursor still holds, in a later batch too.
	if got := results(replay(t, c, credential, at, q[0], q[1])); got != "done done" {
		t.Errorf("after its own request: %s", got)
	}
	web.send("PATCH", "/auth/me", obj{"theme": "dark"})
	if got := results(replay(t, c, credential, at, q[2])); got != "changes" {
		t.Errorf("after a change of the profile: %s", got)
	}
	web.send("POST", "/wallets/1/payees", obj{"name": "Newcomer"})
	before := contents(t, c)
	if got := results(replay(t, c, credential, at, q[2], q[1], q[3])); got != "changes done changes" {
		t.Errorf("after someone else's: %s", got)
	}
	sameContents(t, "asked for the changes", contents(t, c), before)
	at = cursor(t, c, credential)
	if got := results(replay(t, c, credential, at, q[2])); got != "done" {
		t.Errorf("with the new cursor: %s", got)
	}
	// The user's other phone is someone else.
	allDone(t, q[3:4], replay(t, c, other, cursor(t, c, other), q[3]))
	if got := results(replay(t, c, credential, at, q[3])); got != "changes" {
		t.Errorf("after the other phone's: %s", got)
	}
	// Someone else writes between two requests of a batch, and is let in.
	at = cursor(t, c, credential)
	done, plain := make(chan struct{}), c.replay.h
	c.after(func(*http.Request) {
		waiting := c.st.Write().Stats().WaitCount
		go func() {
			defer close(done)
			_, _ = c.st.Write().Exec(`UPDATE payees SET name = 'Renamed' WHERE name = 'Newcomer'`)
		}()
		for c.st.Write().Stats().WaitCount == waiting {
			time.Sleep(time.Millisecond)
		}
	})
	a, b := q[3], q[3]
	a.ID, b.ID = "a", "b"
	a.Created = []madeRow{{Table: "transactions", ID: appsync.Block("transactions") + 50}}
	if got := results(replay(t, c, credential, at, a, b)); got != "done changes" {
		t.Errorf("someone else in between: %s", got)
	}
	<-done
	c.replay.h = plain
	// Another wallet's changes, which the user does not see, are none of its business.
	at = cursor(t, c, credential)
	sqlExec(t, c.st.Write(), `INSERT INTO wallets (title) VALUES ('not mine')`)
	sqlExec(t, c.st.Write(), `UPDATE wallets SET title = 'still not mine' WHERE title = 'not mine'`)
	if got := results(replay(t, c, credential, at, q[3])); got != "done" {
		t.Errorf("after a stranger's: %s", got)
	}
}

func TestReplayWithTodaysPermissions(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	base := seedBase(t)
	link(t, base)
	status(t, base, http.MethodPost, "/api/v1/admin/users", obj{"username": "giulia", "password": "supersecret"})
	g := base.fork()
	status(t, g, http.MethodPost, "/api/v1/auth/login", obj{"username": "giulia", "password": "supersecret"})
	sqlExec(t, base.st.Write(), `INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 2)`)
	secret := (&recorder{testClient: base}).send("POST", "/wallets", obj{"title": "Admin's", "baseCurrency": "EUR"})
	credential := link(t, g)
	phone := g.phone()
	for i := range 3 {
		phone.send("POST", "/wallets/1/transactions", obj{"accountId": 1, "date": "2026-02-01", "amount": -i - 10})
	}
	count := func(c *testClient) int64 {
		return sqlInt(t, c, `SELECT COUNT(*) FROM transactions WHERE amount < -9 AND amount > -20`)
	}

	s := g.twin()
	allDone(t, phone.queue, replay(t, s, credential, cursor(t, s, credential), phone.queue...))
	if n := sqlInt(t, s, `SELECT COUNT(*) FROM transactions WHERE created_by = 2`); n != 3 {
		t.Errorf("%d are written as the phone's user", n)
	}
	for _, path := range []string{fmt.Sprintf("/api/v1/wallets/%d/payees", secret), "/api/v1/wallets/999/payees"} {
		q := replayRequest{ID: path, Method: "POST", Path: path, Body: []byte(`{"name":"x"}`)}
		if res := replay(t, s, credential, cursor(t, s, credential), q)[0]; res.Status != http.StatusNotFound || res.Code != "not_found" {
			t.Errorf("%s = %+v", path, res)
		}
		q.ID, q.Path, q.Body = path+" bulk", strings.TrimSuffix(path, "payees")+"transactions/bulk-delete", []byte(`{"ids":[1]}`)
		if res := replay(t, s, credential, cursor(t, s, credential), q)[0]; res.Status != http.StatusNotFound {
			t.Errorf("%s = %+v", q.Path, res)
		}
	}

	// A number says nothing of whose it is: someone else's row is as gone.
	theirs := (&recorder{testClient: base}).send("POST", fmt.Sprintf("/wallets/%d/accounts", secret), obj{"name": "S", "type": "cash"})
	hers := (&recorder{testClient: base}).send("POST", fmt.Sprintf("/wallets/%d/transactions", secret), obj{"accountId": theirs, "date": "2026-02-01", "amount": -1})
	s2 := g.twin()
	bulk := replayRequest{ID: "bulk", Method: "POST", Path: "/api/v1/wallets/1/transactions/bulk-delete", Body: fmt.Appendf(nil, `{"ids":[%d,999]}`, hers)}
	if res := replay(t, s2, credential, cursor(t, s2, credential), bulk)[0]; res.Result != replayDone || sqlInt(t, s2, `SELECT COUNT(*) FROM transactions WHERE id = ?`, hers) != 1 {
		t.Errorf("a bulk delete of someone else's = %+v", res)
	}

	sqlExec(t, s.st.Write(), `DELETE FROM users WHERE id = 2`)
	if status, _, _ := replayStatus(t, s, credential, obj{"cursor": "x", "requests": phone.queue}); status != http.StatusUnauthorized || sqlInt(t, s, `SELECT (SELECT COUNT(*) FROM sync_receipts) + (SELECT COUNT(*) FROM sync_aliases)`) != 0 {
		t.Errorf("a deleted user's phone = %d, or its receipts are still there", status)
	}

	// Each happens while the first request runs: the others are not allowed.
	for sql, want := range map[string]int{
		`UPDATE users SET disabled = 1 WHERE id = 2`:                                      http.StatusUnauthorized,
		`UPDATE linked_phones SET unlinked_at = '2026-01-01T00:00:00Z' WHERE user_id = 2`: http.StatusGone,
		`DELETE FROM wallet_members WHERE user_id = 2`:                                    http.StatusOK,
	} {
		s := g.twin()
		at := cursor(t, s, credential)
		s.after(func(r *http.Request) {
			if _, err := s.replay.ops.DB().ExecContext(r.Context(), sql); err != nil {
				t.Errorf("%s: %v", sql, err)
			}
		})
		status, out, res := replayStatus(t, s, credential, obj{"cursor": at, "requests": phone.queue})
		if status != want || count(s) != 1 {
			t.Errorf("%s: %d %v and %d transactions", sql, status, out, count(s))
		}
		if want == http.StatusOK && (res[1].Result != replayRefused || res[1].Status != http.StatusNotFound || res[2].Status != http.StatusNotFound) {
			t.Errorf("%s: %+v", sql, res)
		}
	}
}

func TestReplayLimitsAndBadBatches(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	at := cursor(t, c, credential)
	good := obj{"id": "x", "method": "POST", "path": "/api/v1/wallets/1/payees", "body": obj{"name": "P"}}
	with := func(key string, v any) obj {
		q := obj{key: v}
		for k, v := range good {
			if _, ok := q[k]; !ok {
				q[k] = v
			}
		}
		return obj{"cursor": at, "requests": []any{good, q}}
	}
	many := func(n int) []any { return slices.Repeat([]any{good}, n) }
	created := func(table string, id int64) []obj { return []obj{{"table": table, "id": id}} }
	before := contents(t, c)
	for name, tc := range map[string]struct {
		body any
		want int
		code string
	}{
		"no cursor":              {obj{"requests": many(1)}, 400, "invalid"},
		"a wrong cursor":         {obj{"cursor": "x", "requests": many(1)}, 400, "invalid"},
		"another database":       {obj{"cursor": fmt.Sprintf("%d:other:1:1", appsync.Version), "requests": many(1)}, 409, "full_copy_required"},
		"no object":              {[]int{1}, 400, "invalid"},
		"an unknown field":       {obj{"cursor": at, "requests": many(1), "x": 1}, 400, "invalid"},
		"one in a request":       {with("headers", obj{"X": "y"}), 400, "invalid"},
		"no id":                  {with("id", ""), 400, "invalid"},
		"a long id":              {with("id", strings.Repeat("x", 65)), 400, "invalid"},
		"a long token":           {with("token", strings.Repeat("x", 129)), 400, "invalid"},
		"a row made twice":       {with("created", append(created("payees", appsync.Block("payees")), created("payees", appsync.Block("payees"))...)), 400, "invalid"},
		"forgotten and run":      {obj{"cursor": at, "requests": many(1), "forget": []string{"y", "x"}}, 400, "invalid"},
		"no such table":          {with("created", created("users", appsync.FirstLocalID)), 400, "invalid"},
		"another's block":        {with("created", created("payees", appsync.Block("tags"))), 400, "invalid"},
		"no row":                 {with("created", created("payees", 0)), 400, "invalid"},
		"a request is no object": {obj{"cursor": at, "requests": []any{good, 7}}, 400, "invalid"},
		"501 requests":           {obj{"cursor": at, "requests": many(501)}, 413, "too_large"},
		"5001 to forget":         {obj{"cursor": at, "requests": many(1), "forget": slices.Repeat([]string{"x"}, 5001)}, 413, "too_large"},
		"over 16 MiB":            {with("file", obj{"name": "x", "data": strings.Repeat("A", 16<<20)}), 413, "too_large"},
	} {
		if status, out, _ := replayStatus(t, c, credential, tc.body); status != tc.want || codeOf(out) != tc.code {
			t.Errorf("%s = %d %.200v, want %d %s", name, status, out, tc.want, tc.code)
		}
	}
	for version, code := range map[int]string{appsync.Version - 1: "app_too_old", appsync.Version + 1: "server_too_old"} {
		if status, out := app(t, c, http.MethodPost, fmt.Sprintf("%s/replay?syncVersion=%d", appSyncPath, version), credential, with("id", "y")); status != http.StatusConflict || codeOf(out) != code {
			t.Errorf("version %d = %d %v", version, status, out)
		}
	}
	sameContents(t, "after bad batches", contents(t, c), before)

	// What does not fit in the time is for the next batch.
	c.replay.time = -1
	q := replayRequest{ID: "x", Method: "POST", Path: "/api/v1/wallets/1/payees", Body: []byte(`{"name":"P"}`)}
	if res := replay(t, c, credential, at, q)[0]; res.Result != replayLater {
		t.Errorf("out of time = %+v", res)
	}
	c.replay.time = time.Minute
	// It says nothing of the row it made: the phone would never know of it.
	if res := replay(t, c, credential, at, q)[0]; res.Result != replayDone {
		t.Errorf("then = %+v", res)
	}
	q = replayRequest{ID: "v", Method: "POST", Path: "/api/v1/wallets/1/vehicles", Body: []byte(`{"name":"V"}`)}
	if res := replay(t, c, credential, at, q)[0]; res.Code != "result_differs" || sqlInt(t, c, `SELECT COUNT(*) FROM vehicles`) != 0 {
		t.Errorf("a row the phone did not make = %+v", res)
	}
}

// Whatever a handler wrote before it said no is undone, and an error of the
// server's own is no answer.
func TestReplayUndoesWhatWasRefused(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	at := cursor(t, c, credential)
	before := contents(t, c)
	plain := c.replay.h
	for status, want := range map[int]string{http.StatusTeapot: replayRefused, http.StatusInternalServerError: replayFailed} {
		c.replay.h = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			plain.ServeHTTP(httptest.NewRecorder(), r)
			writeError(w, status, "no", "no")
		})
		q := replayRequest{ID: want, Method: "POST", Path: "/api/v1/wallets/1/payees", Body: []byte(`{"name":"P"}`)}
		if res := replay(t, c, credential, at, q)[0]; res.Result != want {
			t.Errorf("%d = %+v, want %s", status, res, want)
		}
		sameContents(t, want, contents(t, c), before)
	}
	// Nor is a panic outside the handler, and the database goes on.
	c.replay.h = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		plain.ServeHTTP(w, r)
		panic("a bug")
	})
	bug := replayRequest{ID: "bug", Method: "POST", Path: "/api/v1/wallets/1/payees", Body: []byte(`{"name":"P"}`)}
	if status, out, _ := replayStatus(t, c, credential, obj{"cursor": at, "requests": []replayRequest{bug}}); status != http.StatusInternalServerError {
		t.Errorf("a panic = %d %v", status, out)
	}
	sameContents(t, "a panic", contents(t, c), before)
	c.replay.h = plain
	for _, body := range []string{`{"ids":["x"]}`, `{"ids":[]}`, `{}`} {
		q := replayRequest{ID: body, Method: "POST", Path: "/api/v1/wallets/1/transactions/bulk-delete", Body: []byte(body)}
		if res := replay(t, c, credential, at, q)[0]; res.Result != replayRefused || res.Status != http.StatusBadRequest {
			t.Errorf("bulk delete of %s = %+v", body, res)
		}
	}
	sqlExec(t, c.st.Write(), `DELETE FROM sync_receipts WHERE request_id LIKE '{%'`)
	if n := sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts`); n != 1 {
		t.Errorf("%d receipts, want the refused one's", n)
	}
	// It says that it put back a row it did not.
	q := replayRequest{
		ID: "put back", Method: "POST", Path: "/api/v1/wallets/1/vehicles", Body: []byte(`{"name":"V"}`),
		Created: []madeRow{{Table: "vehicles", ID: appsync.Block("vehicles")}, {Table: "transactions", ID: 1}},
	}
	if res := replay(t, c, credential, at, q)[0]; res.Code != "result_differs" {
		t.Errorf("a row not put back = %+v", res)
	}
	sameContents(t, "put back", contents(t, c), before)
}

// Pinning what is pinned, or remembering a file's columns again, makes no row.
func TestReplaySavesOverWhatIsThere(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone, web := c.phone(), &recorder{testClient: c}
	for _, r := range []*recorder{phone, web} {
		r.send("POST", "/wallets/1/dashboard/pins", obj{"kind": "account", "accountId": 1})
		r.send("PUT", "/wallets/1/import/csv-mappings", obj{"columns": []string{"A"}, "mapping": obj{"date": 0}, "decimalChar": "."})
	}
	pin, mapping := phone.queue[0].Created[0].ID, phone.queue[1].Created[0].ID
	phone.send("DELETE", fmt.Sprintf("/wallets/1/dashboard/pins/%d", pin), nil)
	phone.send("DELETE", fmt.Sprintf("/wallets/1/import/csv-mappings/%d", mapping), nil)
	allDone(t, phone.queue, replay(t, c, credential, cursor(t, c, credential), phone.queue...))
	if n := sqlInt(t, c, `SELECT (SELECT COUNT(*) FROM dashboard_pins) + (SELECT COUNT(*) FROM csv_mappings)`); n != 0 {
		t.Errorf("%d left of what the phone took away", n)
	}
}

// A currency gets its rate once the batch is over, which is a change of the
// server's own: what was cut off after it asks for the changes first.
func TestReplayAfterACurrency(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	phone := c.phone()
	usd := phone.send("POST", "/wallets/1/currencies", obj{"isoCode": "USD"})
	phone.send("POST", "/wallets/1/accounts", obj{"name": "Dollars", "type": "cash", "currencyId": usd})
	at := cursor(t, c, credential)
	allDone(t, phone.queue[:1], replay(t, c, credential, at, phone.queue[0]))
	res := replay(t, c, credential, at, phone.queue...)
	if res[0].Result != replayDone || res[1].Result != replayChanges {
		t.Fatalf("sent again = %+v", res)
	}
	allDone(t, phone.queue, replay(t, c, credential, cursor(t, c, credential), phone.queue...))
}
