//go:build android || phone

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

// Why Inspect refuses a database.
var (
	ErrDamaged = errors.New("the database is damaged")
	ErrNewer   = errors.New("the database is from a newer version")
	ErrForeign = errors.New("not a CloudBank database")
)

// shape lists every table with its columns, and every index, trigger and view
// with what it does. A table's own text depends on how it got its columns.
// SQLite lets nobody make a trigger with a name of its own, but runs one that
// was written into the file.
const shape = `SELECT m.type || ' ' || m.name || ' ' || COALESCE(c.name, iif(m.type = 'table', '', m.sql), '')
	FROM sqlite_master m LEFT JOIN pragma_table_xinfo(m.name) c ON m.type = 'table'
	WHERE m.type NOT IN ('table', 'index') OR m.name NOT LIKE 'sqlite\_%' ESCAPE '\' ORDER BY 1`

// Inspect looks at the database in dataDir, which can come from anywhere (#1013):
// it must be sound, and have exactly the tables of a version that this build can
// bring up to date. It changes no row and runs no migration, but takes in a WAL
// left beside the file. read, if not nil, then gets the database.
func Inspect(ctx context.Context, dataDir string, read func(*sql.DB) error) error {
	d, err := openPool(filepath.Join(dataDir, "cloudbank.db"))
	if err != nil {
		return damaged(err)
	}
	d.SetMaxOpenConns(1)
	err = inspect(ctx, d)
	if err == nil && read != nil {
		err = read(d)
	}
	return errors.Join(err, d.Close())
}

func inspect(ctx context.Context, d *sql.DB) error {
	found, err := column(ctx, d, `PRAGMA integrity_check(1)`)
	if err != nil {
		return damaged(err)
	}
	if !slices.Equal(found, []string{"ok"}) {
		return fmt.Errorf("%w: %s", ErrDamaged, strings.Join(found, "; "))
	}
	applied, err := column(ctx, d, `SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrForeign, err)
	}
	known, err := fs.Glob(migrationsFS, "migrations/*.sql")
	if err != nil {
		return err
	}
	for i := range known {
		known[i] = strings.TrimPrefix(known[i], "migrations/")
	}
	if n := len(applied); n == 0 || applied[n-1] > known[len(known)-1] {
		if n == 0 {
			return ErrForeign
		}
		return fmt.Errorf("%w: %s", ErrNewer, applied[n-1])
	}
	if len(applied) > len(known) || !slices.Equal(applied, known[:len(applied)]) {
		return fmt.Errorf("%w: its migrations are not CloudBank's", ErrForeign)
	}

	// What the same migrations make of nothing.
	model, err := openPool(":memory:")
	if err != nil {
		return err
	}
	defer func() { _ = model.Close() }()
	model.SetMaxOpenConns(1) // each connection has a database of its own
	if err := migrateUpTo(model, applied[len(applied)-1]); err != nil {
		return err
	}
	want, err := column(ctx, model, shape)
	if err != nil {
		return err
	}
	got, err := column(ctx, d, shape)
	if err != nil {
		return damaged(err)
	}
	if !slices.Equal(got, want) {
		return fmt.Errorf("%w: its tables are not CloudBank's", ErrForeign)
	}
	return nil
}

// damaged is what SQLite says of a file that it cannot read. A full disk, or
// another error of the system's, says nothing about the file.
func damaged(err error) error {
	var system syscall.Errno
	if strings.Contains(err.Error(), "disk is full") || errors.As(err, &system) || errors.Is(err, context.Canceled) {
		return err
	}
	return fmt.Errorf("%w: %w", ErrDamaged, err)
}

func column(ctx context.Context, d *sql.DB, query string) ([]string, error) {
	rows, err := d.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}
