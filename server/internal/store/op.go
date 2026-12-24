package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"sync"
)

// Ops runs a request together with its bookkeeping as one transaction (#976).
//
// The services take a *sql.DB and open their own transactions, which cannot
// nest on the single write connection. Ops gives them a *sql.DB whose
// connections all lead to one held write connection, already inside a
// transaction: their Begin, Commit and Rollback become SAVEPOINT, RELEASE and
// ROLLBACK TO.
//
// One op runs at a time and everything in it belongs to one goroutine. Services
// built on DB must do all their reading and writing through it and must never
// be given to a background loop, whose statements would land in someone else's
// op.
//
// Every statement takes the context Do hands out, or one made from it that
// cannot be cancelled. database/sql answers a cancellation from a goroutine of
// its own: it would close rows while the op uses the same connection, and roll
// back a savepoint after later writes had landed in it.
type Ops struct {
	write *sql.DB
	db    *sql.DB
	mu    sync.Mutex
	cur   *op
}

var (
	errNoOp   = errors.New("store: a statement outside any op")
	errOpOver = errors.New("store: a statement after its op ended")
	errCancel = errors.New("store: a statement in an op with a context that can be cancelled")
	// ErrOpLost means that SQLite ended the op's transaction by itself, as it
	// does on a full disk, for one. Nothing of the op is kept.
	ErrOpLost = errors.New("store: SQLite rolled the op back on its own")
)

// NewOps runs ops on a store's write pool.
func NewOps(write *sql.DB) *Ops {
	s := &Ops{write: write}
	s.db = sql.OpenDB(opConnector{s})
	return s
}

// DB is what the services of an op are built on. It works only inside Do.
func (s *Ops) DB() *sql.DB { return s.db }

// Close closes DB; the write pool stays open.
func (s *Ops) Close() error { return s.db.Close() }

// Do runs f as one op: everything written through DB is committed when f
// returns nil, and nothing otherwise. ctx can be cancelled only until the op
// has the write connection.
func (s *Ops) Do(ctx context.Context, f func(ctx context.Context) error) error {
	conn, err := s.write.Conn(ctx)
	if err != nil {
		return err
	}
	o := &op{}
	defer func() {
		_ = conn.Close()
		o.runHooks()
	}()
	return conn.Raw(func(dc any) (err error) {
		o.dc = dc.(driver.Conn)
		if err := o.exec("BEGIN IMMEDIATE"); err != nil {
			return err
		}
		s.set(o)
		returned := false // stays false when f panics
		defer func() {
			s.set(nil)
			o.mu.Lock()
			defer o.mu.Unlock()
			if returned && err == nil {
				err = o.check(context.Background())
			}
			if returned && err == nil && len(o.saves) > 0 {
				err = fmt.Errorf("store: the op left %v open", o.saves)
			}
			o.over = true
			if returned && err == nil {
				if err = o.exec("COMMIT"); err == nil {
					o.committed = true
					return
				}
			}
			_ = o.exec("ROLLBACK") // fails when SQLite already did
		}()
		err = f(context.WithoutCancel(ctx))
		returned = true
		return err
	})
}

// OnCommit runs f once the running op is committed, and never if it or the
// service's own transaction is rolled back. Outside an op, and on a nil Ops, it
// runs f at once: a service calls it the same way with and without ops.
func (s *Ops) OnCommit(f func()) {
	if !s.hook(opHook{f, true}) {
		f()
	}
}

// OnRollback runs f if what the running op did so far is rolled back. Outside
// an op, and on a nil Ops, it does nothing.
func (s *Ops) OnRollback(f func()) { s.hook(opHook{f, false}) }

func (s *Ops) hook(h opHook) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	o := s.cur
	s.mu.Unlock()
	if o == nil {
		return false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.hooks = append(o.hooks, h)
	return true
}

func (s *Ops) set(o *op) {
	s.mu.Lock()
	s.cur = o
	s.mu.Unlock()
}

// opHook is something the database cannot roll back, such as a file.
type opHook struct {
	f        func()
	onCommit bool
}

// op is one running op.
type op struct {
	mu        sync.Mutex
	dc        driver.Conn
	saves     []string // open savepoints, innermost last
	n         int
	over      bool
	lost      bool
	committed bool
	hooks     []opHook
	undone    []func() // of savepoints rolled back
}

func (o *op) exec(q string) error {
	_, err := o.dc.(driver.ExecerContext).ExecContext(context.Background(), q, nil)
	return err
}

