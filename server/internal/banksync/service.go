package banksync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/account"
	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/importio"
	"github.com/easly1989/cloudbank/server/internal/money"
	"github.com/easly1989/cloudbank/server/internal/provenance"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Sentinel errors.
var (
	ErrNotFound = errors.New("banksync: not found")
	ErrInvalid  = errors.New("banksync: invalid input")
)

// firstSyncLookbackDays bounds the first sync; later syncs start a few days
// before the last sync so late-posting transactions are caught (dedup covers
// the overlap).
const (
	firstSyncLookbackDays = 90
	resyncOverlapDays     = 3
	// consentValidityDays is how long an Enable Banking consent is requested for
	// (independent of the transaction-history sync window above).
	consentValidityDays = 90
	// Auto-sync schedule defaults: run daily (every weekday) at 03:00 UTC. sync_days
	// is a bitmask, bit i = weekday i (0=Sunday .. 6=Saturday); allDaysMask = every
	// day.
	defaultSyncHour = 3
	allDaysMask     = 0b1111111
)

// Provider identifiers stored in bank_connections.provider.
const (
	providerSimpleFIN     = "simplefin"
	providerEnableBanking = "enablebanking"
	providerPluggy        = "pluggy"
)

// Connection is the public view of a bank connection — never the access URL.
type Connection struct {
	ID           int64  `json:"id"`
	Provider     string `json:"provider"`
	Name         string `json:"name"`
	CreatedAt    string `json:"createdAt"`
	LastSyncedAt string `json:"lastSyncedAt,omitempty"`
	Aspsp        string `json:"aspsp,omitempty"`
	Country      string `json:"country,omitempty"`
	ValidUntil   string `json:"validUntil,omitempty"`
	AutoSync     bool   `json:"autoSync"`
	// The background auto-sync schedule: SyncHour is the hour of day (UTC, 0-23) and
	// SyncDays the weekdays it may run on (0=Sunday .. 6=Saturday). PSD2 caps
	// unattended access to a few calls per day, so a connection syncs at most once
	// per scheduled day.
	SyncHour int   `json:"syncHour"`
	SyncDays []int `json:"syncDays"`
	// BookedAsCleared imports what the bank has booked as cleared, for the person
	// to reconcile. Enable Banking only.
	BookedAsCleared bool `json:"bookedAsCleared"`
	// The most recent sync attempt (manual or background): its time, a status of
	// "ok" / "partial" / "error", and a human message.
	LastSyncAt      string `json:"lastSyncAt,omitempty"`
	LastSyncStatus  string `json:"lastSyncStatus,omitempty"`
	LastSyncMessage string `json:"lastSyncMessage,omitempty"`
	// LinkedAccountIDs are the CloudBank accounts the connection feeds, read
	// from its links alone: the register shows its Sync button for them
	// without asking the bank anything (#504). Filled by ListConnections.
	LinkedAccountIDs []int64 `json:"linkedAccountIds,omitempty"`
	// LostLinks are links whose bank account the Enable Banking session no
	// longer holds, as after a reconnect that could not tell which new account
	// is which (#870): their CloudBank account waits to be linked again.
	// Filled by ListConnections.
	LostLinks []LostLink `json:"lostLinks,omitempty"`
	// AutoLinked are the session accounts a reconnect linked because each was
	// the only candidate left, not by its IBAN (#870). Filled by
	// EBankingCompleteAuth alone.
	AutoLinked []string `json:"autoLinked,omitempty"`
}

// LostLink is a link to a bank account that left the connection's session.
type LostLink struct {
	ExternalID string `json:"externalId"`
	AccountID  int64  `json:"accountId"`
}

// lostLinks lists the links of an Enable Banking connection whose account is
// not among its session's accounts. A session whose accounts are unknown says
// nothing, since every link would look lost.
func lostLinks(c db.BankConnection, links []db.ListBankLinksRow) []LostLink {
	if c.Provider != providerEnableBanking {
		return nil
	}
	stored := parseStoredAccounts(c.AccountsJson)
	if len(stored) == 0 {
		return nil
	}
	held := map[string]bool{}
	for _, a := range stored {
		held[a.UID] = true
	}
	var out []LostLink
	for _, l := range links {
		if !held[l.ExternalID] {
			out = append(out, LostLink{ExternalID: l.ExternalID, AccountID: l.AccountID})
		}
	}
	return out
}

