package backup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/attachment"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

func TestKeptNamesAreStrict(t *testing.T) {
	good := map[int64]string{Database: "cloudbank-20260928-101500.db", 3: "wallet-3-20260928-101500.json"}
	for scope, name := range good {
		if _, ok := stampOf(scope, name); !ok {
			t.Errorf("stampOf(%d, %q) refused", scope, name)
		}
	}
	for _, name := range []string{
		"", "cloudbank-20260928-101500.json", "../cloudbank-20260928-101500.db",
		"cloudbank-20260928-101500.db/..", "cloudbank-20261328-101500.db", "cloudbank-2026928-101500.db",
		"cloudbank-20260928-1015000.db", ".cloudbank-20260928-101500.db.tmp", "wallet-3-20260928-101500.json",
	} {
		if _, ok := stampOf(Database, name); ok {
			t.Errorf("stampOf(db, %q) accepted", name)
		}
	}
	// Another wallet's file is not this one's.
	if _, ok := stampOf(4, "wallet-3-20260928-101500.json"); ok {
		t.Error("wallet 4 accepted wallet 3's file")
	}
}

// newTestKept is a Kept on a fresh database with one wallet, "Home", created at
// the moment its clock starts from.
func newTestKept(t *testing.T) (*Kept, *store.Store, int64, *time.Time) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	wal, err := db.New(st.Write()).CreateWallet(context.Background(), db.CreateWalletParams{Title: "Home"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Write().Exec(`UPDATE wallets SET created_at = '2026-09-28T10:15:00.750Z' WHERE id = ?`, wal.ID); err != nil {
		t.Fatal(err)
	}
	k := NewKept(st.Write(), dir, st, NewService(st.Write()), true)
	now := time.Date(2026, 9, 28, 10, 15, 0, 0, time.UTC)
	k.now = func() time.Time { return now }
	return k, st, wal.ID, &now
}

func TestKeptRunsDueKeepsNewestAndServesOnlyItsFiles(t *testing.T) {
	k, _, wid, now := newTestKept(t)
	ctx := context.Background()
	dir := filepath.Dir(k.dir)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	if err := k.SetSchedule(ctx, Database, "hourly", 7); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("hourly = %v, want ErrInvalidSchedule", err)
	}
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 0); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("keep 0 = %v, want ErrInvalidSchedule", err)
	}
	if s, _ := k.Schedule(ctx, wid); s.Frequency != FrequencyOff || s.Keep != DefaultKeep {
		t.Fatalf("unset wallet schedule = %+v", s)
	}
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 2); err != nil {
		t.Fatal(err)
	}
	if err := k.SetSchedule(ctx, wid, FrequencyWeekly, 1); err != nil {
		t.Fatal(err)
	}

	// Three days, checked twice a day: one copy a day, the newest two kept.
	for range 6 {
		if err := k.RunDue(ctx, log); err != nil {
			t.Fatal(err)
		}
		*now = now.Add(12 * time.Hour)
	}
	files, err := k.List(ctx, Database)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 2 || files[0].Name != "cloudbank-20260930-101500.db" || files[1].Name != "cloudbank-20260929-101500.db" {
		t.Fatalf("database backups = %+v", files)
	}
	f, err := k.Open(ctx, Database, files[0].Name)
	if err != nil {
		t.Fatal(err)
	}
	head := make([]byte, 15)
	_, _ = io.ReadFull(f, head)
	_ = f.Close()
	if string(head) != "SQLite format 3" {
		t.Fatalf("database backup starts %q", head)
	}
	if s, _ := k.Schedule(ctx, Database); s.LastRunAt != "2026-09-30T10:15:00Z" || s.LastError != "" {
		t.Fatalf("database schedule = %+v", s)
	}

	// Weekly: one copy, a valid wallet backup.
	wfiles, _ := k.List(ctx, wid)
	if len(wfiles) != 1 {
		t.Fatalf("wallet backups = %+v", wfiles)
	}
	wf, err := k.Open(ctx, wid, wfiles[0].Name)
	if err != nil {
		t.Fatal(err)
	}
	var doc Document
	err = json.NewDecoder(wf).Decode(&doc)
	_ = wf.Close()
	if err != nil || doc.Version != Version || doc.Wallet.Title != "Home" {
		t.Fatalf("wallet backup = %+v, %v", doc.Wallet, err)
	}

	// Nothing outside the scope's own files is served or deleted.
	if err := os.WriteFile(filepath.Join(dir, "secret.db"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"../../secret.db", "..\\..\\secret.db", wfiles[0].Name} {
		if _, err := k.Open(ctx, Database, name); !errors.Is(err, ErrNoFile) {
			t.Errorf("Open(db, %q) = %v, want ErrNoFile", name, err)
		}
		if err := k.Delete(ctx, Database, name); !errors.Is(err, ErrNoFile) {
			t.Errorf("Delete(db, %q) = %v, want ErrNoFile", name, err)
		}
	}
	if err := k.Delete(ctx, Database, files[1].Name); err != nil {
		t.Fatal(err)
	}
	if files, _ := k.List(ctx, Database); len(files) != 1 {
		t.Fatalf("after delete = %+v", files)
	}
}

