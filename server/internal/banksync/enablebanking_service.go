package banksync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/money"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/transaction"
)

// ebStoredAccount is an Enable Banking account captured from the POST /sessions
// response and persisted on the connection (GET /sessions/{id} returns only uid
// strings, so the account details are not re-fetchable from the session alone).
type ebStoredAccount struct {
	UID      string `json:"uid"`
	Name     string `json:"name"`
	Currency string `json:"currency"`
	IBAN     string `json:"iban,omitempty"`
	// Card is true for a non-IBAN account (e.g. a card identified by a CPAN); it
	// drives the default payment mode for imported rows (credit card vs direct
	// debit).
	Card bool `json:"card,omitempty"`
	// Balance / BalanceCurrency / BalanceAt cache the last balance fetched from the
	// provider so the accounts page can render without a live call on every open.
	// The provider caps unattended access per day (PSD2), so balances are refreshed
	// at most once per balanceCacheTTL. BalanceAt is RFC3339 (empty = never fetched).
	Balance         string `json:"balance,omitempty"`
	BalanceCurrency string `json:"balanceCurrency,omitempty"`
	BalanceAt       string `json:"balanceAt,omitempty"`
}

// balanceCacheTTL bounds how often account balances are re-fetched from the
// provider for the accounts page — the PSD2 daily call budget is small, so
// balances are cached between opens rather than fetched on every one.
const balanceCacheTTL = 12 * time.Hour

func parseStoredAccounts(js string) []ebStoredAccount {
	if strings.TrimSpace(js) == "" {
		return nil
	}
	var out []ebStoredAccount
	_ = json.Unmarshal([]byte(js), &out)
	return out
}

// EBankingConfigView is the safe view of a wallet's Enable Banking config — it
// never includes the private key.
type EBankingConfigView struct {
	Configured  bool   `json:"configured"`
	AppID       string `json:"appId,omitempty"`
	Environment string `json:"environment,omitempty"`
}

// EBankingBank is a selectable ASPSP (bank).
type EBankingBank struct {
	Name    string `json:"name"`
	Country string `json:"country"`
	Logo    string `json:"logo,omitempty"`
}

// EBankingConfig returns the wallet's Enable Banking config (never the key).
func (s *Service) EBankingConfig(ctx context.Context, walletID int64) (EBankingConfigView, error) {
	cfg, err := s.rq.GetEBankingConfig(ctx, walletID)
	if errors.Is(err, sql.ErrNoRows) {
		return EBankingConfigView{Configured: false}, nil
	}
	if err != nil {
		return EBankingConfigView{}, err
	}
	return EBankingConfigView{Configured: true, AppID: cfg.AppID, Environment: cfg.Environment}, nil
}

// SetEBankingConfig stores the wallet's Enable Banking application credentials.
// The private key is validated (must parse) but otherwise kept opaque.
func (s *Service) SetEBankingConfig(ctx context.Context, walletID int64, appID, privateKey, environment string) error {
	appID = strings.TrimSpace(appID)
	if appID == "" {
		return ErrInvalid
	}
	// An empty private key on an already-configured wallet keeps the stored key,
	// so the environment or app id can be changed without re-pasting the key.
	key := privateKey
	if strings.TrimSpace(key) == "" {
		existing, err := s.rq.GetEBankingConfig(ctx, walletID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalid
		}
		if err != nil {
			return err
		}
		key = secrets.Open(existing.PrivateKey) // decrypt the stored key to reuse it
	}
	if _, err := parseRSAPrivateKey(key); err != nil {
		return ErrInvalid
	}
	env := strings.ToLower(strings.TrimSpace(environment))
	if env != "production" {
		env = "sandbox"
	}
	return s.q.UpsertEBankingConfig(ctx, db.UpsertEBankingConfigParams{
		WalletID: walletID, AppID: appID, PrivateKey: secrets.Seal(key), Environment: env,
	})
}

// DeleteEBankingConfig removes the wallet's Enable Banking credentials.
func (s *Service) DeleteEBankingConfig(ctx context.Context, walletID int64) error {
	_, err := s.q.DeleteEBankingConfig(ctx, walletID)
	return err
}

// ebClientForConn builds a client from the wallet's stored credentials.
func (s *Service) ebClientForConn(ctx context.Context, walletID int64) (*enableBankingClient, error) {
	if err := s.allowed(providerEnableBanking); err != nil {
		return nil, err
	}
	cfg, err := s.rq.GetEBankingConfig(ctx, walletID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrEBNotConfigured
	}
	if err != nil {
		return nil, err
	}
	return newEnableBankingClient(s.hc, cfg.AppID, secrets.Open(cfg.PrivateKey))
}

