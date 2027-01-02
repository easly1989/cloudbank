package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

type capturedTable struct{ name, as, by string }

// captured are the tables a phone gets: the name a change is recorded under and
// the column holding the recorded row's id. A table with rows of its own is
// recorded as itself, the others as the row they belong to. users is apart.
var captured = func() (out []capturedTable) {
	for _, t := range appsync.Tables {
		if t.Wallet != "" {
			out = append(out, capturedTable{t.Name, t.Record, t.By})
		}
	}
	return out
}()

// uncaptured are the tables no phone gets, each with why.
var uncaptured = map[string]string{
	"schema_migrations":         "the migrations' own record",
	"sqlite_sequence":           "SQLite's",
	"data_revision":             "each side counts its own",
	"sync_state":                "the recording itself",
	"sync_changes":              "the recording itself",
	"sync_epochs":               "the recording itself",
	"sync_receipts":             "what the server remembers of a phone's own requests",
	"sync_aliases":              "what the server remembers of a phone's own requests",
	"numbered_saves":            "what the app's own server remembers of its changes",
	"sessions":                  "sign-in",
	"known_devices":             "sign-in",
	"api_tokens":                "sign-in",
	"passkeys":                  "sign-in",
	"linked_phones":             "sign-in",
	"access_recovery_codes":     "sign-in",
	"mfa_recovery_codes":        "sign-in",
	"user_oidc_identities":      "sign-in",
	"oidc_settings":             "sign-in, with a secret",
	"app_config":                "holds the push private key",
	"instance_settings":         "the server's own jobs",
	"calendar_feeds":            "holds the feeds' tokens; the server serves them",
	"push_subscriptions":        "the server sends the pushes",
	"push_reminders":            "the server sends the pushes",
	"notifications":             "the server writes them",
	"notification_prefs":        "the server sends them",
	"notification_channels":     "the server sends them; holds secrets",
	"notification_deliveries":   "the server sends them",
	"notification_digest_kinds": "the server sends them",
	"notification_held":         "the server sends them",
	"notification_settings":     "the server sends them",
	"notification_thresholds":   "the server sends them",
	"notification_wallets_off":  "the server sends them",
	"ai_settings":               "AI runs on the server; holds the key",
	"ai_proposals":              "AI runs on the server",
	"ai_report_runs":            "AI runs on the server",
	"ai_reports":                "AI runs on the server",
	"ai_sends":                  "AI runs on the server",
	"ai_unusual":                "AI runs on the server",
	"ai_unusual_scans":          "AI runs on the server",
	"ai_wallets_off":            "AI runs on the server",
	"bank_connections":          "bank sync runs on the server; holds secrets",
	"bank_ebanking_auth":        "bank sync runs on the server",
	"bank_ebanking_config":      "bank sync runs on the server; holds secrets",
	"bank_links":                "bank sync runs on the server",
	"bank_pluggy_config":        "bank sync runs on the server; holds secrets",
	"bank_sync_runs":            "bank sync runs on the server",
	"import_ref_days":           "bank sync runs on the server",
	"pending_import_refs":       "bank sync runs on the server",
	"mailboxes":                 "mail is read on the server; holds secrets",
	"mail_messages":             "mail is read on the server",
	"mail_patterns":             "mail is read on the server",
	"mail_sources":              "mail is read on the server",
	"backup_schedules":          "backups are made on the server",
}

// The columns of users a phone gets for its own user, recorded as
// "user_profile", and the ones it never does.
var (
	profileColumns = func() []string {
		i := slices.IndexFunc(appsync.Tables, func(t appsync.Table) bool { return t.Name == "user_profile" })
		return strings.Split(strings.TrimPrefix(appsync.Tables[i].Columns, "id, "), ", ")
	}()
	serverColumns = map[string]string{
		"id":            "never changes",
		"created_at":    "never changes",
		"password_hash": "a secret",
		"totp_secret":   "a secret",
		"totp_enabled":  "sign-in",
		"disabled":      "a disabled user's phone gets nothing",
	}
)

