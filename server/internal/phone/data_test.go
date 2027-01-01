//go:build android || phone

package phone

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// raw opens a database file as it is: no migration, no new row.
func raw(t testing.TB, path string) *sql.DB {
	t.Helper()
	d, err := sql.Open("sqlite_c", "file:"+path+"?_busy_timeout=5000")
	if err != nil {
		t.Fatal(err)
	}
	d.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func exec(t testing.TB, d *sql.DB, queries ...string) {
	t.Helper()
	for _, q := range queries {
		if _, err := d.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

func list(t testing.TB, d *sql.DB, query string, args ...any) []string {
	t.Helper()
	rows, err := d.Query(query, args...)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// checked has the values that a CHECK or a meaning asks for, where fill's own
// would not do.
var checked = map[string]string{
	"users.is_admin": `0`, "users.username": `'phone'`, "transactions.date": `'2026-12-24'`, "transactions.payee_id": `1`, "attachments.storage_key": `'` + key(1) + `'`, "attachments.size": `102400`,
	"dashboard_pins.kind": `'goal'`, "dashboard_pins.goal_id": `1`, "goal_repeats.unit": `'day'`,
	"wallets.title": `'Casa è 100% "mia" €'`,
}

func key(n int) string { return fmt.Sprintf("%032x", n) }

func attachmentRow(n, size int) string {
	return fmt.Sprintf(`INSERT INTO attachments (id, wallet_id, transaction_id, filename, size, storage_key) VALUES (%d, 1, 1, 'b', %d, '%s')`, n, size, key(n))
}

// fill puts a row with id 1 in every table that has none, so that each foreign
// key finds its row, and says which tables stayed empty.
func fill(t testing.TB, d *sql.DB) {
	t.Helper()
	exec(t, d, `PRAGMA foreign_keys = OFF`)
	for _, table := range list(t, d, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\' ORDER BY name`) {
		if list(t, d, `SELECT COUNT(*) FROM `+table)[0] != "0" {
			continue
		}
		var names, values []string
		for _, col := range list(t, d, `SELECT name || '|' || type FROM pragma_table_info(?) WHERE pk > 0 OR ("notnull" AND dflt_value IS NULL) OR ? || '.' || name IN
			(SELECT value FROM json_each(?))`, table, table, jsonKeys(checked)) {
			name, kind, _ := strings.Cut(col, "|")
			value := map[string]string{"INTEGER": `1`, "REAL": `1.0837`, "BLOB": `x'00ff'`}[kind]
			if value == "" {
				value = `'1'`
			}
			if v, ok := checked[table+"."+name]; ok {
				value = v
			}
			names, values = append(names, name), append(values, value)
		}
		exec(t, d, fmt.Sprintf(`INSERT INTO %s (%s) VALUES (%s)`, table, strings.Join(names, ", "), strings.Join(values, ", ")))
	}
	exec(t, d, `PRAGMA foreign_keys = ON`)
	if bad := list(t, d, `SELECT "table" || ' to ' || parent FROM pragma_foreign_key_check`); len(bad) > 0 {
		t.Fatalf("rows without their parent: %v", bad)
	}
}

func jsonKeys(m map[string]string) string {
	return `["` + strings.Join(slices.Collect(maps.Keys(m)), `","`) + `"]`
}

// phoneData makes a data folder with a row in every table and two attachments,
// one of them large enough to be written in pieces. name tells it from another.
func phoneData(t testing.TB, dir, name string) {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	fill(t, st.Write())
	exec(t, st.Write(), `UPDATE payees SET name = '`+name+`'`,
		`INSERT INTO instance_settings VALUES ('`+remindedKey+`', '1')`, // as a restore leaves it
		attachmentRow(2, len(name)))
	big := make([]byte, 100<<10)
	_, _ = rand.Read(big)
	if err := os.MkdirAll(filepath.Join(dir, "attachments", "1"), 0o750); err != nil {
		t.Fatal(err)
	}
	for n, data := range map[int][]byte{1: big, 2: []byte(name)} {
		if err := os.WriteFile(filepath.Join(dir, "attachments", "1", key(n)), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
}

// dump is every row of every table and every attachment.
func dump(t testing.TB, dir string) map[string]string {
	t.Helper()
	d := raw(t, filepath.Join(dir, dbName))
	defer func() { _ = d.Close() }()
	if got := list(t, d, `PRAGMA integrity_check`); !slices.Equal(got, []string{"ok"}) {
		t.Fatalf("integrity check: %v", got)
	}
	out := map[string]string{}
	for _, table := range list(t, d, `SELECT name FROM sqlite_master WHERE type = 'table'`) {
		if table == "sync_epochs" { // each opening adds one
			continue
		}
		cols := strings.Join(list(t, d, `SELECT name FROM pragma_table_info(?)`, table), `) || '|' || quote(`)
		out[table] = strings.Join(list(t, d, `SELECT quote(`+cols+`) AS r FROM `+table+` ORDER BY r`), "\n")
	}
	err := filepath.WalkDir(filepath.Join(dir, "attachments"), func(path string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		out["attachments/"+filepath.Base(filepath.Dir(path))+"/"+e.Name()] = string(data)
		return err
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	return out
}

func differences(want, got map[string]string) []string {
	var out []string
	for k := range want {
		if want[k] != got[k] {
			out = append(out, k)
		}
	}
	for k := range got {
		if _, ok := want[k]; !ok {
			out = append(out, k+" is new")
		}
	}
	slices.Sort(out)
	return out
}

// begin is a start of the server, up to where it answers.
func begin(t testing.TB, dir string) (*Data, *store.Store, error) {
	t.Helper()
	d := NewData(dir)
	st, err := begun(d)
	if err == nil {
		t.Cleanup(func() { _ = st.Close() })
	}
	return d, st, err
}

func begun(d *Data) (*store.Store, error) {
	if err := d.Recover(); err != nil {
		return nil, err
	}
	st, err := store.Open(d.dir)
	if err != nil {
		return nil, err
	}
	d.Store, d.Version = st, "3.22.0"
	if err := d.Confirm(); err != nil {
		return nil, errors.Join(err, st.Close())
	}
	return st, nil
}

func mustBegin(t testing.TB, dir string) (*Data, *store.Store) {
	t.Helper()
	d, st, err := begin(t, dir)
	if err != nil {
		t.Fatal(err)
	}
	return d, st
}

// backedUp returns the zip of a folder's data.
func backedUp(t testing.TB, dir string) []byte {
	t.Helper()
	d, st := mustBegin(t, dir)
	defer func() { _ = st.Close() }()
	if _, err := d.Backup(t.Context()); err != nil {
		t.Fatal(err)
	}
	file, err := os.ReadFile(d.path(BackupFile))
	if err != nil {
		t.Fatal(err)
	}
	return file
}

type entry struct {
	zip.FileHeader
	data []byte
}

func entries(t testing.TB, file []byte) []entry {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}
	var out []entry
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, entry{zip.FileHeader{Name: f.Name, Method: f.Method}, data})
	}
	return out
}

func zipped(t testing.TB, all []entry) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for i := range all {
		w, err := z.CreateHeader(&all[i].FileHeader)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(all[i].data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func named(name, data string) entry {
	return entry{zip.FileHeader{Name: name, Method: zip.Deflate}, []byte(data)}
}

func code(err error) string {
	if err == nil {
		return ""
	}
	_, c := codeOf(err)
	return c
}

func TestBackupComesBackWhole(t *testing.T) {
	from, to := t.TempDir(), t.TempDir()
	phoneData(t, from, "Panificio Rossi")
	want := dump(t, from)
	for name, rows := range want {
		if rows == "" && name != "sqlite_sequence" {
			t.Errorf("nothing in %s to compare", name)
		}
	}
	d, st := mustBegin(t, from)
	// The last write is still in the WAL.
	exec(t, st.Write(), `UPDATE wallets SET owner_name = 'last'`)
	made, err := d.Backup(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if made.Attachments != 2 || made.Missing != 0 || made.Version != "3.22.0" || len(made.Wallets) != 1 || made.Wallets[0].Transactions != 1 ||
		made.Last == nil || made.Last.Payee != "Panificio Rossi" || made.Last.Date != "2026-12-24" {
		t.Errorf("backup = %+v, last %+v", made, made.Last)
	}
	file, err := os.ReadFile(d.path(BackupFile))
	if err != nil || int64(len(file)) != made.Size {
		t.Fatalf("%d bytes, %v; want %d", len(file), err, made.Size)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	want = dump(t, from)

	// On an empty server.
	d, st = mustBegin(t, to)
	seen, err := d.Stage(t.Context(), bytes.NewReader(file))
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprintf("%+v %+v", seen.Wallets, *seen.Last) != fmt.Sprintf("%+v %+v", made.Wallets, *made.Last) ||
		seen.CreatedAt != made.CreatedAt || seen.Size != made.Size || seen.Attachments != 2 || seen.Version != made.Version {
		t.Errorf("checked = %+v, made = %+v", seen, made)
	}
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-d.Restart:
	default:
		t.Error("the server is not told to start again")
	}
	// Nothing may touch what waits.
	if _, err := d.Stage(t.Context(), bytes.NewReader(file)); code(err) != "restarting" {
		t.Errorf("another file meanwhile: %v", err)
	}
	if err := d.Discard(); code(err) != "restarting" {
		t.Errorf("discard meanwhile: %v", err)
	}
	_ = st.Close()

	_, st = mustBegin(t, to)
	_ = st.Close()
	if diff := differences(want, dump(t, to)); len(diff) > 0 {
		t.Errorf("not the same: %v", diff)
	}
	if left := names(t, filepath.Join(to, "restore")); !slices.Equal(left, []string{found, "done"}) {
		t.Errorf("left in restore/: %v", left)
	}
}

// What is in the bell of a backup was told long ago: no reminder repeats it.
func TestARestoreBringsNoOldReminders(t *testing.T) {
	from, to := t.TempDir(), t.TempDir()
	phoneData(t, from, "Panificio Rossi")
	_, st := mustBegin(t, from)
	exec(t, st.Write(), `INSERT INTO notifications (id, user_id, kind, title, body, url) VALUES (7, 1, 'bills', 'Bills due', '', '')`)
	exec(t, st.Write(), `UPDATE instance_settings SET value = '99' WHERE key = '`+remindedKey+`'`) // no app has written that
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	file := backedUp(t, from)
	d, st := mustBegin(t, to)
	if _, err := d.Stage(t.Context(), bytes.NewReader(file)); err != nil {
		t.Fatal(err)
	}
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	_, st = mustBegin(t, to)
	mark := `SELECT value FROM instance_settings WHERE key = '` + remindedKey + `'`
	if got := list(t, st.Read(), mark); !slices.Equal(got, []string{"7"}) {
		t.Errorf("reminded up to %v, want 7", got)
	}
	// It never goes back, nor beyond what there is.
	for upTo, want := range map[int64]string{3: "7", 99: "7"} {
		if err := reminded(t.Context(), db.New(st.Write()), upTo); err != nil {
			t.Fatal(err)
		}
		if got := list(t, st.Read(), mark); !slices.Equal(got, []string{want}) {
			t.Errorf("after %d: %v, want %s", upTo, got, want)
		}
	}
}

func names(t testing.TB, dir string) []string {
	t.Helper()
	all, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range all {
		out = append(out, e.Name())
	}
	return out
}

// A restore winds the revisions back, and other changes bring them to the same
// numbers again. That is not the data of the backup from before.
func TestTheStateIsAnotherAfterEachRestore(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "one")
	file := backedUp(t, dir)
	d, st := mustBegin(t, dir)
	seen := map[string]string{} // by how the state begins
	backup := func(change string) string {
		t.Helper()
		exec(t, st.Write(), `UPDATE wallets SET owner_name = '`+change+`'`)
		made, err := d.Backup(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if now, err := d.state(t.Context(), st.Read()); err != nil || now != made.State {
			t.Errorf("the state is %s, %v; the backup has %s", now, err, made.State)
		}
		return made.State
	}
	start, counters, _ := strings.Cut(backup("before"), "-")
	seen[start] = "before"
	for i, killed := range []bool{false, true, false} {
		if _, err := d.Stage(t.Context(), bytes.NewReader(file)); err != nil {
			t.Fatal(err)
		}
		if err := d.Apply(); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Backup(t.Context()); code(err) != "restarting" {
			t.Errorf("a backup while the restore waits = %v", err)
		}
		if err := st.Close(); err != nil {
			t.Fatal(err)
		}
		if killed { // after the data is in its place, before Confirm
			if err := NewData(dir).Recover(); err != nil {
				t.Fatal(err)
			}
		}
		d, st = mustBegin(t, dir)
		start, now, _ := strings.Cut(backup(fmt.Sprint("after ", i)), "-")
		if now != counters {
			t.Fatalf("the revisions are %s, not %s: this test shows nothing", now, counters)
		}
		if was, ok := seen[start]; ok {
			t.Errorf("restore %d: the state begins with %q, as %s", i+1, start, was)
		}
		seen[start] = fmt.Sprint("restore ", i+1)
	}
	if left, err := d.restores(); len(left) != 1 {
		t.Errorf("names of restores: %v, %v", left, err)
	}
}

// The first copy of the database takes as much space as the database with its WAL.
func TestAFullPhoneIsSeenBeforeAnythingIsWritten(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "one")
	d, st := mustBegin(t, dir)
	exec(t, st.Write(), `UPDATE wallets SET owner_name = 'in the WAL'`)
	least := int64(0)
	for _, name := range []string{dbName, dbName + "-wal"} {
		info, err := os.Stat(d.path(name))
		if err != nil || info.Size() == 0 {
			t.Fatalf("%s: %v", name, err)
		}
		least += info.Size()
	}
	d.room = func(work string, size int64) error {
		if left := names(t, work); len(left) > 0 || size < least {
			t.Errorf("asked for %d bytes, want %d, with %v there", size, least, left)
		}
		return syscall.ENOSPC
	}
	if _, err := d.Backup(t.Context()); code(err) != "disk_full" {
		t.Errorf("backup = %v", err)
	}
}

// The restored data is unpacked next to the file, and the phone keeps some space.
func TestARestoreThatWouldFillThePhoneIsRefused(t *testing.T) {
	from := t.TempDir()
	phoneData(t, from, "one")
	file := backedUp(t, from)
	total := int64(0)
	for _, e := range entries(t, file) {
		total += int64(len(e.data))
	}
	d, _ := mustBegin(t, t.TempDir())
	d.room = func(_ string, size int64) error {
		if size != total {
			t.Errorf("asked for %d bytes, want %d", size, total)
		}
		return syscall.ENOSPC
	}
	if _, err := d.Stage(t.Context(), bytes.NewReader(file)); code(err) != "disk_full" {
		t.Errorf("restore = %v", err)
	}
	if left := names(t, d.path("restore")); len(left) > 0 {
		t.Errorf("left: %v", left)
	}
}

func TestApplyNeedsACheckedBackup(t *testing.T) {
	d, _ := mustBegin(t, t.TempDir())
	if err := d.Apply(); code(err) != "nothing_checked" {
		t.Errorf("apply = %v", err)
	}
	if _, err := d.Backup(t.Context()); code(err) != "no_accounts" {
		t.Errorf("a backup of nothing = %v", err)
	}
}

// changed is a copy of a database with some SQL run on it.
func changed(t testing.TB, file []byte, queries ...string) []byte {
	t.Helper()
	path := filepath.Join(t.TempDir(), dbName)
	if err := os.WriteFile(path, file, 0o600); err != nil {
		t.Fatal(err)
	}
	d := raw(t, path)
	exec(t, d, append([]string{`PRAGMA journal_mode = DELETE`, `PRAGMA ignore_check_constraints = ON`}, queries...)...)
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	out, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestBadFilesAreRefused(t *testing.T) {
	from, dir := t.TempDir(), t.TempDir()
	phoneData(t, from, "new")
	phoneData(t, dir, "old")
	good := backedUp(t, from)
	d, st := mustBegin(t, dir)
	d.limits = limits{size: 32 << 20, ratio: 20, free: 4 << 20, directory: 128 << 10, silence: time.Minute}
	_, _ = st.Write().Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	before := dump(t, dir)

	// with changes the entries of a good backup.
	with := func(change func([]entry) []entry) []byte { return zipped(t, change(entries(t, good))) }
	add := func(e ...entry) []byte { return with(func(all []entry) []entry { return append(all, e...) }) }
	edit := func(name string, change func([]byte) []byte) []byte {
		return with(func(all []entry) []entry {
			for i := range all {
				if all[i].Name == name {
					all[i].data = change(all[i].data)
				}
			}
			return all
		})
	}
	database := func(queries ...string) []byte {
		return edit(dbName, func(b []byte) []byte { return changed(t, b, queries...) })
	}
	manifest := func(old, now string) []byte {
		return edit(manifestName, func(b []byte) []byte {
			if !bytes.Contains(b, []byte(old)) {
				t.Fatalf("no %s in %s", old, b)
			}
			return bytes.Replace(b, []byte(old), []byte(now), 1)
		})
	}
	photo := "attachments/1/" + key(1)
	flipped := bytes.Clone(good)
	flipped[bytes.Index(good, []byte(photo))+len(photo)+5000] ^= 1
	link := named("attachments/1/"+key(9), "../../../"+dbName)
	link.SetMode(fs.ModeSymlink | 0o777)
	many := make([]entry, 1500)
	for i := range many {
		many[i] = named("attachments/1/"+key(100+i), "")
	}
	// A header that says less than there is.
	liar := func() []byte {
		var b bytes.Buffer
		w, err := zip.NewReader(bytes.NewReader(good), int64(len(good)))
		if err != nil {
			t.Fatal(err)
		}
		z := zip.NewWriter(&b)
		for _, f := range w.File {
			h := f.FileHeader
			if h.Name == dbName {
				h.UncompressedSize64 = 100
			}
			to, err := z.CreateRaw(&h)
			if err != nil {
				t.Fatal(err)
			}
			from, _ := f.OpenRaw()
			if _, err := io.Copy(to, from); err != nil {
				t.Fatal(err)
			}
		}
		_ = z.Close()
		return b.Bytes()
	}()

	for name, c := range map[string]struct {
		file []byte
		want string
	}{
		"nothing":                    {nil, "damaged"},
		"not a zip":                  {bytes.Repeat([]byte("CloudBank"), 5000), "damaged"},
		"half a zip":                 {good[:len(good)/2], "damaged"},
		"a zip without its end":      {good[:len(good)-10], "damaged"},
		"one bit of a photo":         {flipped, "damaged"},
		"a page of the database":     {edit(dbName, func(b []byte) []byte { return append(bytes.Clone(b[:20<<10]), make([]byte, len(b)-20<<10)...) }), "damaged"},
		"half a database":            {edit(dbName, func(b []byte) []byte { return b[:len(b)/2] }), "damaged"},
		"not a database":             {edit(dbName, func(b []byte) []byte { return bytes.Repeat([]byte("x"), len(b)) }), "damaged"},
		"an empty database":          {edit(dbName, func([]byte) []byte { return nil }), "not_backup"},
		"no database":                {with(func(a []entry) []entry { return slices.DeleteFunc(a, func(e entry) bool { return e.Name == dbName }) }), "damaged"},
		"an attachment gone":         {with(func(a []entry) []entry { return slices.DeleteFunc(a, func(e entry) bool { return e.Name == photo }) }), "damaged"},
		"another attachment instead": {with(func(a []entry) []entry { a[1].Name = "attachments/1/" + key(7); return a }), "damaged"},
		"a photo album":              {zipped(t, []entry{named("photo.jpg", "x")}), "not_backup"},
		"a manifest of something":    {edit(manifestName, func([]byte) []byte { return []byte(`{"name":"x"}`) }), "not_backup"},
		"no date":                    {manifest(`"createdAt":"2`, `"createdAt":"x`), "not_backup"},
		"a later format":             {append(manifest(`"format":1`, `"format":2`), 0)[:0], ""}, // replaced below
		"a later version":            {database(`INSERT INTO schema_migrations (version) VALUES ('9999_later.sql')`), "newer"},
		"other migrations":           {database(`UPDATE schema_migrations SET version = '0050_other.sql' WHERE version LIKE '0050%'`), "not_backup"},
		"a migration left out":       {database(`DELETE FROM schema_migrations WHERE version LIKE '0050%'`), "not_backup"},
		"a table gone":               {database(`DROP TABLE budgets`), "not_backup"},
		"a photo of another size":    {database(`UPDATE attachments SET size = size - 1 WHERE id = 1`), "damaged"},
		"a size that is no number":   {database(`UPDATE attachments SET size = 'x' WHERE id = 1`), "damaged"},
		"a trigger that does more": {database(`DROP TRIGGER rev_payees_upd`,
			`CREATE TRIGGER rev_payees_upd AFTER UPDATE ON payees BEGIN DELETE FROM transactions; END`), "not_backup"},
		"a trigger too many": {database(`CREATE TRIGGER x AFTER INSERT ON payees BEGIN DELETE FROM transactions; END`), "not_backup"},
		"a trigger with a name of SQLite's own": {database(`CREATE TRIGGER x AFTER INSERT ON payees BEGIN DELETE FROM transactions; END`,
			`PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET name = 'sqlite_x', sql = replace(sql, 'TRIGGER x', 'TRIGGER sqlite_x') WHERE name = 'x'`), "not_backup"},
		"the same in capitals": {database(`CREATE TRIGGER x AFTER INSERT ON payees BEGIN DELETE FROM transactions; END`,
			`PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET type = 'TRIGGER', name = 'sqlite_x', sql = replace(sql, 'TRIGGER x', 'TRIGGER sqlite_x') WHERE name = 'x'`), "not_backup"},
		"the same called an index": {database(`CREATE TRIGGER x AFTER INSERT ON payees BEGIN DELETE FROM transactions; END`,
			`PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET type = 'index', name = 'sqlite_x', sql = replace(sql, 'TRIGGER x', 'TRIGGER sqlite_x') WHERE name = 'x'`), "damaged"},
		"a UNIQUE gone": {database(`PRAGMA writable_schema = ON`, `DELETE FROM sqlite_master WHERE name = 'sqlite_autoindex_payees_1'`,
			reworded("payees", `UNIQUE (wallet_id, name)`, `CHECK (1)`), `PRAGMA writable_schema = RESET`, `VACUUM`), "not_backup"},
		"columns in another order": {database(`PRAGMA writable_schema = ON`, reworded("splits", `amount `, `x `), reworded("splits", `position `, `amount `),
			reworded("splits", `x `, `position `)), "not_backup"},
		"a table of another kind": {database(`CREATE TABLE z (id INTEGER PRIMARY KEY, transaction_id INTEGER, category_id INTEGER, amount INTEGER, memo TEXT, position INTEGER) WITHOUT ROWID`,
			`PRAGMA writable_schema = ON`, `UPDATE sqlite_master AS m SET rootpage = z.rootpage, sql = replace(z.sql, 'TABLE z', 'TABLE splits') FROM sqlite_master z WHERE m.name = 'splits' AND z.name = 'z'`,
			`DELETE FROM sqlite_master WHERE name = 'z'`, `PRAGMA writable_schema = RESET`, `REINDEX`, `VACUUM`), "damaged"},
		"no numbers for new rows": {database(`PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET sql = replace(sql, ' AUTOINCREMENT', '') WHERE type = 'table'`,
			`DELETE FROM sqlite_master WHERE name = 'sqlite_sequence'`, `PRAGMA writable_schema = RESET`, `VACUUM`), "not_backup"},
		"a table with a name of SQLite's own": {database(`CREATE TABLE z (p REFERENCES payees (id) ON DELETE RESTRICT)`, `INSERT INTO z VALUES (1)`, `PRAGMA writable_schema = ON`,
			`UPDATE sqlite_master SET name = 'sqlite_x', tbl_name = 'sqlite_x', sql = replace(sql, 'TABLE z', 'TABLE sqlite_x') WHERE name = 'z'`), "not_backup"},
		"a trigger called statistics": {database(`CREATE TRIGGER x AFTER INSERT ON payees BEGIN DELETE FROM transactions; END`,
			`PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET name = 'sqlite_stat1', sql = replace(sql, 'TRIGGER x', 'TRIGGER sqlite_stat1') WHERE name = 'x'`), "not_backup"},
		"statistics that hold a payee": {database(`ANALYZE`, `INSERT INTO sqlite_stat1 VALUES (NULL, NULL, 1)`, `PRAGMA writable_schema = ON`,
			reworded("sqlite_stat1", `,stat)`, `,stat REFERENCES payees (id) ON DELETE RESTRICT)`)), "not_backup"},
		"a row that a changed rule let in": {database(`PRAGMA writable_schema = ON`, reworded("payees", `TEXT    NOT NULL`, `TEXT`),
			`PRAGMA writable_schema = RESET`, `UPDATE payees SET name = NULL`), "damaged"},
		"another program's database": {edit(dbName, func([]byte) []byte { return changed(t, nil, `CREATE TABLE notes (id)`) }), "not_backup"},
		"two people":                 {database(`INSERT INTO users (username, password_hash) VALUES ('b', 'x')`), "not_phone"},
		"an administrator":           {database(`UPDATE users SET is_admin = 1`), "not_phone"},
		"nobody":                     {database(`DELETE FROM users`), "no_accounts"},
		"no wallet":                  {database(`DELETE FROM wallets`), "no_accounts"},
		"a row that leads out":       {database(`UPDATE attachments SET storage_key = '../../cloudbank.db' WHERE id = 2`), "unsafe"},
		"a path up":                  {add(named("../evil", "x")), "unsafe"},
		"a path up from inside":      {add(named("attachments/1/../../../evil", "x")), "unsafe"},
		"a path from the root":       {add(named("/data/evil", "x")), "unsafe"},
		"a drive":                    {add(named(`C:\evil`, "x")), "unsafe"},
		"backslashes":                {add(named(`attachments\1\..\..\evil`, "x")), "unsafe"},
		"a name with a new line":     {add(named("attachments/1/"+key(9)+"\n", "x")), "unsafe"},
		"a file beside":              {add(named("restore/apply-0", "")), "unsafe"},
		"a link":                     {add(link), "unsafe"},
		"a file twice":               {add(named(photo, "x")), "unsafe"},
		"a database twice":           {add(named(dbName, "x")), "unsafe"},
		"a WAL in a normal backup":   {add(named(dbName+"-wal", "x")), "unsafe"},
		"a bomb":                     {add(named("attachments/1/"+key(9), strings.Repeat("0", 30<<20))), "too_large"},
		"many files":                 {add(many...), "too_large"},
		"a false size":               {liar, "damaged"},
	} {
		if name == "a later format" {
			// Which may well have files that this version does not know.
			c.file = with(func(a []entry) []entry {
				return append(a[:len(a)-1], named(manifestName, `{"format":2}`), named("keys.bin", "x"))
			})
			c.want = "newer"
		}
		t.Run(name, func(t *testing.T) {
			if _, err := d.Stage(t.Context(), bytes.NewReader(c.file)); code(err) != c.want {
				t.Errorf("refused with %v, want %s", err, c.want)
			}
			if left := names(t, d.path("restore")); len(left) > 0 {
				t.Errorf("left in restore/: %v", left)
			}
			if err := d.Apply(); code(err) != "nothing_checked" {
				t.Errorf("apply after it: %v", err)
			}
		})
	}
	// The page gets the code, also when the file itself is past the limit.
	router := chi.NewRouter()
	(&App{Data: d}).Routes(router)
	for want, file := range map[string][]byte{"too_large": make([]byte, 33<<20), "damaged": good[:100]} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest("PUT", "/restore", bytes.NewReader(file)))
		if rec.Code != 422 || !strings.Contains(rec.Body.String(), `"code":"`+want+`"`) {
			t.Errorf("PUT = %d %s, want %s", rec.Code, rec.Body, want)
		}
	}
	if diff := differences(before, dump(t, dir)); len(diff) > 0 {
		t.Errorf("the data changed: %v", diff)
	}
	for _, name := range []string{"evil", "../evil", "restore/evil"} {
		if there, _ := exists(d.path(name)); there {
			t.Errorf("%s was written", name)
		}
	}
	// Each was refused for its own fault: the good one passes.
	if _, err := d.Stage(t.Context(), bytes.NewReader(good)); err != nil {
		t.Errorf("the good one: %v", err)
	}
	// It is not what a yes given after a bad one means.
	if _, err := d.Stage(t.Context(), bytes.NewReader(good[:100])); code(err) != "damaged" {
		t.Errorf("a bad one after it: %v", err)
	}
	if err := d.Apply(); code(err) != "nothing_checked" {
		t.Errorf("apply after a good one and a bad one: %v", err)
	}
}

// reworded is the SQL that changes the text of a table, with writable_schema on.
func reworded(table, old, now string) string {
	quote := func(s string) string { return `'` + strings.ReplaceAll(s, `'`, `''`) + `'` }
	return fmt.Sprintf(`UPDATE sqlite_master SET sql = replace(sql, %s, %s) WHERE type = 'table' AND name = %s`, quote(old), quote(now), quote(table))
}

// rules is what the foreign keys do, and the text of each table.
const rules = `SELECT concat_ws(' ', m.name, f.seq, f."table", f."from", f."to", f.on_update, f.on_delete, f."match")
	FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table'
	UNION ALL SELECT sql FROM sqlite_master WHERE type = 'table' ORDER BY 1`

// Somebody who changes a table's rules could make later work delete what it must
// not (#1060). The backup still comes back, with our rules.
func TestChangedRulesAreRepaired(t *testing.T) {
	from, dir := t.TempDir(), t.TempDir()
	phoneData(t, from, "new")
	good := backedUp(t, from)
	want := dump(t, from)
	d, st := mustBegin(t, dir)
	ours := list(t, st.Read(), rules)
	const payee = `payee_id     INTEGER REFERENCES payees (id) ON DELETE SET NULL`
	for name, c := range map[string]struct{ table, old, now string }{
		"deletes with its payee":       {"transactions", `SET NULL`, `CASCADE`},
		"changes with its payee":       {"transactions", payee, payee + ` ON UPDATE CASCADE`},
		"a foreign key gone":           {"transactions", payee, `payee_id INTEGER`},
		"a foreign key more":           {"transactions", `memo         TEXT`, `memo TEXT REFERENCES payees (name) ON DELETE CASCADE`},
		"another parent":               {"transactions", payee, `payee_id INTEGER REFERENCES tags (id) ON DELETE CASCADE`},
		"checked later":                {"transactions", payee, payee + ` DEFERRABLE INITIALLY DEFERRED`},
		"a new row replaces another":   {"payees", `UNIQUE (wallet_id, name)`, `UNIQUE (wallet_id, name) ON CONFLICT REPLACE`},
		"another default":              {"transactions", `is_split     INTEGER NOT NULL DEFAULT 0`, `is_split INTEGER DEFAULT 1`},
		"a CHECK gone":                 {"goal_repeats", `unit IN ('day', 'week', 'month', 'year')`, `1`},
		"the same rule in other words": {"transactions", payee, `"payee_id" INTEGER references "payees"("id") on delete set null`},
	} {
		t.Run(name, func(t *testing.T) {
			all := entries(t, good)
			i := slices.IndexFunc(all, func(e entry) bool { return e.Name == dbName })
			all[i].data = changed(t, all[i].data, `PRAGMA writable_schema = ON`, reworded(c.table, c.old, c.now))
			path := filepath.Join(t.TempDir(), dbName)
			if err := os.WriteFile(path, all[i].data, 0o600); err != nil {
				t.Fatal(err)
			}
			if slices.Equal(list(t, raw(t, path), rules), ours) {
				t.Fatal("nothing is changed: this test shows nothing")
			}
			if _, err := d.Stage(t.Context(), bytes.NewReader(zipped(t, all))); err != nil {
				t.Fatal(err)
			}
			if diff := differences(want, dump(t, d.path("restore/new"))); len(diff) > 0 {
				t.Errorf("the data is not the same: %v", diff)
			}
			q := raw(t, d.path("restore/new/"+dbName))
			defer func() { _ = q.Close() }()
			if got := list(t, q, rules); !slices.Equal(got, ours) {
				t.Errorf("the rules are not ours: %s", got)
			}
			exec(t, q, `PRAGMA foreign_keys = ON`, `DELETE FROM payees`)
			if got := list(t, q, `SELECT COUNT(*) || ' ' || COUNT(payee_id) FROM transactions`); got[0] != "1 0" {
				t.Errorf("transactions, and those with a payee, after deleting the payee: %s", got[0])
			}
		})
	}
}

// saved is what the app writes when the server does not start: the files of the
// data folder as they are.
func saved(t testing.TB, dir string, files ...string) []byte {
	t.Helper()
	all := []entry{named(manifestName, `{"format":1,"raw":true,"version":"3.22.0","createdAt":"2026-12-26T08:00:00+01:00"}`), {FileHeader: zip.FileHeader{Name: "attachments/"}}}
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, named(name, string(data)))
	}
	return zipped(t, all)
}

func TestRawCopyWithUnfinishedWAL(t *testing.T) {
	from := t.TempDir()
	phoneData(t, from, "raw")
	_, st := mustBegin(t, from)
	exec(t, st.Write(), `PRAGMA wal_autocheckpoint = 0`, `PRAGMA wal_checkpoint(TRUNCATE)`, `UPDATE wallets SET title = 'only in the WAL'`)
	photos := []string{"attachments/1/" + key(1), "attachments/1/" + key(2)}

	for name, c := range map[string]struct {
		files   []string
		title   string
		missing int
	}{
		"with its WAL":      {append([]string{dbName, dbName + "-wal", dbName + "-shm"}, photos...), "only in the WAL", 0},
		"without the -shm":  {append([]string{dbName, dbName + "-wal"}, photos...), "only in the WAL", 0},
		"without the WAL":   {append([]string{dbName}, photos...), checked["wallets.title"], 0},
		"with a photo lost": {[]string{dbName, dbName + "-wal", photos[0]}, "only in the WAL", 1},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			d, own := mustBegin(t, dir)
			got, err := d.Stage(t.Context(), bytes.NewReader(saved(t, from, c.files...)))
			if err != nil {
				t.Fatal(err)
			}
			if got.Wallets[0].Title != strings.Trim(c.title, "'") || got.Missing != c.missing || got.Attachments != 2-c.missing {
				t.Errorf("checked = %+v", got)
			}
			if err := d.Apply(); err != nil {
				t.Fatal(err)
			}
			_ = own.Close()
			_, own = mustBegin(t, dir)
			if got := list(t, own.Read(), `SELECT title FROM wallets`); got[0] != strings.Trim(c.title, "'") {
				t.Errorf("title = %q", got)
			}
		})
	}

	// The end of a WAL that a stop cut short is not there for SQLite, and what
	// came before it is.
	all := entries(t, saved(t, from, dbName, dbName+"-wal"))
	all[3].data = append(all[3].data, []byte("half a frame")...)
	d, _ := mustBegin(t, t.TempDir())
	if got, err := d.Stage(t.Context(), bytes.NewReader(zipped(t, all))); err != nil || got.Wallets[0].Title != "only in the WAL" {
		t.Errorf("a cut WAL = %+v, %v", got, err)
	}
}

// oldDatabase has the schema of an earlier version, and one person's wallet.
func oldDatabase(t *testing.T, last string) string {
	t.Helper()
	dir := t.TempDir()
	d := raw(t, filepath.Join(dir, dbName))
	exec(t, d, `CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`)
	files, err := filepath.Glob("../store/migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("migrations: %v, %v", files, err)
	}
	for _, f := range files {
		if filepath.Base(f) > last {
			break
		}
		body, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		exec(t, d, string(body), `INSERT INTO schema_migrations (version) VALUES ('`+filepath.Base(f)+`')`)
	}
	exec(t, d, `INSERT INTO users (id, username, password_hash) VALUES (1, 'phone', 'x')`, `INSERT INTO wallets (id, title) VALUES (1, 'Old')`)
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestOlderBackupIsBroughtUpToDate(t *testing.T) {
	dir := t.TempDir()
	d, st := mustBegin(t, dir)
	newest := list(t, st.Read(), `SELECT MAX(version) FROM schema_migrations`)[0]
	got, err := d.Stage(t.Context(), bytes.NewReader(saved(t, oldDatabase(t, "0060~"), dbName)))
	if err != nil || got.Wallets[0].Title != "Old" {
		t.Fatalf("checked = %+v, %v", got, err)
	}
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	_, st = mustBegin(t, dir)
	if got := list(t, st.Read(), `SELECT title || (SELECT MAX(version) FROM schema_migrations) FROM wallets`); !slices.Equal(got, []string{"Old" + newest}) {
		t.Errorf("wallets = %v, want Old at %s", got, newest)
	}
}

// No difference to ours may keep a real backup out, whichever version made it:
// its migrations are the first of ours, as a released one never changes.
func TestBackupOfEveryVersionComesBack(t *testing.T) {
	d, st := mustBegin(t, t.TempDir())
	ours := list(t, st.Read(), rules)
	files, err := filepath.Glob("../store/migrations/*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		// The app exists since v3.23.0, which has 0090. The two others come before a
		// migration that makes tables again and renames them.
		if n := filepath.Base(f)[:4]; n < "0090" && n != "0013" && n != "0082" {
			continue
		}
		dir := oldDatabase(t, filepath.Base(f))
		for _, tampered := range []bool{false, true} {
			if tampered {
				q := raw(t, filepath.Join(dir, dbName))
				exec(t, q, `PRAGMA writable_schema = ON`, `UPDATE sqlite_master SET sql = replace(sql, 'ON DELETE SET NULL', 'ON DELETE CASCADE')`)
				_ = q.Close()
			}
			if _, err := d.Stage(t.Context(), bytes.NewReader(saved(t, dir, dbName))); err != nil {
				t.Errorf("%s, changed %v: %v", filepath.Base(f), tampered, err)
				continue
			}
			q := raw(t, d.path("restore/new/"+dbName))
			if got := list(t, q, rules); !slices.Equal(got, ours) {
				t.Errorf("%s, changed %v: the rules are not ours: %s", filepath.Base(f), tampered, got)
			}
			_ = q.Close()
		}
	}
}

// The address in a backup may be somebody else's (#1060): its AI is off, and
// nothing else of it changes.
func TestARestoreTurnsTheAIOff(t *testing.T) {
	from := t.TempDir()
	phoneData(t, from, "ai")
	_, st := mustBegin(t, from)
	const set = `UPDATE ai_settings SET model = 'm', api_key = 'sk-in-the-file', weekly_on = 1, `
	d, _ := mustBegin(t, t.TempDir())
	check := func(name string, file []byte, want string) {
		t.Helper()
		before := list(t, st.Read(), `SELECT base_url || api_key || model || weekly_on || reports_on FROM ai_settings`)
		got, err := d.Stage(t.Context(), bytes.NewReader(file))
		if err != nil || got.AIAddress != want {
			t.Errorf("%s: the address is %q, %v; want %q", name, got.AIAddress, err, want)
		}
		q := raw(t, d.path("restore/new/"+dbName))
		defer func() { _ = q.Close() }()
		if now := list(t, q, `SELECT enabled || ' ' || base_url || api_key || model || weekly_on || reports_on FROM ai_settings`); now[0] != "0 "+before[0] {
			t.Errorf("%s: the AI settings are %q, want them off and %q", name, now[0], before[0])
		}
	}
	back := func() []byte {
		t.Helper()
		own := NewData(from)
		own.Store = st
		if made, err := own.Backup(t.Context()); err != nil || made.AIAddress != "" {
			t.Fatalf("backup = %+v, %v", made, err)
		}
		file, err := os.ReadFile(own.path(BackupFile))
		if err != nil {
			t.Fatal(err)
		}
		return file
	}
	exec(t, st.Write(), set+`enabled = 1, base_url = 'https://api.example.com/v1/'`)
	check("on", back(), "api.example.com/v1")
	exec(t, st.Write(), `PRAGMA wal_checkpoint(TRUNCATE)`)
	check("on, in a raw copy", saved(t, from, dbName, "attachments/1/"+key(1), "attachments/1/"+key(2)), "api.example.com/v1")
	exec(t, st.Write(), `UPDATE ai_settings SET enabled = 7`)
	check("another way of on", back(), "api.example.com/v1")
	exec(t, st.Write(), `UPDATE ai_settings SET base_url = ''`)
	check("on without an address", back(), "")
	exec(t, st.Write(), `UPDATE ai_settings SET base_url = 'ftp://api.example.com'`)
	check("on with an address that no save takes", back(), "")
	exec(t, st.Write(), `UPDATE ai_settings SET enabled = 0, base_url = 'https://api.example.com/v1/'`)
	check("off", back(), "")
}

func TestCredentialsUnderAnotherKey(t *testing.T) {
	use := func(k string) {
		c, err := secrets.New(k)
		if err != nil {
			t.Fatal(err)
		}
		secrets.Configure(c)
	}
	t.Cleanup(func() { secrets.Configure(nil) })
	from := t.TempDir()
	phoneData(t, from, "key")
	use("the first phone")
	_, st := mustBegin(t, from)
	exec(t, st.Write(), `UPDATE ai_settings SET api_key = '`+secrets.Seal("sk-typed-by-hand")+`'`)
	_ = st.Close()
	file := backedUp(t, from)
	for _, e := range entries(t, file) {
		if bytes.Contains(e.data, []byte("sk-typed-by-hand")) || bytes.Contains(e.data, []byte("the first phone")) {
			t.Errorf("%s has the credential or the key", e.Name)
		}
	}
	for k, want := range map[string]string{"the first phone": "[]", "a new phone": "[ai]", "": "[ai]"} {
		use(k)
		d, _ := mustBegin(t, t.TempDir())
		if got, err := d.Stage(t.Context(), bytes.NewReader(file)); err != nil || fmt.Sprint(got.Retype) != want {
			t.Errorf("with key %q: retype %v, %v; want %s", k, got.Retype, err, want)
		}
	}
}

// Attachments come and go while the backup is made. What it has still belongs
// together.
func TestBackupWhileThePersonWrites(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "busy")
	d, st := mustBegin(t, dir)
	second := d.path("attachments/1/" + key(2))

	// Deleted just after the copy of the database, as attachment.Delete does.
	copies := 0
	d.step = func(name string) error {
		if name == "copy the database" {
			copies++
		}
		if name == "write "+dbName && copies == 1 {
			exec(t, st.Write(), `DELETE FROM attachments WHERE id = 2`)
			_ = os.Remove(second)
		}
		return nil
	}
	c, err := d.Backup(t.Context())
	if err != nil || copies != 2 || c.Attachments != 1 || c.Missing != 0 {
		t.Errorf("after a deletion: %+v, %v, %d copies", c, err, copies)
	}
	// Lost long ago: it cannot keep every backup from being made.
	exec(t, st.Write(), attachmentRow(2, 4))
	copies = 1
	if c, err = d.Backup(t.Context()); err != nil || copies != 2 || c.Attachments != 1 || c.Missing != 1 {
		t.Errorf("with one lost: %+v, %v, %d copies", c, err, copies-1)
	}
	file, _ := os.ReadFile(d.path(BackupFile))
	other, _ := mustBegin(t, t.TempDir())
	if c, err := other.Stage(t.Context(), bytes.NewReader(file)); err != nil || c.Missing != 1 {
		t.Errorf("and back: %+v, %v", c, err)
	}

	// Something is deleted each time.
	before, _ := os.ReadFile(d.path(BackupFile))
	for i := range 3 {
		exec(t, st.Write(), attachmentRow(10+i, 1))
		if err := os.WriteFile(d.path("attachments/1/"+key(10+i)), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	copies = 0
	d.step = func(name string) error {
		if name == "copy the database" {
			copies++
		}
		if name == "write "+dbName {
			exec(t, st.Write(), fmt.Sprintf(`DELETE FROM attachments WHERE id = %d`, 9+copies))
			_ = os.Remove(d.path("attachments/1/" + key(9+copies)))
		}
		return nil
	}
	if _, err := d.Backup(t.Context()); code(err) != "busy" || copies != 3 {
		t.Errorf("deletions all the time: %v, %d copies", err, copies)
	}
	if after, _ := os.ReadFile(d.path(BackupFile)); !bytes.Equal(before, after) {
		t.Error("the earlier backup changed")
	}

	// And without a plan: two rows in one transaction, a file before its row.
	d.step = func(string) error { return nil }
	exec(t, st.Write(), `DELETE FROM attachments WHERE id = 2`, `DELETE FROM tags`, `DELETE FROM vehicles`)
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan error)
	go func() {
		var err error
		for i := 10; ctx.Err() == nil && err == nil; i++ {
			time.Sleep(5 * time.Millisecond)
			err = os.WriteFile(d.path("attachments/1/"+key(i)), bytes.Repeat([]byte("x"), 50<<10), 0o600)
			if err == nil {
				_, err = st.Write().Exec(fmt.Sprintf(`BEGIN; INSERT INTO tags (wallet_id, name) VALUES (1, '%d'); INSERT INTO vehicles (wallet_id, name) VALUES (1, '%d');
					%s; COMMIT`, i, i, attachmentRow(i, 50<<10)))
			}
		}
		done <- err
	}()
	grown := false
	for range 5 {
		c, err := d.Backup(t.Context())
		if err != nil || c.Missing != 0 {
			t.Fatalf("backup = %+v, %v", c, err)
		}
		into := t.TempDir()
		file, _ := os.ReadFile(d.path(BackupFile))
		all := entries(t, file)
		if err := os.WriteFile(filepath.Join(into, dbName), all[0].data, 0o600); err != nil {
			t.Fatal(err)
		}
		q := raw(t, filepath.Join(into, dbName))
		n := list(t, q, `SELECT COUNT(*) FROM tags`)[0]
		if v := list(t, q, `SELECT COUNT(*) FROM vehicles`)[0]; n != v {
			t.Errorf("half a transaction: %s tags, %s vehicles", n, v)
		}
		grown = grown || n != "0"
		if rows := list(t, q, `SELECT 'attachments/1/' || storage_key FROM attachments`); len(rows) != len(all)-2 {
			t.Errorf("%d rows and %d files", len(rows), len(all)-2)
		}
	}
	stop()
	if err := <-done; err != nil || !grown {
		t.Errorf("the writer: %v, wrote %v", err, grown)
	}
}

// A wallet import commits its rows, and then writes the files.
func TestBackupDuringAnImport(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "mine")
	d, st := mustBegin(t, dir)
	imports := backup.NewService(st.Write())
	imports.SetAttachments(attachment.NewService(st.Write(), d.path("attachments")))
	doc := &backup.Document{
		Version:      backup.Version,
		Currencies:   []backup.Currency{{ID: 1, IsoCode: "EUR", IsBase: true}},
		Accounts:     []backup.Account{{ID: 1, Name: "Cash", Type: "cash", CurrencyID: 1}},
		Transactions: []backup.Transaction{{ID: 1, AccountID: 1, Date: "2026-12-24"}},
	}
	photo := base64.StdEncoding.EncodeToString(make([]byte, 1<<10))
	for range 5000 {
		doc.Attachments = append(doc.Attachments, backup.Attachment{TransactionID: 1, Filename: "x", Content: photo})
	}
	done := make(chan error, 1)
	d.step = func(name string) error {
		if name == "copy the database" && len(done) == 0 {
			d.step = func(string) error { return nil }
			go func() {
				_, err := imports.Restore(context.Background(), 1, doc)
				done <- err
			}()
			for list(t, st.Read(), `SELECT COUNT(*) FROM attachments`)[0] != "5002" {
				time.Sleep(time.Millisecond)
			}
		}
		return nil
	}
	if c, err := d.Backup(t.Context()); err != nil || c.Attachments != 5002 || c.Missing != 0 {
		t.Errorf("backup = %+v, %v", c, err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	// One that stops after its rows: its files never come.
	doc.Attachments = doc.Attachments[:1]
	if err := os.WriteFile(d.path("attachments/3"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := imports.Restore(t.Context(), 1, doc); err == nil {
		t.Fatal("the import did not stop")
	}
	if c, err := d.Backup(t.Context()); err != nil || c.Attachments != 5002 || c.Missing != 1 {
		t.Errorf("after an import that stopped = %+v, %v", c, err)
	}
}

// The same step by step: no file, half of it, half of it for a while, all.
func TestBackupWaitsForAFile(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "slow")
	d, st := mustBegin(t, dir)
	exec(t, st.Write(), attachmentRow(3, 10))
	looks := 0
	d.step = func(name string) error {
		if name == "look at the attachments" {
			looks++
			if text := map[int]string{3: "01234", 5: "0123456789"}[looks]; text != "" {
				return os.WriteFile(d.path("attachments/1/"+key(3)), []byte(text), 0o600)
			}
		}
		return nil
	}
	if c, err := d.Backup(t.Context()); err != nil || c.Attachments != 3 || c.Missing != 0 {
		t.Errorf("backup = %+v, %v after %d looks", c, err, looks)
	}
}

// What the phone has lost is taken from the backup before, which goes away.
func TestBackupKeepsWhatThePhoneLost(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "whole")
	want := dump(t, dir)
	d, _ := mustBegin(t, dir)
	if _, err := d.Backup(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := errors.Join(os.Truncate(d.path("attachments/1/"+key(1)), 1000), os.Remove(d.path("attachments/1/"+key(2)))); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if c, err := d.Backup(t.Context()); err != nil || c.Attachments != 2 || c.Missing != 0 {
			t.Fatalf("backup = %+v, %v", c, err)
		}
	}
	file, _ := os.ReadFile(d.path(BackupFile))
	to := t.TempDir()
	other, st := mustBegin(t, to)
	if _, err := other.Stage(t.Context(), bytes.NewReader(file)); err != nil {
		t.Fatal(err)
	}
	if err := other.Apply(); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	mustBegin(t, to)
	if diff := differences(want, dump(t, to)); len(diff) > 0 {
		t.Errorf("not the same: %v", diff)
	}
	// It stays when it cannot be read now.
	d.step = func(name string) error {
		if name == "read back attachments/1/"+key(1) {
			return &fs.PathError{Op: "read", Path: BackupFile, Err: syscall.EIO}
		}
		return nil
	}
	if _, err := d.Backup(t.Context()); !errors.Is(err, syscall.EIO) {
		t.Errorf("with one that cannot be read: %v", err)
	}
	if now, _ := os.ReadFile(d.path(BackupFile)); !bytes.Equal(now, file) {
		t.Error("the earlier backup changed")
	}
	d.step = func(string) error { return nil }
	// Unless it is broken there too.
	file[bytes.Index(file, []byte(key(1)))+len(key(1))+5000] ^= 1
	if err := os.WriteFile(d.path(BackupFile), file, 0o600); err != nil {
		t.Fatal(err)
	}
	if c, err := d.Backup(t.Context()); err != nil || c.Attachments != 1 || c.Missing != 1 {
		t.Errorf("with a broken one = %+v, %v", c, err)
	}
}

// An app reads the answer only once it has sent the whole file. It gets one also
// when the server knows it earlier, unless it stops sending.
func TestRefusedBeforeTheFileIsSent(t *testing.T) {
	dir := t.TempDir()
	phoneData(t, dir, "mine")
	good := backedUp(t, dir)
	d, _ := mustBegin(t, dir)
	router := chi.NewRouter()
	(&App{Data: d}).Routes(router)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close) // after the connections
	// send sends a file, and says that it has some more bytes.
	send := func(conn net.Conn, file []byte, more int) string {
		_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
		if _, err := fmt.Fprintf(conn, "PUT /restore HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\n\r\n", len(file)+more); err != nil {
			return err.Error()
		}
		if _, err := conn.Write(file); err != nil {
			return "sending: " + err.Error()
		}
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			return "reading: " + err.Error()
		}
		text, _ := io.ReadAll(resp.Body)
		return fmt.Sprintf("%d %s", resp.StatusCode, text)
	}
	dial := func() net.Conn {
		conn, err := net.Dial("tcp", server.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		return conn
	}
	full := func(name string) error {
		if name == "receive" {
			return syscall.ENOSPC
		}
		return nil
	}
	large := make([]byte, 200<<20)

	d.step = full
	conn := dial()
	for range 2 { // the connection is still good after it
		if got := send(conn, large, 0); !strings.HasPrefix(got, "507 ") || !strings.Contains(got, `"disk_full"`) {
			t.Errorf("a full phone: %s", got)
		}
	}
	d.limits.silence = 300 * time.Millisecond
	if got := send(dial(), large, 1); !strings.HasPrefix(got, "507 ") {
		t.Errorf("a full phone, and half a file: %s", got)
	}
	d.step = func(string) error { return nil }
	if got := send(dial(), good[:1000], 1); !strings.HasPrefix(got, "408 ") || !strings.Contains(got, `"too_slow"`) {
		t.Errorf("a silent app: %s", got)
	}
	// The limit is for the sending, not for the work after it.
	d.step = func(name string) error {
		if name == "check the database" {
			time.Sleep(time.Second)
		}
		return nil
	}
	conn = dial()
	for range 2 {
		if got := send(conn, good, 0); !strings.HasPrefix(got, "200 ") {
			t.Errorf("a good file: %s", got)
		}
	}
	d.step = func(string) error { return nil }
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	d.limits.silence = time.Minute
	if got := send(dial(), large, 0); !strings.HasPrefix(got, "409 ") || !strings.Contains(got, `"restarting"`) {
		t.Errorf("a restore waits: %s", got)
	}
}
