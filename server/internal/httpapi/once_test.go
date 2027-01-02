package httpapi

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/wallet"
)

func TestANumberedSaveRunsOnce(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)
	send := func(base, path, number, body string) (int, string) {
		req, _ := http.NewRequest(http.MethodPost, base+"/api/v1"+path, strings.NewReader(body))
		req.Header.Set("X-Requested-With", "test")
		req.Header.Set(saveNumber, number)
		resp, err := c.hc.Do(req)
		if err != nil {
			t.Error(err) // not Fatal: two are sent at once
			return 0, ""
		}
		defer resp.Body.Close()
		out, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(out)
	}
	for _, q := range []string{
		`INSERT INTO wallets (id, title) VALUES (1, 'Home')`,
		`INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 1, 'owner')`,
		`INSERT INTO currencies (id, wallet_id, iso_code, name, symbol, frac_digits) VALUES (1, 1, 'EUR', 'Euro', '', 2)`,
		`INSERT INTO accounts (id, wallet_id, currency_id, name, type) VALUES (1, 1, 1, 'Main', 'bank')`,
	} {
		if _, err := c.st.Write().Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	serve := func(c *testClient) *httptest.Server {
		srv := httptest.NewServer(New(Options{
			Auth: auth.NewService(db.New(c.st.Write())), Once: c.replay,
			Wallets: wallet.NewService(c.st.Write()), Transactions: transaction.NewService(c.st.Write()),
		}))
		t.Cleanup(srv.Close)
		return srv
	}
	srv := serve(c)
	rows := func(table string) (n int) {
		t.Helper()
		if err := c.st.Write().QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	const path, good = "/wallets/1/transactions", `{"accountId":1,"date":"2026-01-01","amount":-5,"tags":["new"]}`
	// The tag is made before the split is found wrong: a refused save leaves nothing, not even its number.
	if code, _ := send(srv.URL, path, "a", `{"accountId":1,"date":"never","amount":-5,"tags":["new"]}`); code != http.StatusBadRequest {
		t.Fatalf("a wrong save: %d", code)
	}
	if n := rows("numbered_saves") + rows("tags"); n != 0 {
		t.Errorf("a refused save left %d rows", n)
	}
	code, first := send(srv.URL, path, "a", good)
	if code != http.StatusCreated || !strings.Contains(first, `"id":`) {
		t.Fatalf("the save: %d %s", code, first)
	}
	if code, again := send(srv.URL, path, "a", good); code != http.StatusCreated || again != first {
		t.Errorf("sent again: %d %s, want %s", code, again, first)
	}
	if code, out := send(srv.URL, path, "a", strings.Replace(good, "-5", "-6", 1)); code != http.StatusConflict || !strings.Contains(out, "number_reused") {
		t.Errorf("another save with that number: %d %s", code, out)
	}
	if n := rows("transactions"); n != 1 {
		t.Errorf("%d transactions, want 1", n)
	}
	// Nobody may take a number for safe where it is not kept.
	if code, _ := send(srv.URL, "/wallets/1/transactions/duplicates", "b", good); code != http.StatusBadRequest {
		t.Errorf("a route without numbers: %d", code)
	}
	if code, _ := send(srv.URL, path, "b", strings.Repeat(" ", maxJSONBody)+good); code != http.StatusRequestEntityTooLarge {
		t.Errorf("too large: %d", code)
	}
	if code, _ := send(srv.URL, "/wallets/2/transactions", "c", good); code != http.StatusNotFound {
		t.Errorf("a stranger's wallet: %d", code)
	}

	// The same one twice at once, as two taps or a lost answer and the next try.
	answers := make([]string, 8)
	var all sync.WaitGroup
	for i := range answers {
		all.Go(func() { _, answers[i] = send(srv.URL, path, "d", good) })
	}
	all.Wait()
	if n := rows("transactions"); n != 2 || len(slices.Compact(answers)) != 1 {
		t.Errorf("sent %d times at once: %d transactions, want 2, and answers %q", len(answers), n, answers)
	}

	// Another person's number is not theirs, even in the same wallet.
	c.do(http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	bob := c.fork()
	bob.do(http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "bob", "password": "bobssecret"}, true).Body.Close()
	if _, err := c.st.Write().Exec(`INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 2, 'owner')`); err != nil {
		t.Fatal(err)
	}
	mine := c.hc
	c.hc = bob.hc
	if code, out := send(srv.URL, path, "a", good); code != http.StatusConflict || out == first {
		t.Errorf("another person with that number: %d %s", code, out)
	}
	c.hc = mine

	// The server ends after the save, and the next one still knows it.
	srv.Close()
	if err := c.st.Close(); err != nil {
		t.Fatal(err)
	}
	next := openTestAPI(t, c.dir)
	if code, again := send(serve(next).URL, path, "a", good); code != http.StatusCreated || again != first {
		t.Errorf("sent again to the next server: %d %s, want %s", code, again, first)
	}
	c = next
	if n := rows("transactions"); n != 2 {
		t.Errorf("%d transactions after that, want 2", n)
	}
}

// twice sends each change with a number, and then again as after a lost answer.
type twice struct {
	t    *testing.T
	sent int
}

func (w *twice) RoundTrip(r *http.Request) (*http.Response, error) {
	var body []byte
	if r.Body != nil {
		body, _ = io.ReadAll(r.Body)
	}
	w.sent++
	var was string
	for again := range 2 {
		next := r.Clone(r.Context())
		if len(body) > 0 {
			next.Body = io.NopCloser(bytes.NewReader(body))
		}
		next.Header.Set(saveNumber, fmt.Sprint("number ", w.sent))
		resp, err := http.DefaultTransport.RoundTrip(next)
		if err != nil {
			return nil, err
		}
		out, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		got := fmt.Sprint(resp.StatusCode, " ", string(out))
		if again == 1 {
			if got != was {
				w.t.Errorf("%s %s again = %s, want %s", r.Method, r.URL.Path, got, was)
			}
			resp.Body = io.NopCloser(bytes.NewReader(out))
			return resp, nil
		}
		was = got
	}
	panic("unreachable")
}

// Whatever the app may send with a number changes the data once when it is sent
// twice, and as it does without one.
func TestEveryNumberedRouteRunsOnce(t *testing.T) {
	skipInOps(t)
	c := seedBase(t)
	plain, numbered, web := c.twin(), c.twin(), &recorder{testClient: c.twin()}
	numbered.hc = &http.Client{Jar: c.hc.Jar, Transport: &twice{t: t}}
	var ran atomic.Int32
	handler := numbered.replay.h
	numbered.replay.h = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ran.Add(1)
		handler.ServeHTTP(w, r)
	})
	everything(web) // TestReplayEveryQueuedRoute sees that no route is missing in it
	for i, q := range web.queue {
		if q.File != nil { // as large as a photo
			photo := *q.File
			photo.Data = append(slices.Clone(photo.Data), make([]byte, 3<<20)...)
			q.File = &photo
		}
		for _, to := range []*testClient{plain, numbered} {
			q.Path = to.ownUndo(q)
			if status, out := to.online(q); status >= 400 {
				t.Fatalf("%d, %s %s %s = %d %v", i, q.Method, q.Path, q.Body, status, out)
			}
		}
		what := fmt.Sprintf("after %d, %s %s %s", i, q.Method, q.Path, q.Body)
		sameContents(t, what, contents(t, numbered), contents(t, plain))
		if int(ran.Load()) != i+1 { // some changes look the same when they are made twice
			t.Errorf("%s: %d changes ran, want %d", what, ran.Load(), i+1)
		}
		if t.Failed() {
			t.FailNow()
		}
	}
	if a, b := files(t, numbered), files(t, plain); a != b {
		t.Errorf("%d files with numbers, %d without", a, b)
	}
}
