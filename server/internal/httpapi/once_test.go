package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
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
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, base+"/api/v1"+path, strings.NewReader(body))
		req.Header.Set("X-Requested-With", "test")
		req.Header.Set(saveNumber, number)
		resp, err := c.hc.Do(req)
		if err != nil {
			t.Fatal(err)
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
	srv := httptest.NewServer(New(Options{
		Auth: auth.NewService(db.New(c.st.Write())), Once: c.replay,
		Wallets: wallet.NewService(c.st.Write()), Transactions: transaction.NewService(c.st.Write()),
	}))
	t.Cleanup(srv.Close)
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
	if code, _ := send(srv.URL, "/wallets/2/transactions", "c", good); code != http.StatusNotFound {
		t.Errorf("a stranger's wallet: %d", code)
	}
}
