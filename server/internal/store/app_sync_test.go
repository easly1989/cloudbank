package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

// What a phone and the server exchange (#981), tried on a phone that does what
// the API asks of one.

// syncShapes is what each appsync.Version was. Never change a line: an app
// that speaks it may be out there. Raise the version and add one.
var syncShapes = map[int]string{
	1: "beb5257e6579a42401beacb788dabe01295cee4a38a673ab3bdd9b6008a76df9",
}

func TestSyncVersionGoesUpWithTheShape(t *testing.T) {
	s := newTestStore(t)
	h := sha256.New()
	for _, tbl := range appsync.Tables {
		_, _ = fmt.Fprintf(h, "%+v\n", tbl)
		for _, col := range strings.Split(tbl.Columns, ", ") {
			_, _ = fmt.Fprintln(h, texts(t, s.Read(), `SELECT type || ' ' || "notnull" || ' ' || COALESCE(dflt_value, '-') FROM pragma_table_info(?) WHERE name = ?`, tbl.SQLName(), col))
		}
	}
	// How values are written down counts too: the two sides sum the same bytes.
	mustExec(t, s, `INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'x')`)
	mustExec(t, s, `INSERT INTO wallets (id, title) VALUES (1, 'x')`)
	mustExec(t, s, `INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 1)`)
	mustExec(t, s, `INSERT INTO currencies (id, wallet_id, iso_code, name, rate) VALUES
		(4503599627370497, 1, 'A', 'è<&>' || char(8232) || char(34), 0.1), (2, 1, 'B', CAST(X'41FFFE42' AS TEXT), 1e21), (3, 1, 'C', X'C3A8', 1)`)
	_, _ = fmt.Fprintln(h, sums(t, s, 1)["currencies"])
	if got := fmt.Sprintf("%x", h.Sum(nil)); got != syncShapes[appsync.Version] {
		t.Errorf("what is exchanged is no longer version %d: raise appsync.Version and add its line to syncShapes: %q", appsync.Version, got)
	}
}

