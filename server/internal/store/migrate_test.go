package store

import (
	"path/filepath"
	"slices"
	"testing"
)

// 0073 gives every mailbox one source named after its folder, with its cursor
// and AI settings, and hands it the mailbox's patterns and mails (#794).
func TestMailSourcesBackfill(t *testing.T) {
	db, err := openPool(filepath.Join(t.TempDir(), "cloudbank.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateUpTo(db, "0072_transaction_merge.sql"); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO wallets (id, title) VALUES (1, 'W')`,
		`INSERT INTO currencies (id, wallet_id, iso_code, name, symbol, frac_digits, is_base, rate) VALUES (1, 1, 'EUR', 'Euro', 'E', 2, 1, 1)`,
		`INSERT INTO accounts (id, wallet_id, name, type, currency_id) VALUES (1, 1, 'Conto', 'bank', 1)`,
		`INSERT INTO mailboxes (id, wallet_id, provider, address, folder, uid_validity, last_uid, ai_mode, ai_account_id, ai_field, ai_senders)
		 VALUES (1, 1, 'imap', 'a@example.com', 'Banca', 7, 42, 'patterns_ai', 1, 'payee', 'banca.example')`,
		`INSERT INTO mailboxes (id, wallet_id, provider, address) VALUES (2, 1, 'microsoft', 'b@example.com')`,
		`INSERT INTO mail_patterns (id, mailbox_id, sender, body, account_id) VALUES (1, 1, 'avvisi@banca.example', 'x', 1)`,
		`INSERT INTO mail_messages (id, mailbox_id, uid, message_id, received_at) VALUES (1, 1, 40, '<1@example>', '2026-10-15T12:00:00Z')`,
		`INSERT INTO mail_messages (id, mailbox_id, uid, message_id, received_at) VALUES (2, 2, 3, '<2@example>', '2026-10-15T12:00:00Z')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}

	type source struct {
		id, mailbox, position, validity, last int64
		name, folder, mode, field, senders    string
		account                               *int64
	}
	rows, err := db.Query(`SELECT id, mailbox_id, position, uid_validity, last_uid, name, folder, ai_mode, ai_field, ai_senders, ai_account_id
		FROM mail_sources ORDER BY mailbox_id`)
	if err != nil {
		t.Fatal(err)
	}
	var got []source
	for rows.Next() {
		var s source
		if err := rows.Scan(&s.id, &s.mailbox, &s.position, &s.validity, &s.last, &s.name, &s.folder, &s.mode, &s.field, &s.senders, &s.account); err != nil {
			t.Fatal(err)
		}
		got = append(got, s)
	}
	_ = rows.Close()
	if len(got) != 2 {
		t.Fatalf("%d sources, want one per mailbox", len(got))
	}
	a, b := got[0], got[1]
	if a.mailbox != 1 || a.name != "Banca" || a.folder != "Banca" || a.validity != 7 || a.last != 42 ||
		a.mode != "patterns_ai" || a.field != "payee" || a.senders != "banca.example" || a.account == nil || *a.account != 1 {
		t.Fatalf("source of mailbox 1 = %+v", a)
	}
	if b.mailbox != 2 || b.name != "INBOX" || b.folder != "INBOX" || b.mode != "patterns" || b.account != nil {
		t.Fatalf("source of mailbox 2 = %+v", b)
	}

	var patternSource int64
	if err := db.QueryRow(`SELECT source_id FROM mail_patterns WHERE id = 1`).Scan(&patternSource); err != nil || patternSource != a.id {
		t.Fatalf("pattern source = %d, %v", patternSource, err)
	}
	for id, want := range map[int64]source{1: a, 2: b} {
		var src int64
		var folder string
		if err := db.QueryRow(`SELECT source_id, folder FROM mail_messages WHERE id = ?`, id).Scan(&src, &folder); err != nil {
			t.Fatal(err)
		}
		if src != want.id || folder != want.folder {
			t.Fatalf("mail %d: source %d folder %q, want %d %q", id, src, folder, want.id, want.folder)
		}
	}

	// A removed source keeps its mails, without it, and takes its patterns.
	if _, err := db.Exec(`DELETE FROM mail_sources WHERE id = ?`, a.id); err != nil {
		t.Fatal(err)
	}
	var mails, patterns int
	_ = db.QueryRow(`SELECT COUNT(*) FROM mail_messages WHERE mailbox_id = 1 AND source_id IS NULL`).Scan(&mails)
	_ = db.QueryRow(`SELECT COUNT(*) FROM mail_patterns`).Scan(&patterns)
	if mails != 1 || patterns != 0 {
		t.Fatalf("after removing the source: %d mails without it, %d patterns", mails, patterns)
	}
}

// 0086 puts back to "never set" the rates no phone could be sent (#981).
func TestInfiniteRatesAreUnset(t *testing.T) {
	db, err := openPool(filepath.Join(t.TempDir(), "cloudbank.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateUpTo(db, "0085_goal_repeats.sql"); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO wallets (id, title) VALUES (1, 'W')`,
		`INSERT INTO currencies (id, wallet_id, iso_code, name, rate) VALUES (1, 1, 'EUR', 'Euro', 1), (2, 1, 'USD', 'Dollar', 9e999), (3, 1, 'GBP', 'Pound', -9e999), (4, 1, 'JPY', 'Yen', 1e300)`,
		`INSERT INTO exchange_rates (currency_id, date, rate) VALUES (2, '2026-01-01', 9e999), (2, '2026-01-02', 1.1)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}
	if got := texts(t, db, `SELECT quote(rate) FROM (SELECT rate FROM currencies ORDER BY id) UNION ALL SELECT quote(rate) FROM (SELECT rate FROM exchange_rates ORDER BY id)`); !slices.Equal(got, []string{"1.0", "0.0", "0.0", "1.0e+300", "0.0", "1.1"}) {
		t.Errorf("rates = %v", got)
	}
}

// 0083 rebuilds dashboard_pins and csv_mappings so that an id is never used
// again: rows, indexes, foreign keys and revision triggers stay as they were.
func TestPinsAndMappingsSurviveTheirRebuild(t *testing.T) {
	db, err := openPool(filepath.Join(t.TempDir(), "cloudbank.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateUpTo(db, "0082_backup_schedules.sql"); err != nil {
		t.Fatal(err)
	}
	exec := func(q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'x')`)
	exec(`INSERT INTO wallets (id, title) VALUES (1, 'W')`)
	exec(`INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 1)`)
	exec(`INSERT INTO currencies (id, wallet_id, iso_code, name) VALUES (1, 1, 'EUR', 'Euro')`)
	exec(`INSERT INTO accounts (id, wallet_id, name, type, currency_id) VALUES (1, 1, 'Conto', 'bank', 1)`)
	exec(`INSERT INTO dashboard_pins (id, wallet_id, user_id, kind, account_id, report, created_at) VALUES
		(3, 1, 1, 'account', 1, NULL, '2026-12-01'), (7, 1, 1, 'report', NULL, 'acc=1%2C2', '2026-12-02')`)
	exec(`INSERT INTO csv_mappings (id, wallet_id, header, mapping, date_format, decimal_char, invert_amount, created_at) VALUES
		(2, 1, '["Data","Importo"]', '{"date":0}', 'dmy', ',', 1, '2026-12-01'), (9, 1, '["Date"]', '{}', 'iso', '.', 0, '2026-12-02')`)

	kept := func() []string {
		t.Helper()
		out := texts(t, db, `SELECT quote(revision) FROM wallets`)
		for _, table := range []string{"dashboard_pins", "csv_mappings"} {
			for _, q := range []string{
				`SELECT type || ' ' || name || ' ' || COALESCE(sql, '') FROM sqlite_master
					WHERE tbl_name = ? AND type <> 'table' AND name NOT LIKE 'sync_%' ORDER BY 1`,
				`SELECT name || "unique" || origin FROM pragma_index_list(?) ORDER BY 1`,
				`SELECT id || "from" || "table" || "to" || on_delete FROM pragma_foreign_key_list(?) ORDER BY 1`,
				`SELECT cid || name || type || "notnull" || COALESCE(dflt_value, '') || pk FROM pragma_table_info(?) ORDER BY cid`,
			} {
				out = append(out, texts(t, db, q, table)...)
			}
		}
		out = append(out, texts(t, db, `SELECT quote(id) || quote(wallet_id) || quote(user_id) || quote(kind) || quote(account_id) ||
			quote(category_id) || quote(goal_id) || quote(report) || quote(created_at) FROM dashboard_pins ORDER BY id`)...)
		return append(out, texts(t, db, `SELECT quote(id) || quote(wallet_id) || quote(header) || quote(mapping) || quote(date_format) ||
			quote(decimal_char) || quote(invert_amount) || quote(created_at) FROM csv_mappings ORDER BY id`)...)
	}
	before := kept()
	// Rows an edit by hand left without a parent stay behind.
	exec(`PRAGMA foreign_keys = OFF`)
	exec(`INSERT INTO dashboard_pins (wallet_id, user_id, kind, account_id, report, created_at) VALUES
		(1, 1, 'account', 99, NULL, 'c'), (1, 99, 'report', NULL, 'x', 'c')`)
	exec(`INSERT INTO csv_mappings (wallet_id, header, mapping, date_format, decimal_char, invert_amount) VALUES (99, 'x', '{}', 'iso', '.', 0)`)
	exec(`UPDATE wallets SET revision = ` + before[0])
	exec(`PRAGMA foreign_keys = ON`)
	// Dropping a table deletes its rows as far as foreign keys go, so nothing
	// may refer to these two.
	if refs := texts(t, db, `SELECT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) f
		WHERE m.type = 'table' AND f."table" IN ('dashboard_pins', 'csv_mappings')`); len(refs) > 0 {
		t.Fatalf("%v would lose rows", refs)
	}
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}
	if after := kept(); !slices.Equal(before, after) {
		t.Errorf("before %q\nafter  %q", before, after)
	}

	exec(`DELETE FROM dashboard_pins WHERE id = 7`)
	exec(`DELETE FROM csv_mappings WHERE id = 9`)
	exec(`INSERT INTO dashboard_pins (wallet_id, user_id, kind, report, created_at) VALUES (1, 1, 'report', 'new', 'c')`)
	exec(`INSERT INTO csv_mappings (wallet_id, header, mapping, date_format, decimal_char, invert_amount) VALUES (1, 'new', '{}', 'iso', '.', 0)`)
	if got := texts(t, db, `SELECT 'pin ' || MAX(id) FROM dashboard_pins UNION ALL SELECT 'mapping ' || MAX(id) FROM csv_mappings`); !slices.Equal(got, []string{"pin 8", "mapping 10"}) {
		t.Errorf("new rows = %v, want ids never used before", got)
	}
}

