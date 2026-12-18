package backup

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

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

func TestKeptRunsDueKeepsNewestAndServesOnlyItsFiles(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	ctx := context.Background()
	wal, err := db.New(st.Write()).CreateWallet(ctx, db.CreateWalletParams{Title: "Home"})
	if err != nil {
		t.Fatal(err)
	}
	k := NewKept(st.Write(), dir, st, NewService(st.Write()))
	now := time.Date(2026, 9, 28, 10, 15, 0, 0, time.UTC)
	k.now = func() time.Time { return now }
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	if err := k.SetSchedule(ctx, Database, "hourly", 7); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("hourly = %v, want ErrInvalidSchedule", err)
	}
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 0); !errors.Is(err, ErrInvalidSchedule) {
		t.Fatalf("keep 0 = %v, want ErrInvalidSchedule", err)
	}
	if s, _ := k.Schedule(ctx, wal.ID); s.Frequency != FrequencyOff || s.Keep != DefaultKeep {
		t.Fatalf("unset wallet schedule = %+v", s)
	}
	if err := k.SetSchedule(ctx, Database, FrequencyDaily, 2); err != nil {
		t.Fatal(err)
	}
	if err := k.SetSchedule(ctx, wal.ID, FrequencyWeekly, 1); err != nil {
		t.Fatal(err)
	}

	// Three days, checked twice a day: one copy a day, the newest two kept.
	for range 6 {
		if err := k.RunDue(ctx, log); err != nil {
			t.Fatal(err)
		}
		now = now.Add(12 * time.Hour)
	}
	files, err := k.List(Database)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 2 || files[0].Name != "cloudbank-20260930-101500.db" || files[1].Name != "cloudbank-20260929-101500.db" {
		t.Fatalf("database backups = %+v", files)
	}
	f, err := k.Open(Database, files[0].Name)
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
	wfiles, _ := k.List(wal.ID)
	if len(wfiles) != 1 {
		t.Fatalf("wallet backups = %+v", wfiles)
	}
	wf, err := k.Open(wal.ID, wfiles[0].Name)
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
		if _, err := k.Open(Database, name); !errors.Is(err, ErrNoFile) {
			t.Errorf("Open(db, %q) = %v, want ErrNoFile", name, err)
		}
		if err := k.Delete(Database, name); !errors.Is(err, ErrNoFile) {
			t.Errorf("Delete(db, %q) = %v, want ErrNoFile", name, err)
		}
	}
	if err := k.Delete(Database, files[1].Name); err != nil {
		t.Fatal(err)
	}
	if files, _ := k.List(Database); len(files) != 1 {
		t.Fatalf("after delete = %+v", files)
	}
}