func sums(t *testing.T, s *Store, user int64) map[string]appsync.Sum {
	t.Helper()
	out, err := appsync.Sums(t.Context(), s.Read(), user)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// testPhone is a phone's copy and what it keeps beside it.
type testPhone struct {
	t      *testing.T
	s      *Store
	user   int64
	cursor string
	// wallets are the last answer's.
	wallets []int64
	has     map[int64]bool   // wallets it has whole
	after   map[int64]string // wallets it is copying
	raw     bytes.Buffer     // everything it was sent
	pages   int
	loose   bool // takes values the schema's CHECKs refuse
}

func newTestPhone(t *testing.T, user int64) *testPhone {
	p := &testPhone{t: t, user: user}
	p.startOver()
	return p
}

// startOver deletes the whole copy.
func (p *testPhone) startOver() {
	p.t.Helper()
	p.s, p.cursor, p.wallets, p.has, p.after = newTestStore(p.t), "", nil, map[int64]bool{}, map[int64]string{}
}

// take does what the API says to do with an answer of changes, and says whether
// the phone goes on from it: without a wallet it was told of, it starts over.
func (p *testPhone) take(out appsync.Changes) bool {
	p.t.Helper()
	if len(minus(p.wallets, out.Wallets)) > 0 {
		p.startOver()
		return false
	}
	p.apply(out.Tables, out.Deleted, true)
	p.cursor, p.wallets = out.Cursor, out.Wallets
	return true
}

// apply puts an answer in the copy, in one transaction. people says that it has
// all of them.
func (p *testPhone) apply(tables map[string]json.RawMessage, deleted map[string][]int64, people bool) {
	p.t.Helper()
	ctx := p.t.Context()
	conn, err := p.s.Write().Conn(ctx)
	if err != nil {
		p.t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	exec := func(q string, args ...any) {
		p.t.Helper()
		if _, err := conn.ExecContext(ctx, q, args...); err != nil {
			p.t.Fatalf("phone of %d: %s: %v", p.user, q, err)
		}
	}
	exec(`PRAGMA foreign_keys = OFF`)
	exec(`PRAGMA ignore_check_constraints = ` + fmt.Sprint(p.loose))
	exec(`BEGIN`)
	rows := map[string][][]any{}
	for name, raw := range tables {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var list [][]any
		if err := dec.Decode(&list); err != nil {
			p.t.Fatal(err)
		}
		for _, r := range list {
			for i, v := range r {
				if n, ok := v.(json.Number); ok {
					if r[i], err = n.Int64(); err != nil {
						r[i], _ = n.Float64()
					}
				}
			}
		}
		rows[name] = list
	}
	if people {
		exec(`UPDATE users SET username = '#' || id`)
		exec(`DELETE FROM users WHERE id <> ?`, p.user)
		for _, r := range rows["users"] {
			exec(`INSERT INTO users (id, username, password_hash) VALUES (?, ?, '') ON CONFLICT (id) DO UPDATE SET username = excluded.username`, r...)
		}
	}
	for _, tbl := range appsync.Tables {
		if tbl.Wallet == "" {
			continue
		}
		ids := slices.Clone(deleted[tbl.Record])
		for _, r := range rows[tbl.Record] {
			ids = append(ids, r[0].(int64))
		}
		list, _ := json.Marshal(ids)
		exec(`DELETE FROM `+tbl.Name+` WHERE `+tbl.By+` IN (SELECT value FROM json_each(?))`, string(list))
	}
	for _, tbl := range appsync.Tables {
		cols, extra := tbl.Columns, ""
		if tbl.Name == "attachments" {
			cols, extra = cols+", storage_key", ", ''"
		}
		for _, r := range rows[tbl.Name] {
			switch {
			case tbl.Name == "user_profile":
				exec(`UPDATE users SET (`+cols+`) = (?`+strings.Repeat(", ?", len(r)-1)+`) WHERE id = ?`, append(r, p.user)...)
			case tbl.Wallet != "":
				exec(`INSERT OR REPLACE INTO `+tbl.Name+` (`+cols+`) VALUES (?`+strings.Repeat(", ?", len(r)-1)+extra+`)`, r...)
			}
		}
	}
	exec(`COMMIT`)
	exec(`PRAGMA foreign_keys = ON`)
}

func (p *testPhone) got(v any) {
	p.pages++
	if err := json.NewEncoder(&p.raw).Encode(v); err != nil {
		p.t.Fatal(err)
	}
}

// changes asks for all the changes there are, and returns the last answer.
func (p *testPhone) changes(svc *appsync.Service) (appsync.Changes, error) {
	p.t.Helper()
	for {
		out, err := svc.Changes(p.t.Context(), p.user, p.cursor, true)
		if err != nil {
			return out, err
		}
		p.got(out)
		if p.take(out) && !out.More {
			return out, nil
		}
	}
}

// copyPage takes the next page of a wallet, and says whether it was the last.
func (p *testPhone) copyPage(svc *appsync.Service, w int64) (bool, error) {
	p.t.Helper()
	out, err := svc.Copy(p.t.Context(), p.user, w, p.cursor, p.after[w])
	if err != nil {
		return false, err
	}
	p.got(out)
	p.apply(out.Tables, nil, false)
	p.cursor, p.after[w] = out.Cursor, out.Next
	if out.Next != "" {
		return false, nil
	}
	p.has[w] = true
	delete(p.after, w)
	return true, nil
}

// sync goes on until the phone has everything.
func (p *testPhone) sync(svc *appsync.Service) error {
	p.t.Helper()
	for {
		out, err := p.changes(svc)
		if err != nil {
			return err
		}
		copied := false
		for _, w := range out.Wallets {
			for last := p.has[w]; !last; copied = true {
				if last, err = p.copyPage(svc, w); errors.Is(err, appsync.ErrNotFound) {
					break // left meanwhile
				} else if err != nil {
					return err
				}
			}
		}
		if !copied {
			if mine := sums(p.t, p.s, p.user); !maps.Equal(mine, out.Checks) {
				p.t.Errorf("user %d: the sums differ\n  phone  %v\n  server %v", p.user, mine, out.Checks)
			}
			return nil
		}
	}
}

// same compares every table a phone gets with what its user can see on the
// server, by conditions of the test's own.
func (p *testPhone) same(srv *Store) {
	p.t.Helper()
	const mine = `(SELECT wallet_id FROM wallet_members WHERE user_id = %[1]d)`
	where := map[string]string{
		"user_profile": `id = %[1]d`, "wallets": `id IN ` + mine,
		"users":              `id = %[1]d OR id IN (SELECT user_id FROM wallet_members WHERE wallet_id IN ` + mine + `)`,
		"dashboard_pins":     `user_id = %[1]d AND wallet_id IN ` + mine,
		"exchange_rates":     `currency_id IN (SELECT id FROM currencies WHERE wallet_id IN ` + mine + `)`,
		"asset_valuations":   `account_id IN (SELECT id FROM accounts WHERE wallet_id IN ` + mine + `)`,
		"merged_import_refs": `account_id IN (SELECT id FROM accounts WHERE wallet_id IN ` + mine + `)`,
		"template_splits":    `template_id IN (SELECT id FROM templates WHERE wallet_id IN ` + mine + `)`,
		"assignment_tags":    `assignment_id IN (SELECT id FROM assignments WHERE wallet_id IN ` + mine + `)`,
		"goal_contributions": `goal_id IN (SELECT id FROM goals WHERE wallet_id IN ` + mine + `)`,
		"goal_repeats":       `goal_id IN (SELECT id FROM goals WHERE wallet_id IN ` + mine + `)`,
		"splits":             `transaction_id IN (SELECT id FROM transactions WHERE wallet_id IN ` + mine + `)`,
		"transaction_tags":   `transaction_id IN (SELECT id FROM transactions WHERE wallet_id IN ` + mine + `)`,
		"transfers":          `txn_from_id IN (SELECT id FROM transactions WHERE wallet_id IN ` + mine + `)`,
	}
	for _, tbl := range appsync.Tables {
		cond, ok := where[tbl.Name]
		if !ok {
			cond = `wallet_id IN ` + mine
		}
		cols := strings.Split(tbl.Columns, ", ")
		want := rowsOf(p.t, srv, tbl.SQLName()+` WHERE `+fmt.Sprintf(cond, p.user), cols)
		// All the phone has, not only what its user can see of it.
		all := tbl.Name
		if tbl.SQLName() == "users" {
			all = `users WHERE ` + fmt.Sprintf(cond, p.user)
		}
		if got := rowsOf(p.t, p.s, all, cols); !slices.Equal(got, want) {
			p.t.Errorf("user %d, %s: the phone has %d rows, the server %d\n  only on the phone  %.600v\n  only on the server %.600v", p.user, tbl.Name, len(got), len(want), minus(got, want), minus(want, got))
		}
	}
	if n := number(p.t, p.s, `SELECT COUNT(*) FROM users`); n != number(p.t, srv, fmt.Sprintf(`SELECT COUNT(*) FROM users WHERE `+where["users"], p.user)) {
		p.t.Errorf("user %d: the phone knows %d people", p.user, n)
	}
	// The one reference that can leave what a phone gets: whoever entered a
	// transaction and left the wallet since. The phone needs a nameless row.
	if bad := texts(p.t, p.s.Read(), `SELECT DISTINCT "table" || ' to ' || parent FROM pragma_foreign_key_check`); len(bad) > 0 && !slices.Equal(bad, []string{"transactions to users"}) {
		p.t.Errorf("user %d: dangling references: %v", p.user, bad)
	}
}

func minus[T comparable](a, b []T) []T {
	in := map[T]bool{}
	for _, x := range b {
		in[x] = true
	}
	return slices.DeleteFunc(slices.Clone(a), func(x T) bool { return in[x] })
}

// newSyncServer has wallet 1, shared by users 1 and 2, wallet 2 of user 2 alone
// and wallet 3 of user 1 alone, and records changes. Wallet 1 takes some pages.
func newSyncServer(t *testing.T) *Store {
	t.Helper()
	s := newSeededStore(t)
	seedWallet(t, s, 2)
	seedWallet(t, s, 3)
	for _, q := range []string{
		`DELETE FROM wallet_members WHERE (wallet_id, user_id) IN ((2, 1), (3, 2))`,
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
			INSERT INTO transactions (wallet_id, account_id, date, amount, memo, created_by) SELECT 1, 101, '2026-12-05', -i, hex(randomblob(1700)), 2 FROM n`,
		`INSERT INTO linked_phones (id, user_id, name, credential_hash, created_at, last_seen_at) VALUES (1, 1, 'x', 'a', '', ''), (2, 2, 'x', 'b', '', '')`,
	} {
		mustExec(t, s, q)
	}
	return s
}

func newSyncService(s *Store) *appsync.Service { return appsync.NewService(s.Read()) }

func mustSync(t *testing.T, s *Store, phones ...*testPhone) {
	t.Helper()
	for _, p := range phones {
		if err := p.sync(newSyncService(s)); err != nil {
			t.Fatalf("user %d: %v", p.user, err)
		}
		p.same(s)
	}
}

func TestFirstCopyAndChangesWhileSomeoneWrites(t *testing.T) {
	s := newSyncServer(t)
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan int)
	go func() {
		n := 0
		defer func() { done <- n }()
		r := rand.New(rand.NewPCG(1, 2))
		for ; ctx.Err() == nil; n++ {
			w := 1 + r.IntN(3)
			base := w * 100
			// One large row in five: the others keep the copy at several pages,
			// however long the phones take.
			large := func() int { return 306 + 5*r.IntN(200) }
			for _, q := range []string{
				fmt.Sprintf(`UPDATE transactions SET memo = 'n%d', amount = amount - 1 WHERE id = %d`, n, large()),
				fmt.Sprintf(`DELETE FROM transactions WHERE id = %d`, large()),
				fmt.Sprintf(`INSERT INTO transactions (wallet_id, account_id, date, amount, memo) VALUES (%d, %d, '2026-12-06', 5, 'new %d')`, w, base+1, n),
				`INSERT INTO splits (transaction_id, category_id, amount) SELECT MAX(id), NULL, 5 FROM transactions`,
				fmt.Sprintf(`INSERT INTO payees (wallet_id, name) VALUES (%d, 'p%d')`, w, n),
				// Two names change places: a page can bring one before the other goes.
				fmt.Sprintf(`UPDATE payees SET name = 'swap' WHERE id = %d`, base+1),
				fmt.Sprintf(`UPDATE payees SET name = 'Market' WHERE id = %d`, base+2),
				fmt.Sprintf(`UPDATE payees SET name = 'Landlord' WHERE id = %d`, base+1),
				fmt.Sprintf(`UPDATE payees SET name = 'swap' WHERE id = %d`, base+2),
				fmt.Sprintf(`UPDATE payees SET name = 'Market' WHERE id = %d`, base+1),
				fmt.Sprintf(`UPDATE payees SET name = 'Landlord' WHERE id = %d`, base+2),
				fmt.Sprintf(`INSERT INTO goal_contributions (goal_id, date, amount) VALUES (%d, '2026-12-07', %d)`, base+1, n),
				fmt.Sprintf(`UPDATE users SET preferences = '{"n":%d}', preferences_rev = preferences_rev + 1 WHERE id = %d`, n, 1+r.IntN(2)),
			} {
				if _, err := s.Write().Exec(q); err != nil {
					t.Errorf("%s: %v", q, err)
					return
				}
			}
			if n == 5 { // a cascade, and rows put back under their ids
				for _, q := range []string{
					`DELETE FROM goals WHERE id = 102`, `DELETE FROM accounts WHERE id = 102`, `DELETE FROM categories WHERE id = 101`,
					`DELETE FROM transactions WHERE id = 105`,
					`INSERT INTO transactions (id, wallet_id, account_id, date, amount) VALUES (105, 1, 101, '2026-12-04', -500)`,
				} {
					if _, err := s.Write().Exec(q); err != nil {
						t.Errorf("%s: %v", q, err)
					}
				}
			}
		}
	}()
	one, two := newTestPhone(t, 1), newTestPhone(t, 2)
	for _, p := range []*testPhone{one, two, one, two} {
		// A phone never catches up with someone who never stops, but each round
		// brings it to where that round began.
		if _, err := p.changes(newSyncService(s)); err != nil {
			t.Error(err)
		}
		for _, w := range []int64{1, p.user%2 + 2} {
			for last := p.has[w]; !last; {
				var err error
				if last, err = p.copyPage(newSyncService(s), w); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	stop()
	if n := <-done; n < 10 {
		t.Errorf("only %d rounds of writes while the phones copied", n)
	}
	if one.pages < 6 { // at least three for wallet 1, one for 3, and changes twice
		t.Errorf("the copy took %d answers: too few to have been interrupted", one.pages)
	}
	mustSync(t, s, one, two)
}

func TestJoiningAndLeavingAWallet(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	one, two := newTestPhone(t, 1), newTestPhone(t, 2)
	mustSync(t, s, one, two)
	if one.has[2] || !one.has[1] || !one.has[3] || !two.has[2] || two.has[3] {
		t.Fatalf("user 1 has %v, user 2 has %v", one.has, two.has)
	}
	for _, step := range []string{
		`INSERT INTO wallet_members (wallet_id, user_id) VALUES (2, 1)`,
		`INSERT INTO dashboard_pins (wallet_id, user_id, kind, report, created_at) VALUES (2, 1, 'report', 'mine', 'c')`,
		`DELETE FROM wallet_members WHERE wallet_id = 1 AND user_id = 2`,
		// Out and in between two syncs: the pins are gone, the rest is there.
		`DELETE FROM wallet_members WHERE wallet_id = 2 AND user_id = 1; INSERT INTO wallet_members (wallet_id, user_id) VALUES (2, 1)`,
		`DELETE FROM wallet_members WHERE wallet_id = 2 AND user_id = 1; UPDATE payees SET name = 'after' WHERE wallet_id = 2 AND id = 201`,
		`INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 2)`,
		`UPDATE users SET username = 'bobby' WHERE id = 2`,
		`DELETE FROM wallets WHERE id = 1`,
		`DELETE FROM users WHERE id = 2`,
	} {
		mustExec(t, s, step)
		mustSync(t, s, one)
		if !strings.Contains(step, "FROM users") {
			mustSync(t, s, two)
		}
	}
	if len(one.has) != 1 {
		t.Errorf("user 1 still has %v", one.has)
	}
}

// Someone joins, their phone gets changes of the wallet but no copy of it, and
// they leave: what those changes brought names no wallet, and has to go too.
func TestLeavingAWalletNeverCopied(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	p := newTestPhone(t, 1)
	mustSync(t, s, p)
	for _, step := range []string{
		`INSERT INTO wallet_members (wallet_id, user_id) VALUES (2, 1)`,
		`UPDATE goal_contributions SET amount = 11 WHERE id = 201`,
		`DELETE FROM wallet_members WHERE wallet_id = 2 AND user_id = 1`,
		`DELETE FROM goal_contributions WHERE id = 201`,
		`INSERT INTO wallet_members (wallet_id, user_id) VALUES (2, 1)`,
	} {
		mustExec(t, s, step)
		if _, err := p.changes(newSyncService(s)); err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(step, "UPDATE") && number(t, p.s, `SELECT COUNT(*) FROM goal_contributions WHERE id = 201`) != 1 {
			t.Fatal("the phone did not get the change of a wallet it has not copied")
		}
	}
	mustSync(t, s, p)
}

// Ids of rows deleted in a wallet that is not the user's do not reach them, not
// even through a cascade that takes the way to the wallet first.
func TestDeletedRowsOfOtherWalletsAreNotTold(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	one, two := newTestPhone(t, 1), newTestPhone(t, 2)
	mustSync(t, s, one, two)
	mustExec(t, s, `DELETE FROM goals WHERE wallet_id = 2`)
	mustExec(t, s, `DELETE FROM transactions WHERE wallet_id = 2`)
	out, err := two.changes(newSyncService(s))
	if err != nil || len(out.Deleted["goal_contributions"]) != 2 || len(out.Deleted["transfers"]) != 1 {
		t.Errorf("user 2 is told %v (%v)", out.Deleted, err)
	}
	for _, q := range []string{`UPDATE payees SET name = 'x' WHERE id = 201`, `DELETE FROM wallets WHERE id = 2`} {
		mustExec(t, s, q)
		if out, err = one.changes(newSyncService(s)); err != nil || len(out.Deleted) != 0 || len(out.Tables) != 1 {
			t.Errorf("user 1 is told %v, %v (%v)", out.Deleted, out.Tables, err)
		}
	}
	// One made and gone since is told: an undo puts rows back under their ids.
	mustExec(t, s, `INSERT INTO payees (id, wallet_id, name) VALUES (190, 1, 'Brief')`)
	mustExec(t, s, `DELETE FROM payees WHERE id = 190`)
	if out, err = one.changes(newSyncService(s)); err != nil || !slices.Equal(out.Deleted["payees"], []int64{190}) {
		t.Errorf("user 1 is told %v (%v)", out.Deleted, err)
	}
}

// reopen starts the server again, on a database file put in a new place.
func reopen(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func backUp(t *testing.T, s *Store) string {
	t.Helper()
	dir := t.TempDir()
	if err := s.Backup(t.Context(), filepath.Join(dir, "cloudbank.db")); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestInterruptedCopyGoesOn(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	p := newTestPhone(t, 1)
	if _, err := p.changes(newSyncService(s)); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if last, err := p.copyPage(newSyncService(s), 1); err != nil || last {
			t.Fatalf("last %v, %v", last, err)
		}
	}
	mustExec(t, s, `UPDATE payees SET name = 'Changed' WHERE id = 101`)     // in a page it has
	mustExec(t, s, `UPDATE transactions SET memo = 'changed' WHERE id = 1`) // no such row
	mustExec(t, s, `DELETE FROM transactions WHERE id IN (101, 310, 1300)`) // on both sides
	mustExec(t, s, `UPDATE transactions SET amount = 7 WHERE id IN (103, 1301)`)
	// The server is updated and starts again: no reason to start over.
	s = reopen(t, filepath.Dir(s.path))
	from := p.after[1]
	mustSync(t, s, p)
	if n := strings.Count(p.raw.String(), "[400,1,101,"); from == "" || n != 1 {
		t.Errorf("went on from %q, and sent a row of the first pages %d times", from, n)
	}
}

func TestRestoredBackupAsksForAFullCopy(t *testing.T) {
	t.Parallel()
	refused := func(when string, s *Store, p *testPhone) {
		t.Helper()
		if _, err := newSyncService(s).Changes(t.Context(), p.user, p.cursor, false); !errors.Is(err, appsync.ErrFullCopy) {
			t.Errorf("%s: changes answered %v", when, err)
		}
		if _, err := newSyncService(s).Copy(t.Context(), p.user, 1, p.cursor, ""); !errors.Is(err, appsync.ErrFullCopy) {
			t.Errorf("%s: copy answered %v", when, err)
		}
	}
	s := newSyncServer(t)
	behind, ahead, copying := newTestPhone(t, 1), newTestPhone(t, 1), newTestPhone(t, 1)
	mustSync(t, s, behind)
	if _, err := copying.changes(newSyncService(s)); err != nil {
		t.Fatal(err)
	}
	mustExec(t, s, `UPDATE payees SET name = 'before' WHERE id = 101`)
	backup := backUp(t, s)
	mustExec(t, s, `INSERT INTO payees (id, wallet_id, name) VALUES (150, 1, 'lost')`)
	mustSync(t, s, ahead)
	// Its changes start before the backup, but it has a row from after it.
	if _, err := copying.copyPage(newSyncService(s), 1); err != nil {
		t.Fatal(err)
	}

	restored := reopen(t, backup)
	refused("right after", restored, ahead)
	refused("right after, in a copy", restored, copying)
	// The counter gets to the same number, and past it, with other rows.
	for i := range 5 {
		mustExec(t, restored, `INSERT INTO payees (wallet_id, name) VALUES (1, ?)`, fmt.Sprint("other ", i))
		refused("later", restored, ahead)
		refused("later, in a copy", restored, copying)
	}
	if a, b := number(t, restored, `SELECT seq FROM sync_state`), number(t, s, `SELECT seq FROM sync_state`); a <= b {
		t.Fatalf("the restored counter is at %d, the lost one at %d", a, b)
	}
	mustSync(t, restored, behind) // it was not past the backup
	mustSync(t, restored, newTestPhone(t, 1))

	refused("another database", newSyncServer(t), ahead)

	// It has a row this server never had: it starts over, or keeps it for good.
	ahead.startOver()
	mustSync(t, restored, ahead)

	mustExec(t, restored, `UPDATE linked_phones SET unlinked_at = 'now'`)
	mustExec(t, restored, `UPDATE payees SET name = 'not recorded' WHERE id = 101`)
	mustExec(t, restored, `INSERT INTO linked_phones (id, user_id, name, credential_hash, created_at, last_seen_at) VALUES (9, 1, 'x', 'c', '', '')`)
	refused("after a gap in the recording", restored, behind)

	v := fmt.Sprint(appsync.Version)
	for _, bad := range []string{"x", v, "a:a:1:1", v + ":a:b:c", v + ":a:2:1", v + ":a:-1:1", v + ":a:1:2:3"} {
		if _, err := newSyncService(restored).Changes(t.Context(), 1, bad, false); !errors.Is(err, appsync.ErrInvalid) {
			t.Errorf("cursor %q: %v", bad, err)
		}
	}
}

func TestACursorIsOfOneVersion(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	svc := newSyncService(s)
	out, err := svc.Changes(t.Context(), 1, "", false)
	if err != nil {
		t.Fatal(err)
	}
	_, rest, _ := strings.Cut(out.Cursor, ":")
	for _, cursor := range []string{fmt.Sprint(appsync.Version-1, ":", rest), fmt.Sprint(appsync.Version+1, ":", rest), fmt.Sprint(appsync.Version+1, ":written another way")} {
		if _, err := svc.Changes(t.Context(), 1, cursor, false); !errors.Is(err, appsync.ErrFullCopy) {
			t.Errorf("changes since %q: %v", cursor, err)
		}
		if _, err := svc.Copy(t.Context(), 1, 1, cursor, ""); !errors.Is(err, appsync.ErrFullCopy) {
			t.Errorf("copy with %q: %v", cursor, err)
		}
	}
}

// plant writes a mark that names its table and column in every text column of
// the rows of a table that where picks, whatever the column takes.
func plant(t *testing.T, c *sql.Conn, table, where string) {
	t.Helper()
	rows, err := c.QueryContext(t.Context(), `SELECT name FROM pragma_table_info(?) WHERE type IN ('TEXT', 'BLOB')`, table)
	if err != nil {
		t.Fatal(err)
	}
	var cols []string
	for rows.Next() {
		var col string
		if err := rows.Scan(&col); err != nil {
			t.Fatal(err)
		}
		cols = append(cols, col)
	}
	_ = rows.Close()
	for _, col := range cols {
		if _, err := c.ExecContext(t.Context(), fmt.Sprintf(`UPDATE %[1]s SET %[2]s = 'MARK.%[1]s.%[2]s.' || rowid || '.' WHERE %[3]s`, table, col, where)); err != nil {
			t.Fatalf("%s.%s: %v", table, col, err)
		}
	}
}

// Nothing that is not the user's reaches them: every text of another wallet, of
// another member, and of every table and column no phone gets is marked, and
// the marks are looked for in all that is sent.
func TestNothingOfAnyoneElseIsSent(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	one, two := newTestPhone(t, 1), newTestPhone(t, 2)
	mustSync(t, s, one) // so that the marks come as changes too
	c, err := s.Write().Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`PRAGMA foreign_keys = OFF`, `PRAGMA ignore_check_constraints = ON`} {
		if _, err := c.ExecContext(t.Context(), q); err != nil {
			t.Fatal(err)
		}
	}
	for table := range uncaptured {
		switch table {
		case "schema_migrations", "sqlite_sequence", "sync_state", "sync_changes", "sync_epochs", "data_revision":
			continue
		}
		// One row that says it is user 1's, and wallet 1's.
		var cols, vals []string
		rows, err := c.QueryContext(t.Context(), `SELECT name, type FROM pragma_table_info(?)`, table)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var name, typ string
			if err := rows.Scan(&name, &typ); err != nil {
				t.Fatal(err)
			}
			cols = append(cols, name)
			vals = append(vals, map[bool]string{true: `'x'`, false: `1`}[typ == "TEXT" || typ == "BLOB"])
		}
		_ = rows.Close()
		if table == "linked_phones" { // has rows already, which keep the recording on
			if _, err := c.ExecContext(t.Context(), `UPDATE linked_phones SET name = 'MARK.', credential_hash = 'MARK.' || id`); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if _, err := c.ExecContext(t.Context(), `INSERT OR REPLACE INTO `+table+` (`+strings.Join(cols, ", ")+`) VALUES (`+strings.Join(vals, ", ")+`)`); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
		plant(t, c, table, `1`)
	}
	want := []string{}
	for _, tbl := range appsync.Tables {
		if tbl.Wallet == "" {
			continue
		}
		plant(t, c, tbl.Name, `rowid IN (SELECT t.rowid FROM `+tbl.Name+` t WHERE `+tbl.Wallet+` = 2)`)
		for _, col := range strings.Split(tbl.Columns, ", ") {
			if texts(t, s.Read(), `SELECT type FROM pragma_table_info(?) WHERE name = ?`, tbl.Name, col)[0] == "TEXT" {
				want = append(want, tbl.Name+"."+col)
			}
		}
	}
	plant(t, c, "dashboard_pins", `user_id = 2`)
	if _, err := c.ExecContext(t.Context(), `UPDATE attachments SET storage_key = 'MARK.attachments.storage_key.'`); err != nil {
		t.Fatal(err)
	}
	for user := 1; user <= 2; user++ { // all but the name, and what is one's own to have
		plant(t, c, "users", fmt.Sprintf(`id = %d`, user))
		if _, err := c.ExecContext(t.Context(), `UPDATE users SET username = 'name' || id WHERE id = ?`, user); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := c.ExecContext(t.Context(), `UPDATE users SET email = 'own', locale = 'en', theme = 'own', preferences = 'own' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	_ = c.Close()

	fresh := newTestPhone(t, 1)
	two.loose = true
	mustSync(t, s, one, fresh, two)
	for name, p := range map[string]*testPhone{"with a copy already": one, "new": fresh} {
		if raw := p.raw.String(); strings.Contains(raw, "MARK.") {
			i := strings.Index(raw, "MARK.")
			t.Errorf("user 1's phone, %s, was sent %.80s", name, raw[i:])
		} else if !strings.Contains(raw, "name2") || !strings.Contains(raw, "own") {
			t.Errorf("user 1's phone, %s, was not sent the other member's name, or its user's own profile", name)
		}
	}
	// The marks are there to be found: user 2 gets every one that is theirs.
	raw := two.raw.String()
	for _, col := range append(want, "users.email", "users.preferences") {
		if !strings.Contains(raw, "MARK."+col+".") {
			t.Errorf("user 2 was not sent %s", col)
		}
	}
	for _, col := range []string{"users.password_hash", "users.totp_secret", "attachments.storage_key"} {
		if strings.Contains(raw, "MARK."+col) {
			t.Errorf("user 2 was sent %s", col)
		}
	}
}

// A page is bounded in rows, deleted ones too, and one record that is larger
// than a page still goes.
func TestPagesAreBounded(t *testing.T) {
	t.Parallel()
	s := newSyncServer(t)
	p := newTestPhone(t, 1)
	mustSync(t, s, p)
	mustExec(t, s, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000) INSERT INTO tags (wallet_id, name) SELECT 1, 't' || i FROM n`)
	mustExec(t, s, `DELETE FROM tags WHERE name LIKE 't%' AND id > 1000 AND wallet_id = 1`)
	mustExec(t, s, `UPDATE payees SET name = hex(zeroblob(900000)) WHERE id = 101`)
	mustExec(t, s, `UPDATE payees SET name = 'z' WHERE id = 102`)
	var sizes []int
	for svc := newSyncService(s); ; {
		out, err := svc.Changes(t.Context(), 1, p.cursor, false)
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, ids := range out.Deleted {
			n += len(ids)
		}
		for name, raw := range out.Tables {
			var rows []json.RawMessage
			if err := json.Unmarshal(raw, &rows); err != nil {
				t.Fatal(err)
			}
			n += len(rows)
			if len(raw) > 1<<20 && len(rows) > 1 {
				t.Errorf("%d rows of %s are %d bytes", len(rows), name, len(raw))
			}
		}
		sizes = append(sizes, n)
		if p.take(out); !out.More {
			break
		}
	}
	if len(sizes) < 3 || slices.Max(sizes) > 10_010 {
		t.Errorf("pages of %v rows", sizes)
	}
	mustSync(t, s, p)
}