// leftOut are the columns of captured tables that no phone gets, each with why.
var leftOut = map[string]string{
	"wallets.revision":        "each side counts its own writes",
	"attachments.storage_key": "names the file on the server's disk; a phone asks for the file by id",
}

// A new column of a table a phone gets has to be sent, or left out for a reason.
func TestEveryColumnIsSentOrLeftOut(t *testing.T) {
	s := newTestStore(t)
	seen := map[string]bool{}
	for _, tbl := range appsync.Tables {
		if tbl.SQLName() == "users" {
			continue // TestUsersAreCapturedWithoutSecrets
		}
		sent := strings.Split(tbl.Columns, ", ")
		have := texts(t, s.Read(), `SELECT name FROM pragma_table_info(?)`, tbl.Name)
		for _, col := range have {
			name := tbl.Name + "." + col
			seen[name] = true
			reason, out := leftOut[name]
			if out == slices.Contains(sent, col) || out && reason == "" {
				t.Errorf("%s: list it in appsync.Tables, and raise appsync.Version, or list it in leftOut with a reason", name)
			}
		}
		for _, col := range sent {
			if !slices.Contains(have, col) {
				t.Errorf("%s.%s is sent and does not exist", tbl.Name, col)
			}
		}
	}
	for name := range leftOut {
		if !seen[name] {
			t.Errorf("leftOut lists %s, which no longer exists", name)
		}
	}
}