// EBankingBanks lists the ASPSPs available to the wallet's application, optionally
// filtered by country (ISO code).
func (s *Service) EBankingBanks(ctx context.Context, walletID int64, country string) ([]EBankingBank, error) {
	cl, err := s.ebClientForConn(ctx, walletID)
	if err != nil {
		return nil, err
	}
	aspsps, err := cl.listASPSPs(ctx, country)
	if err != nil {
		return nil, err
	}
	out := make([]EBankingBank, 0, len(aspsps))
	for _, a := range aspsps {
		out = append(out, EBankingBank(a))
	}
	return out, nil
}

// EBankingStartAuth begins a bank authorization and returns the URL to redirect
// the user to, plus the state that ties the eventual callback back to this wallet.
func (s *Service) EBankingStartAuth(ctx context.Context, walletID int64, aspspName, aspspCountry, name, redirectURL string) (string, string, error) {
	aspspName = strings.TrimSpace(aspspName)
	aspspCountry = strings.TrimSpace(aspspCountry)
	if aspspName == "" || aspspCountry == "" {
		return "", "", ErrInvalid
	}
	return s.ebStartAuth(ctx, walletID, aspspName, aspspCountry, strings.TrimSpace(name), redirectURL, 0)
}

// EBankingStartReauth re-authorizes an existing connection's bank. When the
// callback completes it refreshes that connection's session in place — keeping
// its account links — instead of creating a new connection. Used to renew a
// consent that is expiring or has expired.
func (s *Service) EBankingStartReauth(ctx context.Context, walletID, connID int64, redirectURL string) (string, string, error) {
	c, err := s.conn(ctx, walletID, connID)
	if err != nil {
		return "", "", err
	}
	if c.Provider != providerEnableBanking {
		return "", "", ErrInvalid
	}
	return s.ebStartAuth(ctx, walletID, c.AspspName, c.AspspCountry, c.Name, redirectURL, connID)
}

// ebStartAuth begins an authorization and records a pending row. connectionID > 0
// marks it as a re-authorization of that connection.
func (s *Service) ebStartAuth(ctx context.Context, walletID int64, aspspName, aspspCountry, name, redirectURL string, connectionID int64) (string, string, error) {
	redirectURL = strings.TrimSpace(redirectURL)
	if aspspName == "" || aspspCountry == "" || redirectURL == "" {
		return "", "", ErrInvalid
	}
	cl, err := s.ebClientForConn(ctx, walletID)
	if err != nil {
		return "", "", err
	}
	// Opportunistically drop abandoned authorizations (started, never completed).
	_ = s.q.DeleteStaleEBankingAuth(ctx, walletID)
	state, err := randToken()
	if err != nil {
		return "", "", err
	}
	validUntil := time.Now().AddDate(0, 0, consentValidityDays)
	resp, err := cl.startAuth(ctx, aspspName, aspspCountry, redirectURL, state, validUntil)
	if err != nil {
		return "", "", err
	}
	if resp.URL == "" {
		return "", "", fmt.Errorf("banksync: enable banking returned no authorization url")
	}
	if err := s.q.InsertEBankingAuth(ctx, db.InsertEBankingAuthParams{
		State: state, WalletID: walletID, AspspName: aspspName, AspspCountry: aspspCountry,
		Name: name, RedirectUrl: redirectURL, ConnectionID: connectionID,
	}); err != nil {
		return "", "", err
	}
	return resp.URL, state, nil
}

