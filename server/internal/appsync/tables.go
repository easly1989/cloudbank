// Package appsync is what a linked phone and the server exchange (#981): the
// tables and columns a phone gets, the sums that say whether the two copies
// still agree, and the server's side of the first copy and of the changes since.
//
// The phone runs the same code. Tables and Sums work on its own copy too.
package appsync

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"unicode/utf8"
)

// Version goes up when what a phone and the server exchange changes: a table, a
// column, its type, a scope, or how a row is written down. A phone that speaks
// another one does not sync. A test holds Tables to it.
const Version = 1

// Table is one table of a phone's copy.
type Table struct {
	Name string // in the answers, and in SQL unless From says otherwise
	From string
	// Record is the name its changes are recorded under in sync_changes, and By
	// the column with the recorded row's id. A table without rows of its own
	// goes with the row it belongs to: whoever gets that row replaces all of
	// these. Empty for the people, who come whole with every answer.
	Record  string
	By      string
	Columns string
	// Wallet is the wallet of a row t, for the tables that have one.
	Wallet string
	// Only narrows the rows further; ?1 is the user.
	Only string
}

const (
	ownWallet = `t.wallet_id`
	// mine are the wallets of user ?1. Every row that leaves is held to it by
	// scope: this is the isolation between wallets.
	mine = `(SELECT m.wallet_id FROM wallet_members m WHERE m.user_id = ?1)`
)

func walletOf(parent, column string) string {
	return `(SELECT p.wallet_id FROM ` + parent + ` p WHERE p.id = t.` + column + `)`
}

// Tables are all a phone gets, the people first. A copy sends the others in this
// order. A new column goes here, or in leftOut in store/sync_changes_test.go.
var Tables = []Table{
	{Name: "users", Columns: "id, username", Only: `(t.id = ?1 OR t.id IN (SELECT o.user_id FROM wallet_members o WHERE o.wallet_id IN ` + mine + `))`},
	{Name: "user_profile", From: "users", Record: "user_profile", By: "id", Columns: "id, username, email, is_admin, locale, theme, preferences, preferences_rev", Only: `t.id = ?1`},

	{Name: "wallets", Record: "wallets", By: "id", Columns: "id, title, owner_name, base_currency_id, settings_json, created_at", Wallet: `t.id`},
	{Name: "wallet_members", Record: "wallets", By: "wallet_id", Columns: "wallet_id, user_id, role", Wallet: ownWallet},
	{Name: "payee_cleanups", Record: "wallets", By: "wallet_id", Columns: "wallet_id, payees, names, rules, undo, created_at", Wallet: ownWallet},
	{Name: "transaction_merges", Record: "wallets", By: "wallet_id", Columns: "wallet_id, undo, created_at", Wallet: ownWallet},
	{Name: "currencies", Record: "currencies", By: "id", Columns: "id, wallet_id, iso_code, name, symbol, symbol_prefix, decimal_char, group_char, frac_digits, is_base, rate, rate_updated_at", Wallet: ownWallet},
	{Name: "exchange_rates", Record: "exchange_rates", By: "id", Columns: "id, currency_id, date, rate, source", Wallet: walletOf("currencies", "currency_id")},
	{Name: "accounts", Record: "accounts", By: "id", Columns: "id, wallet_id, name, type, currency_id, institution, number, initial_balance, minimum_balance, closed, no_summary, no_budget, no_report, position, group_name, notes, website, created_at, default_payment_mode, bic", Wallet: ownWallet},
	{Name: "merged_import_refs", Record: "accounts", By: "account_id", Columns: "account_id, import_ref, transaction_id", Wallet: walletOf("accounts", "account_id")},
	{Name: "asset_valuations", Record: "asset_valuations", By: "id", Columns: "id, account_id, date, value, note", Wallet: walletOf("accounts", "account_id")},
	{Name: "categories", Record: "categories", By: "id", Columns: "id, wallet_id, parent_id, name, is_income, no_budget, no_report", Wallet: ownWallet},
	{Name: "payees", Record: "payees", By: "id", Columns: "id, wallet_id, name, default_category_id, default_payment_mode", Wallet: ownWallet},
	{Name: "recurring_ignored", Record: "payees", By: "payee_id", Columns: "wallet_id, payee_id, cadence", Wallet: ownWallet},
	{Name: "tags", Record: "tags", By: "id", Columns: "id, wallet_id, name", Wallet: ownWallet},
	{Name: "vehicles", Record: "vehicles", By: "id", Columns: "id, wallet_id, name, plate, notes", Wallet: ownWallet},
	{Name: "templates", Record: "templates", By: "id", Columns: "id, wallet_id, name, account_id, amount, payment_mode, status, info, payee_id, category_id, memo, tags, is_split, is_transfer, to_account_id, created_at", Wallet: ownWallet},
	{Name: "template_splits", Record: "templates", By: "template_id", Columns: "id, template_id, category_id, amount, memo, position", Wallet: walletOf("templates", "template_id")},
	{Name: "schedules", Record: "schedules", By: "id", Columns: "id, wallet_id, template_id, unit, every_n, next_due, weekend_mode, remaining, post_advance, auto_post, last_posted, created_at", Wallet: ownWallet},
	{Name: "assignments", Record: "assignments", By: "id", Columns: "id, wallet_id, position, match_field, match_type, pattern, case_sensitive, set_payee_id, set_category_id, set_payment_mode, apply_on_manual, apply_on_import, created_at, match_account_id, set_info", Wallet: ownWallet},
	{Name: "assignment_tags", Record: "assignments", By: "assignment_id", Columns: "assignment_id, tag_id", Wallet: walletOf("assignments", "assignment_id")},
	{Name: "budgets", Record: "budgets", By: "id", Columns: "id, wallet_id, category_id, year, month, amount", Wallet: ownWallet},
	{Name: "goals", Record: "goals", By: "id", Columns: "id, wallet_id, name, target_amount, target_date, account_id, note, position, closed_on", Wallet: ownWallet},
	{Name: "goal_contributions", Record: "goal_contributions", By: "id", Columns: "id, goal_id, date, amount, note, scheduled", Wallet: walletOf("goals", "goal_id")},
	{Name: "goal_repeats", Record: "goal_repeats", By: "id", Columns: "id, goal_id, amount, note, unit, every_n, start_date, done, until_reached, end_date", Wallet: walletOf("goals", "goal_id")},
	// The one table with rows that are one person's inside a shared wallet.
	{Name: "dashboard_pins", Record: "dashboard_pins", By: "id", Columns: "id, wallet_id, user_id, kind, account_id, category_id, goal_id, report, created_at", Wallet: ownWallet, Only: `t.user_id = ?1`},
	{Name: "csv_mappings", Record: "csv_mappings", By: "id", Columns: "id, wallet_id, header, mapping, date_format, decimal_char, invert_amount, created_at", Wallet: ownWallet},
	{Name: "transactions", Record: "transactions", By: "id", Columns: "id, wallet_id, account_id, date, amount, payment_mode, status, info, payee_id, category_id, memo, is_split, created_at, updated_at, template_id, import_ref, vehicle_id, origin, created_by", Wallet: ownWallet},
	{Name: "splits", Record: "transactions", By: "transaction_id", Columns: "id, transaction_id, category_id, amount, memo, position", Wallet: walletOf("transactions", "transaction_id")},
	{Name: "transaction_tags", Record: "transactions", By: "transaction_id", Columns: "transaction_id, tag_id", Wallet: walletOf("transactions", "transaction_id")},
	{Name: "integrity_ignored", Record: "transactions", By: "transaction_id", Columns: "wallet_id, transaction_id, type", Wallet: ownWallet},
	{Name: "review_snoozes", Record: "transactions", By: "transaction_id", Columns: "transaction_id, wallet_id, until", Wallet: ownWallet},
	{Name: "review_waiting", Record: "transactions", By: "transaction_id", Columns: "transaction_id, wallet_id, since", Wallet: ownWallet},
	{Name: "transfers", Record: "transfers", By: "id", Columns: "id, txn_from_id, txn_to_id", Wallet: walletOf("transactions", "txn_from_id")},
	{Name: "attachments", Record: "attachments", By: "id", Columns: "id, wallet_id, transaction_id, filename, content_type, size, created_at", Wallet: ownWallet},
	{Name: "duplicate_dismissals", Record: "duplicate_dismissals", By: "id", Columns: "id, wallet_id, txn_a_id, txn_b_id, created_at", Wallet: ownWallet},
}

