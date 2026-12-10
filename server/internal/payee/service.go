// Package payee manages payees within a wallet, including merge and
// delete-with-reassignment.
package payee

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// Sentinel errors.
var (
	ErrNotFound      = errors.New("payee: not found")
	ErrDuplicate     = errors.New("payee: name already used")
	ErrSelfReference = errors.New("payee: cannot merge a payee into itself")
	ErrBadTarget     = errors.New("payee: invalid merge target")
)

// DuplicateError says which payee already has a name. Names are compared
// without regard to case or surrounding spaces, so "bar Centrale" is refused
// when "Bar Centrale" exists (#531). It matches ErrDuplicate.
type DuplicateError struct{ Existing string }

func (e *DuplicateError) Error() string {
	return fmt.Sprintf("payee: %q already exists", e.Existing)
}

// Is makes errors.Is(err, ErrDuplicate) hold.
func (e *DuplicateError) Is(target error) bool { return target == ErrDuplicate }

// sameName finds another payee of the wallet with this name, ignoring case.
func (s *Service) sameName(ctx context.Context, walletID, exceptID int64, name string) (*DuplicateError, error) {
	rows, err := s.q.ListPayeesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	for _, p := range rows {
		if p.ID != exceptID && strings.EqualFold(strings.TrimSpace(p.Name), name) {
			return &DuplicateError{Existing: p.Name}, nil
		}
	}
	return nil, nil
}

// Payee is the public representation of a payee.
type Payee struct {
	ID                 int64
	WalletID           int64
	Name               string
	DefaultCategoryID  *int64
	DefaultPaymentMode *int64
}

func toPayee(p db.Payee) Payee {
	out := Payee{ID: p.ID, WalletID: p.WalletID, Name: p.Name}
	if p.DefaultCategoryID.Valid {
		v := p.DefaultCategoryID.Int64
		out.DefaultCategoryID = &v
	}
	if p.DefaultPaymentMode.Valid {
		v := p.DefaultPaymentMode.Int64
		out.DefaultPaymentMode = &v
	}
	return out
}

func nullID(p *int64) sql.NullInt64 {
	if p == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *p, Valid: true}
}

// Service implements payee management.
type Service struct {
	db *sql.DB
	q  *db.Queries // write pool (mutations)
	rq *db.Queries // read pool (read-only methods)
}

// NewService builds a Service backed by the write connection pool for both
// reads and writes.
func NewService(write *sql.DB) *Service {
	return &Service{db: write, q: db.New(write), rq: db.New(write)}
}

// NewServiceWithRead builds a Service whose read-only methods run on the read
// pool while mutations use the single write connection.
func NewServiceWithRead(read, write *sql.DB) *Service {
	return &Service{db: write, q: db.New(write), rq: db.New(read)}
}

// List returns a wallet's payees.
func (s *Service) List(ctx context.Context, walletID int64) ([]Payee, error) {
	rows, err := s.rq.ListPayeesForWallet(ctx, walletID)
	if err != nil {
		return nil, err
	}
	out := make([]Payee, 0, len(rows))
	for _, p := range rows {
		out = append(out, toPayee(p))
	}
	return out, nil
}

// Get returns a payee by id.
func (s *Service) Get(ctx context.Context, id int64) (Payee, error) {
	p, err := s.rq.GetPayee(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return Payee{}, ErrNotFound
	}
	if err != nil {
		return Payee{}, err
	}
	return toPayee(p), nil
}

// LastTransaction is a payee's latest transaction, as the entry sheet shows it.
type LastTransaction struct {
	Date         string `json:"date"`
	Amount       int64  `json:"amount"`
	CurrencyCode string `json:"currencyCode"`
}