// EBankingCompleteAuth exchanges the redirect code for a session and stores it as
// a connection, consuming the pending authorization.
func (s *Service) EBankingCompleteAuth(ctx context.Context, walletID int64, state, code string) (Connection, error) {
	if strings.TrimSpace(state) == "" || strings.TrimSpace(code) == "" {
		return Connection{}, ErrInvalid
	}
	pend, err := s.rq.GetEBankingAuth(ctx, state)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && pend.WalletID != walletID) {
		return Connection{}, ErrNotFound
	}
	if err != nil {
		return Connection{}, err
	}
	cl, err := s.ebClientForConn(ctx, walletID)
	if err != nil {
		return Connection{}, err
	}
	sess, err := cl.createSession(ctx, code)
	if err != nil {
		return Connection{}, err
	}
	if sess.SessionID == "" {
		return Connection{}, fmt.Errorf("banksync: enable banking returned no session")
	}
	name := strings.TrimSpace(pend.Name)
	if name == "" {
		name = pend.AspspName
	}
	// Capture the account list now: the POST /sessions response has full account
	// objects, but GET /sessions/{id} later returns only uid strings.
	accs := make([]ebStoredAccount, 0, len(sess.Accounts))
	for _, a := range sess.Accounts {
		accs = append(accs, ebStoredAccount{
			UID: a.UID, Name: a.label(), Currency: a.Currency,
			IBAN: a.identifier(), Card: a.AccountID.IBAN == "",
		})
	}
	accountsJSON, _ := json.Marshal(accs)

	// A re-authorization refreshes the existing connection's session in place,
	// keeping its account links; a fresh authorization inserts a new connection.
	if pend.ConnectionID > 0 {
		// The new session may name the same accounts with new uids (#865): read
		// the old list before it is replaced, so the links can follow.
		var before []ebStoredAccount
		if old, err := s.rq.GetBankConnection(ctx, pend.ConnectionID); err == nil {
			before = parseStoredAccounts(old.AccountsJson)
		}
		// The new session and the moved links land together: a half-done move
		// could not be redone, since the old list would be gone.
		tx, err := s.wdb.BeginTx(ctx, nil)
		if err != nil {
			return Connection{}, err
		}
		defer func() { _ = tx.Rollback() }()
		qtx := s.q.WithTx(tx)
		row, err := qtx.RefreshEBankingConnectionSession(ctx, db.RefreshEBankingConnectionSessionParams{
			AccessUrl: secrets.Seal(sess.SessionID), ValidUntil: sess.Access.ValidUntil,
			AccountsJson: string(accountsJSON), ID: pend.ConnectionID, WalletID: walletID,
		})
		if errors.Is(err, sql.ErrNoRows) {
			return Connection{}, ErrNotFound
		}
		if err != nil {
			return Connection{}, err
		}
		links, err := qtx.ListBankLinks(ctx, row.ID)
		if err != nil {
			return Connection{}, err
		}
		linked := map[string]bool{}
		for _, l := range links {
			linked[l.ExternalID] = true
		}
		renamed := renamedAccounts(before, accs)
		lone := loneMatches(before, accs, linked, renamed)
		maps.Copy(renamed, lone)
		if err := relink(ctx, qtx, row.ID, renamed); err != nil {
			return Connection{}, err
		}
		if err := tx.Commit(); err != nil {
			return Connection{}, err
		}
		_ = s.q.DeleteEBankingAuth(ctx, state)
		conn := toConnection(row)
		for _, uid := range lone {
			conn.AutoLinked = append(conn.AutoLinked, uid)
		}
		slices.Sort(conn.AutoLinked)
		return conn, nil
	}

	row, err := s.q.InsertEBankingConnection(ctx, db.InsertEBankingConnectionParams{
		WalletID: walletID, AccessUrl: secrets.Seal(sess.SessionID), Name: name,
		AspspName: pend.AspspName, AspspCountry: pend.AspspCountry,
		ValidUntil: sess.Access.ValidUntil, AccountsJson: string(accountsJSON),
	})
	if err != nil {
		return Connection{}, err
	}
	_ = s.q.DeleteEBankingAuth(ctx, state)
	return toConnection(row), nil
}

// renamedAccounts maps each old uid to the new uid of the same account, matched
// by its IBAN (or masked card number) and kind. An account the new session
// does not hold, or whose identifier is missing or shared, is left out.
func renamedAccounts(before, after []ebStoredAccount) map[string]string {
	key := func(a ebStoredAccount) string {
		id := strings.ToUpper(strings.ReplaceAll(a.IBAN, " ", ""))
		if id == "" {
			return ""
		}
		return fmt.Sprintf("%s|%t", id, a.Card)
	}
	newByKey := map[string]string{}
	shared := map[string]bool{}
	for _, a := range after {
		k := key(a)
		if k == "" {
			continue
		}
		if _, seen := newByKey[k]; seen {
			shared[k] = true
		}
		newByKey[k] = a.UID
	}
	oldCount := map[string]int{}
	for _, a := range before {
		oldCount[key(a)]++
	}
	out := map[string]string{}
	for _, a := range before {
		k := key(a)
		if uid, ok := newByKey[k]; ok && !shared[k] && oldCount[k] == 1 && uid != a.UID {
			out[a.UID] = uid
		}
	}
	return out
}

// loneMatches pairs the linked accounts renamedAccounts could not place (#870):
// when, for one currency and kind, exactly one linked account left the session
// and exactly one session account is new and unlinked, they are taken as the
// same account. Two IBAN accounts are never paired this way: had their IBANs
// been the same, renamedAccounts would have matched them. Anything with two
// candidates is left for the reader.
func loneMatches(before, after []ebStoredAccount, linked map[string]bool, renamed map[string]string) map[string]string {
	held := map[string]bool{}
	for _, a := range after {
		held[a.UID] = true
	}
	taken := map[string]bool{}
	for _, uid := range renamed {
		taken[uid] = true
	}
	group := func(a ebStoredAccount) string {
		return fmt.Sprintf("%s|%t", strings.ToUpper(a.Currency), a.Card)
	}
	lost := map[string][]ebStoredAccount{}
	for _, a := range before {
		if linked[a.UID] && !held[a.UID] && renamed[a.UID] == "" {
			lost[group(a)] = append(lost[group(a)], a)
		}
	}
	fresh := map[string][]ebStoredAccount{}
	for _, a := range after {
		if !linked[a.UID] && !taken[a.UID] {
			fresh[group(a)] = append(fresh[group(a)], a)
		}
	}
	out := map[string]string{}
	for g, olds := range lost {
		news := fresh[g]
		if len(olds) != 1 || len(news) != 1 {
			continue
		}
		o, n := olds[0], news[0]
		if !o.Card && o.IBAN != "" && n.IBAN != "" {
			continue
		}
		out[o.UID] = n.UID
	}
	return out
}

