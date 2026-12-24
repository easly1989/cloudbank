package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

func opTestStore(t *testing.T) (*Store, *Ops) {
	t.Helper()
	st := newTestStore(t)
	for _, q := range []string{
		`CREATE TABLE note (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT UNIQUE)`,
		`INSERT INTO note (text) VALUES ('old')`,
	} {
		if _, err := st.Write().Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	ops := NewOps(st.Write())
	t.Cleanup(func() { _ = ops.Close() })
	return st, ops
}

func notes(t *testing.T, st *Store) string {
	t.Helper()
	var s, seq sql.NullString
	if err := st.Read().QueryRow(`SELECT (SELECT group_concat(text, ',') FROM (SELECT text FROM note ORDER BY id)),
		(SELECT seq FROM sqlite_sequence WHERE name = 'note')`).Scan(&s, &seq); err != nil {
		t.Fatal(err)
	}
	return s.String + " seq " + seq.String
}

// A service's transactions nest in the op, are visible to it alone until its
// end, and go with it when it fails, AUTOINCREMENT counters included.
func TestOpTransactionNests(t *testing.T) {
	st, ops := opTestStore(t)
	service := func(ctx context.Context, text string, commit bool) error {
		tx, err := ops.DB().BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if _, err := tx.ExecContext(ctx, `INSERT INTO note (text) VALUES (?)`, text); err != nil {
			return err
		}
		// Outside its transaction while it is open: a deadlock on a pool of one.
		var n int
		if err := ops.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM note WHERE text = ?`, text).Scan(&n); err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("the op does not see its own %q", text)
		}
		if !commit {
			return nil
		}
		return tx.Commit()
	}

	failed := errors.New("failed after the handler")
	err := ops.Do(t.Context(), func(ctx context.Context) error {
		if err := errors.Join(service(ctx, "a", true), service(ctx, "b", true)); err != nil {
			return err
		}
		return failed
	})
	if !errors.Is(err, failed) {
		t.Fatalf("do = %v, want the forced failure", err)
	}
	if got := notes(t, st); got != "old seq 1" {
		t.Fatalf("after a failed op: %s", got)
	}

	if err := ops.Do(t.Context(), func(ctx context.Context) error {
		err := errors.Join(service(ctx, "a", true), service(ctx, "dropped", false), service(ctx, "c", true))
		if got := notes(t, st); got != "old seq 1" {
			t.Errorf("another reader sees a half done op: %s", got)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := notes(t, st); got != "old,a,c seq 3" {
		t.Fatalf("after a committed op: %s", got)
	}

	if err := service(context.Background(), "late", true); !errors.Is(err, errNoOp) {
		t.Fatalf("a write outside an op = %v, want %v", err, errNoOp)
	}
	func() {
		defer func() { _ = recover() }()
		_ = ops.Do(t.Context(), func(ctx context.Context) error {
			_ = service(ctx, "panicked", true)
			panic("handler")
		})
	}()
	if err := ops.Do(t.Context(), func(ctx context.Context) error { return service(ctx, "d", true) }); err != nil {
		t.Fatalf("an op after a panic: %v", err)
	}
	if got := notes(t, st); got != "old,a,c,d seq 4" {
		t.Fatalf("after a panic: %s", got)
	}
}

// When SQLite itself rolls the transaction back, a service that carries on must
// not commit its next writes alone.
func TestOpTransactionLost(t *testing.T) {
	st, ops := opTestStore(t)
	err := ops.Do(t.Context(), func(ctx context.Context) error {
		if _, err := ops.DB().ExecContext(ctx, `INSERT INTO note (text) VALUES ('first')`); err != nil {
			return err
		}
		if _, err := ops.DB().ExecContext(ctx, `INSERT OR ROLLBACK INTO note (text) VALUES ('old')`); err == nil {
			t.Error("the statement did not fail")
		}
		tx, err := ops.DB().BeginTx(ctx, nil)
		if err != nil {
			return nil // a service that ignores the error
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO note (text) VALUES ('second')`)
		return errors.Join(err, tx.Commit())
	})
	if !errors.Is(err, ErrOpLost) {
		t.Errorf("Do = %v, want %v", err, ErrOpLost)
	}
	if got := notes(t, st); got != "old seq 1" {
		t.Errorf("half an op was committed: %s", got)
	}
}

// A cancellation reaches the database from another goroutine, so nothing in an
// op may be cancellable, and what the caller's context does changes nothing.
func TestOpTakesNoCancellation(t *testing.T) {
	st, ops := opTestStore(t)
	caller, cancel := context.WithCancel(t.Context())
	if err := ops.Do(caller, func(ctx context.Context) error {
		cancel()
		if _, err := ops.DB().ExecContext(ctx, `INSERT INTO note (text) VALUES ('kept')`); err != nil {
			t.Error(err)
		}
		own, stop := context.WithTimeout(ctx, time.Hour)
		defer stop()
		_, exec := ops.DB().ExecContext(own, `INSERT INTO note (text) VALUES ('x')`)
		_, begin := ops.DB().BeginTx(own, nil)
		rows, query := ops.DB().QueryContext(own, `SELECT 1`)
		if query == nil {
			_ = errors.Join(rows.Close(), rows.Err())
		}
		for name, err := range map[string]error{"exec": exec, "begin": begin, "query": query} {
			if !errors.Is(err, errCancel) {
				t.Errorf("%s with a timeout = %v, want %v", name, err, errCancel)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := notes(t, st); got != "old,kept seq 2" {
		t.Fatalf("after the op: %s", got)
	}
}

// A hook runs with the transaction it was added in: the op's, or a service's
// own that was rolled back inside an op that went on.
func TestOpHooks(t *testing.T) {
	_, ops := opTestStore(t)
	run := func(fail error) (ran []string) {
		add := func(name string) {
			ops.OnCommit(func() { ran = append(ran, name+" kept") })
			ops.OnRollback(func() { ran = append(ran, name+" undone") })
		}
		if err := ops.Do(t.Context(), func(ctx context.Context) error {
			add("first")
			tx, err := ops.DB().BeginTx(ctx, nil)
			if err != nil {
				return err
			}
			add("dropped")
			if err := tx.Rollback(); err != nil {
				return err
			}
			add("last")
			if len(ran) > 0 {
				t.Errorf("ran before the end: %v", ran)
			}
			return fail
		}); !errors.Is(err, fail) {
			t.Fatal(err)
		}
		return ran
	}
	if got, want := run(nil), []string{"dropped undone", "first kept", "last kept"}; !slices.Equal(got, want) {
		t.Errorf("committed op: %v, want %v", got, want)
	}
	if got, want := run(errors.New("failed")), []string{"dropped undone", "first undone", "last undone"}; !slices.Equal(got, want) {
		t.Errorf("failed op: %v, want %v", got, want)
	}

	ran := false
	var none *Ops
	none.OnRollback(func() { t.Error("a rollback hook ran outside an op") })
	none.OnCommit(func() { ran = true })
	if !ran {
		t.Error("a commit hook did not run outside an op")
	}
}
