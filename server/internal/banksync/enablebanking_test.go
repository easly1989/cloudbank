package banksync

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/assignment"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
	"github.com/easly1989/cloudbank/server/internal/transfer"
)

// ebSessionJSON is the POST /sessions response — full account objects + access.
const ebSessionJSON = `{"session_id":"sess-1","access":{"valid_until":"2024-09-30T00:00:00.000000+00:00"},"accounts":[
  {"uid":"acc-uid-1","name":"Conto Corrente","currency":"EUR","account_id":{"iban":"IT60X0542811101000000123456"}},
  {"uid":"acc-uid-2","name":"Risparmio","currency":"EUR","account_id":{"iban":"IT99Y0000000000000000000000"}}
]}`

// ebSessionGetJSON is the GET /sessions/{id} response — uid strings only (the
// real Enable Banking shape). The code must not depend on this for account data.
const ebSessionGetJSON = `{"session_id":"sess-1","accounts":["acc-uid-1","acc-uid-2"],"accounts_data":[{"uid":"acc-uid-1"},{"uid":"acc-uid-2"}]}`

const ebTxnsJSON = `{"transactions":[
  {"entry_reference":"e1","transaction_amount":{"amount":"12.34","currency":"EUR"},"credit_debit_indicator":"DBIT","status":"BOOK","booking_date":"2024-06-10","remittance_information":["Grocery"]},
  {"entry_reference":"e2","transaction_amount":{"amount":"1000.00","currency":"EUR"},"credit_debit_indicator":"CRDT","status":"BOOK","booking_date":"2024-06-11","remittance_information":["Salary"]}
]}`

// genTestKey returns a fresh RSA key and its PKCS#8 PEM (never a real user key).
func genTestKey(t *testing.T) (*rsa.PrivateKey, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("genkey: %v", err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return key, string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

// verifyJWT checks the RS256 signature and the header claims the client sets.
func verifyJWT(pub *rsa.PublicKey, token string) error {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return fmt.Errorf("token has %d parts", len(parts))
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return err
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, digest[:], sig); err != nil {
		return err
	}
	hb, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return err
	}
	var hdr map[string]string
	if err := json.Unmarshal(hb, &hdr); err != nil {
		return err
	}
	if hdr["alg"] != "RS256" || hdr["kid"] == "" {
		return fmt.Errorf("bad header %v", hdr)
	}
	return nil
}

func jsonResp(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
}

// ebMockDoer answers Enable Banking calls and verifies the JWT on every request.
type ebMockDoer struct {
	pub        *rsa.PublicKey
	t          *testing.T
	txnFetches int
	balFetches int
	// failTxnAccount, when set, makes GET /accounts/<uid>/transactions return 500
	// for that account (e.g. a card the bank does not expose), to exercise
	// per-account sync resilience.
	failTxnAccount string
	// sessionJSON, when set, replaces the POST /sessions answer (a later
	// authorisation that names the same accounts with new uids).
	sessionJSON string
	// txnsJSON, when set, replaces the transactions answer; dateFrom records the
	// date_from of the last transactions call.
	txnsJSON string
	dateFrom string
}

func (m *ebMockDoer) Do(r *http.Request) (*http.Response, error) {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return jsonResp(http.StatusUnauthorized, `{"error":"no token"}`), nil
	}
	if err := verifyJWT(m.pub, strings.TrimPrefix(auth, "Bearer ")); err != nil {
		m.t.Errorf("request %s %s: bad jwt: %v", r.Method, r.URL.Path, err)
		return jsonResp(http.StatusUnauthorized, `{"error":"bad token"}`), nil
	}
	p := r.URL.Path
	switch {
	case r.Method == http.MethodPost && strings.HasSuffix(p, "/auth"):
		return jsonResp(200, `{"url":"https://bank.example/authorize?x=1","authorization_id":"auth-1"}`), nil
	case r.Method == http.MethodPost && strings.HasSuffix(p, "/sessions"):
		if m.sessionJSON != "" {
			return jsonResp(200, m.sessionJSON), nil
		}
		return jsonResp(200, ebSessionJSON), nil
	case r.Method == http.MethodGet && strings.Contains(p, "/sessions/"):
		return jsonResp(200, ebSessionGetJSON), nil
	case r.Method == http.MethodDelete && strings.Contains(p, "/sessions/"):
		return jsonResp(200, `{}`), nil
	case strings.HasSuffix(p, "/transactions"):
		if m.failTxnAccount != "" && strings.Contains(p, "/accounts/"+m.failTxnAccount+"/") {
			return jsonResp(http.StatusInternalServerError, `{"error":"transactions not available for this account"}`), nil
		}
		m.txnFetches++
		m.dateFrom = r.URL.Query().Get("date_from")
		if m.txnsJSON != "" {
			return jsonResp(200, m.txnsJSON), nil
		}
		return jsonResp(200, ebTxnsJSON), nil
	case strings.HasSuffix(p, "/balances"):
		m.balFetches++
		return jsonResp(200, `{"balances":[{"balance_amount":{"amount":"500.00","currency":"EUR"},"balance_type":"CLBD"}]}`), nil
	case r.Method == http.MethodGet && strings.HasSuffix(p, "/aspsps"):
		return jsonResp(200, `{"aspsps":[{"name":"IntesaSanpaolo","country":"IT"}]}`), nil
	}
	return jsonResp(http.StatusNotFound, `{"error":"not found"}`), nil
}

func newEBFixture(t *testing.T) (*Service, *db.Queries, int64, int64, string) {
	t.Helper()
	st, err := openStore(t)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	q := db.New(st.Write())
	ctx := context.Background()
	w, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "W"})
	cur, _ := q.InsertCurrency(ctx, db.InsertCurrencyParams{
		WalletID: w.ID, IsoCode: "EUR", Name: "Euro", Symbol: "€",
		DecimalChar: ",", GroupChar: ".", FracDigits: 2, IsBase: 1, Rate: 1,
	})
	acc, _ := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: w.ID, Name: "Checking", Type: "checking", CurrencyID: cur.ID, Position: 1,
	})
	imp := importio.NewService(st.Write(), transaction.NewService(st.Write()),
		assignment.NewService(st.Write()), account.NewServiceWithRead(st.Read(), st.Write()))
	svc := NewService(st.Read(), st.Write(), imp)
	key, pemStr := genTestKey(t)
	svc.hc = &ebMockDoer{pub: &key.PublicKey, t: t}
	svc.syncStagger = 0
	return svc, q, w.ID, acc.ID, pemStr
}

func TestEnableBankingBalanceCaching(t *testing.T) {
	svc, _, wid, _, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	mock := svc.hc.(*ebMockDoer)

	// First open fetches each account's balance from the provider and caches it.
	first, err := svc.RemoteAccounts(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("RemoteAccounts: %v", err)
	}
	if len(first) != 2 || first[0].Balance != "500.00" {
		t.Fatalf("first RemoteAccounts = %+v", first)
	}
	if mock.balFetches != len(first) {
		t.Fatalf("first open made %d balance calls, want %d", mock.balFetches, len(first))
	}

	// A second open within the cache TTL serves balances from the cache: no new
	// provider calls, same values.
	before := mock.balFetches
	second, err := svc.RemoteAccounts(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("RemoteAccounts (cached): %v", err)
	}
	if mock.balFetches != before {
		t.Fatalf("cached open made %d extra balance calls, want 0", mock.balFetches-before)
	}
	if len(second) != 2 || second[0].Balance != "500.00" {
		t.Fatalf("cached RemoteAccounts = %+v", second)
	}
}

func TestTxnStatusStats(t *testing.T) {
	txns := []ebTxn{
		{Status: "BOOK", BookingDate: "2024-06-10"},
		{Status: "book", ValueDate: "2024-06-11"}, // case-insensitive
		{Status: "PDNG", BookingDate: "2024-06-12"},
		{Status: "PDNG"}, // pending with no usable date → droppable
		{Status: "", TransactionDate: "2024-06-13"},
	}
	booked, pending, other, pendingDroppedNoDate := txnStatusStats(txns)
	if booked != 2 || pending != 2 || other != 1 || pendingDroppedNoDate != 1 {
		t.Fatalf("stats = booked %d / pending %d / other %d / pendingDroppedNoDate %d; want 2/2/1/1",
			booked, pending, other, pendingDroppedNoDate)
	}
}

func TestEnableBankingPendingProbe(t *testing.T) {
	svc, _, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}
	mock := svc.hc.(*ebMockDoer)

	// Probe off (default): a single transactions call for the linked account.
	mock.txnFetches = 0
	if _, err := svc.Sync(ctx, wid, conn.ID); err != nil {
		t.Fatalf("Sync (probe off): %v", err)
	}
	if mock.txnFetches != 1 {
		t.Fatalf("probe off made %d transactions calls, want 1", mock.txnFetches)
	}

	// Probe on: one extra PDNG call for the linked account.
	t.Setenv("CB_BANK_SYNC_DEBUG_PENDING", "1")
	mock.txnFetches = 0
	if _, err := svc.Sync(ctx, wid, conn.ID); err != nil {
		t.Fatalf("Sync (probe on): %v", err)
	}
	if mock.txnFetches != 2 {
		t.Fatalf("probe on made %d transactions calls, want 2", mock.txnFetches)
	}
}

func TestEnableBankingJWT(t *testing.T) {
	key, pemStr := genTestKey(t)
	cl, err := newEnableBankingClient(nil, "app-xyz", pemStr)
	if err != nil {
		t.Fatalf("newEnableBankingClient: %v", err)
	}
	tok, err := cl.jwt(time.Now())
	if err != nil {
		t.Fatalf("jwt: %v", err)
	}
	if err := verifyJWT(&key.PublicKey, tok); err != nil {
		t.Fatalf("verify: %v", err)
	}
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	if err := verifyJWT(&other.PublicKey, tok); err == nil {
		t.Fatalf("verify with the wrong key should fail")
	}
	// A malformed key is rejected.
	if _, err := newEnableBankingClient(nil, "app", "not a key"); err == nil {
		t.Fatalf("expected error for malformed key")
	}
}

func TestEnableBankingAuthSyncDedup(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()

	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	cfg, _ := svc.EBankingConfig(ctx, wid)
	if !cfg.Configured || cfg.AppID != "app-123" || cfg.Environment != "sandbox" {
		t.Fatalf("config view: %+v", cfg)
	}

	url, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	if url == "" || state == "" {
		t.Fatalf("start auth returned empty url/state")
	}

	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if conn.Provider != providerEnableBanking || conn.Aspsp != "IntesaSanpaolo" || conn.Country != "IT" {
		t.Fatalf("connection: %+v", conn)
	}
	// The accounts and consent expiry from POST /sessions are persisted on the
	// connection (so listing/sync do not depend on GET /sessions/{id}).
	row, err := q.GetBankConnection(ctx, conn.ID)
	if err != nil || row.ValidUntil == "" || row.AccountsJson == "" || row.AccountsJson == "[]" {
		t.Fatalf("connection not fully persisted: validUntil=%q accounts=%q err=%v", row.ValidUntil, row.AccountsJson, err)
	}

	remotes, err := svc.RemoteAccounts(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("RemoteAccounts: %v", err)
	}
	if len(remotes) != 2 || remotes[0].ExternalID != "acc-uid-1" || remotes[0].Balance != "500.00" ||
		remotes[0].Number != "IT60X0542811101000000123456" {
		t.Fatalf("remotes: %+v", remotes)
	}

	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}
	// The checking account had no number, so it takes the bank's IBAN (#775).
	if a, err := q.GetAccount(ctx, acc); err != nil || a.Number != "IT60X0542811101000000123456" {
		t.Fatalf("linked account number = %q (%v), want the IBAN", a.Number, err)
	}

	res, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}
	if res.Imported != 2 || res.Accounts != 1 {
		t.Fatalf("first sync = %+v, want imported 2 / accounts 1", res)
	}
	rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
	if len(rows) != 2 {
		t.Fatalf("account has %d transactions, want 2", len(rows))
	}
	var sum int64
	for _, r := range rows {
		sum += r.Amount
	}
	if sum != -1234+100000 { // -12.34 (DBIT) + 1000.00 (CRDT) at 2 dp
		t.Fatalf("amount sum = %d, want %d", sum, -1234+100000)
	}

	res2, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("Sync 2: %v", err)
	}
	if res2.Imported != 0 {
		t.Fatalf("re-sync imported %d, want 0 (deduped)", res2.Imported)
	}
}

func TestEnableBankingConfigKeepKey(t *testing.T) {
	svc, _, wid, _, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("initial config: %v", err)
	}
	// An empty private key keeps the stored one; app id / environment still change.
	if err := svc.SetEBankingConfig(ctx, wid, "app-2", "", "production"); err != nil {
		t.Fatalf("keep-key update: %v", err)
	}
	cfg, _ := svc.EBankingConfig(ctx, wid)
	if cfg.AppID != "app-2" || cfg.Environment != "production" {
		t.Fatalf("config after keep-key update: %+v", cfg)
	}
	// The kept key still authenticates (client builds and signs a valid JWT).
	if _, err := svc.EBankingBanks(ctx, wid, "IT"); err != nil {
		t.Fatalf("banks with kept key: %v", err)
	}
	// An empty key with no existing config is rejected.
	svc2, _, wid2, _, _ := newEBFixture(t)
	if err := svc2.SetEBankingConfig(ctx, wid2, "app", "", "sandbox"); err != ErrInvalid {
		t.Fatalf("empty key without config: err = %v, want ErrInvalid", err)
	}
}