// relink moves a connection's account links from old uids to new ones. The
// moves are worked out on the links as they are, so uids that swap or chain
// still land right. A new uid held by a link that stays keeps it, and the old
// link is left in place: the next sync names its account as gone.
func relink(ctx context.Context, q *db.Queries, connID int64, renamed map[string]string) error {
	if len(renamed) == 0 {
		return nil
	}
	links, err := q.ListBankLinks(ctx, connID)
	if err != nil {
		return err
	}
	staying := map[string]bool{}
	for _, l := range links {
		if _, moves := renamed[l.ExternalID]; !moves {
			staying[l.ExternalID] = true
		}
	}
	var moving []db.ListBankLinksRow
	for _, l := range links {
		if uid, moves := renamed[l.ExternalID]; moves && !staying[uid] {
			moving = append(moving, l)
		}
	}
	for _, l := range moving {
		if err := q.DeleteBankLink(ctx, db.DeleteBankLinkParams{
			ConnectionID: connID, ExternalID: l.ExternalID,
		}); err != nil {
			return err
		}
	}
	for _, l := range moving {
		if err := q.UpsertBankLink(ctx, db.UpsertBankLinkParams{
			ConnectionID: connID, ExternalID: renamed[l.ExternalID], AccountID: l.AccountID,
		}); err != nil {
			return err
		}
	}
	return nil
}

// ebRemoteAccounts lists an Enable Banking connection's accounts (session accounts
// + cached balances), annotated with any existing link. Balances are refreshed
// from the provider at most once per balanceCacheTTL and cached on the connection,
// so repeatedly opening the accounts page does not exhaust the PSD2 daily budget.
func (s *Service) ebRemoteAccounts(ctx context.Context, c db.BankConnection) ([]RemoteAccount, error) {
	linked := map[string]int64{}
	if links, err := s.rq.ListBankLinks(ctx, c.ID); err == nil {
		for _, l := range links {
			linked[l.ExternalID] = l.AccountID
		}
	}
	stored := parseStoredAccounts(c.AccountsJson)

	// Refresh only the stale (or never-fetched) balances, building the client lazily
	// so an all-cached open makes no provider call at all.
	var cl *enableBankingClient
	dirty := false
	for i := range stored {
		if balanceFresh(stored[i].BalanceAt) {
			continue
		}
		if cl == nil {
			client, err := s.ebClientForConn(ctx, c.WalletID)
			if err != nil {
				return nil, err
			}
			cl = client
		}
		bal, cur := cl.balance(ctx, stored[i].UID)
		stored[i].Balance = bal
		stored[i].BalanceCurrency = cur
		stored[i].BalanceAt = time.Now().UTC().Format(time.RFC3339)
		dirty = true
	}
	if dirty {
		if js, err := json.Marshal(stored); err == nil {
			if err := s.q.UpdateEBankingAccounts(ctx, db.UpdateEBankingAccountsParams{
				AccountsJson: string(js), ID: c.ID,
			}); err != nil {
				slog.Warn("bank sync: could not cache balances", "connection", c.ID, "error", err)
			}
		}
	}

	out := make([]RemoteAccount, 0, len(stored))
	for _, a := range stored {
		cur := a.BalanceCurrency
		if cur == "" {
			cur = a.Currency
		}
		// A connection from before Card was stored has a card's number here too.
		name, number := shown(a.Name, a.IBAN, a.Card || !account.ValidIBAN(account.Compact(a.IBAN)))
		if name == "" {
			name = a.UID
		}
		ra := RemoteAccount{
			ExternalID: a.UID, Name: name, Number: number,
			Currency: cur, Balance: a.Balance,
		}
		if id, ok := linked[a.UID]; ok {
			ra.LinkedAccountID = &id
		}
		out = append(out, ra)
	}
	return out, nil
}

// balanceFresh reports whether a cached balance timestamp (RFC3339) is recent
// enough to reuse without re-fetching from the provider.
func balanceFresh(at string) bool {
	if at == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		return false
	}
	return time.Since(t) < balanceCacheTTL
}