// Restoring another database can give a wallet's id to a different wallet: each
// has its own folder, and gets its own files back with its own database.
func TestKeptFilesAreOneWalletsNotOneIds(t *testing.T) {
	k, st, wid, _ := newTestKept(t)
	ctx := context.Background()
	if err := k.Backup(ctx, wid, 1); err != nil {
		t.Fatal(err)
	}
	first, _ := k.List(ctx, wid)
	if len(first) != 1 {
		t.Fatalf("files = %+v, want 1", first)
	}
	created := func(at string) {
		t.Helper()
		if _, err := st.Write().Exec(`UPDATE wallets SET created_at = ? WHERE id = ?`, at, wid); err != nil {
			t.Fatal(err)
		}
	}
	// Another wallet with the id, older or newer than the first one's copy.
	for _, at := range []string{"2026-09-01T08:00:00.000Z", "2026-10-01T08:00:00.000Z"} {
		created(at)
		if files, err := k.List(ctx, wid); err != nil || len(files) != 0 {
			t.Errorf("created %s: list = %+v, %v, want none", at, files, err)
		}
		if _, err := k.Open(ctx, wid, first[0].Name); !errors.Is(err, ErrNoFile) {
			t.Errorf("created %s: Open = %v, want ErrNoFile", at, err)
		}
		if err := k.Delete(ctx, wid, first[0].Name); !errors.Is(err, ErrNoFile) {
			t.Errorf("created %s: Delete = %v, want ErrNoFile", at, err)
		}
		if err := k.prune(ctx, wid, 0); err != nil {
			t.Fatal(err)
		}
	}
	created("2026-09-28T10:15:00.750Z")
	if files, err := k.List(ctx, wid); err != nil || len(files) != 1 {
		t.Errorf("the first wallet's files = %+v, %v, want its copy", files, err)
	}
}