// RemoteAccount is a provider account, with the linked CloudBank account if any.
type RemoteAccount struct {
	ExternalID string `json:"externalId"`
	Name       string `json:"name"`
	// Number tells accounts with the same name apart: see shown.
	Number          string `json:"number,omitempty"`
	Currency        string `json:"currency"`
	Balance         string `json:"balance"`
	LinkedAccountID *int64 `json:"linkedAccountId,omitempty"`
}

// shown is what the accounts page gets of an account's name and number: an IBAN in
// full, of a card only the last four digits. The number stands in for a missing
// name, and is then not repeated.
func shown(name, number string, card bool) (string, string) {
	name, number = strings.TrimSpace(name), strings.TrimSpace(number)
	nameless := name == "" || name == number
	if r := []rune(number); card && len(r) > 0 {
		number = "•••• " + string(r[max(0, len(r)-4):])
	}
	if nameless {
		return number, ""
	}
	return name, number
}

// SyncResult reports what a sync did.
type SyncResult struct {
	Imported   int `json:"imported"`
	Reconciled int `json:"reconciled"`
	Accounts   int `json:"accounts"`
	// Failed counts linked accounts whose transactions could not be fetched this
	// run; Warnings carries a human message for each. A per-account failure no
	// longer fails the whole sync — the other accounts still import.
	Failed   int      `json:"failed"`
	Warnings []string `json:"warnings,omitempty"`
}

// accountFetchError is a non-fatal, per-account failure during a sync: one
// account's transactions could not be fetched, but the others still can.
// errAccountGone: a linked account is not among the connection's accounts.
var errAccountGone = errors.New("banksync: the bank connection no longer has this account; link it again on the Bank sync page")

type accountFetchError struct {
	ExternalID string
	Name       string
	Err        error
}

// AccountSyncResult is one linked account's outcome within a sync run — what the
// history panel shows per account.
type AccountSyncResult struct {
	ExternalID string `json:"externalId"`
	Name       string `json:"name,omitempty"`
	Fetched    int    `json:"fetched"`
	Imported   int    `json:"imported"`
	Reconciled int    `json:"reconciled"`
	Error      string `json:"error,omitempty"`
}

// SyncRun is one recorded sync of a connection, with its per-account breakdown —
// the unit of the Bank sync page's history.
type SyncRun struct {
	ID          int64               `json:"id"`
	RanAt       string              `json:"ranAt"`
	TriggeredBy string              `json:"triggeredBy,omitempty"` // "manual" | "auto"
	Status      string              `json:"status"`                // "ok" | "partial" | "error"
	Imported    int                 `json:"imported"`
	Reconciled  int                 `json:"reconciled"`
	Message     string              `json:"message,omitempty"`
	Accounts    []AccountSyncResult `json:"accounts"`
}

// syncRunHistoryLimit caps how many recent runs are kept (and returned) per
// connection, so the history stays a short audit trail.
const syncRunHistoryLimit = 30

// Service manages bank connections and imports their transactions through the
// shared import pipeline (so duplicate flagging and import rules are reused).
type Service struct {
	wdb *sql.DB // the write pool, for the few changes that need a transaction
	q   *db.Queries
	rq  *db.Queries
	imp *importio.Service
	hc  httpDoer // provider HTTP transport; nil = default. Injectable for tests.
	// pluggyBase overrides the Pluggy API root; "" = production. Tests set it.
	pluggyBase string
	// syncStagger is the pause between connections in a background batch, to avoid
	// hammering providers. Tests set it to 0.
	syncStagger time.Duration
	// demoOnly refuses every provider but the pretend bank (see OnlyDemoBank).
	demoOnly bool
	// notify announces failures and consents about to end; nil announces nothing.
	notify Notifier
}

// NewService builds a Service. imp is the import pipeline used to commit rows.
func NewService(read, write *sql.DB, imp *importio.Service) *Service {
	return &Service{wdb: write, q: db.New(write), rq: db.New(read), imp: imp, syncStagger: 2 * time.Second}
}