func TestEnableBankingSecretsEncryptedAtRest(t *testing.T) {
	c, err := secrets.New("test-encryption-key")
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	secrets.Configure(c)
	t.Cleanup(func() { secrets.Configure(nil) })

	svc, q, wid, _, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	// The stored private key is ciphertext, not the PEM.
	raw, err := q.GetEBankingConfig(ctx, wid)
	if err != nil {
		t.Fatalf("GetEBankingConfig: %v", err)
	}
	if raw.PrivateKey == pemStr || strings.Contains(raw.PrivateKey, "PRIVATE KEY") {
		t.Fatalf("private key stored in plaintext at rest: %.24q", raw.PrivateKey)
	}
	// It is still usable: the client decrypts it and authenticates.
	if _, err := svc.EBankingBanks(ctx, wid, "IT"); err != nil {
		t.Fatalf("EBankingBanks with encrypted key: %v", err)
	}

	// Connecting a bank stores the session id (access_url) encrypted too.
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "x", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	crow, err := q.GetBankConnection(ctx, conn.ID)
	if err != nil || crow.AccessUrl == "sess-1" || strings.Contains(crow.AccessUrl, "sess-1") {
		t.Fatalf("session id (access_url) not encrypted at rest: %q err=%v", crow.AccessUrl, err)
	}
	// Remote accounts still resolve (they read the persisted account list).
	if rem, err := svc.RemoteAccounts(ctx, wid, conn.ID); err != nil || len(rem) != 2 {
		t.Fatalf("RemoteAccounts after encrypted connect: n=%d err=%v", len(rem), err)
	}
}

func TestEnableBankingReauthKeepsLinks(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("config: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}

	// Reauthorize the same connection.
	_, state2, err := svc.EBankingStartReauth(ctx, wid, conn.ID, "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartReauth: %v", err)
	}
	conn2, err := svc.EBankingCompleteAuth(ctx, wid, state2, "code2")
	if err != nil {
		t.Fatalf("CompleteAuth (reauth): %v", err)
	}
	// The connection is refreshed in place, not duplicated.
	if conn2.ID != conn.ID {
		t.Fatalf("reauth created a new connection %d (want %d)", conn2.ID, conn.ID)
	}
	if conns, _ := svc.ListConnections(ctx, wid); len(conns) != 1 {
		t.Fatalf("want 1 connection after reauth, got %d", len(conns))
	}
	// The account link survived, and the consent expiry is set.
	links, _ := q.ListBankLinks(ctx, conn.ID)
	if len(links) != 1 || links[0].ExternalID != "acc-uid-1" {
		t.Fatalf("link lost after reauth: %+v", links)
	}
	if conn2.ValidUntil == "" {
		t.Fatalf("validUntil not populated after reauth")
	}

	// Another wallet cannot reauthorize this connection.
	other, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	if _, _, err := svc.EBankingStartReauth(ctx, other.ID, conn.ID, "https://cb.example/bank-sync/callback"); err != ErrNotFound {
		t.Fatalf("cross-wallet reauth err = %v, want ErrNotFound", err)
	}
}

// A re-authorisation can name the same accounts with new uids (#865). The links
// follow them by IBAN, and the sync goes on importing; an account the new
// session does not hold makes the sync fail, naming it, instead of a silent "ok".
func TestEnableBankingReauthNewUIDs(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("config: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}
	reauth := func(session string) {
		t.Helper()
		svc.hc.(*ebMockDoer).sessionJSON = session
		_, st, err := svc.EBankingStartReauth(ctx, wid, conn.ID, "https://cb.example/bank-sync/callback")
		if err != nil {
			t.Fatalf("StartReauth: %v", err)
		}
		if _, err := svc.EBankingCompleteAuth(ctx, wid, st, "code-again"); err != nil {
			t.Fatalf("CompleteAuth (reauth): %v", err)
		}
	}

	// Same IBANs, new uids, listed the other way round.
	reauth(`{"session_id":"sess-2","access":{"valid_until":"2025-09-30T00:00:00.000000+00:00"},"accounts":[
	  {"uid":"new-uid-2","name":"Risparmio","currency":"EUR","account_id":{"iban":"IT99Y0000000000000000000000"}},
	  {"uid":"new-uid-1","name":"Conto Corrente","currency":"EUR","account_id":{"iban":"IT60 X054 2811 1010 0000 0123 456"}}
	]}`)
	links, _ := q.ListBankLinks(ctx, conn.ID)
	if len(links) != 1 || links[0].ExternalID != "new-uid-1" || links[0].AccountID != acc {
		t.Fatalf("links after reauth = %+v, want new-uid-1 -> %d", links, acc)
	}
	res, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil || res.Accounts != 1 || res.Imported != 2 {
		t.Fatalf("sync after reauth = %+v err=%v, want 1 account, 2 imported", res, err)
	}

	// The account is gone from the next session: the link stays, the sync fails.
	reauth(`{"session_id":"sess-3","access":{"valid_until":"2025-09-30T00:00:00.000000+00:00"},"accounts":[
	  {"uid":"other-uid","name":"Risparmio","currency":"EUR","account_id":{"iban":"IT99Y0000000000000000000000"}}
	]}`)
	res, err = svc.Sync(ctx, wid, conn.ID)
	if err != nil || res.Accounts != 0 || res.Failed != 1 {
		t.Fatalf("sync with the account gone = %+v err=%v, want 0 accounts, 1 failed", res, err)
	}
	row, _ := q.GetBankConnection(ctx, conn.ID)
	if row.LastSyncStatus != "error" || !strings.Contains(row.LastSyncMessage, "Checking") ||
		!strings.Contains(row.LastSyncMessage, "link it again") {
		t.Fatalf("outcome = %q %q, want an error naming Checking", row.LastSyncStatus, row.LastSyncMessage)
	}
}

// Two accounts whose uids swap at the re-authorisation keep their own links.
// Links broken by an older re-authorisation cannot follow their accounts. Once
// the account is linked again under its new uid, the old link is dropped and
// the sync is clean.
func TestEnableBankingStaleLinkDroppedOnceRelinked(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("config: %v", err)
	}
	_, state, _ := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "Intesa", "https://cb.example/bank-sync/callback")
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	// A link to a uid the session no longer holds, as left by an older release.
	_ = svc.Link(ctx, wid, conn.ID, "lost-uid", acc)
	if res, _ := svc.Sync(ctx, wid, conn.ID); res.Failed != 1 {
		t.Fatalf("stale link alone: %+v, want 1 failed", res)
	}
	_ = svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc)
	res, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil || res.Accounts != 1 || res.Failed != 0 {
		t.Fatalf("after relinking: %+v err=%v, want 1 account, 0 failed", res, err)
	}
	links, _ := q.ListBankLinks(ctx, conn.ID)
	if len(links) != 1 || links[0].ExternalID != "acc-uid-1" {
		t.Fatalf("links = %+v, want only acc-uid-1", links)
	}
}

func TestEnableBankingReauthSwappedUIDs(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("config: %v", err)
	}
	first, _ := q.GetAccount(ctx, acc)
	acc2, err := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: wid, Name: "Savings", Type: "savings", CurrencyID: first.CurrencyID, Position: 2,
	})
	if err != nil {
		t.Fatalf("InsertAccount: %v", err)
	}
	_, state, _ := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "Intesa", "https://cb.example/bank-sync/callback")
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	_ = svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc)
	_ = svc.Link(ctx, wid, conn.ID, "acc-uid-2", acc2.ID)

	svc.hc.(*ebMockDoer).sessionJSON = `{"session_id":"sess-2","access":{"valid_until":"2025-09-30T00:00:00.000000+00:00"},"accounts":[
	  {"uid":"acc-uid-2","name":"Conto Corrente","currency":"EUR","account_id":{"iban":"IT60X0542811101000000123456"}},
	  {"uid":"acc-uid-1","name":"Risparmio","currency":"EUR","account_id":{"iban":"IT99Y0000000000000000000000"}}
	]}`
	_, st, _ := svc.EBankingStartReauth(ctx, wid, conn.ID, "https://cb.example/bank-sync/callback")
	if _, err := svc.EBankingCompleteAuth(ctx, wid, st, "code-again"); err != nil {
		t.Fatalf("CompleteAuth (reauth): %v", err)
	}
	links, _ := q.ListBankLinks(ctx, conn.ID)
	got := map[string]int64{}
	for _, l := range links {
		got[l.ExternalID] = l.AccountID
	}
	if len(got) != 2 || got["acc-uid-2"] != acc || got["acc-uid-1"] != acc2.ID {
		t.Fatalf("links after the swap = %v, want acc-uid-2 -> %d, acc-uid-1 -> %d", got, acc, acc2.ID)
	}
}

func TestRenamedAccounts(t *testing.T) {
	before := []ebStoredAccount{
		{UID: "a", IBAN: "IT60X0542811101000000123456"},
		{UID: "card", IBAN: "IT60X0542811101000000123456", Card: true},
		{UID: "same", IBAN: "IT11"},
		{UID: "noiban"},
		{UID: "dup1", IBAN: "IT22"},
		{UID: "dup2", IBAN: "IT22"},
	}
	after := []ebStoredAccount{
		{UID: "a2", IBAN: "it60 x054 2811 1010 0000 0123 456"},
		{UID: "card2", IBAN: "IT60X0542811101000000123456", Card: true},
		{UID: "same", IBAN: "IT11"},
		{UID: "x", IBAN: "IT22"},
		{UID: "noiban2"},
	}
	got := renamedAccounts(before, after)
	want := map[string]string{"a": "a2", "card": "card2"}
	if len(got) != len(want) || got["a"] != "a2" || got["card"] != "card2" {
		t.Fatalf("renamedAccounts = %v, want %v", got, want)
	}
}

// The one-candidate rule (#870): a linked account the identifiers cannot place
// follows the only new account of its currency and kind, and never guesses
// between two.
func TestLoneMatches(t *testing.T) {
	before := []ebStoredAccount{
		{UID: "card1", Currency: "EUR", IBAN: "5398********7465", Card: true}, // masked number changed
		{UID: "bare1", Currency: "USD", Card: true},                           // no identifier
		{UID: "iban1", Currency: "GBP", IBAN: "GB11"},                         // IBAN changed: another account
		{UID: "two1", Currency: "CHF", Card: true},                            // two candidates
		{UID: "free1", Currency: "JPY", Card: true},                           // not linked
		{UID: "kept", Currency: "SEK", Card: true},                            // still in the session
	}
	after := []ebStoredAccount{
		{UID: "card2", Currency: "eur", IBAN: "5398********9911", Card: true},
		{UID: "bare2", Currency: "USD", Card: true},
		{UID: "iban2", Currency: "GBP", IBAN: "GB22"},
		{UID: "two2", Currency: "CHF", Card: true},
		{UID: "two3", Currency: "CHF", Card: true},
		{UID: "free2", Currency: "JPY", Card: true},
		{UID: "kept", Currency: "SEK", Card: true},
		{UID: "sek2", Currency: "SEK", Card: true},
	}
	linked := map[string]bool{"card1": true, "bare1": true, "iban1": true, "two1": true, "kept": true}
	got := loneMatches(before, after, linked, map[string]string{})
	if len(got) != 2 || got["card1"] != "card2" || got["bare1"] != "bare2" {
		t.Fatalf("loneMatches = %v, want card1 -> card2, bare1 -> bare2", got)
	}
	// A new account an IBAN match already took is no candidate.
	got = loneMatches(before, after, linked, map[string]string{"x": "card2"})
	if _, ok := got["card1"]; ok {
		t.Fatalf("loneMatches paired card1 with a taken account: %v", got)
	}
}