// ebFetchRows fetches import rows for each linked account of an Enable Banking
// connection, keyed by the provider account uid. A failure fetching one account's
// transactions (e.g. a card account the bank does not expose, or a transient
// provider error) is returned as a non-fatal accountFetchError so the remaining
// accounts still sync — only a client/setup failure aborts the whole run.
func (s *Service) ebFetchRows(ctx context.Context, c db.BankConnection, linkByExt map[string]int64, start time.Time) (map[string][]importio.Row, []accountFetchError, error) {
	cl, err := s.ebClientForConn(ctx, c.WalletID)
	if err != nil {
		return nil, nil, err
	}
	out := make(map[string][]importio.Row)
	txnsByAccount := map[int64][]ebTxn{} // every fetched transaction a CloudBank account gets
	truncated := map[int64]bool{}        // CloudBank accounts a fetch the page cap cut short feeds
	var failures []accountFetchError
	debugPending := bankSyncDebugPending()
	stored := parseStoredAccounts(c.AccountsJson)
	for _, a := range stored {
		if _, linked := linkByExt[a.UID]; !linked {
			continue
		}
		name := a.Name
		if strings.TrimSpace(name) == "" {
			name = a.IBAN
		}
		txns, cut, err := cl.transactions(ctx, a.UID, start)
		if err != nil {
			failures = append(failures, accountFetchError{ExternalID: a.UID, Name: name, Err: err})
			continue
		}
		rows := ebRowsFromTxns(txns, a.Card, c.BookedAsCleared != 0)
		out[a.UID] = rows
		txnsByAccount[linkByExt[a.UID]] = append(txnsByAccount[linkByExt[a.UID]], txns...)
		if cut {
			truncated[linkByExt[a.UID]] = true
		}

		// Diagnostics for #351: break down what the default (unfiltered) call
		// returned. This costs no extra provider call. If pending == 0 the ASPSP
		// does not expose pending in the default call; if pendingDroppedNoDate > 0
		// pending arrive but are skipped for lack of a date.
		booked, pending, other, pendingDroppedNoDate := txnStatusStats(txns)
		slog.Info("bank sync: fetched account",
			"connection", c.ID, "account", name,
			"total", len(txns), "booked", booked, "pending", pending, "other", other,
			"pendingDroppedNoDate", pendingDroppedNoDate, "rows", len(rows))

		// Opt-in probe: fetch pending explicitly and log the provider's exact
		// response. Off by default because the extra call spends the small PSD2
		// daily budget; enable it for a single manual sync to diagnose.
		if debugPending {
			if pend, _, perr := cl.transactionsByStatus(ctx, a.UID, start, "PDNG"); perr != nil {
				slog.Warn("bank sync: PDNG probe failed",
					"connection", c.ID, "account", name, "error", perr)
			} else {
				slog.Info("bank sync: PDNG probe",
					"connection", c.ID, "account", name, "count", len(pend))
			}
		}
	}
	held := make(map[string]bool, len(stored))
	for _, a := range stored {
		held[a.UID] = true
	}
	for accountID, txns := range txnsByAccount {
		if err := s.ebBooked(ctx, c.WalletID, accountID, txns); err != nil {
			return nil, nil, err
		}
		days, err := s.ebRefreshDays(ctx, c.WalletID, accountID, txns)
		if err != nil {
			return nil, nil, err
		}
		// A batch the page cap cut short, or one missing a session account
		// that also feeds the account (its fetch failed), lacks rows: the
		// stored ones would look gone when they are not. A link to a uid the
		// session no longer holds (#868) feeds nothing and does not count.
		complete := !truncated[accountID]
		for ext, id := range linkByExt {
			if _, fetched := out[ext]; id == accountID && held[ext] && !fetched {
				complete = false
			}
		}
		if !complete {
			continue
		}
		shared, err := s.ebAccountShared(ctx, c, accountID)
		if err != nil {
			return nil, nil, err
		}
		if shared {
			continue
		}
		if err := s.ebRekeyChangedRefs(ctx, c.WalletID, accountID, txns, days, start); err != nil {
			return nil, nil, err
		}
	}
	return out, failures, nil
}