func TestKeptRemovesLeftoverTemporaryFiles(t *testing.T) {
	k, _, _, _ := newTestKept(t)
	dir := filepath.Join(k.dir, "db")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	left := []string{".cloudbank-20260901-000000.db.tmp", ".cloudbank-20260901-000000.db.tmp-journal"}
	for _, name := range append(left, "notes.tmp") {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := k.Backup(context.Background(), Database, 1); err != nil {
		t.Fatal(err)
	}
	for _, name := range left {
		if _, err := os.Stat(filepath.Join(dir, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s is still there (%v)", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "notes.tmp")); err != nil {
		t.Errorf("a file that is not CloudBank's is gone: %v", err)
	}
}

// copierFunc is a Copier made of a function.
type copierFunc func(ctx context.Context, dest string) error

func (f copierFunc) Backup(ctx context.Context, dest string) error { return f(ctx, dest) }

// A failed run gives its code, loses no copy, and is tried again an hour later.
func TestKeptRetriesAFailedRunAfterAnHour(t *testing.T) {
	k, st, _, now := newTestKept(t)
	ctx := context.Background()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 1); err != nil {
		t.Fatal(err)
	}
	run := func(wantError string, wantFiles int) {
		t.Helper()
		if err := k.RunDue(ctx, log); err != nil {
			t.Fatal(err)
		}
		s, err := k.Schedule(ctx, Database)
		if err != nil || s.LastError != wantError {
			t.Fatalf("schedule = %+v, %v, want error %q", s, err, wantError)
		}
		if files, err := k.List(ctx, Database); err != nil || len(files) != wantFiles {
			t.Fatalf("files = %+v, %v, want %d", files, err, wantFiles)
		}
	}
	run("", 1)

	calls := 0
	k.hot = copierFunc(func(ctx context.Context, _ string) error {
		calls++
		// The attempt is already on record while the copy is being made.
		if s, _ := k.Schedule(ctx, Database); s.LastError != codeInterrupted || s.LastRunAt != now.Format(time.RFC3339) {
			t.Errorf("during the copy = %+v", s)
		}
		return fmt.Errorf("vacuum into: %w", syscall.ENOSPC)
	})
	*now = now.Add(24 * time.Hour)
	run(codeDiskFull, 1)
	*now = now.Add(59 * time.Minute)
	run(codeDiskFull, 1)
	if calls != 1 {
		t.Fatalf("tried %d times within the hour, want 1", calls)
	}
	*now = now.Add(time.Minute)
	run(codeDiskFull, 1)
	if calls != 2 {
		t.Fatalf("tried %d times after an hour, want 2", calls)
	}
	k.hot = st
	*now = now.Add(time.Hour)
	run("", 1)
	if files, _ := k.List(ctx, Database); files[0].CreatedAt != now.Format(time.RFC3339) {
		t.Errorf("newest copy = %+v", files[0])
	}
}

// No attempt on record, no copy.
func TestKeptDoesNotCopyWhatItCannotRecord(t *testing.T) {
	k, st, _, _ := newTestKept(t)
	ctx := context.Background()
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Write().Exec(`CREATE TRIGGER no_record BEFORE UPDATE ON backup_schedules
		BEGIN SELECT RAISE(ABORT, 'no'); END`); err != nil {
		t.Fatal(err)
	}
	if err := k.RunDue(ctx, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	if files, _ := k.List(ctx, Database); len(files) != 0 {
		t.Fatalf("files = %+v, want none", files)
	}
}

func TestKeptErrorCodes(t *testing.T) {
	k, st, wid, _ := newTestKept(t)
	k.wallets.SetAttachments(attachment.NewService(st.Write(), t.TempDir()))
	// Attachment rows without their transactions or files; a size of 200 MiB
	// passes the limit only as base64, and is refused before the file is read.
	if _, err := st.Write().Exec(`PRAGMA foreign_keys = OFF`); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		size int64
		want string
	}{{10, codeAttachmentMissing}, {200 << 20, codeTooLarge}} {
		if _, err := st.Write().Exec(`INSERT INTO attachments (wallet_id, transaction_id, filename, content_type, size, storage_key)
			VALUES (?, 1, 'a.pdf', 'application/pdf', ?, ?)`, wid, c.size, c.want); err != nil {
			t.Fatal(err)
		}
		if err := k.Backup(context.Background(), wid, 1); err == nil || errorCode(err) != c.want {
			t.Errorf("size %d = %v, want %s", c.size, err, c.want)
		}
	}
	for err, want := range map[error]string{
		errors.New("vacuum into: database or disk is full (13)"): codeDiskFull,
		os.ErrPermission: codeFailed,
	} {
		if got := errorCode(err); got != want {
			t.Errorf("errorCode(%v) = %s, want %s", err, got, want)
		}
	}
}