// check runs before every statement. If SQLite has ended the transaction by
// itself, the next SAVEPOINT would start one of its own and its RELEASE would
// commit half a request. BEGIN fails inside a transaction, so one that succeeds
// says that ours is gone.
func (o *op) check(ctx context.Context) error {
	if ctx.Done() != nil {
		return errCancel
	}
	if o.over {
		return errOpOver
	}
	if !o.lost && o.exec("BEGIN") == nil {
		o.lost = true
		_ = o.exec("ROLLBACK")
	}
	if o.lost {
		return ErrOpLost
	}
	return nil
}

func (o *op) runHooks() {
	for _, f := range o.undone {
		f()
	}
	for _, h := range o.hooks {
		if h.onCommit == o.committed {
			h.f()
		}
	}
}

type opConnector struct{ s *Ops }

func (c opConnector) Driver() driver.Driver { return c.s.write.Driver() }

func (c opConnector) Connect(context.Context) (driver.Conn, error) {
	c.s.mu.Lock()
	defer c.s.mu.Unlock()
	if c.s.cur == nil {
		return nil, errNoOp
	}
	return opConn{c.s.cur}, nil
}

// opConn is what the services' pool takes for a connection.
type opConn struct{ o *op }

// Prepare is refused: a prepared statement would run without check.
func (c opConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("store: an op takes no prepared statements")
}

func (c opConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	c.o.mu.Lock()
	defer c.o.mu.Unlock()
	if err := c.o.check(ctx); err != nil {
		return nil, err
	}
	return c.o.dc.(driver.ExecerContext).ExecContext(ctx, q, args)
}

func (c opConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	c.o.mu.Lock()
	defer c.o.mu.Unlock()
	if err := c.o.check(ctx); err != nil {
		return nil, err
	}
	return c.o.dc.(driver.QueryerContext).QueryContext(ctx, q, args)
}

func (c opConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}

func (c opConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if opts.ReadOnly || opts.Isolation != 0 {
		return nil, errors.New("store: an op takes no transaction options")
	}
	c.o.mu.Lock()
	defer c.o.mu.Unlock()
	if err := c.o.check(ctx); err != nil {
		return nil, err
	}
	c.o.n++
	name := fmt.Sprintf("op_%d", c.o.n)
	if err := c.o.exec("SAVEPOINT " + name); err != nil {
		return nil, err
	}
	c.o.saves = append(c.o.saves, name)
	return opSave{c.o, name, len(c.o.hooks)}, nil
}

// Close leaves the held connection open: it is not the pool's.
func (c opConn) Close() error { return nil }

// IsValid keeps a pooled opConn from living into the next op: ResetSession
// guards the ones taken from the pool, IsValid the ones given back.
func (c opConn) IsValid() bool {
	c.o.mu.Lock()
	defer c.o.mu.Unlock()
	return !c.o.over
}

// ResetSession implements driver.SessionResetter.
func (c opConn) ResetSession(context.Context) error {
	if !c.IsValid() {
		return driver.ErrBadConn
	}
	return nil
}

// opSave is a service's own transaction.
type opSave struct {
	o     *op
	name  string
	hooks int // len(o.hooks) when it began
}

func (s opSave) Commit() error {
	s.o.mu.Lock()
	defer s.o.mu.Unlock()
	return s.end("RELEASE")
}

func (s opSave) Rollback() error {
	s.o.mu.Lock()
	defer s.o.mu.Unlock()
	if err := s.end("ROLLBACK TO", "RELEASE"); err != nil {
		return err
	}
	for _, h := range s.o.hooks[s.hooks:] {
		if !h.onCommit {
			s.o.undone = append(s.o.undone, h.f)
		}
	}
	s.o.hooks = s.o.hooks[:s.hooks]
	return nil
}

func (s opSave) end(stmts ...string) error {
	if err := s.o.check(context.Background()); err != nil {
		return err
	}
	// Releasing an outer savepoint would silently end the ones inside it.
	if n := len(s.o.saves); n == 0 || s.o.saves[n-1] != s.name {
		return fmt.Errorf("store: %s is not the innermost of %v", s.name, s.o.saves)
	}
	for _, q := range stmts {
		if err := s.o.exec(q + " " + s.name); err != nil {
			return err
		}
	}
	s.o.saves = s.o.saves[:len(s.o.saves)-1]
	return nil
}