// Last returns the payee's latest transaction on or before toDate, leaving
// voided ones out; nil when it has none (#819).
func (s *Service) Last(ctx context.Context, walletID, payeeID int64, toDate string) (*LastTransaction, error) {
	r, err := s.rq.LatestPayeeTransaction(ctx, db.LatestPayeeTransactionParams{
		WalletID: walletID, PayeeID: sql.NullInt64{Int64: payeeID, Valid: true}, ToDate: toDate,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &LastTransaction{Date: r.Date, Amount: r.Amount, CurrencyCode: r.CurrencyCode}, nil
}

// Create adds a payee.
func (s *Service) Create(ctx context.Context, walletID int64, name string, defaultCategoryID, defaultPaymentMode *int64) (Payee, error) {
	name = strings.TrimSpace(name)
	if err := walletref.Check(ctx, s.q, walletID, (&walletref.Refs{}).Category(defaultCategoryID)); err != nil {
		return Payee{}, err
	}
	if dup, err := s.sameName(ctx, walletID, 0, name); err != nil {
		return Payee{}, err
	} else if dup != nil {
		return Payee{}, dup
	}
	p, err := s.q.InsertPayee(ctx, db.InsertPayeeParams{
		WalletID: walletID, Name: name,
		DefaultCategoryID: nullID(defaultCategoryID), DefaultPaymentMode: nullID(defaultPaymentMode),
	})
	if err != nil {
		if isUnique(err) {
			return Payee{}, ErrDuplicate
		}
		return Payee{}, err
	}
	return toPayee(p), nil
}

// Update changes a payee's name and defaults.
func (s *Service) Update(ctx context.Context, id int64, name string, defaultCategoryID, defaultPaymentMode *int64) (Payee, error) {
	name = strings.TrimSpace(name)
	cur, err := s.Get(ctx, id)
	if err != nil {
		return Payee{}, err
	}
	if err := walletref.Check(ctx, s.q, cur.WalletID, (&walletref.Refs{}).Category(defaultCategoryID)); err != nil {
		return Payee{}, err
	}
	if dup, err := s.sameName(ctx, cur.WalletID, id, name); err != nil {
		return Payee{}, err
	} else if dup != nil {
		return Payee{}, dup
	}
	if err := s.q.UpdatePayee(ctx, db.UpdatePayeeParams{
		Name: name, DefaultCategoryID: nullID(defaultCategoryID), DefaultPaymentMode: nullID(defaultPaymentMode), ID: id,
	}); err != nil {
		if isUnique(err) {
			return Payee{}, ErrDuplicate
		}
		return Payee{}, err
	}
	return s.Get(ctx, id)
}

// Delete removes a payee. (Transaction reassignment is added when transactions
// land in a later issue; nothing references payees yet.)
func (s *Service) Delete(ctx context.Context, walletID, id int64) error {
	p, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if p.WalletID != walletID {
		return ErrNotFound
	}
	return s.q.DeletePayee(ctx, id)
}

// Merge reassigns everything pointing at source to target, then deletes source.
func (s *Service) Merge(ctx context.Context, walletID, sourceID, targetID int64) error {
	if sourceID == targetID {
		return ErrSelfReference
	}
	source, err := s.Get(ctx, sourceID)
	if err != nil {
		return err
	}
	target, err := s.Get(ctx, targetID)
	if err != nil {
		return ErrBadTarget
	}
	if source.WalletID != walletID || target.WalletID != walletID {
		return ErrBadTarget
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := mergeInto(ctx, s.q.WithTx(tx), sourceID, targetID); err != nil {
		return err
	}
	return tx.Commit()
}

// mergeInto moves everything that points at source to target — transactions,
// templates, the rules that set it, its ignored recurring payments — then
// deletes source. Both payees are the caller's to have checked.
func mergeInto(ctx context.Context, qtx *db.Queries, sourceID, targetID int64) error {
	to, from := sql.NullInt64{Int64: targetID, Valid: true}, sql.NullInt64{Int64: sourceID, Valid: true}
	if err := qtx.ReassignTransactionPayee(ctx, db.ReassignTransactionPayeeParams{PayeeID: to, PayeeID_2: from}); err != nil {
		return err
	}
	if err := qtx.ReassignTemplatePayee(ctx, db.ReassignTemplatePayeeParams{ToID: to, FromID: from}); err != nil {
		return err
	}
	if err := qtx.ReassignAssignmentPayee(ctx, db.ReassignAssignmentPayeeParams{ToID: to, FromID: from}); err != nil {
		return err
	}
	if err := qtx.CopyRecurringIgnored(ctx, db.CopyRecurringIgnoredParams{ToID: targetID, FromID: sourceID}); err != nil {
		return err
	}
	return qtx.DeletePayee(ctx, sourceID)
}

func isUnique(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "unique")
}