// A reconnect links a card whose masked number changed by itself, and says so;
// with two cards to choose from it links neither, the connection lists the lost
// link, and linking the account again clears it (#870).
func TestEnableBankingReauthLoneMatch(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("config: %v", err)
	}
	mock := svc.hc.(*ebMockDoer)
	session := func(id string, cards ...string) string {
		accs := `{"uid":"cur-` + id + `","name":"Conto","currency":"EUR","account_id":{"iban":"IT60X0542811101000000123456"}}`
		for _, c := range cards {
			accs += `,{"uid":"` + c + `","currency":"EUR","product":"Carta","account_id":{"other":{"identification":"5398********` + c[len(c)-4:] + `","scheme_name":"CPAN"}}}`
		}
		return `{"session_id":"sess-` + id + `","access":{"valid_until":"2025-09-30T00:00:00.000000+00:00"},"accounts":[` + accs + `]}`
	}
	mock.sessionJSON = session("1", "card-1111")
	_, state, _ := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "Intesa", "https://cb.example/bank-sync/callback")
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "card-1111", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}
	reauth := func(s string) Connection {
		t.Helper()
		mock.sessionJSON = s
		_, st, err := svc.EBankingStartReauth(ctx, wid, conn.ID, "https://cb.example/bank-sync/callback")
		if err != nil {
			t.Fatalf("StartReauth: %v", err)
		}
		c, err := svc.EBankingCompleteAuth(ctx, wid, st, "code-again")
		if err != nil {
			t.Fatalf("CompleteAuth (reauth): %v", err)
		}
		return c
	}
	lost := func() []LostLink {
		t.Helper()
		list, err := svc.ListConnections(ctx, wid)
		if err != nil || len(list) != 1 {
			t.Fatalf("ListConnections = %+v, %v", list, err)
		}
		return list[0].LostLinks
	}

	// The card's number changed: the only EUR card left takes its link.
	c := reauth(session("2", "card-2222"))
	if len(c.AutoLinked) != 1 || c.AutoLinked[0] != "card-2222" {
		t.Fatalf("AutoLinked = %v, want [card-2222]", c.AutoLinked)
	}
	links, _ := q.ListBankLinks(ctx, conn.ID)
	if len(links) != 1 || links[0].ExternalID != "card-2222" || links[0].AccountID != acc {
		t.Fatalf("links = %+v, want card-2222 -> %d", links, acc)
	}
	if l := lost(); len(l) != 0 {
		t.Fatalf("LostLinks = %+v, want none", l)
	}

	// Two new cards: no guess, and the link is listed as lost.
	c = reauth(session("3", "card-3333", "card-4444"))
	if len(c.AutoLinked) != 0 {
		t.Fatalf("AutoLinked = %v, want none with two candidates", c.AutoLinked)
	}
	if l := lost(); len(l) != 1 || l[0].ExternalID != "card-2222" || l[0].AccountID != acc {
		t.Fatalf("LostLinks = %+v, want card-2222 -> %d", l, acc)
	}
	// Linking the account again drops its lost link.
	if err := svc.Link(ctx, wid, conn.ID, "card-4444", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}
	if l := lost(); len(l) != 0 {
		t.Fatalf("LostLinks after linking = %+v, want none", l)
	}
	links, _ = q.ListBankLinks(ctx, conn.ID)
	if len(links) != 1 || links[0].ExternalID != "card-4444" {
		t.Fatalf("links = %+v, want only card-4444", links)
	}
}

func TestEnableBankingWalletIsolation(t *testing.T) {
	svc, q, wid, _, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-1", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "x", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	other, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	// Another wallet cannot complete this authorization (state is wallet-scoped).
	if _, err := svc.EBankingCompleteAuth(ctx, other.ID, state, "code"); err != ErrNotFound {
		t.Fatalf("cross-wallet CompleteAuth err = %v, want ErrNotFound", err)
	}
	// And it has no credentials of its own.
	cfg, _ := svc.EBankingConfig(ctx, other.ID)
	if cfg.Configured {
		t.Fatalf("other wallet should not be configured")
	}
	if _, err := svc.EBankingBanks(ctx, other.ID, "IT"); err != ErrEBNotConfigured {
		t.Fatalf("unconfigured EBankingBanks err = %v, want ErrEBNotConfigured", err)
	}
}

// TestEBRowsFromTxnsPaymode checks the default payment mode by account type:
// a card account → credit card (1), an IBAN account → direct debit (11).
func TestEBRowsFromTxnsPaymode(t *testing.T) {
	var page ebTxnPage
	if err := json.Unmarshal([]byte(ebTxnsJSON), &page); err != nil {
		t.Fatalf("decode txns: %v", err)
	}
	if len(page.Transactions) == 0 {
		t.Fatal("no transactions in fixture")
	}
	for _, tc := range []struct {
		card bool
		want int
	}{{true, 1}, {false, 11}} {
		rows := ebRowsFromTxns(page.Transactions, tc.card, false)
		if len(rows) == 0 {
			t.Fatalf("card=%v: no rows", tc.card)
		}
		for _, r := range rows {
			if r.PaymentMode != tc.want {
				t.Errorf("card=%v: payment mode = %d, want %d", tc.card, r.PaymentMode, tc.want)
			}
		}
	}
}