// ebRefreshDays brings the bank days kept for an account's refs up to this
// batch, and returns them: a pending transaction can book on another day, and
// its row, when it is reconciled, is not written again. One that is not takes the
// booked date after this, and loses its kept day (importio's Commit). As for any
// other row, only a booked transaction counts, and only one of the row's amount:
// a bank can give a reference to another payment. Of several, the first does,
// unless one is on the kept day. One of any amount says that the movement is no
// longer pending.
func (s *Service) ebRefreshDays(ctx context.Context, walletID, accountID int64, txns []ebTxn) (map[string]string, error) {
	kept, err := s.q.ListImportRefDays(ctx, accountID)
	if err != nil || len(kept) == 0 {
		return nil, err
	}
	frac, err := s.q.GetAccountFracDigits(ctx, db.GetAccountFracDigitsParams{ID: accountID, WalletID: walletID})
	if err != nil {
		return nil, err
	}
	days := make(map[string]string, len(kept))
	amounts := make(map[string]sql.NullInt64, len(kept))
	for _, k := range kept {
		days[k.ImportRef], amounts[k.ImportRef] = k.Day, k.Amount
	}
	booked := map[string]string{} // the day to keep, by ref
	has := map[string]bool{}      // the refs with a booked transaction, of any amount
	for _, t := range txns {
		ref, day := t.importRef(), t.date()
		if !amounts[ref].Valid || strings.EqualFold(t.Status, "PDNG") {
			continue
		}
		has[ref] = true
		amt, err := money.Parse(t.signedAmount(), 6, ".")
		if err != nil || day == "" || importio.RescaleAmount(amt, int(frac)) != amounts[ref].Int64 {
			continue
		}
		if _, ok := booked[ref]; !ok || day == days[ref] {
			booked[ref] = day
		}
	}
	for _, k := range kept {
		day, ok := booked[k.ImportRef]
		if !ok {
			day = k.Day
		}
		if day == k.Day && (k.Booked == 1 || !has[k.ImportRef]) {
			continue
		}
		if err := s.q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{AccountID: accountID, ImportRef: k.ImportRef, Day: day, Booked: 1}); err != nil {
			return nil, err
		}
		days[k.ImportRef] = day
	}
	return days, nil
}

// ebBooked brings the pending refs up to this batch where no import does: one that
// the bank still gives as pending is listed again if it was not known, and a
// reconciled row that has booked is taken off. A row that is not reconciled stays
// listed until the import settles it.
//
// A reconciled row keeps its own date, so the bank's day is kept when it booked on
// another one: the bank can change its reference later.
func (s *Service) ebBooked(ctx context.Context, walletID, accountID int64, txns []ebTxn) error {
	booked := map[string][]ebTxn{}
	for _, t := range txns {
		if !strings.EqualFold(t.Status, "PDNG") {
			booked[t.importRef()] = append(booked[t.importRef()], t)
		}
	}
	for _, t := range txns {
		if ref := t.importRef(); len(booked[ref]) == 0 {
			if err := s.q.AddPendingImportRef(ctx, db.AddPendingImportRefParams{AccountID: accountID, ImportRef: ref}); err != nil {
				return err
			}
		}
	}
	rows, err := s.q.ListPendingRefsOfReconciled(ctx, accountID)
	if err != nil || len(rows) == 0 {
		return err
	}
	frac, err := s.q.GetAccountFracDigits(ctx, db.GetAccountFracDigitsParams{ID: accountID, WalletID: walletID})
	if err != nil {
		return err
	}
	for _, r := range rows {
		if len(booked[r.BookedAs]) == 0 {
			continue
		}
		// The day first: stopped halfway, the next sync finds the row pending still.
		merged := r.BookedAs != r.ImportRef
		if r.Own == 1 && (!merged || len(booked[r.ImportRef]) == 0) {
			if err := s.ebKeepBookedDay(ctx, accountID, r, int(frac), booked[r.BookedAs]); err != nil {
				return err
			}
		}
		for _, ref := range []string{r.ImportRef, r.BookedAs} {
			if err := s.q.DeletePendingImportRef(ctx, db.DeletePendingImportRefParams{AccountID: accountID, ImportRef: ref}); err != nil {
				return err
			}
		}
	}
	return nil
}

// ebKeepBookedDay keeps, for a reconciled row, the day of the first booked
// transaction of its amount.
func (s *Service) ebKeepBookedDay(ctx context.Context, accountID int64, r db.ListPendingRefsOfReconciledRow, frac int, booked []ebTxn) error {
	_, err := s.q.GetImportRefDay(ctx, db.GetImportRefDayParams{AccountID: accountID, ImportRef: r.ImportRef})
	kept := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if kept && r.BookedAs == r.ImportRef {
		return nil // ebRefreshDays brings it up to date
	}
	for _, t := range booked {
		amt, err := money.Parse(t.signedAmount(), 6, ".")
		day := t.date()
		if err != nil || day == "" || importio.RescaleAmount(amt, frac) != r.Amount {
			continue
		}
		if day == r.Date && !kept {
			return nil
		}
		return s.q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{AccountID: accountID, ImportRef: r.ImportRef, Day: day, Booked: 1})
	}
	return nil
}