func toConnection(c db.BankConnection) Connection {
	out := Connection{
		ID: c.ID, Provider: c.Provider, Name: c.Name, CreatedAt: c.CreatedAt,
		Aspsp: c.AspspName, Country: c.AspspCountry, ValidUntil: c.ValidUntil,
		AutoSync: c.AutoSync != 0, SyncHour: int(c.SyncHour), SyncDays: daysFromMask(int(c.SyncDays)),
		BookedAsCleared: c.BookedAsCleared != 0,
	}
	if c.LastSyncedAt.Valid {
		out.LastSyncedAt = c.LastSyncedAt.String
	}
	if c.LastSyncAt.Valid {
		out.LastSyncAt = c.LastSyncAt.String
	}
	out.LastSyncStatus = c.LastSyncStatus
	out.LastSyncMessage = c.LastSyncMessage
	return out
}

// conn loads a connection and checks it belongs to the wallet.
func (s *Service) conn(ctx context.Context, walletID, id int64) (db.BankConnection, error) {
	c, err := s.rq.GetBankConnection(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && c.WalletID != walletID) {
		return db.BankConnection{}, ErrNotFound
	}
	return c, err
}

// Connect claims a SimpleFIN setup token, stores the connection, and returns it
// with its remote accounts so the caller can link them.
func (s *Service) Connect(ctx context.Context, walletID int64, setupToken, name string) (Connection, []RemoteAccount, error) {
	if err := s.allowed(providerSimpleFIN); err != nil {
		return Connection{}, nil, err
	}
	accessURL, err := newSimplefinClient(s.hc).claim(ctx, setupToken)
	if err != nil {
		return Connection{}, nil, err
	}
	row, err := s.q.InsertBankConnection(ctx, db.InsertBankConnectionParams{
		WalletID: walletID, Provider: providerSimpleFIN, AccessUrl: secrets.Seal(accessURL), Name: name,
	})
	if err != nil {
		return Connection{}, nil, err
	}
	accounts, err := s.remoteAccounts(ctx, row)
	if err != nil {
		// The connection is saved; the caller can retry listing accounts.
		return toConnection(row), nil, nil
	}
	return toConnection(row), accounts, nil
}