// TestEnableBankingChangedReference covers #916: a booked transaction that
// comes back under a new entry_reference (or none) is not imported again, while
// two equal coffees on one day still both are. Each case syncs twice, then a
// third time to check that the overlap window adds nothing.
func TestEnableBankingChangedReference(t *testing.T) {
	today := time.Now().UTC().Format("2006-01-02")
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format("2006-01-02")
	coffee := func(ref, status, booking, value, memo string) ebTxn {
		return ebTxn{
			EntryReference: ref, Status: status, BookingDate: booking, ValueDate: value,
			TransactionAmount: ebAmount{Amount: "3.50", Currency: "EUR"}, CreditDebitIndicator: "DBIT",
			RemittanceInformation: []string{memo},
		}
	}
	refund := coffee("r1", "BOOK", yesterday, yesterday, "Coffee")
	refund.CreditDebitIndicator = "CRDT"
	cases := []struct {
		name          string
		first, second []ebTxn
		firstImported int
		imported      int // by the second sync
		reconciled    int // by the second sync
		rows          int
		memoKept      bool // the stored rows keep their memo
	}{
		{"changed reference", []ebTxn{coffee("e1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("e1-new", "BOOK", yesterday, yesterday, "Coffee bar")}, 1, 0, 0, 1, true},
		{"new booking date, same value date", []ebTxn{coffee("e1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("e1-new", "BOOK", today, yesterday, "Coffee")}, 1, 0, 0, 1, true},
		{"reference dropped", []ebTxn{coffee("e1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("", "BOOK", yesterday, yesterday, "Coffee")}, 1, 0, 0, 1, true},
		{"reference added", []ebTxn{coffee("", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("e1", "BOOK", yesterday, yesterday, "Coffee")}, 1, 0, 0, 1, true},
		{"two coffees", []ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2", "BOOK", yesterday, yesterday, "Coffee")}, 2, 0, 0, 2, true},
		{"second coffee arrives", []ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2", "BOOK", yesterday, yesterday, "Coffee")}, 1, 1, 0, 2, true},
		{"two coffees both re-referenced", []ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("c1-new", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2-new", "BOOK", yesterday, yesterday, "Coffee")}, 2, 0, 0, 2, true},
		{"re-referenced while a second coffee arrives", []ebTxn{coffee("c1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("c1-new", "BOOK", yesterday, yesterday, "Coffee"), coffee("c2", "BOOK", yesterday, yesterday, "Coffee")}, 1, 1, 0, 2, true},
		// Without a reference two equal coffees share one hash key, so the
		// pipeline drops the second as a repeat. This predates #916 and is
		// pinned here so a change to it is deliberate.
		{"two refless coffees with one memo", []ebTxn{coffee("", "BOOK", yesterday, yesterday, "Coffee"), coffee("", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("", "BOOK", yesterday, yesterday, "Coffee"), coffee("", "BOOK", yesterday, yesterday, "Coffee")}, 1, 0, 0, 1, true},
		{"refund of the same amount", []ebTxn{coffee("e1", "BOOK", yesterday, yesterday, "Coffee")},
			[]ebTxn{refund}, 1, 1, 0, 2, true},
		{"pending books under a new reference", []ebTxn{coffee("p1", "PDNG", yesterday, yesterday, "Coffee")},
			[]ebTxn{coffee("b1", "BOOK", yesterday, yesterday, "Coffee")}, 1, 0, 1, 1, false},
	}
	for _, tc := range cases {
		inBothModes(t, tc.name, func(t *testing.T, cleared bool) {
			svc, q, wid, acc, pemStr := newEBFixture(t)
			ctx := context.Background()
			mock := svc.hc.(*ebMockDoer)
			if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
				t.Fatalf("SetEBankingConfig: %v", err)
			}
			_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
			if err != nil {
				t.Fatalf("StartAuth: %v", err)
			}
			conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
			if err != nil {
				t.Fatalf("CompleteAuth: %v", err)
			}
			if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
				t.Fatalf("Link: %v", err)
			}
			if err := svc.SetBookedAsCleared(ctx, wid, conn.ID, cleared); err != nil {
				t.Fatalf("SetBookedAsCleared: %v", err)
			}
			want := int64(2)
			if cleared {
				want = 1
			}
			sync := func(txns []ebTxn) SyncResult {
				t.Helper()
				js, _ := json.Marshal(ebTxnPage{Transactions: txns})
				mock.txnsJSON = string(js)
				res, err := svc.Sync(ctx, wid, conn.ID)
				if err != nil {
					t.Fatalf("Sync: %v", err)
				}
				return res
			}
			list := func() []db.ListTransactionsForAccountRow {
				t.Helper()
				rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
				if err != nil {
					t.Fatalf("list: %v", err)
				}
				return rows
			}

			if res := sync(tc.first); res.Imported != tc.firstImported {
				t.Fatalf("first sync imported %d, want %d", res.Imported, tc.firstImported)
			}
			// The user files the stored rows under a category.
			cat, err := q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Bar"})
			if err != nil {
				t.Fatalf("InsertCategory: %v", err)
			}
			before := map[int64]string{}
			for _, r := range list() {
				before[r.ID] = r.Memo
				if err := q.SetTransactionCategory(ctx, db.SetTransactionCategoryParams{
					CategoryID: sql.NullInt64{Int64: cat.ID, Valid: true}, ID: r.ID,
				}); err != nil {
					t.Fatalf("SetTransactionCategory: %v", err)
				}
			}
			connRow, _ := q.GetBankConnection(ctx, conn.ID)
			last, err := time.Parse(time.RFC3339, connRow.LastSyncedAt.String)
			if err != nil {
				t.Fatalf("last_synced_at %q: %v", connRow.LastSyncedAt.String, err)
			}

			res := sync(tc.second)
			if res.Imported != tc.imported || res.Reconciled != tc.reconciled {
				t.Fatalf("second sync = imported %d / reconciled %d, want %d / %d", res.Imported, res.Reconciled, tc.imported, tc.reconciled)
			}
			// It re-read the days before the last sync.
			if want := last.AddDate(0, 0, -resyncOverlapDays).UTC().Format("2006-01-02"); mock.dateFrom != want {
				t.Errorf("second sync date_from = %q, want %q", mock.dateFrom, want)
			}
			rows := list()
			if len(rows) != tc.rows {
				t.Fatalf("account has %d transactions, want %d", len(rows), tc.rows)
			}
			refs := map[string]bool{}
			for _, r := range rows {
				refs[r.ImportRef] = true
				memo, stored := before[r.ID]
				if !stored {
					continue
				}
				if !r.CategoryID.Valid || r.CategoryID.Int64 != cat.ID {
					t.Errorf("row %d lost its category", r.ID)
				}
				if tc.memoKept && r.Memo != memo {
					t.Errorf("row %d memo = %q, want the stored %q", r.ID, r.Memo, memo)
				}
				if r.Status != want {
					t.Errorf("row %d status = %d, want %d (booked)", r.ID, r.Status, want)
				}
			}
			// Every transaction of the second batch is stored under its new ref.
			for _, tx := range tc.second {
				if !refs[tx.importRef()] {
					t.Errorf("no row carries %q; refs %v", tx.importRef(), refs)
				}
			}

			if res := sync(tc.second); res.Imported != 0 || res.Reconciled != 0 {
				t.Fatalf("third sync = imported %d / reconciled %d, want 0 / 0", res.Imported, res.Reconciled)
			}
			if n := len(list()); n != tc.rows {
				t.Fatalf("after the third sync the account has %d transactions, want %d", n, tc.rows)
			}
		})
	}
}

// ebDay is the civil day n days from now.
func ebDay(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format("2006-01-02") }

// ebCoffee is a payment of 3.50 as the bank gives it.
func ebCoffee(ref, status, booking, value string) ebTxn {
	return ebTxn{
		EntryReference: ref, Status: status, BookingDate: booking, ValueDate: value,
		TransactionAmount: ebAmount{Amount: "3.50", Currency: "EUR"}, CreditDebitIndicator: "DBIT",
		RemittanceInformation: []string{"POS BAR"},
	}
}

// inBothModes runs a scenario with booked rows imported as reconciled, and as
// cleared: what doubles and what is lost must not depend on it.
func inBothModes(t *testing.T, name string, run func(t *testing.T, cleared bool)) {
	t.Helper()
	t.Run(name, func(t *testing.T) { run(t, false) })
	t.Run(name+", as cleared", func(t *testing.T) { run(t, true) })
}

// newLinkedEB is newEBFixture with its account linked, a function that syncs
// what the bank gives, and one that enters a reconciled coffee by hand.
func newLinkedEB(t *testing.T, cleared bool) (svc *Service, q *db.Queries, acc int64, sync func(...ebTxn), enter func(date string) db.Transaction) {
	t.Helper()
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatal(err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatal(err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatal(err)
	}
	if err := svc.SetBookedAsCleared(ctx, wid, conn.ID, cleared); err != nil {
		t.Fatal(err)
	}
	sync = func(txns ...ebTxn) {
		t.Helper()
		js, _ := json.Marshal(ebTxnPage{Transactions: txns})
		svc.hc.(*ebMockDoer).txnsJSON = string(js)
		if _, err := svc.Sync(ctx, wid, conn.ID); err != nil {
			t.Fatal(err)
		}
	}
	enter = func(date string) db.Transaction {
		t.Helper()
		row, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
			WalletID: wid, AccountID: acc, Date: date, Amount: -350, PaymentMode: 3, Status: 2, Memo: "Coffee with Ann",
		})
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	return svc, q, acc, sync, enter
}

// A reconciled transaction entered by hand takes only the bank's reference, and
// is found by the bank's day, not its own, when that reference changes (#916):
// there is never a double, and a new payment is never taken for it.
func TestEnableBankingReconciledRowKeepsItsFields(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	nine := coffee("p1", "BOOK", day(-1), day(-1))
	nine.TransactionAmount.Amount = "9.00"
	nineAgain := nine
	nineAgain.EntryReference = "z1"
	twice := []ebTxn{coffee("p1", "BOOK", day(-1), day(-1)), coffee("p1", "PDNG", day(-2), day(-2))}
	pendingFirst := []ebTxn{twice[1], twice[0]}
	twoDays := []ebTxn{coffee("p1", "BOOK", day(-2), day(-2)), coffee("p1", "BOOK", day(-1), day(-1))}
	for _, tc := range []struct {
		name, date string // the hand-entered row's
		syncs      [][]ebTxn
		rows       int
		ref        string // the row's at the end
	}{
		{"same reference", day(-4), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("p1", "BOOK", day(-1), day(-1))}}, 1, "p1"},
		{"changed reference", day(-4), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("b1", "BOOK", day(-1), day(-1))}}, 1, "b1"},
		{"changed reference, the row on the bank's day", day(-1), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("b1", "BOOK", day(-1), day(-1))}}, 1, "b1"},
		{"another booking day, same value day", day(-4), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("b1", "BOOK", day(0), day(-1))}}, 1, "b1"},
		{"another value day, same booking day", day(-4), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-2))}, {coffee("b1", "BOOK", day(-1), day(0))}}, 1, "b1"},
		{"pending with a value day only", day(-4), [][]ebTxn{{coffee("p1", "PDNG", "", day(-1))}, {coffee("b1", "BOOK", day(0), day(-1))}}, 1, "b1"},
		{"booked on another day, then changed reference", day(-4), [][]ebTxn{
			{coffee("p1", "PDNG", day(-2), day(-2))}, {coffee("p1", "BOOK", day(-1), day(-1))}, {coffee("b1", "BOOK", day(-1), day(-1))},
		}, 1, "b1"},
		{"reference changed twice", day(-4), [][]ebTxn{
			{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("b1", "BOOK", day(0), day(-1))}, {coffee("b2", "BOOK", day(0), day(0))},
		}, 1, "b2"},
		{"a new payment on the row's day", day(-1), [][]ebTxn{{coffee("x", "BOOK", day(-5), day(-5))}, {coffee("y", "BOOK", day(-1), day(-1))}}, 2, "x"},
		{"booked and pending in one batch", day(-4), [][]ebTxn{twice, twice, {coffee("b1", "BOOK", day(-1), day(-1))}}, 1, "b1"},
		{"pending before booked in one batch", day(-4), [][]ebTxn{pendingFirst, pendingFirst, {coffee("b1", "BOOK", day(-1), day(-1))}}, 1, "b1"},
		{"pending again after booked", day(-4), [][]ebTxn{
			{coffee("p1", "BOOK", day(-1), day(-1))}, {coffee("p1", "PDNG", day(-2), day(-2))}, {coffee("b1", "BOOK", day(-1), day(-1))},
		}, 1, "b1"},
		{"booked twice, neither on the kept day", day(-4), [][]ebTxn{
			{coffee("p1", "PDNG", day(-3), day(-3))}, twoDays, {coffee("b1", "BOOK", day(-2), day(-2))},
		}, 1, "b1"},
		{"booked twice in one batch", day(-4), [][]ebTxn{twoDays, twoDays, {coffee("b1", "BOOK", day(-2), day(-2))}}, 1, "b1"},
		{"booked twice, the kept day last", day(-4), [][]ebTxn{
			{coffee("p1", "BOOK", day(-1), day(-1))}, twoDays, {coffee("b1", "BOOK", day(-1), day(-1))},
		}, 1, "b1"},
		{"reference given to another payment", day(-4), [][]ebTxn{
			{coffee("p1", "BOOK", day(-3), day(-3))}, {nine}, {coffee("b1", "BOOK", day(-3), day(-3)), nineAgain},
		}, 2, "b1"},
		{"booked without a day", day(-4), [][]ebTxn{{coffee("p1", "PDNG", day(-1), day(-1))}, {coffee("p1", "BOOK", "", "")}, {coffee("b1", "BOOK", day(-1), day(-1))}}, 1, "b1"},
	} {
		inBothModes(t, tc.name, func(t *testing.T, cleared bool) {
			_, q, acc, sync, enter := newLinkedEB(t, cleared)
			ctx := context.Background()
			was := enter(tc.date)
			for _, txns := range tc.syncs {
				sync(txns...)
			}
			got, err := q.GetTransaction(ctx, was.ID)
			if err != nil {
				t.Fatal(err)
			}
			was.ImportRef = "enablebanking:" + tc.ref
			if got != was {
				t.Errorf("row = %+v, want %+v", got, was)
			}
			rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
			if len(rows) != tc.rows {
				t.Errorf("account has %d transactions, want %d", len(rows), tc.rows)
			}
			if days, _ := q.ListImportRefDays(ctx, acc); len(days) != 1 || days[0].ImportRef != was.ImportRef {
				t.Errorf("bank days = %+v, want one, for %s", days, was.ImportRef)
			}
		})
	}
}

// A bank row whose date changed, whoever changed it, is still found by the bank's
// day when its reference changes, and a new payment on its own date is another.
func TestEnableBankingFindsARowWhoseDateChanged(t *testing.T) {
	day := ebDay
	booked := func(ref string, n int) ebTxn { return ebCoffee(ref, "BOOK", day(n), day(n)) }
	pending := func(ref string, n int) ebTxn { return ebCoffee(ref, "PDNG", day(n), day(n)) }
	type steps struct {
		sync   func(...ebTxn)
		enter  func(date string) int64 // a transaction by hand
		row    func() db.Transaction   // the one with a bank's reference
		nth    func(n int) db.Transaction
		edit   func(date string)           // that one's date, in the form
		set    func(id int64, date string) // the same for any row
		mark   func(id int64, ref string)  // gives a row a reference
		status func(id int64, status int)
		move   func(date string) // as before the bank's day was kept
		merge  func(keep, drop int64, take ...string) string
		undo   func(token string)
		review func(keep, drop int64) // the merge on Review
		legs   func(date string) (edit func(date string))
		remove func()
	}
	for _, tc := range []struct {
		name      string
		do        func(s steps)
		rows      int
		date, ref string // of the row with a bank's reference, the first one
	}{
		{"edited", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-4))
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"a new payment on the row's date", func(s steps) {
			s.sync(booked("x", -5))
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "x"},
		{"edited twice", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-4))
			s.edit(day(-3))
			s.sync(booked("b1", -1))
		}, 1, day(-3), "b1"},
		{"edited, and back", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-4))
			s.edit(day(-1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"reference changed twice", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-4))
			s.sync(booked("b1", -1))
			s.sync(booked("b2", -1))
		}, 1, day(-4), "b2"},
		{"pending, edited, then booked", func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(day(-4))
			s.sync(booked("p1", -1)) // takes the bank's date, as it always did
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"pending, edited, then booked under another reference", func(s steps) {
			s.sync(pending("p1", -1))
			s.edit(day(-4))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"edited, deleted, imported again", func(s steps) {
			s.sync(booked("p1", -2))
			s.edit(day(-4))
			s.remove()
			s.sync(booked("p1", -1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"merged into one by hand", func(s steps) {
			s.sync(booked("p1", -1))
			s.merge(s.enter(day(-4)), s.row().ID, "status")
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"merged into one by hand, with date and status", func(s steps) {
			s.sync(booked("p1", -1))
			hand := s.enter(day(-4))
			s.status(hand, 1) // reconciled, it would keep its own
			s.merge(hand, s.row().ID, "date", "status")
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"merged, with the date of one by hand", func(s steps) {
			s.sync(booked("p1", -1))
			s.merge(s.row().ID, s.enter(day(-4)), "date", "status")
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"edited, then merged into one by hand", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-3))
			s.merge(s.enter(day(-4)), s.row().ID)
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"merged and undone", func(s steps) {
			s.sync(booked("p1", -1))
			s.undo(s.merge(s.enter(day(-4)), s.row().ID))
			s.sync(booked("b1", -1))
		}, 2, day(-1), "b1"},
		{"edited, merged on the bank's day and undone", func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(day(-4))
			s.undo(s.merge(s.row().ID, s.enter(day(-1)), "date"))
			s.sync(booked("b1", -1))
		}, 2, day(-4), "b1"},
		{"merged on Review", func(s steps) {
			s.sync(booked("p1", -1))
			p1 := s.row().ID
			s.status(p1, 1) // Review's merge never drops a reconciled one
			s.review(s.enter(day(-4)), p1)
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		// The kept day is out of date, and the row's own is the bank's.
		{"pending, dated as it books, under another reference", func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(day(-1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"pending and booked merged, then another reference", func(s steps) {
			s.sync(pending("p1", -2))
			s.sync(booked("b1", -1))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"pending and booked merged on Review, then dated", func(s steps) {
			s.sync(pending("p1", -2))
			s.sync(booked("b1", -1))
			s.status(s.nth(1).ID, 1)
			s.review(s.nth(0).ID, s.nth(1).ID)
			s.edit(day(-1))
			s.sync(booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"moved before days were kept, then back", func(s steps) {
			s.sync(booked("p1", -1))
			s.move(day(-3))
			s.edit(day(-1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"pending for longer than the window, dated as it books", func(s steps) {
			s.sync(pending("p1", -20))
			s.edit(day(-1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"pending for longer than the window, merged with booked", func(s steps) {
			s.sync(pending("p1", -20))
			s.sync(booked("b1", -1))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"the same, undone", func(s steps) {
			s.sync(pending("p1", -20))
			s.sync(booked("b1", -1))
			s.undo(s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status"))
			s.sync(booked("b2", -1))
		}, 2, day(-20), "p1"},
		{"merged with only the date of another bank row", func(s steps) {
			s.sync(booked("p1", -3), booked("b1", -1))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date")
			s.sync(booked("p3", -3))
		}, 1, day(-1), "p3"},
		{"merged with the date and status of a mail's", func(s steps) {
			s.sync(booked("p1", -3))
			mail := s.enter(day(-1))
			s.mark(mail, "mail:1")
			s.merge(s.row().ID, mail, "date", "status")
			s.sync(booked("p3", -3))
		}, 1, day(-1), "p3"},
		{"merged with the date and status of a pending one", func(s steps) {
			s.sync(booked("p1", -3), pending("p2", -1))
			s.edit(day(-4))
			s.status(s.row().ID, 1) // reconciled, it would keep its own
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("p3", -3))
		}, 1, day(-1), "p3"},
		{"pending, edited, then merged with booked", func(s steps) {
			s.sync(pending("p1", -20))
			s.edit(day(-10))
			s.sync(booked("b1", -1))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"the same, reconciled while it was edited", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.status(p1, 2)
			s.edit(day(-10))
			s.status(p1, 1)
			s.sync(booked("b1", -1))
			s.merge(p1, s.nth(1).ID, "date", "status")
			s.sync(booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"pending, edited, reconciled, then dated as it books", func(s steps) {
			s.sync(pending("p1", -20))
			s.edit(day(-10))
			s.status(s.row().ID, 2)
			s.edit(day(-1))
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"the same, undone after the edit", func(s steps) {
			s.sync(pending("p1", -20))
			s.edit(day(-10))
			s.sync(booked("b1", -1))
			s.undo(s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status"))
			s.sync(booked("b2", -1))
		}, 2, day(-10), "p1"},
		{"merged with a booked one that was edited", func(s steps) {
			s.sync(pending("p1", -20))
			s.sync(booked("b1", -1))
			s.set(s.nth(1).ID, day(-6))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("b2", -1))
		}, 1, day(-6), "b2"},
		{"booked, merged with a pending one on its date", func(s steps) {
			s.enter(day(-2))
			s.sync(pending("p1", -6))
			s.sync(booked("b1", -2))
			s.merge(s.nth(1).ID, s.nth(0).ID, "date", "status")
			s.sync(booked("b2", -2))
		}, 1, day(-2), "b2"},
		{"pending, edited, merged with a pending one of another day", func(s steps) {
			s.sync(pending("p1", -1))
			p1 := s.row().ID
			s.edit(day(-4))
			s.sync(pending("p2", -3))
			s.merge(p1, s.nth(1).ID)
			s.sync(booked("b1", -1))
		}, 1, day(-1), "b1"},
		{"pending, merged with one by hand", func(s steps) {
			s.sync(pending("p1", -1))
			s.merge(s.row().ID, s.enter(day(-4)), "date", "status")
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"pending, merged with a reconciled mail's", func(s steps) {
			s.sync(pending("p1", -1))
			p1, mail := s.row().ID, s.enter(day(-4))
			s.mark(mail, "mail:1")
			s.merge(p1, mail, "date", "status")
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"merged into one by hand that is not reconciled", func(s steps) {
			s.sync(booked("p1", -1))
			hand := s.enter(day(-4))
			s.status(hand, 1)
			s.merge(hand, s.row().ID, "date", "status") // the reconciled one's stay
			s.edit(day(-4))
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"that merge, undone", func(s steps) {
			s.sync(pending("p1", -20))
			s.sync(booked("b1", -1))
			s.set(s.nth(1).ID, day(-6))
			s.undo(s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status"))
			s.sync(booked("b2", -1))
		}, 2, day(-20), "p1"},
		// None of these takes a new payment for the old one.
		{"by hand, booked before the window, no longer reconciled", func(s steps) {
			id := s.enter(day(-1))
			s.sync(booked("p1", -5))
			s.status(id, 1)
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"by hand, pending, and a new payment before it books", func(s steps) {
			s.enter(day(-1))
			s.sync(pending("p1", -5))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"pending, edited, reconciled, then booked on the same day", func(s steps) {
			s.sync(pending("p1", -5))
			s.edit(day(-1))
			s.status(s.row().ID, 2)
			s.sync(booked("p1", -5))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"pending, reconciled, edited, and a new payment on its date", func(s steps) {
			s.sync(pending("p1", -5))
			s.status(s.row().ID, 2)
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"pending, edited, reconciled, then booked for another amount", func(s steps) {
			s.sync(pending("p1", -5))
			s.edit(day(-1))
			s.status(s.row().ID, 2)
			nine := booked("p1", -5)
			nine.TransactionAmount.Amount = "9.00"
			s.sync(nine)
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		// The merge window sends only the fields that differ.
		{"dated as the booked one, merged with its status, then edited", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.sync(booked("b1", -5))
			s.set(p1, day(-5))
			s.merge(p1, s.nth(1).ID, "status")
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"dated, reconciled, merged with the booked one's date, then edited", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.edit(day(-10))
			s.status(p1, 2)
			s.sync(booked("b1", -5))
			s.merge(p1, s.nth(1).ID, "date")
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"dated, merged with a booked one no longer reconciled", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.edit(day(-1))
			s.sync(booked("b1", -5))
			s.set(s.nth(1).ID, day(-6))
			s.status(s.nth(1).ID, 1)
			s.merge(p1, s.nth(1).ID)
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"merged while not reconciled, undone, reconciled, then edited", func(s steps) {
			s.sync(booked("p1", -5), booked("b1", -5))
			p1 := s.row().ID
			s.status(p1, 1)
			s.undo(s.merge(p1, s.nth(1).ID, "status"))
			s.status(p1, 2)
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 3, day(-1), "p1"},
		{"dated, merged with the booked one on Review", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.edit(day(-1))
			s.sync(booked("b1", -5))
			s.set(s.nth(1).ID, day(-6))
			s.status(s.nth(1).ID, 1)
			s.review(p1, s.nth(1).ID)
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"dated, merged back on its bank day, then edited", func(s steps) {
			s.sync(pending("p1", -5))
			p1 := s.row().ID
			s.edit(day(-10))
			s.sync(booked("b1", -4))
			s.set(s.nth(1).ID, day(-5))
			s.merge(p1, s.nth(1).ID, "date", "status")
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"booked, merged with its pending one that was dated and reconciled", func(s steps) {
			s.sync(pending("p1", -20))
			p1 := s.row().ID
			s.edit(day(-1))
			s.status(p1, 2)
			s.sync(booked("b1", -5))
			s.merge(s.nth(1).ID, p1, "date", "status")
			s.sync(booked("y", -1))
		}, 2, day(-1), "b1"},
		{"edited and back, then edited while not reconciled", func(s steps) {
			s.sync(booked("p1", -5))
			s.edit(day(-3))
			s.edit(day(-5))
			s.status(s.row().ID, 0)
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"edited while reconciled, then no longer reconciled", func(s steps) {
			s.sync(booked("p1", -5))
			s.edit(day(-1))
			s.status(s.row().ID, 0)
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"pending, and a new payment before it books", func(s steps) {
			s.sync(pending("p1", -20))
			s.edit(day(-2))
			s.sync(booked("y", -2))
			s.sync(booked("y", -2), booked("b1", -1))
		}, 2, day(-2), "y"},
		{"one on the kept day, one on the row's date", func(s steps) {
			s.sync(booked("p1", -3))
			s.edit(day(-1))
			s.sync(booked("b1", -3), booked("y", -1))
		}, 2, day(-1), "b1"},
		{"one on the row's date, one on the kept day", func(s steps) {
			s.sync(booked("p1", -3))
			s.edit(day(-1))
			s.sync(booked("y", -1), booked("b1", -3))
		}, 2, day(-1), "b1"},
		{"the old one still pending", func(s steps) {
			s.sync(pending("p1", -3))
			s.edit(day(-1))
			s.sync(pending("p1", -3), booked("y", -1))
		}, 2, day(-1), "p1"},
		{"the old one still pending, under another reference", func(s steps) {
			s.sync(pending("p1", -3))
			s.edit(day(-1))
			s.sync(pending("p2", -3), booked("y", -1))
		}, 2, day(-1), "y"},
		{"the old one before the window", func(s steps) {
			s.sync(booked("p1", -20))
			s.edit(day(-1))
			s.sync(booked("y", -1))
		}, 2, day(-1), "p1"},
		{"merged, and the bank still gives the other one", func(s steps) {
			s.sync(pending("p1", -2))
			s.sync(booked("b1", -1))
			s.merge(s.nth(0).ID, s.nth(1).ID, "date", "status")
			s.sync(booked("b1", -1), booked("y", -1))
		}, 2, day(-1), "p1"},
		{"merged twice, and the bank still gives the first one dropped", func(s steps) {
			s.sync(booked("p1", -1), booked("p2", -1), booked("b1", -1))
			p1, p2, b1 := s.nth(0).ID, s.nth(1).ID, s.nth(2).ID
			s.merge(p2, b1)
			s.merge(p1, p2)
			s.sync(booked("b1", -1), booked("y", -1))
		}, 2, day(-1), "p1"},
		{"merged twice on Review, and the bank still gives the first one dropped", func(s steps) {
			s.sync(booked("p1", -1), booked("p2", -1), booked("b1", -1))
			p1, p2, b1 := s.nth(0).ID, s.nth(1).ID, s.nth(2).ID
			s.status(b1, 1) // Review's merge never drops a reconciled one
			s.status(p2, 1)
			s.review(p2, b1)
			s.review(p1, p2)
			s.sync(booked("b1", -1), booked("y", -1))
		}, 2, day(-1), "p1"},
		{"merged, and the bank still gives the pending one", func(s steps) {
			s.sync(pending("p1", -2))
			s.sync(booked("b1", -1))
			s.merge(s.nth(1).ID, s.nth(0).ID)
			s.sync(pending("p1", -2), booked("b2", -1))
		}, 1, day(-1), "b2"},
		{"two rows, each on the other's day", func(s steps) {
			s.sync(booked("x1", -3), booked("x2", -1))
			s.set(s.nth(0).ID, day(-1))
			s.set(s.nth(1).ID, day(-3))
			s.sync(booked("y1", -1), booked("y3", -3), booked("new", -1))
		}, 3, day(-1), "y3"},
		// A reconciled row keeps its date, and the bank books on another day.
		{"pending, reconciled, booked, then another reference", func(s steps) {
			s.sync(pending("p1", -3))
			s.status(s.row().ID, 2)
			s.sync(booked("p1", -1))
			s.sync(booked("b1", -1))
		}, 1, day(-3), "b1"},
		{"pending, reconciled, booked, set back, then another reference", func(s steps) {
			s.sync(pending("p1", -3))
			s.status(s.row().ID, 2)
			s.sync(booked("p1", -1))
			s.status(s.row().ID, 1)
			s.sync(booked("b1", -1))
		}, 1, day(-3), "b1"},
		{"pending, reconciled, booked for another amount, then a new payment that day", func(s steps) {
			s.sync(pending("p1", -3))
			s.status(s.row().ID, 2)
			nine := booked("p1", -1)
			nine.TransactionAmount.Amount = "9.00"
			s.sync(nine)
			s.sync(booked("y", -1))
		}, 2, day(-3), "p1"},
		{"two pending ones merged and reconciled, one booked, then another reference", func(s steps) {
			s.sync(pending("p1", -3), pending("p2", -3))
			s.merge(s.nth(0).ID, s.nth(1).ID)
			s.status(s.row().ID, 2)
			s.sync(booked("p2", -1))
			s.sync(booked("b1", -1))
		}, 1, day(-3), "b1"},
		{"the same, dated before", func(s steps) {
			s.sync(pending("p1", -3), pending("p2", -3))
			s.merge(s.nth(0).ID, s.nth(1).ID)
			s.edit(day(-4))
			s.status(s.row().ID, 2)
			s.sync(booked("p2", -1))
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
		{"a transfer", func(s steps) {
			edit := s.legs(day(-2))
			s.sync(booked("p1", -1))
			edit(day(-4))
			s.sync(booked("b1", -1))
		}, 1, day(-4), "b1"},
	} {
		inBothModes(t, tc.name, func(t *testing.T, cleared bool) {
			svc, q, acc, sync, enter := newLinkedEB(t, cleared)
			ctx := context.Background()
			txns, trs := transaction.NewService(svc.wdb), transfer.NewService(svc.wdb)
			ok := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			account, err := q.GetAccount(ctx, acc)
			ok(err)
			wid := account.WalletID
			all := func() []db.ListTransactionsForAccountRow {
				rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
				ok(err)
				return rows
			}
			// nth is a transaction with a bank's reference, in the order they came.
			nth := func(n int) db.Transaction {
				t.Helper()
				var bank []db.Transaction
				for _, r := range all() {
					got, err := q.GetTransaction(ctx, r.ID)
					ok(err)
					if got.ImportRef != "" {
						bank = append(bank, got)
					}
				}
				if len(bank) <= n {
					t.Fatalf("%d transactions from the bank, want more than %d", len(bank), n)
				}
				slices.SortFunc(bank, func(a, b db.Transaction) int { return int(a.ID - b.ID) })
				return bank[n]
			}
			row := func() db.Transaction { return nth(0) }
			set := func(id int64, date string) {
				t.Helper()
				r, err := q.GetTransaction(ctx, id)
				ok(err)
				_, err = txns.Update(ctx, wid, id, transaction.Input{
					AccountID: acc, Date: date, Amount: r.Amount, Status: int(r.Status), Memo: r.Memo,
				})
				ok(err)
			}
			tc.do(steps{
				sync:   sync,
				enter:  func(date string) int64 { return enter(date).ID },
				row:    row,
				nth:    nth,
				edit:   func(date string) { set(row().ID, date) },
				set:    set,
				status: func(id int64, status int) { ok(txns.SetStatus(ctx, id, status)) },
				mark: func(id int64, ref string) {
					ok(q.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{ImportRef: ref, ID: id, WalletID: wid}))
				},
				move: func(date string) {
					_, err := svc.wdb.ExecContext(ctx, `UPDATE transactions SET date = ? WHERE id = ?`, date, row().ID)
					ok(err)
				},
				merge: func(keep, drop int64, take ...string) string {
					// As in the window: the only reconciled one keeps its date and status.
					k, err := q.GetTransaction(ctx, keep)
					ok(err)
					d, err := q.GetTransaction(ctx, drop)
					ok(err)
					if (k.Status == 2) != (d.Status == 2) {
						take = nil
						if d.Status == 2 {
							take = []string{"date", "status"}
						}
					}
					token, err := txns.MergeRows(ctx, wid, keep, drop, take, []string{"info", "paymentMode", "vehicle"})
					ok(err)
					return token
				},
				undo:   func(token string) { ok(txns.UndoMerge(ctx, wid, token)) },
				review: func(keep, drop int64) { ok(txns.Merge(ctx, wid, keep, drop)) },
				legs: func(date string) func(string) {
					other, err := q.InsertAccount(ctx, db.InsertAccountParams{
						WalletID: wid, Name: "Cash", Type: "cash", CurrencyID: account.CurrencyID, Position: 2,
					})
					ok(err)
					in := transfer.Input{FromAccountID: acc, ToAccountID: other.ID, Date: date, FromAmount: 350}
					tr, err := trs.Create(ctx, wid, in)
					ok(err)
					return func(date string) {
						in.Date = date
						_, err := trs.Update(ctx, wid, tr.ID, in)
						ok(err)
					}
				},
				remove: func() { ok(txns.Delete(ctx, row().ID)) },
			})
			if n := len(all()); n != tc.rows {
				t.Errorf("account has %d transactions, want %d", n, tc.rows)
			}
			days, err := q.ListImportRefDays(ctx, acc)
			ok(err)
			for _, d := range days {
				if d.ImportRef == "" { // every row without a reference would have it
					t.Errorf("a day is kept for no reference: %+v", d)
				}
			}
			if got := row(); got.Date != tc.date || got.ImportRef != "enablebanking:"+tc.ref {
				t.Errorf("row is on %s with %s, want %s with %s", got.Date, got.ImportRef, tc.date, tc.ref)
			}
		})
	}
}

// The connection's choice counts for what a sync imports or settles, never for a
// row that is in already: what a person changed on that stays.
func TestEnableBankingBookedAsCleared(t *testing.T) {
	day := ebDay
	booked := func(ref string, n int) ebTxn { return ebCoffee(ref, "BOOK", day(n), day(n)) }
	pending := func(ref string, n int) ebTxn { return ebCoffee(ref, "PDNG", day(n), day(n)) }
	type want struct {
		date   string
		status int
		memo   string
	}
	const bank = "POS BAR"
	type steps struct {
		sync   func(...ebTxn)
		choose func(cleared bool)
		enter  func(date string, status int) // by hand
		edit   func(n int, date, memo string)
		status func(n, status int)
		merge  func(keep, drop int, take ...string) string
		undo   func(token string)
		review func(keep, drop int)
		mark   func(n int, ref string)
		forget func() // which refs are pending, as before that was recorded
	}
	for _, tc := range []struct {
		name    string
		cleared bool // at the start
		do      func(s steps)
		want    []want // by id
		pending int    // refs still pending at the end
	}{
		{"booked", true, func(s steps) { s.sync(booked("p1", -1)) }, []want{{day(-1), 1, bank}}, 0},
		{"pending", true, func(s steps) { s.sync(pending("p1", -1)) }, []want{{day(-1), 0, bank}}, 1},
		{"pending, then booked", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 1, bank}}, 0},
		{"pending, turned on, booked", false, func(s steps) {
			s.sync(pending("p1", -2))
			s.choose(true)
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 1, bank}}, 0},
		{"pending, turned off, booked", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.choose(false)
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 2, bank}}, 0},
		{"booked and edited, turned off", true, func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(0, day(-4), "With Ann")
			s.choose(false)
			s.sync(booked("p1", -1))
		}, []want{{day(-4), 1, "With Ann"}}, 0},
		{"booked, turned on", false, func(s steps) {
			s.sync(booked("p1", -1))
			s.choose(true)
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 2, bank}}, 0},
		{"booked, set back and edited", false, func(s steps) {
			s.sync(booked("p1", -1))
			s.status(0, 1)
			s.edit(0, day(-4), "With Ann")
			s.sync(booked("p1", -1))
		}, []want{{day(-4), 1, "With Ann"}}, 0},
		{"booked and edited, then another reference and a new payment", true, func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1), booked("y", -3))
		}, []want{{day(-3), 1, "With Ann"}, {day(-3), 1, bank}}, 0},
		{"booked before the window and edited, then a new payment on its date", true, func(s steps) {
			s.sync(booked("p1", -5))
			s.edit(0, day(-1), "With Ann")
			s.sync(booked("y", -1))
		}, []want{{day(-1), 1, "With Ann"}, {day(-1), 1, bank}}, 0},
		{"cleared by hand, pending", true, func(s steps) {
			s.enter(day(-3), 1)
			s.sync(pending("p1", -1))
		}, []want{{day(-1), 1, bank}}, 1},
		{"reconciled by hand, booked", true, func(s steps) {
			s.enter(day(-3), 2)
			s.sync(booked("p1", -1))
		}, []want{{day(-3), 2, "By hand"}}, 0},
		{"pending, reconciled, booked, then set back", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-2), "With Ann")
			s.status(0, 2)
			s.sync(booked("p1", -1))
			s.status(0, 1)
			s.sync(booked("p1", -1))
		}, []want{{day(-2), 1, "With Ann"}}, 0},
		{"pending, reconciled, booked for another amount, then set back", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.status(0, 2)
			nine := booked("p1", -1)
			nine.TransactionAmount.Amount = "9.00"
			s.sync(nine)
			s.status(0, 1)
			s.sync(nine)
		}, []want{{day(-2), 1, bank}}, 0},
		{"pending, reconciled, booked under another reference, then set back", true, func(s steps) {
			s.sync(pending("p1", -1))
			s.edit(0, day(-1), "With Ann")
			s.status(0, 2)
			s.sync(booked("b1", -1))
			s.status(0, 1)
			s.sync(booked("b1", -1))
		}, []want{{day(-1), 1, "With Ann"}}, 0},
		{"two pending ones merged and reconciled, one booked, then set back", true, func(s steps) {
			s.sync(pending("p1", -2), pending("p2", -2))
			s.edit(0, day(-2), "With Ann")
			s.merge(0, 1)
			s.status(0, 2)
			s.sync(booked("p2", -1))
			s.status(0, 1)
			s.sync(booked("p2", -1))
		}, []want{{day(-2), 1, "With Ann"}}, 0},
		{"pending merged with its booked form", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.merge(0, 1)
			s.sync(booked("b1", -1))
		}, []want{{day(-3), 0, "With Ann"}}, 0},
		{"the same on Review", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.review(0, 1)
			s.sync(booked("b1", -1))
		}, []want{{day(-3), 1, "With Ann"}}, 0},
		{"the same as the merge window offers it", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.merge(0, 1, "status")
			s.sync(booked("b1", -1))
		}, []want{{day(-3), 1, "With Ann"}}, 0},
		{"the same with the booked one reconciled", false, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.merge(0, 1, "date", "status")
			s.sync(booked("b1", -1))
		}, []want{{day(-1), 2, "With Ann"}}, 0},
		{"the same, and the bank still gives the pending one", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.merge(0, 1, "status")
			s.sync(pending("p1", -2), booked("b1", -1))
			s.sync(booked("p1", -1), booked("b1", -1))
		}, []want{{day(-3), 1, "With Ann"}}, 0},
		{"two pending ones merged and reconciled, one booked and one not, then set back", true, func(s steps) {
			s.sync(pending("p1", -2), pending("p2", -2))
			s.edit(0, day(-2), "With Ann")
			s.merge(0, 1)
			s.status(0, 2)
			s.sync(pending("p1", -2), booked("p2", -1))
			s.sync(pending("p1", -2), booked("p2", -1))
			s.status(0, 1)
			s.sync(pending("p1", -2), booked("p2", -1))
		}, []want{{day(-2), 1, "With Ann"}}, 0},
		{"pending and not known as such, listed, then booked", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.forget()
			s.sync(pending("p1", -2))
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 1, bank}}, 0},
		{"the same, reconciled, then set back", false, func(s steps) {
			s.sync(pending("p1", -2))
			s.status(0, 2)
			s.forget()
			s.sync(pending("p1", -2))
			s.status(0, 1)
			s.sync(booked("p1", -1))
		}, []want{{day(-1), 2, bank}}, 0},
		{"booked, given as pending and booked at once", true, func(s steps) {
			s.sync(booked("p1", -1))
			s.edit(0, day(-3), "With Ann")
			s.sync(pending("p1", -2), booked("p1", -1))
			s.sync(booked("p1", -1))
		}, []want{{day(-3), 1, "With Ann"}}, 0},
		{"merged into another provider's, reconciled, booked, then set back", false, func(s steps) {
			s.enter(day(-3), 1)
			s.mark(0, "simplefin:1")
			s.sync(pending("p1", -2))
			s.merge(0, 1)
			s.status(0, 2)
			s.sync(booked("p1", -1))
			s.status(0, 1)
			s.sync(booked("p1", -1))
		}, []want{{day(-3), 1, "By hand"}}, 0},
		{"the same, undone, then the pending one books", true, func(s steps) {
			s.sync(pending("p1", -2))
			s.edit(0, day(-3), "With Ann")
			s.sync(booked("b1", -1))
			s.undo(s.merge(0, 1))
			s.sync(booked("p1", -1), booked("b1", -1))
		}, []want{{day(-1), 1, bank}, {day(-1), 1, bank}}, 0},
		{"booked merged with its pending form, which books too", true, func(s steps) {
			s.sync(pending("p1", -5), booked("b1", -1))
			s.edit(1, day(-3), "With Ann")
			s.merge(1, 0)
			s.sync(booked("p1", -1), booked("b1", -1))
		}, []want{{day(-3), 1, "With Ann"}}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, q, acc, sync, enter := newLinkedEB(t, tc.cleared)
			ctx := context.Background()
			txns := transaction.NewService(svc.wdb)
			ok := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			account, err := q.GetAccount(ctx, acc)
			ok(err)
			wid := account.WalletID
			conns, err := q.ListBankConnectionsForWallet(ctx, wid)
			ok(err)
			all := func() []db.Transaction {
				t.Helper()
				rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
				ok(err)
				var out []db.Transaction
				for _, r := range rows {
					got, err := q.GetTransaction(ctx, r.ID)
					ok(err)
					out = append(out, got)
				}
				slices.SortFunc(out, func(a, b db.Transaction) int { return int(a.ID - b.ID) })
				return out
			}
			update := func(r db.Transaction, date, memo string) {
				t.Helper()
				_, err := txns.Update(ctx, wid, r.ID, transaction.Input{AccountID: acc, Date: date, Amount: r.Amount, Status: int(r.Status), Memo: memo})
				ok(err)
			}
			tc.do(steps{
				sync:   sync,
				choose: func(cleared bool) { ok(svc.SetBookedAsCleared(ctx, wid, conns[0].ID, cleared)) },
				enter: func(date string, status int) {
					r := enter(date)
					update(r, date, "By hand")
					ok(txns.SetStatus(ctx, r.ID, status))
				},
				edit:   func(n int, date, memo string) { update(all()[n], date, memo) },
				status: func(n, status int) { ok(txns.SetStatus(ctx, all()[n].ID, status)) },
				merge: func(keep, drop int, take ...string) string {
					token, err := txns.MergeRows(ctx, wid, all()[keep].ID, all()[drop].ID, take, nil)
					ok(err)
					return token
				},
				undo:   func(token string) { ok(txns.UndoMerge(ctx, wid, token)) },
				review: func(keep, drop int) { ok(txns.Merge(ctx, wid, all()[keep].ID, all()[drop].ID)) },
				mark: func(n int, ref string) {
					ok(q.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{ImportRef: ref, ID: all()[n].ID, WalletID: wid}))
				},
				forget: func() {
					_, err := svc.wdb.ExecContext(ctx, `DELETE FROM pending_import_refs`)
					ok(err)
				},
			})
			var got []want
			for _, r := range all() {
				got = append(got, want{r.Date, int(r.Status), r.Memo})
			}
			if !slices.Equal(got, tc.want) {
				t.Errorf("transactions = %+v\nwant %+v", got, tc.want)
			}
			if refs, err := q.ListPendingImportRefs(ctx, acc); err != nil || len(refs) != tc.pending {
				t.Errorf("pending refs = %v (%v), want %d", refs, err, tc.pending)
			}
		})
	}
}

// Deleting a reconciled transaction leaves the bank's day of its reference
// behind. Whatever has that reference next is not found by it.
func TestEnableBankingADayLeftByADeletedTransaction(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	for _, tc := range []struct {
		name       string
		left       ebTxn // matched, then deleted
		enterAgain bool
		syncs      []ebTxn // one a sync
	}{
		{"entered again", coffee("p1", "BOOK", day(-2), day(-2)), true, []ebTxn{
			coffee("p1", "BOOK", day(-1), day(-1)), coffee("b1", "BOOK", day(-1), day(-1)),
		}},
		{"imported again", coffee("p1", "PDNG", day(-2), day(-2)), false, []ebTxn{
			coffee("p1", "BOOK", day(-1), day(-1)), coffee("b1", "BOOK", day(-1), day(-1)),
		}},
		{"another row takes the reference", coffee("b1", "BOOK", day(-5), day(-5)), false, []ebTxn{
			coffee("p2", "BOOK", day(-1), day(-1)), coffee("b1", "BOOK", day(-1), day(-1)), coffee("b2", "BOOK", day(-1), day(-1)),
		}},
	} {
		inBothModes(t, tc.name, func(t *testing.T, cleared bool) {
			_, q, acc, sync, enter := newLinkedEB(t, cleared)
			ctx := context.Background()
			row := enter(day(-4))
			sync(tc.left)
			if days, _ := q.ListImportRefDays(ctx, acc); len(days) != 1 {
				t.Fatalf("bank days = %+v, want one", days)
			}
			if err := q.DeleteTransaction(ctx, row.ID); err != nil {
				t.Fatal(err)
			}
			if tc.enterAgain {
				enter(day(-4))
			}
			for _, tx := range tc.syncs {
				sync(tx)
			}
			rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
			if len(rows) != 1 {
				t.Fatalf("account has %d transactions, want 1", len(rows))
			}
		})
	}
}

// ebLiveSessionJSON is ebSessionJSON with a consent that has not ended.
var ebLiveSessionJSON = strings.Replace(ebSessionJSON, "2024-09-30", "2099-09-30", 1)

// TestEnableBankingRekeyNeedsWholeBatch covers when the #916 rekey runs: only
// on a batch that holds every row the account's live feeds could send. Each
// case imports a coffee, changes the setup, then syncs it back under a new
// reference; want is how many rows that second sync imports (0 = rekeyed).
func TestEnableBankingRekeyNeedsWholeBatch(t *testing.T) {
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format("2006-01-02")
	coffee := func(ref string) ebTxn {
		return ebTxn{
			EntryReference: ref, Status: "BOOK", BookingDate: yesterday, ValueDate: yesterday,
			TransactionAmount: ebAmount{Amount: "3.50", Currency: "EUR"}, CreditDebitIndicator: "DBIT",
		}
	}
	cases := []struct {
		name    string
		prepare func(t *testing.T, svc *Service, connect func(session string) int64, wid, conn, acc int64)
		cut     bool // the second fetch hits the page cap
		want    int
	}{
		{"sole link", nil, false, 0},
		{"stale uid left by a re-authorisation", func(t *testing.T, svc *Service, _ func(string) int64, wid, conn, acc int64) {
			// #868: the old uid stays linked until the sync ends.
			if err := svc.Link(context.Background(), wid, conn, "lost-uid", acc); err != nil {
				t.Fatalf("Link: %v", err)
			}
		}, false, 0},
		{"second link whose fetch fails", func(t *testing.T, svc *Service, _ func(string) int64, wid, conn, acc int64) {
			svc.hc.(*ebMockDoer).failTxnAccount = "acc-uid-2"
			if err := svc.Link(context.Background(), wid, conn, "acc-uid-2", acc); err != nil {
				t.Fatalf("Link: %v", err)
			}
		}, false, 1},
		{"fetch cut by the page cap", nil, true, 1},
		{"another live connection", func(_ *testing.T, _ *Service, connect func(string) int64, _, _, _ int64) {
			connect(ebLiveSessionJSON)
		}, false, 1},
		{"another connection whose consent ended", func(_ *testing.T, _ *Service, connect func(string) int64, _, _, _ int64) {
			connect(ebSessionJSON)
		}, false, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, q, wid, acc, pemStr := newEBFixture(t)
			ctx := context.Background()
			mock := svc.hc.(*ebMockDoer)
			if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
				t.Fatalf("SetEBankingConfig: %v", err)
			}
			connect := func(session string) int64 {
				t.Helper()
				mock.sessionJSON = session
				_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
				if err != nil {
					t.Fatalf("StartAuth: %v", err)
				}
				conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
				if err != nil {
					t.Fatalf("CompleteAuth: %v", err)
				}
				if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
					t.Fatalf("Link: %v", err)
				}
				return conn.ID
			}
			conn := connect(ebLiveSessionJSON)
			sync := func(page ebTxnPage) SyncResult {
				t.Helper()
				js, _ := json.Marshal(page)
				mock.txnsJSON = string(js)
				res, err := svc.Sync(ctx, wid, conn)
				if err != nil {
					t.Fatalf("Sync: %v", err)
				}
				return res
			}
			if res := sync(ebTxnPage{Transactions: []ebTxn{coffee("e1")}}); res.Imported != 1 {
				t.Fatalf("first sync imported %d, want 1", res.Imported)
			}
			if tc.prepare != nil {
				tc.prepare(t, svc, connect, wid, conn, acc)
			}
			second := ebTxnPage{Transactions: []ebTxn{coffee("e1-new")}}
			if tc.cut {
				second.ContinuationKey = "more"
			}
			if res := sync(second); res.Imported != tc.want {
				t.Fatalf("second sync imported %d, want %d", res.Imported, tc.want)
			}
			rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
			if len(rows) != 1+tc.want {
				t.Fatalf("account has %d transactions, want %d", len(rows), 1+tc.want)
			}
		})
	}
}

// TestEnableBankingChangedReferenceTwoConnections checks that a sync never
// rekeys a row another Enable Banking connection imported into the same
// account (#916): both coffees stay, and later syncs add nothing.
func TestEnableBankingChangedReferenceTwoConnections(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()
	mock := svc.hc.(*ebMockDoer)
	mock.sessionJSON = ebLiveSessionJSON // both consents still run
	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	connect := func() int64 {
		t.Helper()
		_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
		if err != nil {
			t.Fatalf("StartAuth: %v", err)
		}
		conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
		if err != nil {
			t.Fatalf("CompleteAuth: %v", err)
		}
		if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
			t.Fatalf("Link: %v", err)
		}
		return conn.ID
	}
	a, b := connect(), connect()
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format("2006-01-02")
	sync := func(connID int64, ref string, want int) {
		t.Helper()
		js, _ := json.Marshal(ebTxnPage{Transactions: []ebTxn{{
			EntryReference: ref, Status: "BOOK", BookingDate: yesterday, ValueDate: yesterday,
			TransactionAmount: ebAmount{Amount: "3.50", Currency: "EUR"}, CreditDebitIndicator: "DBIT",
		}}})
		mock.txnsJSON = string(js)
		res, err := svc.Sync(ctx, wid, connID)
		if err != nil {
			t.Fatalf("Sync: %v", err)
		}
		if res.Imported != want {
			t.Fatalf("sync of %s imported %d, want %d", ref, res.Imported, want)
		}
	}
	sync(a, "a1", 1)
	sync(b, "b1", 1)
	sync(a, "a1", 0)
	sync(b, "b1", 0)
	rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
	if len(rows) != 2 {
		t.Fatalf("account has %d transactions, want 2", len(rows))
	}
}

// TestEnableBankingSyncMergesExistingTransaction checks that a bank row matching
// an existing manual / schedule-posted transaction (same amount, nearby date, no
// import ref) is MERGED into it — not duplicated — attaching the bank ref,
// upgrading the status to reconciled, correcting the date, and replacing the memo
// with the bank's description.
func TestEnableBankingSyncMergesExistingTransaction(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	ctx := context.Background()

	// A hand-entered (or schedule-posted) transaction: meaningful memo, matching the
	// mock's DBIT row amount (-12.34 → -1234 at 2dp), a nearby but not identical
	// date, and no import ref.
	manual, err := q.InsertTransaction(ctx, db.InsertTransactionParams{
		WalletID: wid, AccountID: acc, Date: "2024-06-08", Amount: -1234,
		PaymentMode: 3, Status: 0, Memo: "Spesa supermercato", ImportRef: "",
	})
	if err != nil {
		t.Fatalf("seed manual txn: %v", err)
	}

	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link: %v", err)
	}

	res, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("Sync: %v", err)
	}
	if res.Reconciled < 1 {
		t.Errorf("reconciled = %d, want >= 1 (the merge)", res.Reconciled)
	}
	// The sync outcome is recorded on the connection (time + ok status).
	if row, _ := q.GetBankConnection(ctx, conn.ID); row.LastSyncStatus != "ok" || !row.LastSyncAt.Valid {
		t.Errorf("outcome not recorded: status=%q at.valid=%v", row.LastSyncStatus, row.LastSyncAt.Valid)
	}

	// The DBIT row merged into the manual entry (no duplicate); the CRDT row is new.
	// So the account has 2 transactions, not 3.
	rows, _ := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: acc, Limit: 100})
	if len(rows) != 2 {
		t.Fatalf("account has %d transactions, want 2 (merge, not duplicate)", len(rows))
	}
	var merged *db.ListTransactionsForAccountRow
	for i := range rows {
		if rows[i].ID == manual.ID {
			merged = &rows[i]
		}
	}
	if merged == nil {
		t.Fatalf("the manual transaction disappeared (it should have been merged into, not replaced)")
	}
	if merged.Memo != "Grocery" {
		t.Errorf("memo = %q, want the bank description %q", merged.Memo, "Grocery")
	}
	if merged.Status != 2 {
		t.Errorf("status = %d, want 2 (reconciled)", merged.Status)
	}
	if merged.ImportRef == "" {
		t.Errorf("import_ref not attached to the merged transaction")
	}
	if merged.Date != "2024-06-10" {
		t.Errorf("date = %q, want the bank's date 2024-06-10 (corrected)", merged.Date)
	}
	if merged.PaymentMode != 3 {
		t.Errorf("payment mode = %d, want 3 (the existing mode preserved on merge)", merged.PaymentMode)
	}

	// The new (non-merged) row on this IBAN account gets the direct-debit default.
	var fresh *db.ListTransactionsForAccountRow
	for i := range rows {
		if rows[i].ID != manual.ID {
			fresh = &rows[i]
		}
	}
	if fresh == nil {
		t.Fatalf("the new (non-merged) transaction is missing")
	}
	if fresh.PaymentMode != 11 {
		t.Errorf("new import payment mode = %d, want 11 (direct debit, IBAN account)", fresh.PaymentMode)
	}
}

// TestEnableBankingSyncResilientPerAccount checks that one linked account whose
// transactions cannot be fetched (e.g. a card the bank does not expose) does not
// fail the whole sync: the healthy account still imports, and the failure is
// reported as a warning rather than a hard error (which was surfacing as a bare
// 502 with no detail on "Sync now").
func TestEnableBankingSyncResilientPerAccount(t *testing.T) {
	svc, q, wid, acc, pemStr := newEBFixture(t)
	svc.hc.(*ebMockDoer).failTxnAccount = "acc-uid-2"
	ctx := context.Background()

	if err := svc.SetEBankingConfig(ctx, wid, "app-123", pemStr, "sandbox"); err != nil {
		t.Fatalf("SetEBankingConfig: %v", err)
	}
	_, state, err := svc.EBankingStartAuth(ctx, wid, "IntesaSanpaolo", "IT", "My Intesa", "https://cb.example/bank-sync/callback")
	if err != nil {
		t.Fatalf("StartAuth: %v", err)
	}
	conn, err := svc.EBankingCompleteAuth(ctx, wid, state, "the-code")
	if err != nil {
		t.Fatalf("CompleteAuth: %v", err)
	}

	// A second CloudBank account for the second (failing) remote account.
	a1, err := q.GetAccount(ctx, acc)
	if err != nil {
		t.Fatalf("GetAccount: %v", err)
	}
	acc2, err := q.InsertAccount(ctx, db.InsertAccountParams{
		WalletID: wid, Name: "Card", Type: "checking", CurrencyID: a1.CurrencyID, Position: 2,
	})
	if err != nil {
		t.Fatalf("InsertAccount: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-1", acc); err != nil {
		t.Fatalf("Link 1: %v", err)
	}
	if err := svc.Link(ctx, wid, conn.ID, "acc-uid-2", acc2.ID); err != nil {
		t.Fatalf("Link 2: %v", err)
	}

	res, err := svc.Sync(ctx, wid, conn.ID)
	if err != nil {
		t.Fatalf("Sync should not fail when one account errors: %v", err)
	}
	if res.Imported != 2 {
		t.Fatalf("imported = %d, want 2 (from the healthy account)", res.Imported)
	}
	if res.Accounts != 1 {
		t.Fatalf("accounts = %d, want 1 (only the healthy account fetched)", res.Accounts)
	}
	if res.Failed != 1 || len(res.Warnings) != 1 {
		t.Fatalf("failed=%d warnings=%v, want 1 failure with a warning", res.Failed, res.Warnings)
	}
	if !strings.Contains(res.Warnings[0], "Risparmio") || !strings.Contains(res.Warnings[0], "500") {
		t.Errorf("warning = %q, want it to name the account and the provider error", res.Warnings[0])
	}
}

// TestEBSessionDecodesOtherAccountID guards the POST /sessions decode against
// non-IBAN accounts. Enable Banking returns account_id.other as an OBJECT (e.g. a
// card CPAN), which previously crashed the decode — the field was typed as a
// string — and surfaced to the user as a 502 "Could not complete the connection"
// whenever a linked account was a card rather than an IBAN account.
func TestEBSessionDecodesOtherAccountID(t *testing.T) {
	const body = `{"session_id":"s1","access":{"valid_until":"2024-09-30T00:00:00+00:00"},"accounts":[
	  {"uid":"acc-iban","name":"Conto","currency":"EUR","account_id":{"iban":"IT60X0542811101000000123456"}},
	  {"uid":"acc-card","currency":"EUR","product":"Carta","account_id":{"other":{"identification":"5398********7465","scheme_name":"CPAN"}}}
	]}`
	var s ebSession
	if err := json.Unmarshal([]byte(body), &s); err != nil {
		t.Fatalf("decode /sessions with an 'other' (CPAN) account: %v", err)
	}
	if len(s.Accounts) != 2 {
		t.Fatalf("accounts = %d, want 2", len(s.Accounts))
	}
	if got := s.Accounts[0].identifier(); got != "IT60X0542811101000000123456" {
		t.Errorf("iban account identifier = %q", got)
	}
	card := s.Accounts[1]
	if got := card.identifier(); got != "5398********7465" {
		t.Errorf("card identifier = %q, want the CPAN", got)
	}
	if got := card.label(); got != "5398********7465" {
		t.Errorf("card label = %q, want the CPAN (it has no name/iban)", got)
	}
}

// Of a card's number only the last four digits reach the page, also when it stands
// in for the name, and also on a connection from before Card was stored (#1064).
func TestShown(t *testing.T) {
	for _, tc := range []struct {
		name, number string
		card         bool
		want         [2]string
	}{
		{"Pocket", "DE89370400440532013000", false, [2]string{"Pocket", "DE89370400440532013000"}},
		{"DE89370400440532013000", "DE89370400440532013000", false, [2]string{"DE89370400440532013000", ""}},
		{"Carta", "5398********7465", true, [2]string{"Carta", "•••• 7465"}},
		{"Carta", "5398000011117465", true, [2]string{"Carta", "•••• 7465"}},
		{"5398********7465", "5398********7465", true, [2]string{"•••• 7465", ""}},
		{"", "5398000011117465", true, [2]string{"•••• 7465", ""}},
		{"Carta", " ", true, [2]string{"Carta", ""}},
		{"", "", false, [2]string{"", ""}},
	} {
		if name, number := shown(tc.name, tc.number, tc.card); [2]string{name, number} != tc.want {
			t.Errorf("shown(%q, %q, %v) = %q, %q, want %q", tc.name, tc.number, tc.card, name, number, tc.want)
		}
	}
}

func TestOldConnectionsMaskCards(t *testing.T) {
	svc, q, wid, _, _ := newEBFixture(t)
	ctx := context.Background()
	conn, err := q.InsertBankConnection(ctx, db.InsertBankConnectionParams{WalletID: wid, Provider: providerEnableBanking, Name: "Old"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Format(time.RFC3339) // a fresh balance needs no call
	if err := q.UpdateEBankingAccounts(ctx, db.UpdateEBankingAccountsParams{ID: conn.ID, AccountsJson: `[
		{"uid":"a","name":"Carta","currency":"EUR","iban":"5398000011117465","balanceAt":"` + now + `"},
		{"uid":"b","name":"Conto","currency":"EUR","iban":"DE89370400440532013000","balanceAt":"` + now + `"}]`}); err != nil {
		t.Fatal(err)
	}
	got, err := svc.RemoteAccounts(ctx, wid, conn.ID)
	if err != nil || len(got) != 2 || got[0].Number != "•••• 7465" || got[1].Number != "DE89370400440532013000" {
		t.Fatalf("accounts = %+v (%v)", got, err)
	}
}

// ebMoved adds an account like acc, and gives functions that move a row to an
// account and list one.
func ebMoved(t *testing.T, svc *Service, q *db.Queries, acc int64) (there int64, move func(id, to int64), list func(id int64) []db.ListTransactionsForAccountRow) {
	t.Helper()
	ctx := context.Background()
	a, err := q.GetAccount(ctx, acc)
	if err != nil {
		t.Fatal(err)
	}
	b, err := q.InsertAccount(ctx, db.InsertAccountParams{WalletID: a.WalletID, Name: "There", Type: "savings", CurrencyID: a.CurrencyID, Position: 9})
	if err != nil {
		t.Fatal(err)
	}
	move = func(id, to int64) {
		t.Helper()
		if err := transaction.NewService(svc.wdb).MoveToAccount(ctx, a.WalletID, id, to, 0); err != nil {
			t.Fatal(err)
		}
	}
	list = func(id int64) []db.ListTransactionsForAccountRow {
		t.Helper()
		rows, err := q.ListTransactionsForAccount(ctx, db.ListTransactionsForAccountParams{AccountID: id, Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	return b.ID, move, list
}

// ebRedate gives a row another date, as an edit does.
func ebRedate(t *testing.T, svc *Service, q *db.Queries, id int64, date string) {
	t.Helper()
	ctx := context.Background()
	r, err := q.GetTransaction(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := transaction.NewService(svc.wdb).Update(ctx, r.WalletID, id, transaction.Input{
		AccountID: r.AccountID, Date: date, Amount: r.Amount, Status: int(r.Status), Memo: r.Memo,
	}); err != nil {
		t.Fatal(err)
	}
}

// A row moved to another account is still the one its bank sends for the first:
// it does not come in again, and takes the bank's new references.
func TestEnableBankingAMovedRowDoesNotComeBack(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	svc, q, acc, sync, _ := newLinkedEB(t, false)
	there, move, list := ebMoved(t, svc, q, acc)
	sync(coffee("b1", "BOOK", day(-2), day(-2)))
	id := list(acc)[0].ID
	move(id, there)
	for _, ref := range []string{"b1", "b2", "b2", "b3"} {
		sync(coffee(ref, "BOOK", day(-2), day(-2)))
		if here, moved := list(acc), list(there); len(here) != 0 || len(moved) != 1 {
			t.Fatalf("after %s: %d rows here and %d there, want 0 and 1", ref, len(here), len(moved))
		}
		if got, _ := q.GetTransaction(context.Background(), id); got.ImportRef != "enablebanking:"+ref {
			t.Fatalf("after %s the row has %q", ref, got.ImportRef)
		}
	}
	// A second coffee of the same price is another transaction.
	sync(coffee("b3", "BOOK", day(-2), day(-2)), coffee("b4", "BOOK", day(-2), day(-2)))
	if here := list(acc); len(here) != 1 {
		t.Fatalf("%d rows here, want the second coffee", len(here))
	}
}

// A row moved while its bank's transaction was pending is still settled when that
// books, under the same reference or another one. Not as reconciled: nobody has
// checked it against the statement of its new account.
func TestEnableBankingAMovedPendingRowSettles(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	for _, ref := range []string{"p1", "b1"} {
		inBothModes(t, ref, func(t *testing.T, cleared bool) {
			svc, q, acc, sync, _ := newLinkedEB(t, cleared)
			ctx := context.Background()
			there, move, list := ebMoved(t, svc, q, acc)
			sync(coffee("p1", "PDNG", day(-2), day(-2)))
			id := list(acc)[0].ID
			move(id, there)
			sync(coffee(ref, "BOOK", day(-2), day(-2)))
			got, err := q.GetTransaction(ctx, id)
			if err != nil || got.Status != transaction.StatusCleared || got.AccountID != there {
				t.Errorf("status %d on account %d (%v), want cleared on %d", got.Status, got.AccountID, err, there)
			}
			if rows := list(acc); len(rows) != 0 {
				t.Errorf("%d rows came back", len(rows))
			}
			if refs, _ := q.ListPendingImportRefs(ctx, acc); len(refs) != 0 {
				t.Errorf("still pending: %v", refs)
			}
		})
	}
}

// A row that was moved in came from another bank account: a payment of its amount
// and day in this one is another payment, even under the same reference, which
// CloudBank makes itself for a bank that sends none.
func TestEnableBankingAMovedInRowIsNotTheBanksOwn(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	for _, ref := range []string{"b1", "a1"} {
		for _, redated := range []bool{false, true} {
			inBothModes(t, fmt.Sprintf("%s, redated %v", ref, redated), func(t *testing.T, cleared bool) {
				svc, q, acc, sync, _ := newLinkedEB(t, cleared)
				there, move, list := ebMoved(t, svc, q, acc)
				a, _ := q.GetAccount(context.Background(), acc)
				in, err := q.InsertTransaction(context.Background(), db.InsertTransactionParams{
					WalletID: a.WalletID, AccountID: there, Date: day(-2), Amount: -350, Status: 1, ImportRef: "enablebanking:a1",
				})
				if err != nil {
					t.Fatal(err)
				}
				if redated { // the bank's day is kept then
					ebRedate(t, svc, q, in.ID, day(-5))
				}
				move(in.ID, acc)
				for range 2 {
					sync(coffee(ref, "BOOK", day(-2), day(-2)))
					if rows := list(acc); len(rows) != 2 {
						t.Fatalf("%d rows, want the moved one and the bank's own", len(rows))
					}
				}
				if got, _ := q.GetTransaction(context.Background(), in.ID); got.ImportRef != "enablebanking:a1" {
					t.Errorf("the moved row has %q", got.ImportRef)
				}
				// It answers for the other account still.
				move(in.ID, there)
				if rows := list(acc); len(rows) != 1 {
					t.Errorf("%d rows after it moved back, want the bank's own", len(rows))
				}
			})
		}
	}
}

// The day of a moved row whose date was edited, before or after the move, is the
// bank's for the account the bank sends it for: a changed reference still finds it.
func TestEnableBankingAMovedRowWithAnotherDateDoesNotComeBack(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	for _, first := range []string{"BOOK", "PDNG"} {
		for _, editFirst := range []bool{false, true} {
			inBothModes(t, fmt.Sprintf("%s, edited first %v", first, editFirst), func(t *testing.T, cleared bool) {
				svc, q, acc, sync, _ := newLinkedEB(t, cleared)
				there, move, list := ebMoved(t, svc, q, acc)
				sync(coffee("b1", first, day(-2), day(-2)))
				id := list(acc)[0].ID
				if editFirst {
					ebRedate(t, svc, q, id, day(-6))
				}
				move(id, there)
				if !editFirst {
					ebRedate(t, svc, q, id, day(-6))
				}
				for _, ref := range []string{"b2", "b2", "b3"} {
					sync(coffee(ref, "BOOK", day(-2), day(-2)))
					if here, moved := list(acc), list(there); len(here) != 0 || len(moved) != 1 {
						t.Fatalf("after %s: %d rows here and %d there, want 0 and 1", ref, len(here), len(moved))
					}
				}
				if got, _ := q.GetTransaction(context.Background(), id); got.Status > transaction.StatusCleared {
					t.Errorf("status %d, want cleared at most", got.Status)
				}
			})
		}
	}
}

// A moved pending row that was reconciled before the bank booked it, on another
// day, is found by that day when the bank then changes its reference.
func TestEnableBankingAMovedReconciledPendingRowDoesNotComeBack(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	inBothModes(t, "moved", func(t *testing.T, cleared bool) {
		svc, q, acc, sync, _ := newLinkedEB(t, cleared)
		ctx := context.Background()
		there, move, list := ebMoved(t, svc, q, acc)
		sync(coffee("p1", "PDNG", day(-4), day(-4)))
		id := list(acc)[0].ID
		move(id, there)
		if err := q.UpdateTransactionStatus(ctx, db.UpdateTransactionStatusParams{Status: transaction.StatusReconciled, ID: id}); err != nil {
			t.Fatal(err)
		}
		for _, ref := range []string{"p1", "b2", "b3"} {
			sync(coffee(ref, "BOOK", day(-2), day(-2)))
			if here, moved := list(acc), list(there); len(here) != 0 || len(moved) != 1 {
				t.Fatalf("after %s: %d rows here and %d there, want 0 and 1", ref, len(here), len(moved))
			}
		}
		got, _ := q.GetTransaction(ctx, id)
		if got.Status != transaction.StatusReconciled || got.Date != day(-4) {
			t.Errorf("the reconciled row changed: %+v", got)
		}
		if refs, _ := q.ListPendingImportRefs(ctx, acc); len(refs) != 0 {
			t.Errorf("still pending: %v", refs)
		}
	})
}

// A pending row that took in its booked form has booked, also after it is moved:
// the pending one that the bank still gives does not make it pending again.
func TestEnableBankingAMovedBookedRowIsNotPendingAgain(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	svc, q, acc, sync, _ := newLinkedEB(t, true)
	ctx := context.Background()
	there, move, list := ebMoved(t, svc, q, acc)
	a, _ := q.GetAccount(ctx, acc)
	pending, booked := coffee("p1", "PDNG", day(-4), day(-4)), coffee("b1", "BOOK", day(-2), day(-2))
	sync(pending, booked)
	id := map[string]int64{}
	for _, r := range list(acc) {
		id[r.ImportRef] = r.ID
	}
	keep := id["enablebanking:p1"]
	if _, err := transaction.NewService(svc.wdb).MergeRows(ctx, a.WalletID, keep, id["enablebanking:b1"], nil, nil); err != nil {
		t.Fatal(err)
	}
	move(keep, there)
	before, _ := q.GetTransaction(ctx, keep)
	for range 2 {
		sync(pending, booked)
		if refs, _ := q.ListPendingImportRefs(ctx, acc); len(refs) != 0 {
			t.Errorf("pending again: %v", refs)
		}
	}
	if got, _ := q.GetTransaction(ctx, keep); got != before {
		t.Errorf("the row changed: %+v, want %+v", got, before)
	}
}

// A row that was moved and then merged into another one still answers for the
// account its bank sends it for, and so does it after the merge is undone.
func TestEnableBankingAMovedRowMergedDoesNotComeBack(t *testing.T) {
	day, coffee := ebDay, ebCoffee
	for _, undo := range []bool{false, true} {
		inBothModes(t, fmt.Sprintf("undone %v", undo), func(t *testing.T, cleared bool) {
			svc, q, acc, sync, _ := newLinkedEB(t, cleared)
			ctx := context.Background()
			there, move, list := ebMoved(t, svc, q, acc)
			a, _ := q.GetAccount(ctx, acc)
			sync(coffee("b1", "BOOK", day(-2), day(-2)))
			id := list(acc)[0].ID
			move(id, there)
			hand, err := q.InsertTransaction(ctx, db.InsertTransactionParams{WalletID: a.WalletID, AccountID: there, Date: day(-3), Amount: -350})
			if err != nil {
				t.Fatal(err)
			}
			txns := transaction.NewService(svc.wdb)
			token, err := txns.MergeRows(ctx, a.WalletID, hand.ID, id, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			want := 1
			if undo {
				want = 2
				if err := txns.UndoMerge(ctx, a.WalletID, token); err != nil {
					t.Fatal(err)
				}
			}
			for _, ref := range []string{"b1", "b2"} {
				sync(coffee(ref, "BOOK", day(-2), day(-2)))
				if here, rows := list(acc), list(there); len(here) != 0 || len(rows) != want {
					t.Fatalf("after %s: %d rows here and %d there, want 0 and %d", ref, len(here), len(rows), want)
				}
			}
		})
	}
}
