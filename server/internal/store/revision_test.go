package store

import (
	"strings"
	"testing"
)

// Tables whose writes move no revision (#830), each with why: what no wallet
// GET shows, or what changes on every sign-in.
var unrevisioned = map[string]string{
	"schema_migrations":         "the migrations' own record",
	"sqlite_sequence":           "SQLite's",
	"data_revision":             "the shared revision itself",
	"sessions":                  "sign-ins, written on every one",
	"known_devices":             "sign-in devices",
	"api_tokens":                "tokens, their last use written on every call",
	"passkeys":                  "sign-in keys, their counter written on every use",
	"linked_phones":             "sign-in, their last contact written every minute",
	"access_recovery_codes":     "sign-in recovery",
	"mfa_recovery_codes":        "sign-in recovery",
	"user_oidc_identities":      "sign-in links",
	"oidc_settings":             "the sign-in provider",
	"push_subscriptions":        "where pushes go",
	"push_reminders":            "pushes waiting to go",
	"notification_deliveries":   "what was sent where",
	"notification_held":         "notifications waiting for the quiet hours",
	"notification_digest_kinds": "what the digest gathers",
	"backup_schedules":          "scheduled backups, read only by the always-live /backups answers",
	"import_ref_days":           "the bank's days for its refs, read only by the bank sync, the import preview (a POST) and the always-live /backup",
	"pending_import_refs":       "what the bank had not booked, read only by the bank sync and the always-live /backup",
	"sync_state":                "what linked phones still have to fetch",
	"sync_changes":              "what linked phones still have to fetch",
	"sync_epochs":               "what linked phones still have to fetch",
	"sync_receipts":             "which requests of a linked phone have run",
	"sync_aliases":              "which requests of a linked phone have run",
	"numbered_saves":            "which changes of the Android app have run",
}

// Every table either moves a revision on insert, update and delete, or is
// listed above with a reason: a new table cannot be forgotten (#830).
func TestEveryTableMovesARevision(t *testing.T) {
	s := newTestStore(t)
	rows, err := s.Read().Query(`SELECT name FROM sqlite_master WHERE type = 'table'`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	_ = rows.Close()

	for _, table := range tables {
		if _, ok := unrevisioned[table]; ok {
			continue
		}
		events := []string{"ins", "upd", "del"}
		if table == "wallets" {
			events = []string{"upd"} // a new or deleted wallet has no GETs
		}
		for _, ev := range events {
			var n int
			name := "rev_" + table + "_" + ev
			if err := s.Read().QueryRow(
				`SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = ? AND tbl_name = ?`,
				name, table,
			).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n != 1 {
				t.Errorf("table %s has no trigger %s: add it to the revisions or to unrevisioned with a reason", table, name)
			}
		}
	}
	for table := range unrevisioned {
		if !strings.HasPrefix(table, "sqlite_") && !contains(tables, table) {
			t.Errorf("unrevisioned lists %s, which no longer exists", table)
		}
	}
}

func contains(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

// A write moves its wallet's revision and no other; a shared table moves the
// shared one.
func TestWritesMoveTheirRevision(t *testing.T) {
	s := newTestStore(t)
	db := s.Write()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	rev := func(q string, args ...any) int64 {
		t.Helper()
		var n int64
		if err := db.QueryRow(q, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	wallet := func(id int64) int64 { return rev(`SELECT revision FROM wallets WHERE id = ?`, id) }
	shared := func() int64 { return rev(`SELECT revision FROM data_revision WHERE id = 1`) }

	exec(`INSERT INTO users (id, username, email, password_hash) VALUES (1, 'ada', 'a@b.c', 'x')`)
	exec(`INSERT INTO wallets (id, title) VALUES (1, 'Home'), (2, 'Work')`)
	exec(`INSERT INTO currencies (id, wallet_id, iso_code, name, is_base) VALUES (1, 1, 'EUR', 'Euro', 1)`)
	home, work, sh := wallet(1), wallet(2), shared()

	exec(`INSERT INTO accounts (id, wallet_id, name, type, currency_id) VALUES (1, 1, 'Checking', 'bank', 1)`)
	exec(`INSERT INTO transactions (id, wallet_id, account_id, date, amount) VALUES (1, 1, 1, '2026-12-01', -100)`)
	exec(`INSERT INTO splits (transaction_id, amount) VALUES (1, -100)`)
	if wallet(1) != home+3 {
		t.Errorf("home moved %d, want 3", wallet(1)-home)
	}
	if wallet(2) != work {
		t.Error("a write to one wallet moved another")
	}
	home = wallet(1)
	exec(`DELETE FROM transactions WHERE id = 1`)
	if wallet(1) <= home {
		t.Error("a delete did not move the wallet")
	}
	exec(`UPDATE users SET username = 'ada2' WHERE id = 1`)
	if shared() != sh+1 {
		t.Error("a user's change did not move the shared revision")
	}
	exec(`INSERT INTO sessions (id, user_id, expires_at) VALUES ('s', 1, '2030-01-01')`)
	if shared() != sh+1 {
		t.Error("a sign-in moved the shared revision")
	}
}