// ebAccountShared reports whether another live Enable Banking connection feeds
// the account. Its rows carry the same ref prefix, so this sync could take one
// of them for its own row under a changed reference. A connection whose
// consent has ended syncs nothing more and is left out; one whose consent end
// is missing or unreadable counts, to stay on the safe side.
func (s *Service) ebAccountShared(ctx context.Context, c db.BankConnection, accountID int64) (bool, error) {
	ends, err := s.q.ListOtherEBConsentsForAccount(ctx, db.ListOtherEBConsentsForAccountParams{
		WalletID: c.WalletID, AccountID: accountID, ConnectionID: c.ID,
	})
	if err != nil {
		return false, err
	}
	for _, e := range ends {
		if end, perr := time.Parse(time.RFC3339, e); perr != nil || end.After(time.Now()) {
			return true, nil
		}
	}
	return false, nil
}

// ebRekeyChangedRefs moves stored rows to the entry_reference the bank now
// gives them (#916). Enable Banking may change a booked transaction's
// reference after the bank corrects it, and matched by reference alone the
// transaction would be imported a second time. A booked transaction whose
// reference is not stored takes over a stored Enable Banking row of the same
// account with the same signed amount, dated on its booking or value date
// within the fetched window, whose own reference is not in this batch. Each
// stored row takes at most one, so two equal coffees on one day both import.
// Only the reference changes: the shared pipeline then sees the transaction
// as imported (or settles a pending row up to it), and the user's edits stay.
// A row whose date is its own (reconciled when its bank row came, edited or
// merged) is matched by the bank's day, which days has by reference, and then by
// its own date: a pending transaction books on another day, which the user may
// have typed already. For a booked movement only while its kept day is in the
// window: before it, that the bank no longer gives the old reference says
// nothing, and a new payment on the row's date would be lost. One still pending
// has its own booking to come, should this be a new payment.
//
// Limits, on purpose:
//   - A row whose amount the user edited is not matched, so the transaction is
//     imported again: nothing is lost. A date edited before CloudBank kept the
//     bank's day is taken for the bank's.
//   - A pending transaction whose reference flips is not handled; pending
//     rows are provisional until they book.
//   - The old reference is not kept as imported: Enable Banking can give it
//     to another transaction later, which would then be dropped.
func (s *Service) ebRekeyChangedRefs(ctx context.Context, walletID, accountID int64, txns []ebTxn, days map[string]string, since time.Time) error {
	known := map[string]bool{}
	refs, err := s.q.ListImportRefsForAccount(ctx, accountID)
	if err != nil {
		return err
	}
	for _, r := range refs {
		known[r] = true
	}
	merged, err := s.q.ListMergedImportRefs(ctx, accountID)
	if err != nil {
		return err
	}
	batch := make(map[string]bool, len(txns)) // its references, true for a booked one
	for _, t := range txns {
		batch[t.importRef()] = batch[t.importRef()] || !strings.EqualFold(t.Status, "PDNG")
	}
	claimed := map[int64]bool{}
	for _, m := range merged {
		known[m.ImportRef] = true
		// The bank still gives the movement merged into this row, so another one
		// of its amount and day is a new payment.
		if batch[m.ImportRef] && m.TransactionID.Valid {
			claimed[m.TransactionID.Int64] = true
		}
	}
	frac, err := s.q.GetAccountFracDigits(ctx, db.GetAccountFracDigitsParams{ID: accountID, WalletID: walletID})
	if err != nil {
		return err
	}
	// By its own date, a row with a kept day comes only after every transaction
	// had its go at the kept days: one on that day has more right to the row.
	for _, byOwnDate := range []int64{0, 1} {
		for _, t := range txns {
			ref := t.importRef()
			if known[ref] || strings.EqualFold(t.Status, "PDNG") {
				continue
			}
			booking, value := civilDay(t.BookingDate), civilDay(t.ValueDate)
			if booking == "" && value == "" {
				continue
			}
			amt, err := money.Parse(t.signedAmount(), 6, ".")
			if err != nil {
				continue
			}
			cands, err := s.q.FindEBRekeyCandidates(ctx, db.FindEBRekeyCandidatesParams{
				WalletID: walletID, AccountID: accountID, Amount: importio.RescaleAmount(amt, int(frac)),
				BookingDate: booking, ValueDate: value, Since: since.UTC().Format("2006-01-02"),
			})
			if err != nil {
				return err
			}
			for _, c := range cands {
				if _, listed := batch[c.ImportRef]; listed || claimed[c.ID] || c.ByOwnDate != byOwnDate {
					continue
				}
				// The kept day moves to the new reference first, and so does what
				// makes the row pending: stopped halfway, the row still has its old
				// one and what is kept for that. A row without them must not find
				// what a deleted transaction left there.
				_, kept := days[c.ImportRef]
				if kept {
					err = s.q.UpsertImportRefDay(ctx, db.UpsertImportRefDayParams{AccountID: accountID, ImportRef: ref, Day: t.date(), Booked: 1})
				} else {
					err = s.q.DeleteImportRefDay(ctx, db.DeleteImportRefDayParams{AccountID: accountID, ImportRef: ref})
				}
				if err != nil {
					return err
				}
				if err := s.q.DeletePendingImportRef(ctx, db.DeletePendingImportRefParams{AccountID: accountID, ImportRef: ref}); err != nil {
					return err
				}
				if err := s.q.CarryPendingImportRef(ctx, db.CarryPendingImportRefParams{NewRef: ref, AccountID: accountID, ID: c.ID}); err != nil {
					return err
				}
				if err := s.q.SetTransactionImportRef(ctx, db.SetTransactionImportRefParams{
					ImportRef: ref, ID: c.ID, WalletID: walletID,
				}); err != nil {
					return err
				}
				if err := s.q.DeletePendingImportRef(ctx, db.DeletePendingImportRefParams{AccountID: accountID, ImportRef: c.ImportRef}); err != nil {
					return err
				}
				// A row that was moved to another account answers for this one by its
				// new reference from now on.
				moved, err := s.q.RecordMovedImportRef(ctx, db.RecordMovedImportRefParams{AccountID: accountID, ImportRef: ref, TransactionID: c.ID, WalletID: walletID})
				if err != nil {
					return err
				}
				if moved > 0 {
					if err := s.q.DeleteMergedImportRef(ctx, db.DeleteMergedImportRefParams{AccountID: accountID, ImportRef: c.ImportRef}); err != nil {
						return err
					}
				}
				if kept {
					if err := s.q.DeleteImportRefDay(ctx, db.DeleteImportRefDayParams{AccountID: accountID, ImportRef: c.ImportRef}); err != nil {
						return err
					}
				}
				claimed[c.ID] = true
				known[ref] = true
				break
			}
		}
	}
	return nil
}