// ListConnections returns the wallet's connections (no secrets).
func (s *Service) ListConnections(ctx context.Context, walletID int64) ([]Connection, error) {
	rows, err := s.rq.ListBankConnectionsForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	out := make([]Connection, 0, len(rows))
	for _, c := range rows {
		conn := toConnection(c)
		links, err := s.rq.ListBankLinks(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		seen := map[int64]bool{}
		for _, l := range links {
			if !seen[l.AccountID] {
				seen[l.AccountID] = true
				conn.LinkedAccountIDs = append(conn.LinkedAccountIDs, l.AccountID)
			}
		}
		slices.Sort(conn.LinkedAccountIDs)
		conn.LostLinks = lostLinks(c, links)
		out = append(out, conn)
	}
	return out, nil
}

// RemoveConnection deletes a connection (its links cascade). For Enable Banking it
// also best-effort revokes the bank consent.
func (s *Service) RemoveConnection(ctx context.Context, walletID, id int64) error {
	if c, err := s.conn(ctx, walletID, id); err == nil && c.Provider == providerEnableBanking {
		if cl, cerr := s.ebClientForConn(ctx, walletID); cerr == nil {
			_ = cl.deleteSession(ctx, secrets.Open(c.AccessUrl))
		}
	}
	n, err := s.q.DeleteBankConnection(ctx, db.DeleteBankConnectionParams{ID: id, WalletID: walletID})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// RemoteAccounts fetches the provider accounts for a connection, annotated with
// any existing link.
func (s *Service) RemoteAccounts(ctx context.Context, walletID, connID int64) ([]RemoteAccount, error) {
	c, err := s.conn(ctx, walletID, connID)
	if err != nil {
		return nil, err
	}
	return s.remoteAccounts(ctx, c)
}

func (s *Service) remoteAccounts(ctx context.Context, c db.BankConnection) ([]RemoteAccount, error) {
	if err := s.allowed(c.Provider); err != nil {
		return nil, err
	}
	switch c.Provider {
	case providerDemo:
		return s.demoRemoteAccounts(ctx, c)
	case providerEnableBanking:
		return s.ebRemoteAccounts(ctx, c)
	case providerPluggy:
		return s.pluggyRemoteAccounts(ctx, c)
	}
	return s.simplefinRemoteAccounts(ctx, c)
}

func (s *Service) simplefinRemoteAccounts(ctx context.Context, c db.BankConnection) ([]RemoteAccount, error) {
	set, err := newSimplefinClient(s.hc).fetchAccounts(ctx, secrets.Open(c.AccessUrl), 0)
	if err != nil {
		return nil, err
	}
	linked := map[string]int64{}
	if links, err := s.rq.ListBankLinks(ctx, c.ID); err == nil {
		for _, l := range links {
			linked[l.ExternalID] = l.AccountID
		}
	}
	out := make([]RemoteAccount, 0, len(set.Accounts))
	for _, a := range set.Accounts {
		ra := RemoteAccount{ExternalID: a.ID, Name: a.Name, Currency: a.Currency, Balance: a.Balance}
		if id, ok := linked[a.ID]; ok {
			ra.LinkedAccountID = &id
		}
		out = append(out, ra)
	}
	return out, nil
}

// Link maps a provider account to a CloudBank account (both wallet-scoped).
func (s *Service) Link(ctx context.Context, walletID, connID int64, externalID string, accountID int64) error {
	if externalID == "" {
		return ErrInvalid
	}
	c, err := s.conn(ctx, walletID, connID)
	if err != nil {
		return err
	}
	acc, err := s.rq.GetAccount(ctx, accountID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && acc.WalletID != walletID) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if err := s.q.UpsertBankLink(ctx, db.UpsertBankLinkParams{
		ConnectionID: connID, ExternalID: externalID, AccountID: accountID,
	}); err != nil {
		return err
	}
	// The account's lost link has its bank account again: drop it (#870).
	links, err := s.q.ListBankLinks(ctx, connID)
	if err != nil {
		return err
	}
	for _, l := range lostLinks(c, links) {
		if l.AccountID != accountID || l.ExternalID == externalID {
			continue
		}
		if err := s.q.DeleteBankLink(ctx, db.DeleteBankLinkParams{
			ConnectionID: connID, ExternalID: l.ExternalID,
		}); err != nil {
			return err
		}
	}
	// A bank account without a number takes the IBAN the bank gave (#775).
	// Enable Banking is the provider that reports one.
	if acc.Number == "" && account.IsBankType(acc.Type) && c.Provider == providerEnableBanking {
		for _, a := range parseStoredAccounts(c.AccountsJson) {
			if iban := account.Compact(a.IBAN); a.UID == externalID && !a.Card && account.ValidIBAN(iban) {
				return s.q.FillAccountNumber(ctx, db.FillAccountNumberParams{Number: iban, ID: accountID})
			}
		}
	}
	return nil
}

// Unlink removes a link.
func (s *Service) Unlink(ctx context.Context, walletID, connID int64, externalID string) error {
	if _, err := s.conn(ctx, walletID, connID); err != nil {
		return err
	}
	return s.q.DeleteBankLink(ctx, db.DeleteBankLinkParams{ConnectionID: connID, ExternalID: externalID})
}

// Sync runs one sync of a connection and records its outcome (time + status +
// message) on the connection, so the UI can show when it last ran and whether it
// worked — for manual and background syncs alike.
func (s *Service) Sync(ctx context.Context, walletID, connID int64) (SyncResult, error) {
	return s.syncAndRecord(ctx, walletID, connID, "manual")
}

// syncAndRecord runs one sync, stamps the connection with its outcome, and
// appends a run to the connection's history. triggeredBy is "manual" (a user
// "Sync now") or "auto" (the background job).
func (s *Service) syncAndRecord(ctx context.Context, walletID, connID int64, triggeredBy string) (SyncResult, error) {
	before, _ := s.rq.GetBankConnection(ctx, connID)
	res, details, err := s.syncOnce(ctx, walletID, connID)
	s.recordSyncOutcome(ctx, connID, res, err)
	s.recordSyncRun(ctx, connID, triggeredBy, res, details, err)
	// Whoever pressed "Sync now" sees the failure already.
	if triggeredBy == "auto" {
		s.alertFailed(ctx, before, res, err)
	}
	return res, err
}

// syncStatusMessage derives the status ("ok"/"partial"/"error") and a human
// summary for a sync attempt, shared by the connection stamp and the history run.
func syncStatusMessage(res SyncResult, err error) (status, msg string) {
	status = "ok"
	switch {
	case err != nil:
		status = "error"
		msg = strings.TrimPrefix(err.Error(), "banksync: ")
	case res.Failed > 0 && res.Accounts == 0:
		status = "error" // every account failed (e.g. rate-limited)
		msg = strings.Join(res.Warnings, "; ")
	case res.Failed > 0:
		status = "partial"
		msg = fmt.Sprintf("Imported %d, reconciled %d — %s", res.Imported, res.Reconciled, strings.Join(res.Warnings, "; "))
	default:
		msg = fmt.Sprintf("Imported %d, reconciled %d", res.Imported, res.Reconciled)
	}
	return status, msg
}

// recordSyncOutcome stamps the connection with the result of the latest attempt.
func (s *Service) recordSyncOutcome(ctx context.Context, connID int64, res SyncResult, err error) {
	status, msg := syncStatusMessage(res, err)
	if e := s.q.RecordBankSyncOutcome(ctx, db.RecordBankSyncOutcomeParams{
		LastSyncStatus: status, LastSyncMessage: msg, ID: connID,
	}); e != nil {
		slog.Warn("bank sync: could not record outcome", "connection", connID, "error", e)
	}
}

// recordSyncRun appends this attempt (with its per-account breakdown) to the
// connection's history and prunes it to the most recent syncRunHistoryLimit.
func (s *Service) recordSyncRun(ctx context.Context, connID int64, triggeredBy string, res SyncResult, details []AccountSyncResult, err error) {
	status, msg := syncStatusMessage(res, err)
	if details == nil {
		details = []AccountSyncResult{}
	}
	accountsJSON, _ := json.Marshal(details)
	if e := s.q.InsertBankSyncRun(ctx, db.InsertBankSyncRunParams{
		ConnectionID: connID, TriggeredBy: triggeredBy, Status: status,
		Imported: int64(res.Imported), Reconciled: int64(res.Reconciled),
		Message: msg, AccountsJson: string(accountsJSON),
	}); e != nil {
		slog.Warn("bank sync: could not record run", "connection", connID, "error", e)
		return
	}
	if e := s.q.PruneBankSyncRuns(ctx, db.PruneBankSyncRunsParams{
		ConnectionID: connID, ConnectionID_2: connID, Limit: syncRunHistoryLimit,
	}); e != nil {
		slog.Warn("bank sync: could not prune run history", "connection", connID, "error", e)
	}
}

// History returns a connection's recent sync runs (most recent first), for the
// Bank sync page's per-account detail panel.
func (s *Service) History(ctx context.Context, walletID, connID int64) ([]SyncRun, error) {
	if _, err := s.conn(ctx, walletID, connID); err != nil {
		return nil, err
	}
	rows, err := s.rq.ListBankSyncRuns(ctx, db.ListBankSyncRunsParams{ConnectionID: connID, Limit: syncRunHistoryLimit})
	if err != nil {
		return nil, err
	}
	out := make([]SyncRun, 0, len(rows))
	for _, r := range rows {
		run := SyncRun{
			ID: r.ID, RanAt: r.RanAt, TriggeredBy: r.TriggeredBy, Status: r.Status,
			Imported: int(r.Imported), Reconciled: int(r.Reconciled), Message: r.Message,
			Accounts: []AccountSyncResult{},
		}
		if strings.TrimSpace(r.AccountsJson) != "" {
			_ = json.Unmarshal([]byte(r.AccountsJson), &run.Accounts)
		}
		out = append(out, run)
	}
	return out, nil
}

// ClearHistory removes all recorded sync runs for a connection, so a user can
// wipe the audit trail from the Bank sync page.
func (s *Service) ClearHistory(ctx context.Context, walletID, connID int64) error {
	if _, err := s.conn(ctx, walletID, connID); err != nil {
		return err
	}
	return s.q.DeleteBankSyncRuns(ctx, connID)
}

// syncOnce fetches each linked account's transactions and imports the new ones
// through the shared pipeline (dedup + rules). last_synced_at (the fetch-window
// anchor) is advanced only when at least one account was fetched, so a fully
// failed run does not skip a window.
func (s *Service) syncOnce(ctx context.Context, walletID, connID int64) (SyncResult, []AccountSyncResult, error) {
	c, err := s.conn(ctx, walletID, connID)
	if err != nil {
		return SyncResult{}, nil, err
	}
	if err := s.allowed(c.Provider); err != nil {
		return SyncResult{}, nil, err
	}
	links, err := s.rq.ListBankLinks(ctx, connID)
	if err != nil {
		return SyncResult{}, nil, err
	}
	linkByExt := make(map[string]int64, len(links))
	for _, l := range links {
		linkByExt[l.ExternalID] = l.AccountID
	}

	start := time.Now().AddDate(0, 0, -firstSyncLookbackDays)
	if c.LastSyncedAt.Valid {
		if last, perr := time.Parse(time.RFC3339, c.LastSyncedAt.String); perr == nil {
			start = last.AddDate(0, 0, -resyncOverlapDays)
		}
	}

	var (
		byAccount map[string][]importio.Row
		failures  []accountFetchError
		err2      error
	)
	switch c.Provider {
	case providerDemo:
		_, factor := s.demoCurrency(ctx, c.WalletID)
		byAccount = demoFetchRows(start, time.Now().UTC(), factor)
	case providerEnableBanking:
		byAccount, failures, err2 = s.ebFetchRows(ctx, c, linkByExt, start)
	case providerPluggy:
		byAccount, failures, err2 = s.pluggyFetchRows(ctx, c, linkByExt, start)
	default:
		byAccount, err2 = s.simplefinFetchRows(ctx, c, start)
	}
	if err2 != nil {
		return SyncResult{}, nil, err2
	}

	var res SyncResult
	var details []AccountSyncResult
	for ext, accountID := range linkByExt {
		rows, present := byAccount[ext]
		if !present {
			continue
		}
		res.Accounts++
		d := AccountSyncResult{ExternalID: ext, Name: s.accountName(ctx, accountID), Fetched: len(rows)}
		if len(rows) > 0 {
			imported, reconciled, err := s.commitRows(ctx, walletID, accountID, rows)
			if err != nil {
				return SyncResult{}, nil, err
			}
			res.Imported += imported
			res.Reconciled += reconciled
			d.Imported = imported
			d.Reconciled = reconciled
		}
		details = append(details, d)
	}
	// A linked account the provider no longer returns (a session re-authorised
	// with new account ids, a closed account) fails, instead of a quiet "ok"
	// that imports nothing (#865).
	failed := make(map[string]bool, len(failures))
	fed := map[int64]bool{} // CloudBank accounts a returned bank account feeds
	for _, f := range failures {
		failed[f.ExternalID] = true
	}
	for ext, accountID := range linkByExt {
		if _, present := byAccount[ext]; present {
			fed[accountID] = true
		}
	}
	for ext, accountID := range linkByExt {
		if _, present := byAccount[ext]; present || failed[ext] {
			continue
		}
		// Enable Banking answers with every account of its session, so a link
		// missing from it points at an old session's id. Once its account is
		// linked again under the new id, the old link has no use left, and the
		// Bank sync page cannot show it to remove it (#868). Other providers can
		// leave an account out for a run, so theirs keep failing.
		if c.Provider == providerEnableBanking && fed[accountID] {
			if err := s.q.DeleteBankLink(ctx, db.DeleteBankLinkParams{
				ConnectionID: connID, ExternalID: ext,
			}); err != nil {
				return SyncResult{}, nil, err
			}
			slog.Info("bank sync: dropped a link the account was linked again in place of",
				"connection", connID, "account", accountID)
			continue
		}
		failures = append(failures, accountFetchError{
			ExternalID: ext, Name: s.accountName(ctx, accountID), Err: errAccountGone,
		})
	}
	for _, f := range failures {
		slog.Warn("bank sync: account fetch failed",
			"connection", connID, "account", f.ExternalID, "error", f.Err)
		res.Failed++
		res.Warnings = append(res.Warnings, syncWarning(f))
		name := f.Name
		if id, ok := linkByExt[f.ExternalID]; ok {
			if n := s.accountName(ctx, id); n != "" {
				name = n
			}
		}
		details = append(details, AccountSyncResult{
			ExternalID: f.ExternalID, Name: name,
			Error: strings.TrimPrefix(f.Err.Error(), "banksync: "),
		})
	}
	// Stable order so the history panel doesn't reshuffle between runs (map
	// iteration above is random).
	sort.Slice(details, func(i, j int) bool { return details[i].ExternalID < details[j].ExternalID })
	if res.Accounts > 0 {
		if err := s.q.TouchBankConnection(ctx, connID); err != nil {
			return SyncResult{}, nil, err
		}
	}
	return res, details, nil
}

// accountName returns a linked CloudBank account's name for display in the sync
// history, or "" if it can't be looked up.
func (s *Service) accountName(ctx context.Context, accountID int64) string {
	if a, err := s.rq.GetAccount(ctx, accountID); err == nil {
		return a.Name
	}
	return ""
}

// syncWarning renders a per-account fetch failure as a human message, using the
// account's name when known and stripping the internal error prefix.
func syncWarning(f accountFetchError) string {
	name := f.Name
	if strings.TrimSpace(name) == "" {
		name = f.ExternalID
	}
	msg := strings.TrimPrefix(f.Err.Error(), "banksync: ")
	return fmt.Sprintf("%s: %s", name, msg)
}

// simplefinFetchRows fetches all accounts once and maps each to import rows,
// keyed by the provider account id.
func (s *Service) simplefinFetchRows(ctx context.Context, c db.BankConnection, start time.Time) (map[string][]importio.Row, error) {
	set, err := newSimplefinClient(s.hc).fetchAccounts(ctx, secrets.Open(c.AccessUrl), start.Unix())
	if err != nil {
		return nil, err
	}
	out := make(map[string][]importio.Row, len(set.Accounts))
	for _, a := range set.Accounts {
		out[a.ID] = rowsFromTxns(a.Transactions)
	}
	return out, nil
}

// BatchSyncResult reports what a background sync run did across connections.
type BatchSyncResult struct {
	Connections int `json:"connections"` // connections successfully synced
	Imported    int `json:"imported"`
	Skipped     int `json:"skipped"` // e.g. expired Enable Banking consents
	Errors      int `json:"errors"`
}

// SetAutoSync turns background auto-sync on or off for a connection.
func (s *Service) SetAutoSync(ctx context.Context, walletID, connID int64, enabled bool) error {
	var v int64
	if enabled {
		v = 1
	}
	n, err := s.q.SetBankConnectionAutoSync(ctx, db.SetBankConnectionAutoSyncParams{
		AutoSync: v, ID: connID, WalletID: walletID,
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetBookedAsCleared chooses how an Enable Banking connection imports what the
// bank has booked, from its next sync on: cleared, or reconciled.
func (s *Service) SetBookedAsCleared(ctx context.Context, walletID, connID int64, enabled bool) error {
	n, err := s.q.SetBankConnectionBookedAsCleared(ctx, db.SetBankConnectionBookedAsClearedParams{
		BookedAsCleared: dbconv.B2i(enabled), ID: connID, WalletID: walletID,
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// SetSchedule sets a connection's auto-sync schedule: the hour of day (UTC, 0-23)
// and the weekdays it may run on (0=Sunday .. 6=Saturday). Out-of-range values are
// dropped; an empty day set falls back to every day.
func (s *Service) SetSchedule(ctx context.Context, walletID, connID int64, hour int, days []int) error {
	if hour < 0 {
		hour = 0
	}
	if hour > 23 {
		hour = 23
	}
	mask := maskFromDays(days)
	if mask == 0 {
		mask = allDaysMask
	}
	n, err := s.q.SetBankConnectionSchedule(ctx, db.SetBankConnectionScheduleParams{
		SyncHour: int64(hour), SyncDays: int64(mask), ID: connID, WalletID: walletID,
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// maskFromDays turns a list of weekday numbers (0-6) into a bitmask; out-of-range
// entries are ignored.
func maskFromDays(days []int) int {
	mask := 0
	for _, d := range days {
		if d >= 0 && d <= 6 {
			mask |= 1 << uint(d)
		}
	}
	return mask
}

// daysFromMask turns a weekday bitmask into a sorted list of weekday numbers (0-6).
func daysFromMask(mask int) []int {
	days := make([]int, 0, 7)
	for d := 0; d <= 6; d++ {
		if mask&(1<<uint(d)) != 0 {
			days = append(days, d)
		}
	}
	return days
}

// scheduleDue reports whether a connection with the given schedule should sync at
// now: now's weekday is enabled, now is at or past the scheduled hour, and it has
// not already tried during today's scheduled slot. lastTried is the last attempt,
// whatever its outcome: a failed or empty run waits for the next slot instead of
// asking the bank again at every tick (#865).
func scheduleDue(now time.Time, syncHour, syncDays int, lastTried sql.NullString) bool {
	if syncDays&(1<<uint(now.Weekday())) == 0 {
		return false
	}
	if now.Hour() < syncHour {
		return false
	}
	slot := time.Date(now.Year(), now.Month(), now.Day(), syncHour, 0, 0, 0, time.UTC)
	if lastTried.Valid {
		if last, err := time.Parse(time.RFC3339, lastTried.String); err == nil && !last.Before(slot) {
			return false
		}
	}
	return true
}

// SyncDue syncs every auto-sync connection whose schedule makes it due now — the
// current weekday is enabled, the scheduled hour has arrived, and it has not
// already run in today's slot — across all wallets. Expired Enable Banking
// consents are skipped (the user reconnects them); other per-connection errors are
// counted but do not stop the batch. It pauses briefly between connections to
// avoid hammering providers, and stops early if ctx is cancelled.
func (s *Service) SyncDue(ctx context.Context) (BatchSyncResult, error) {
	rows, err := s.rq.ListAutoSyncConnections(ctx)
	if err != nil {
		return BatchSyncResult{}, err
	}
	now := time.Now().UTC()
	var res BatchSyncResult
	synced := 0
	for _, row := range rows {
		lastTried := row.LastSyncAt
		if !lastTried.Valid {
			lastTried = row.LastSyncedAt
		}
		if !scheduleDue(now, int(row.SyncHour), int(row.SyncDays), lastTried) {
			continue
		}
		if synced > 0 && s.syncStagger > 0 {
			select {
			case <-time.After(s.syncStagger):
			case <-ctx.Done():
				return res, ctx.Err()
			}
		}
		synced++
		out, err := s.syncAndRecord(ctx, row.WalletID, row.ID, "auto")
		switch {
		case errors.Is(err, ErrEBConsentExpired):
			res.Skipped++
		case err != nil:
			res.Errors++
		default:
			res.Connections++
			res.Imported += out.Imported
		}
	}
	return res, nil
}

// rowsFromTxns maps SimpleFIN transactions to import rows. Amounts are signed
// decimal strings (negative = debit), parsed at 6 fraction digits; the dedup key
// is the provider transaction id.
func rowsFromTxns(txns []sfTxn) []importio.Row {
	rows := make([]importio.Row, 0, len(txns))
	for i, tx := range txns {
		ts := tx.Posted
		if ts == 0 {
			ts = tx.TransactedAt
		}
		if ts == 0 {
			continue // no usable date
		}
		amt, err := money.Parse(tx.Amount, 6, ".")
		if err != nil {
			continue
		}
		status := 1 // cleared
		if tx.Pending {
			status = 0
		}
		rows = append(rows, importio.Row{
			Line:   i + 1,
			Date:   time.Unix(ts, 0).UTC().Format("2006-01-02"),
			Amount: amt,
			Memo:   tx.Description,
			Status: status,
			FITID:  "simplefin:" + tx.ID,
		})
	}
	return rows
}

// commitRows runs rows through the preview pipeline (dedup + rules) and commits
// the non-duplicates, returning (created, reconciled).
func (s *Service) commitRows(ctx context.Context, walletID, accountID int64, rows []importio.Row) (int, int, error) {
	prev, err := s.imp.PreviewParsed(ctx, walletID, accountID, rows, true, true)
	if err != nil {
		return 0, 0, err
	}
	commit := make([]importio.CommitRow, 0, len(prev.Rows))
	for _, r := range prev.Rows {
		if r.Duplicate || r.Error != "" {
			continue
		}
		cr := importio.CommitRow{
			Date: r.Date, Amount: r.Amount, PaymentMode: r.PaymentMode, Info: r.Info,
			Payee: r.Payee, Memo: r.Memo, Category: r.Category, Tags: r.Tags,
			Status: r.Status, ImportRef: r.ImportRef, Pending: r.Pending,
		}
		if r.Match == "update" && r.MatchID > 0 {
			cr.UpdateID = r.MatchID
		}
		commit = append(commit, cr)
	}
	if len(commit) == 0 {
		return 0, 0, nil
	}
	out, err := s.imp.Commit(provenance.WithOrigin(ctx, provenance.Bank), walletID, accountID, commit)
	if err != nil {
		return 0, 0, err
	}
	return out.Created, out.Updated, nil
}