func mustExec(t *testing.T, s *Store, q string, args ...any) {
	t.Helper()
	if _, err := s.Write().Exec(q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

// texts reads a query's one text column.
func texts(t *testing.T, d *sql.DB, q string, args ...any) []string {
	t.Helper()
	rows, err := d.Query(q, args...)
	if err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// columnsOf is what a phone gets of a table: all of it but wallets.revision,
// which counts each side's own writes.
func columnsOf(t *testing.T, s *Store, table string) []string {
	t.Helper()
	return texts(t, s.Write(), `SELECT name FROM pragma_table_info(?) WHERE name <> 'revision'`, table)
}

func number(t *testing.T, s *Store, q string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := s.Write().QueryRow(q, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
	return n
}

// Every table is either recorded on insert, update and delete, or listed above
// with a reason: a new table cannot be forgotten.
func TestEveryTableIsCapturedOrLeftOut(t *testing.T) {
	s := newTestStore(t)
	tables := texts(t, s.Read(), `SELECT name FROM sqlite_master WHERE type = 'table'`)
	want := []string{"users"}
	for _, c := range captured {
		want = append(want, c.name)
	}
	for _, table := range tables {
		reason, out := uncaptured[table]
		if in := slices.Contains(want, table); in == out || (out && reason == "") {
			t.Errorf("table %s: add its sync_* triggers and list it in captured, or list it in uncaptured with a reason", table)
		}
	}
	for table := range uncaptured {
		if !strings.HasPrefix(table, "sqlite_") && !slices.Contains(tables, table) {
			t.Errorf("uncaptured lists %s, which no longer exists", table)
		}
	}
	for _, table := range want {
		for _, ev := range []string{"ins", "upd", "del"} {
			if number(t, s, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = ? AND tbl_name = ?`,
				"sync_"+table+"_"+ev, table) != 1 {
				t.Errorf("table %s has no trigger sync_%s_%s", table, table, ev)
			}
		}
	}

	// A phone must not take a new row for one it saw deleted.
	for _, table := range want {
		own := table == "users" || slices.ContainsFunc(captured, func(c capturedTable) bool {
			return c.name == table && c.as == table
		})
		if own && !strings.Contains(texts(t, s.Read(), `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, table)[0], "AUTOINCREMENT") {
			t.Errorf("table %s can use an id again after a delete: its id needs AUTOINCREMENT", table)
		}
	}
}

// A password or a 2FA secret is never recorded, and the name a user's changes go
// under cannot be selected from. A new column of users has to pick its side.
func TestUsersAreCapturedWithoutSecrets(t *testing.T) {
	s := newTestStore(t)
	for _, col := range texts(t, s.Read(), `SELECT name FROM pragma_table_info('users')`) {
		if _, server := serverColumns[col]; server == slices.Contains(profileColumns, col) {
			t.Errorf("users.%s: list it in profileColumns and in sync_users_upd, or in serverColumns with a reason", col)
		}
	}
	if n := number(t, s, `SELECT COUNT(*) FROM sqlite_master WHERE name = 'user_profile'`); n != 0 {
		t.Error("user_profile is a table or a view: a sender could copy it whole")
	}
	mustExec(t, s, `INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'x')`)
	mustExec(t, s, `UPDATE sync_state SET linked = 1`)
	for col := range serverColumns {
		mustExec(t, s, `UPDATE users SET `+col+` = `+col)
	}
	if n := number(t, s, `SELECT seq FROM sync_state`); n != 0 {
		t.Error("a column no phone gets was recorded")
	}
	for i, col := range profileColumns {
		mustExec(t, s, `UPDATE users SET `+col+` = `+col)
		if n := number(t, s, `SELECT seq FROM sync_changes WHERE tbl = 'user_profile' AND row_id = 1 AND wallet_id IS NULL`); n != int64(i+1) {
			t.Errorf("a change of users.%s was not recorded", col)
		}
	}
	// Someone older than the link joins a wallet: phones need their name.
	mustExec(t, s, `INSERT INTO users (id, username, password_hash) VALUES (2, 'bob', 'x')`)
	mustExec(t, s, `INSERT INTO wallets (id, title) VALUES (1, 'Home')`)
	mustExec(t, s, `DELETE FROM sync_changes`)
	mustExec(t, s, `INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 2)`)
	if got := texts(t, s.Read(), `SELECT tbl || row_id FROM sync_changes ORDER BY tbl`); !slices.Equal(got, []string{"user_profile2", "wallets1"}) {
		t.Errorf("a new member recorded %v", got)
	}
}

// seedWallet makes wallet w with a row in every captured table. Its ids are
// w*100 and up. Users 1 and 2 have to be there.
func seedWallet(t *testing.T, s *Store, w int64) {
	t.Helper()
	for _, q := range []string{
		`wallets (id, title, base_currency_id) VALUES (?1, 'W' || ?1, ?1*100+1)`,
		`wallet_members (wallet_id, user_id) VALUES (?1, 1), (?1, 2)`,
		`currencies (id, wallet_id, iso_code, name, is_base, rate) VALUES (?1*100+1, ?1, 'EUR', 'Euro', 1, 1), (?1*100+2, ?1, 'USD', 'Dollar', 0, 1.0837)`,
		`exchange_rates (id, currency_id, date, rate) VALUES (?1*100+1, ?1*100+2, '2026-12-01', 0.1)`,
		`accounts (id, wallet_id, name, type, currency_id) VALUES (?1*100+1, ?1, 'Checking', 'bank', ?1*100+1), (?1*100+2, ?1, 'Savings', 'bank', ?1*100+1)`,
		`asset_valuations (id, account_id, date, value) VALUES (?1*100+1, ?1*100+2, '2026-12-01', 500)`,
		`categories (id, wallet_id, parent_id, name) VALUES (?1*100+1, ?1, NULL, 'Food'), (?1*100+2, ?1, ?1*100+1, 'Bar'), (?1*100+3, ?1, NULL, 'Rent')`,
		`payees (id, wallet_id, name, default_category_id) VALUES (?1*100+1, ?1, 'Market', ?1*100+1), (?1*100+2, ?1, 'Landlord', ?1*100+3)`,
		`tags (id, wallet_id, name) VALUES (?1*100+1, ?1, 'trip'), (?1*100+2, ?1, 'home')`,
		`vehicles (id, wallet_id, name) VALUES (?1*100+1, ?1, 'Car')`,
		`templates (id, wallet_id, name, account_id, payee_id, category_id) VALUES (?1*100+1, ?1, 'Shop', ?1*100+2, ?1*100+1, ?1*100+1)`,
		`template_splits (id, template_id, category_id, amount) VALUES (?1*100+1, ?1*100+1, ?1*100+2, -5)`,
		`schedules (id, wallet_id, template_id, next_due) VALUES (?1*100+1, ?1, ?1*100+1, '2027-01-01')`,
		`transactions (id, wallet_id, account_id, date, amount, payee_id, category_id, vehicle_id, created_by) VALUES
			(?1*100+1, ?1, ?1*100+1, '2026-12-01', -100, ?1*100+1, ?1*100+1, ?1*100+1, 2),
			(?1*100+2, ?1, ?1*100+1, '2026-12-02', -200, ?1*100+2, NULL, NULL, 1),
			(?1*100+3, ?1, ?1*100+1, '2026-12-03', -300, NULL, NULL, NULL, 1),
			(?1*100+4, ?1, ?1*100+2, '2026-12-03', 300, NULL, NULL, NULL, 1),
			(?1*100+5, ?1, ?1*100+1, '2026-12-04', -500, NULL, ?1*100+3, NULL, 1)`,
		`splits (id, transaction_id, category_id, amount) VALUES (?1*100+1, ?1*100+2, ?1*100+2, -150), (?1*100+2, ?1*100+2, ?1*100+3, -50)`,
		`transaction_tags (transaction_id, tag_id) VALUES (?1*100+1, ?1*100+1), (?1*100+1, ?1*100+2), (?1*100+2, ?1*100+1)`,
		`transfers (id, txn_from_id, txn_to_id) VALUES (?1*100+1, ?1*100+3, ?1*100+4)`,
		`attachments (id, wallet_id, transaction_id, filename, storage_key) VALUES (?1*100+1, ?1, ?1*100+5, 'a.pdf', 'k')`,
		`duplicate_dismissals (id, wallet_id, txn_a_id, txn_b_id) VALUES (?1*100+1, ?1, ?1*100+1, ?1*100+5)`,
		`assignments (id, wallet_id, pattern, set_payee_id, set_category_id, match_account_id) VALUES (?1*100+1, ?1, 'x', ?1*100+1, ?1*100+1, ?1*100+2)`,
		`assignment_tags (assignment_id, tag_id) VALUES (?1*100+1, ?1*100+1)`,
		`budgets (id, wallet_id, category_id, month, amount) VALUES (?1*100+1, ?1, ?1*100+1, 0, 100), (?1*100+2, ?1, ?1*100+3, 0, 900)`,
		`goals (id, wallet_id, name, target_amount, account_id) VALUES (?1*100+1, ?1, 'Trip', 1000, ?1*100+2), (?1*100+2, ?1, 'Boat', 9000, NULL)`,
		`goal_contributions (id, goal_id, date, amount) VALUES (?1*100+1, ?1*100+1, '2026-12-01', 10), (?1*100+2, ?1*100+2, '2026-12-01', 20)`,
		`goal_repeats (id, goal_id, amount, unit, every_n, start_date) VALUES (?1*100+1, ?1*100+1, 10, 'month', 1, '2027-01-01')`,
		`dashboard_pins (id, wallet_id, user_id, kind, account_id, category_id, goal_id, report, created_at) VALUES
			(?1*100+1, ?1, 1, 'account', ?1*100+2, NULL, NULL, NULL, 'c'), (?1*100+2, ?1, 1, 'budget', NULL, ?1*100+1, NULL, NULL, 'c'),
			(?1*100+3, ?1, 1, 'goal', NULL, NULL, ?1*100+2, NULL, 'c'), (?1*100+4, ?1, 2, 'report', NULL, NULL, NULL, 'x=1', 'c'),
			(?1*100+5, ?1, 1, 'report', NULL, NULL, NULL, 'x=1', 'c')`,
		`csv_mappings (id, wallet_id, header, mapping, date_format, decimal_char, invert_amount) VALUES (?1*100+1, ?1, '["Date"]', '{"date":0}', 'iso', '.', 0)`,
		`integrity_ignored (wallet_id, transaction_id, type) VALUES (?1, ?1*100+1, 'x')`,
		`merged_import_refs (account_id, import_ref, transaction_id) VALUES (?1*100+1, 'r', ?1*100+1)`,
		`payee_cleanups (wallet_id, payees, names, rules, undo) VALUES (?1, 1, 1, 1, '{}')`,
		`recurring_ignored (wallet_id, payee_id, cadence) VALUES (?1, ?1*100+2, 'month')`,
		`review_snoozes (transaction_id, wallet_id, until) VALUES (?1*100+1, ?1, '2027-01-01')`,
		`review_waiting (transaction_id, wallet_id, since) VALUES (?1*100+2, ?1, '2026-12-01')`,
		`transaction_merges (wallet_id, undo) VALUES (?1, '{}')`,
	} {
		mustExec(t, s, `INSERT INTO `+q, w)
	}
}

func newSeededStore(t *testing.T) *Store {
	t.Helper()
	s := newTestStore(t)
	mustExec(t, s, `INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'x'), (2, 'bob', 'x')`)
	seedWallet(t, s, 1)
	return s
}

// Each captured table is recorded under its name in captured, on every kind of
// write, and only while a device is linked.
func TestCapturedTablesAreRecorded(t *testing.T) {
	s := newSeededStore(t)
	mustExec(t, s, `PRAGMA foreign_keys = OFF`) // one table at a time, without cascades
	for _, linked := range []bool{false, true} {
		mustExec(t, s, `UPDATE sync_state SET linked = ?`, linked)
		for _, c := range captured {
			id := number(t, s, `SELECT MIN(`+c.by+`) FROM `+c.name)
			mustExec(t, s, `CREATE TEMP TABLE kept AS SELECT * FROM `+c.name)
			type write struct {
				q                string
				deleted, created bool
			}
			writes := []write{
				{`DELETE FROM ` + c.name, c.as == c.name, false},
				{`INSERT INTO ` + c.name + ` SELECT * FROM kept`, false, c.as == c.name},
			}
			for _, col := range columnsOf(t, s, c.name) {
				writes = append(writes, write{`UPDATE ` + c.name + ` SET ` + col + ` = ` + col, false, false})
			}
			for _, w := range writes {
				mustExec(t, s, `DELETE FROM sync_changes`)
				mustExec(t, s, w.q)
				n := number(t, s, `SELECT COUNT(*) FROM sync_changes`)
				if !linked {
					if n != 0 {
						t.Errorf("with no device linked, %s recorded %d", w.q, n)
					}
					continue
				}
				if number(t, s, `SELECT COUNT(*) FROM sync_changes WHERE tbl = ? AND row_id = ? AND wallet_id = 1
					AND deleted = ? AND (created > 0) = ?`, c.as, id, w.deleted, w.created) != 1 {
					t.Errorf("%s: no line for %s %d", w.q, c.as, id)
				}
				if number(t, s, `SELECT COUNT(DISTINCT seq) FROM sync_changes`) != n {
					t.Errorf("%s: two lines share a number", w.q)
				}
			}
			mustExec(t, s, `DROP TABLE kept`)
		}
	}

	// A row given to another parent changes both.
	seedWallet(t, s, 2)
	for _, c := range captured {
		if c.as == c.name {
			continue
		}
		from := number(t, s, `SELECT MIN(`+c.by+`) FROM `+c.name)
		to := from + 100
		if c.as == "wallets" {
			to = 2
		}
		mustExec(t, s, `DELETE FROM `+c.name+` WHERE `+c.by+` = ?`, to)
		mustExec(t, s, `DELETE FROM sync_changes`)
		mustExec(t, s, `UPDATE `+c.name+` SET `+c.by+` = ? WHERE `+c.by+` = ?`, to, from)
		if n := number(t, s, `SELECT COUNT(DISTINCT seq) FROM sync_changes WHERE tbl = ? AND row_id IN (?, ?)`, c.as, from, to); n != 2 {
			t.Errorf("moved rows of %s recorded %d of %s, want both", c.name, n, c.as)
		}
	}
}

// A line says when its row last changed, and keeps a wallet a cascade lost.
func TestRecordedLineStaysCurrent(t *testing.T) {
	s := newSeededStore(t)
	mustExec(t, s, `UPDATE sync_state SET linked = 1`)
	const now = `SELECT COUNT(*) FROM sync_changes WHERE tbl = 'goal_contributions' AND row_id = 102 AND wallet_id = 1 AND deleted = ?
		AND changed_at GLOB '20[0-9][0-9]-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'`
	for _, c := range []struct {
		q       string
		deleted int
	}{
		{`UPDATE goal_contributions SET amount = 21 WHERE id = 102`, 0},
		{`UPDATE goal_contributions SET amount = 22 WHERE id = 102`, 0},
		{`DELETE FROM goals WHERE id = 102`, 1},
	} {
		mustExec(t, s, `UPDATE sync_changes SET changed_at = 'before'`)
		mustExec(t, s, c.q)
		if number(t, s, now, c.deleted) != 1 {
			t.Errorf("after %s: %v", c.q, texts(t, s.Read(), `SELECT printf('%s %d wallet %d at %s deleted %d', tbl, row_id, wallet_id, changed_at, deleted) FROM sync_changes`))
		}
	}
}

// pull brings to, a copy of from as it was when recording began, up to date
// from the recorded lines alone. Foreign keys are off: a changed parent is put
// back by delete and insert, which would cascade to its children.
func pull(t *testing.T, to, from *Store) {
	t.Helper()
	ctx := t.Context()
	conn, err := to.Write().Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`ATTACH ? AS srv`, from.path)
	exec(`PRAGMA foreign_keys = OFF`)
	exec(`UPDATE sync_state SET linked = 0`)
	const changed = `(SELECT row_id FROM srv.sync_changes WHERE tbl = ?)`
	for _, c := range captured {
		exec(`DELETE FROM main.`+c.name+` WHERE `+c.by+` IN `+changed, c.as)
		exec(`INSERT INTO main.`+c.name+` SELECT * FROM srv.`+c.name+` WHERE `+c.by+` IN `+changed, c.as)
	}
	cols := strings.Join(profileColumns, ", ")
	exec(`DELETE FROM main.users WHERE id IN `+changed, "user_profile")
	exec(`INSERT INTO main.users (id, password_hash, `+cols+`) SELECT id, '', `+cols+` FROM srv.users WHERE id IN `+changed, "user_profile")
	exec(`PRAGMA foreign_keys = ON`)
	exec(`DETACH srv`)
}

// rowsOf is a table as SQL literals, which keep every value's type and bytes.
func rowsOf(t *testing.T, s *Store, table string, cols []string) []string {
	t.Helper()
	return texts(t, s.Read(), fmt.Sprintf(`SELECT quote(%s) AS r FROM %s ORDER BY r`, strings.Join(cols, `) || '|' || quote(`), table))
}

// An old copy plus the recorded rows is the database as it is now.
func TestRecordedRowsBringAnOldCopyUpToDate(t *testing.T) {
	s := newSeededStore(t)
	seedWallet(t, s, 2)
	mustExec(t, s, `UPDATE sync_state SET linked = 1`)
	dir := t.TempDir()
	if err := s.Backup(t.Context(), filepath.Join(dir, "cloudbank.db")); err != nil {
		t.Fatal(err)
	}
	old, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = old.Close() })

	for _, q := range []string{
		`UPDATE wallets SET title = 'Casa' WHERE id = 1`,
		`UPDATE users SET preferences = '{"a":1}', preferences_rev = 1 WHERE id = 1`,
		`INSERT INTO users (id, username, password_hash) VALUES (3, 'eve', 'x')`,
		`INSERT INTO wallet_members (wallet_id, user_id, role) VALUES (1, 3, 'editor')`,
		// The statements of a tag merge: their OR IGNORE reaches into the triggers.
		`UPDATE OR IGNORE transaction_tags SET tag_id = 102 WHERE tag_id = 101`,
		`UPDATE OR IGNORE assignment_tags SET tag_id = 102 WHERE tag_id = 101`,
		`DELETE FROM tags WHERE id = 101`,
		`INSERT OR IGNORE INTO integrity_ignored (wallet_id, transaction_id, type) VALUES (1, 101, 'x'), (1, 105, 'x')`,
		`INSERT INTO review_snoozes (transaction_id, wallet_id, until) VALUES (101, 1, '2027-02-01')
			ON CONFLICT (transaction_id) DO UPDATE SET until = excluded.until`,
		`DELETE FROM review_waiting WHERE transaction_id = 102`,
		`UPDATE splits SET amount = amount + 1 WHERE id = 102`,
		`UPDATE exchange_rates SET rate = 1.0 / 3 WHERE id = 101`,
		`UPDATE transaction_merges SET undo = '{"x":"é"}' WHERE wallet_id = 1`,
		// Cascades.
		`DELETE FROM payees WHERE id = 101`,
		`DELETE FROM categories WHERE id = 101`,
		`DELETE FROM accounts WHERE id = 102`,
		`DELETE FROM goals WHERE id = 102`,
		`DELETE FROM templates WHERE id = 101`,
		`DELETE FROM vehicles WHERE id = 101`,
		`DELETE FROM users WHERE id = 2`,
		`DELETE FROM wallets WHERE id = 2`,
		// Gone and back under its id, as undoing a merge does, without its
		// attachment; made and gone again.
		`DELETE FROM transactions WHERE id = 105`,
		`INSERT INTO transactions (id, wallet_id, account_id, date, amount, memo) VALUES (105, 1, 101, '2026-12-04', -500, 'back')`,
		`INSERT INTO payees (id, wallet_id, name) VALUES (190, 1, 'Brief')`,
		`DELETE FROM payees WHERE id = 190`,
		`INSERT INTO users (id, username, password_hash) VALUES (2, 'bob', 'x')`, // for the next wallet
	} {
		mustExec(t, s, q)
	}
	seedWallet(t, s, 3)

	line := func(tbl string, id int64) string {
		t.Helper()
		return texts(t, s.Read(), `SELECT printf('wallet %s created %d deleted %d', COALESCE(wallet_id, 'none'), created > 0, deleted)
			FROM sync_changes WHERE tbl = ? AND row_id = ?`, tbl, id)[0]
	}
	for _, c := range []struct {
		tbl  string
		id   int64
		want string
	}{
		{"transactions", 105, "wallet 1 created 1 deleted 0"},
		{"payees", 190, "wallet 1 created 1 deleted 1"},
		// The cascade took the parent, which names the wallet, first (0086).
		{"goal_contributions", 102, "wallet 1 created 0 deleted 1"},
		{"asset_valuations", 101, "wallet 1 created 0 deleted 1"},
		{"transfers", 101, "wallet 1 created 0 deleted 1"},
		{"goal_repeats", 201, "wallet 2 created 0 deleted 1"},
		{"exchange_rates", 201, "wallet 2 created 0 deleted 1"},
		{"wallets", 2, "wallet 2 created 0 deleted 1"},
	} {
		if got := line(c.tbl, c.id); got != c.want {
			t.Errorf("%s %d: %s, want %s", c.tbl, c.id, got, c.want)
		}
	}

	if lost := texts(t, s.Read(), `SELECT tbl || ' ' || row_id FROM sync_changes WHERE wallet_id IS NULL AND tbl <> 'user_profile'`); len(lost) > 0 {
		t.Errorf("lines that say no wallet: %v", lost)
	}

	pull(t, old, s)
	compare := func(table string, cols []string) {
		t.Helper()
		if got, want := rowsOf(t, old, table, cols), rowsOf(t, s, table, cols); !slices.Equal(got, want) {
			t.Errorf("%s differs\n  copy %v\n  now  %v", table, got, want)
		}
	}
	for _, c := range captured {
		compare(c.name, columnsOf(t, s, c.name))
	}
	compare("users", append([]string{"id"}, profileColumns...))
	if bad := texts(t, old.Read(), `SELECT "table" || ' ' || COALESCE(rowid, '') FROM pragma_foreign_key_check`); len(bad) > 0 {
		t.Errorf("dangling references: %v", bad)
	}
}

// Recording runs from the first linked phone to the last, whichever way it goes.
func TestRecordingFollowsTheLinkedPhones(t *testing.T) {
	s := newSeededStore(t)
	link := func(id, user int64) {
		t.Helper()
		mustExec(t, s, `INSERT INTO linked_phones (id, user_id, name, credential_hash, created_at, last_seen_at) VALUES (?1, ?2, 'x', ?1, '', '')`, id, user)
	}
	// check writes a row and says whether it was recorded; with no phone left,
	// nothing recorded before is either.
	epochs := map[string]bool{}
	check := func(when string, linked int64) {
		t.Helper()
		now := texts(t, s.Read(), `SELECT id FROM sync_epochs`)
		if len(now) != int(linked) {
			t.Errorf("%s: %d epochs", when, len(now))
		}
		for _, id := range now {
			epochs[id] = true
		}
		mustExec(t, s, `UPDATE payees SET name = name WHERE id = 101`)
		if got := number(t, s, `SELECT linked FROM sync_state`); got != linked {
			t.Errorf("%s: linked = %d, want %d", when, got, linked)
		}
		if got := number(t, s, `SELECT COUNT(*) FROM sync_changes`); (got > 0) != (linked == 1) {
			t.Errorf("%s: %d lines recorded", when, got)
		}
	}
	check("before any phone", 0)
	link(1, 1)
	link(2, 2)
	check("two phones", 1)
	seq := number(t, s, `SELECT seq FROM sync_state`)
	lines := number(t, s, `SELECT COUNT(*) FROM sync_changes`)
	mustExec(t, s, `UPDATE linked_phones SET unlinked_at = 'now' WHERE id = 1`)
	if got := number(t, s, `SELECT COUNT(*) FROM sync_changes`); got != lines {
		t.Errorf("one of two unlinked: %d of %d lines left", got, lines)
	}
	check("one unlinked", 1)
	mustExec(t, s, `DELETE FROM users WHERE id = 2`)
	check("the other one's user deleted", 0)
	link(3, 1)
	check("linked again", 1)
	if got := number(t, s, `SELECT seq FROM sync_state`); got <= seq {
		t.Errorf("the counter went back from %d to %d", seq, got)
	}
	link(4, 1)
	mustExec(t, s, `UPDATE linked_phones SET unlinked_at = 'now' WHERE id = 4`)
	check("one of two unlinked again", 1)
	mustExec(t, s, `UPDATE linked_phones SET unlinked_at = 'now' WHERE id = 3`)
	if got := number(t, s, `SELECT COUNT(*) FROM sync_changes`); got != 0 {
		t.Errorf("the last one unlinked: %d lines left", got)
	}
	check("the last one unlinked", 0)
	if len(epochs) != 2 {
		t.Errorf("%d epochs for two runs of the recording", len(epochs))
	}
}