// SQLName is the table in the database.
func (t Table) SQLName() string {
	if t.From != "" {
		return t.From
	}
	return t.Name
}

// scope is the condition for a row t to be user ?1's to see.
func (t Table) scope() string {
	switch {
	case t.Wallet == "":
		return t.Only
	case t.Only == "":
		return t.Wallet + ` IN ` + mine
	}
	return t.Wallet + ` IN ` + mine + ` AND ` + t.Only
}

// Querier is a database, or a transaction on one.
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// each calls f with every row of t that user may see and where admits, written
// as a JSON array of its columns. where may use ?2 and on, for args. An error
// names the table, and has nothing of the row.
func (t Table) each(ctx context.Context, q Querier, user int64, where string, args []any, f func(row []byte) error) (err error) {
	defer func() {
		if err != nil {
			err = fmt.Errorf("%s: %w", t.Name, err)
		}
	}()
	rows, err := q.QueryContext(ctx, `SELECT `+t.Columns+` FROM `+t.SQLName()+` t WHERE `+t.scope()+where, append([]any{user}, args...)...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	cols, err := rows.Columns()
	if err != nil {
		return err
	}
	vals, ptrs := make([]any, len(cols)), make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return err
		}
		row, err := encodeRow(vals)
		if err != nil {
			return err
		}
		if err := f(row); err != nil {
			return err
		}
	}
	return rows.Err()
}

// encodeRow writes a row down, to be sent and to be summed. Text that is not
// UTF-8 (an old import, a database edited by hand) is made so first, or the
// phone, which gets it as JSON, would never agree with the server again. Two
// names that are unique only by such bytes become one name: the phone keeps one
// of the two rows, and its sums differ until someone renames the other.
func encodeRow(vals []any) ([]byte, error) {
	for i, v := range vals {
		if b, ok := v.([]byte); ok {
			v, vals[i] = string(b), string(b)
		}
		if s, ok := v.(string); ok && !utf8.ValidString(s) {
			vals[i] = string([]rune(s))
		}
	}
	return json.Marshal(vals)
}

// Sum says what a table holds: how many rows, and a checksum of them all that
// does not depend on their order.
type Sum struct {
	Count int64  `json:"count"`
	Sum   string `json:"sum"`
}

// Sums sums every table of Tables over exactly the rows user is sent. On the
// server and on the phone's copy it gives the same, or the phone has drifted.
func Sums(ctx context.Context, q Querier, user int64) (map[string]Sum, error) {
	out := make(map[string]Sum, len(Tables))
	for _, t := range Tables {
		var n int64
		var sum uint64
		if err := t.each(ctx, q, user, "", nil, func(row []byte) error {
			h := sha256.Sum256(row)
			n++
			sum += binary.BigEndian.Uint64(h[:])
			return nil
		}); err != nil {
			return nil, err
		}
		out[t.Name] = Sum{n, fmt.Sprintf("%016x", sum)}
	}
	return out, nil
}
