// Package store owns the SQLite database: connection management, schema
// migrations, and (in later milestones) the sqlc-generated queries.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"time"

	_ "modernc.org/sqlite" // pure-Go driver, registered as "sqlite"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Store holds the database handles. SQLite allows only one writer at a time, so
// writes go through a dedicated pool capped at a single connection (which
// serializes them and avoids SQLITE_BUSY), while reads use a separate pool that
// can open many connections. Both point at the same WAL-mode database file.
type Store struct {
	read   *sql.DB
	write  *sql.DB
	health *sql.DB
	path   string
}

// Open opens (creating if needed) the database under dataDir, applies all
// pending migrations, and returns a ready Store.
func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	dbPath := filepath.Join(dataDir, "cloudbank.db")

	write, err := openPool(dbPath)
	if err != nil {
		return nil, fmt.Errorf("open write pool: %w", err)
	}
	// Single writer: serialize all writes through one connection.
	write.SetMaxOpenConns(1)

	read, err := openPool(dbPath)
	if err != nil {
		_ = write.Close()
		return nil, fmt.Errorf("open read pool: %w", err)
	}
	// As many readers as the server can run at once, and at least four (#833):
	// 25 page loads used to open 25 connections, each with its own SQLite page
	// cache, and took the server to about 1 GB. Past that number a request
	// waits for a free connection. No request holds more than one read
	// connection at a time, so waiting cannot deadlock. Two stay open when
	// idle, as by default, and the others close after a while.
	read.SetMaxOpenConns(max(4, runtime.GOMAXPROCS(0)))
	read.SetConnMaxIdleTime(2 * time.Minute)

	// The health check's own connection: behind a busy read pool it would
	// wait, and a container probe would call the server unhealthy for it.
	health, err := openPool(dbPath)
	if err != nil {
		_ = write.Close()
		_ = read.Close()
		return nil, fmt.Errorf("open health pool: %w", err)
	}
	health.SetMaxOpenConns(1)

	s := &Store{read: read, write: write, health: health, path: dbPath}
	// Migrations run on the single write connection.
	if err := migrate(s.write); err != nil {
		_ = s.Close()
		return nil, err
	}
	// The database may be a restored backup: linked phones have to notice (0086).
	q := db.New(s.write)
	if err := errors.Join(q.BeginSyncEpoch(context.Background()), q.PruneSyncEpochs(context.Background())); err != nil {
		_ = s.Close()
		return nil, fmt.Errorf("begin sync epoch: %w", err)
	}
	return s, nil
}

// openPool opens a connection pool with CloudBank's standard pragmas.
func openPool(dbPath string) (*sql.DB, error) {
	dsn := "file:" + dbPath + "?" + url.Values{
		"_pragma": {
			"journal_mode(WAL)",
			"foreign_keys(ON)",
			"busy_timeout(5000)",
			"synchronous(NORMAL)",
		},
	}.Encode()

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

// Read returns the read connection pool.
func (s *Store) Read() *sql.DB { return s.read }

// Write returns the single-connection write pool.
func (s *Store) Write() *sql.DB { return s.write }

// Ping verifies the database is reachable; it satisfies the health check.
func (s *Store) Ping() error { return s.health.Ping() }

// Backup writes a consistent, fully-vacuumed copy of the database to destPath
// using SQLite's `VACUUM INTO`. It runs on a read connection: the copy is one
// read transaction, consistent in WAL mode while writes go on. destPath must not
// already exist; only the server's own user can read the copy.
func (s *Store) Backup(ctx context.Context, destPath string) error {
	// VACUUM INTO accepts an empty file, and keeps its mode.
	f, err := os.OpenFile(destPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create backup destination: %w", err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("create backup destination: %w", err)
	}
	if _, err := s.read.ExecContext(ctx, "VACUUM INTO ?", destPath); err != nil {
		return fmt.Errorf("vacuum into: %w", err)
	}
	return nil
}

// Close closes both connection pools.
func (s *Store) Close() error {
	var firstErr error
	if err := s.read.Close(); err != nil {
		firstErr = err
	}
	if err := s.write.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	if err := s.health.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}