// txnStatusStats breaks a fetched transaction set down by status, and counts how
// many pending rows would be dropped for lacking any usable date — the two facts
// that explain whether pending transactions reach the ledger (#351).
func txnStatusStats(txns []ebTxn) (booked, pending, other, pendingDroppedNoDate int) {
	for _, t := range txns {
		switch {
		case strings.EqualFold(t.Status, "BOOK"):
			booked++
		case strings.EqualFold(t.Status, "PDNG"):
			pending++
			if t.date() == "" {
				pendingDroppedNoDate++
			}
		default:
			other++
		}
	}
	return booked, pending, other, pendingDroppedNoDate
}

// bankSyncDebugPending reports whether the opt-in pending (PDNG) probe is enabled
// via CB_BANK_SYNC_DEBUG_PENDING. It is off by default so ordinary syncs make a
// single transactions call per account and stay within the PSD2 daily budget.
func bankSyncDebugPending() bool {
	v := strings.TrimSpace(os.Getenv("CB_BANK_SYNC_DEBUG_PENDING"))
	return v != "" && v != "0" && !strings.EqualFold(v, "false")
}

// Default payment modes for imported rows, by account type (HomeBank codes):
// a card account → credit card, an IBAN account → direct debit. Import rules
// still override these when they match.
const (
	paymodeCreditCard  = 1
	paymodeDirectDebit = 11
)

// ebRowsFromTxns maps Enable Banking transactions to import rows. The dedup key is
// the provider entry reference (or a hash fallback). card selects the default
// payment mode (credit card for a card account, else direct debit).
// bookedAsCleared is the connection's choice to reconcile booked rows by hand.
func ebRowsFromTxns(txns []ebTxn, card, bookedAsCleared bool) []importio.Row {
	paymode := paymodeDirectDebit
	if card {
		paymode = paymodeCreditCard
	}
	rows := make([]importio.Row, 0, len(txns))
	for i, tx := range txns {
		d := tx.date()
		if d == "" {
			continue
		}
		amt, err := money.Parse(tx.signedAmount(), 6, ".")
		if err != nil {
			continue
		}
		// Booked at the bank → reconciled (final); pending → cleared (provisional).
		// A pending row later settles up to its booked form when that arrives. With
		// bookedAsCleared one step less, as for the other providers.
		pending := strings.EqualFold(tx.Status, "PDNG")
		status := transaction.StatusReconciled
		if pending {
			status--
		}
		if bookedAsCleared {
			status--
		}
		rows = append(rows, importio.Row{
			Line:        i + 1,
			Date:        d,
			Amount:      amt,
			Memo:        tx.memo(),
			PaymentMode: paymode,
			Status:      status,
			FITID:       tx.importRef(),
			Pending:     pending,
		})
	}
	return rows
}