// 0090 lists as pending what the status said so of until then: Enable Banking
// rows not reconciled, refs merged into one, and days kept as not booked.
func TestPendingRefsBackfill(t *testing.T) {
	db, err := openPool(filepath.Join(t.TempDir(), "cloudbank.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateUpTo(db, "0089_import_ref_days_booked.sql"); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`INSERT INTO wallets (id, title) VALUES (1, 'W')`,
		`INSERT INTO currencies (id, wallet_id, iso_code, name) VALUES (1, 1, 'EUR', 'Euro')`,
		`INSERT INTO accounts (id, wallet_id, name, type, currency_id) VALUES (1, 1, 'Conto', 'bank', 1)`,
		`INSERT INTO transactions (id, wallet_id, account_id, date, amount, status, import_ref) VALUES
		   (1, 1, 1, '2026-12-01', -1, 1, 'enablebanking:cleared'),
		   (2, 1, 1, '2026-12-01', -1, 0, 'enablebanking:none'),
		   (3, 1, 1, '2026-12-01', -1, 2, 'enablebanking:booked'),
		   (4, 1, 1, '2026-12-01', -1, 2, 'enablebanking:not-booked'),
		   (5, 1, 1, '2026-12-01', -1, 4, 'enablebanking:void'),
		   (6, 1, 1, '2026-12-01', -1, 1, 'simplefin:1'),
		   (7, 1, 1, '2026-12-01', -1, 1, '')`,
		`INSERT INTO import_ref_days (account_id, import_ref, day, booked) VALUES
		   (1, 'enablebanking:booked', '2026-12-02', 1), (1, 'enablebanking:not-booked', '2026-12-02', 0)`,
		`INSERT INTO merged_import_refs (account_id, import_ref, transaction_id) VALUES
		   (1, 'enablebanking:merged', 6), (1, 'enablebanking:merged-booked', 3), (1, 'simplefin:2', 6), (1, 'enablebanking:gone', NULL)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}
	want := []string{"enablebanking:cleared", "enablebanking:merged", "enablebanking:none", "enablebanking:not-booked"}
	if got := texts(t, db, `SELECT import_ref FROM pending_import_refs WHERE account_id = 1 ORDER BY 1`); !slices.Equal(got, want) {
		t.Errorf("pending = %v, want %v", got, want)
	}
}
