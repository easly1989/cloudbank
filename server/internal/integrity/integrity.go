// Package integrity runs data-consistency checks over a wallet and offers safe
// automatic fixes for the issues that have an unambiguous resolution.
package integrity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/easly1989/cloudbank/server/internal/reconciled"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Issue types.
const (
	TypeSplitSum         = "split_sum"
	TypeOrphanTransfer   = "orphan_transfer_leg"
	TypeCategorySign     = "category_sign"
	TypeFutureReconciled = "future_reconciled"
)

// Resolve actions (#958).
const (
	ActionFlip     = "flip"     // invert the amount's sign (category_sign only)
	ActionIgnore   = "ignore"   // the row is fine: no longer reported for the type
	ActionUnignore = "unignore" // report it again
)

var (
	// ErrInvalid is a resolve request with an unknown type or action, no ids,
	// or an action the type does not take.
	ErrInvalid = errors.New("integrity: invalid resolve request")
	// ErrNotFound is an id that is not a transaction of the wallet.
	ErrNotFound = errors.New("integrity: transaction not found")
	// ErrNotApplicable is a flip or ignore of a row the check does not report
	// for the type (any more).
	ErrNotApplicable = errors.New("integrity: transaction does not have this problem")
)

// Row is one transaction an issue names, with what its list shows.
type Row struct {
	ID           int64  `json:"id"`
	AccountID    int64  `json:"accountId"`
	Date         string `json:"date"`
	Amount       int64  `json:"amount"`
	PayeeName    string `json:"payeeName"`
	CategoryName string `json:"categoryName"`
	Memo         string `json:"memo"`
	IsSplit      bool   `json:"isSplit"`
}

// maxRows is how many rows an issue details, the newest ones; Count, IDs and
// IgnoredCount cover them all.
const maxRows = 200

// Issue is one category of anomaly found in a wallet. Count, IDs and Rows are
// the rows still reported; Ignored are the ones the user set aside for it. An
// issue whose rows are all set aside is still listed, with Count 0.
type Issue struct {
	Type         string  `json:"type"`
	Description  string  `json:"description"`
	Suggestion   string  `json:"suggestion"`
	Count        int     `json:"count"`
	IDs          []int64 `json:"ids"`
	Fixable      bool    `json:"fixable"`
	Rows         []Row   `json:"rows"`
	IgnoredCount int     `json:"ignoredCount"`
	Ignored      []Row   `json:"ignored"`
}

// Service runs integrity checks against the database.
type Service struct {
	db   *sql.DB // write pool (fixes)
	read *sql.DB // read pool (checks)
}

// NewService builds an integrity Service backed by the write connection pool for
// both checks and fixes.
func NewService(write *sql.DB) *Service {
	return &Service{db: write, read: write}
}

// NewServiceWithRead builds a Service whose read-only checks run on the read
// pool while fixes use the single write connection.
func NewServiceWithRead(read, write *sql.DB) *Service {
	return &Service{db: write, read: read}
}

// problem is one check: its test on a transaction t (with its category c
// joined, NULL when it has none), in the order the check reports them.
type problem struct {
	typ, cond, desc, sugg string
	fixable               bool
}

var problems = []problem{
	{TypeSplitSum,
		`t.is_split = 1 AND t.amount <> (SELECT COALESCE(SUM(s.amount), 0) FROM splits s WHERE s.transaction_id = t.id)`,
		"split transactions whose split lines do not sum to the transaction amount",
		"open each transaction and correct its split lines", false},
	{TypeOrphanTransfer,
		`t.payment_mode = 5 AND NOT EXISTS (SELECT 1 FROM transfers tr WHERE tr.txn_from_id = t.id OR tr.txn_to_id = t.id)`,
		"transfer legs that are no longer paired with another transaction",
		"review these transactions and recreate the transfer or change their payment mode", false},
	// Not a split and not a transfer leg: inverting the sign touches one row only.
	{TypeCategorySign,
		`t.is_split = 0 AND t.payment_mode <> 5 AND t.amount <> 0
  AND NOT EXISTS (SELECT 1 FROM transfers tr WHERE tr.txn_from_id = t.id OR tr.txn_to_id = t.id)
  AND ((c.is_income = 1 AND t.amount < 0) OR (c.is_income = 0 AND t.amount > 0))`,
		"transactions whose amount sign disagrees with their category type (income vs expense)",
		"re-categorise the transaction or correct the amount sign", false},
	// date('now') is the UTC day, as Fix's.
	{TypeFutureReconciled,
		`t.status = 2 AND t.date > date('now')`,
		"transactions marked reconciled but dated in the future",
		"downgrade them to cleared (this fix is applied automatically)", true},
}

func problemOf(typ string) (problem, bool) {
	for _, p := range problems {
		if p.typ == typ {
			return p, true
		}
	}
	return problem{}, false
}

const rowsFrom = `
FROM transactions t
LEFT JOIN payees p ON p.id = t.payee_id
LEFT JOIN categories c ON c.id = t.category_id
WHERE t.wallet_id = ? AND (`

// rows lists the wallet's transactions with problem p, split into the reported
// ones and the ones set aside for it.
func (s *Service) rows(ctx context.Context, walletID int64, p problem) (reported, ignored []Row, err error) {
	q := `SELECT t.id, t.account_id, t.date, t.amount, COALESCE(p.name, ''), COALESCE(c.name, ''), t.memo, t.is_split,
  EXISTS (SELECT 1 FROM integrity_ignored i WHERE i.transaction_id = t.id AND i.type = ?)` +
		rowsFrom + p.cond + `)
ORDER BY t.date DESC, t.id DESC`
	rs, err := s.read.QueryContext(ctx, q, p.typ, walletID)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rs.Close() }()
	reported, ignored = []Row{}, []Row{}
	for rs.Next() {
		var r Row
		var skip bool
		if err := rs.Scan(&r.ID, &r.AccountID, &r.Date, &r.Amount, &r.PayeeName, &r.CategoryName, &r.Memo, &r.IsSplit, &skip); err != nil {
			return nil, nil, err
		}
		if skip {
			ignored = append(ignored, r)
		} else {
			reported = append(reported, r)
		}
	}
	return reported, ignored, rs.Err()
}

// Check runs every consistency check and returns the issues found (empty when
// the wallet is healthy).
func (s *Service) Check(ctx context.Context, walletID int64) ([]Issue, error) {
	issues := make([]Issue, 0)
	for _, p := range problems {
		reported, ignored, err := s.rows(ctx, walletID, p)
		if err != nil {
			return nil, err
		}
		if len(reported) == 0 && len(ignored) == 0 {
			continue
		}
		ids := make([]int64, len(reported))
		for i, r := range reported {
			ids[i] = r.ID
		}
		issues = append(issues, Issue{
			Type: p.typ, Description: p.desc, Suggestion: p.sugg, Count: len(reported), IDs: ids,
			Fixable: p.fixable, Rows: reported[:min(len(reported), maxRows)],
			IgnoredCount: len(ignored), Ignored: ignored[:min(len(ignored), maxRows)],
		})
	}
	return issues, nil
}

// WalletReport is what Check found in one wallet, for the check of every
// wallet (#959): the issue types and how many of each, without their ids.
type WalletReport struct {
	ID     int64        `json:"id"`
	Title  string       `json:"title"`
	Issues []IssueCount `json:"issues"`
}

// IssueCount is how many of one issue type a wallet has.
type IssueCount struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

// CheckAll runs Check on every wallet of the installation (administrators).
func (s *Service) CheckAll(ctx context.Context) ([]WalletReport, error) {
	wallets, err := db.New(s.read).ListAllWallets(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]WalletReport, 0, len(wallets))
	for _, w := range wallets {
		issues, err := s.Check(ctx, w.ID)
		if err != nil {
			return nil, err
		}
		r := WalletReport{ID: w.ID, Title: w.Title, Issues: make([]IssueCount, 0, len(issues))}
		for _, i := range issues {
			r.Issues = append(r.Issues, IssueCount{Type: i.Type, Count: i.Count})
		}
		out = append(out, r)
	}
	return out, nil
}

// Fix applies the automatic remedy for a fixable issue type and returns the
// number of rows changed. Only future-reconciled is auto-fixable (downgraded to
// cleared); other types require manual review. Rows set aside for the type stay
// as they are.
func (s *Service) Fix(ctx context.Context, walletID int64, issueType string) (int, error) {
	switch issueType {
	case TypeFutureReconciled:
		const which = ` WHERE wallet_id = ? AND status = 2 AND date > ?
  AND NOT EXISTS (SELECT 1 FROM integrity_ignored i WHERE i.transaction_id = transactions.id AND i.type = ?)`
		args := []any{walletID, time.Now().UTC().Format("2006-01-02"), issueType}
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return 0, err
		}
		defer func() { _ = tx.Rollback() }()
		var list string
		var ids []int64
		if err := tx.QueryRowContext(ctx, `SELECT json_group_array(id) FROM transactions`+which, args...).Scan(&list); err != nil {
			return 0, err
		}
		if err := json.Unmarshal([]byte(list), &ids); err != nil {
			return 0, err
		}
		if err := reconciled.Check(ctx, tx, ids, false); err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE transactions SET status = 1`+which, args...); err != nil {
			return 0, err
		}
		return len(ids), tx.Commit()
	default:
		return 0, fmt.Errorf("issue type %q has no automatic fix", issueType)
	}
}

// Resolve applies action to the given transactions for one problem type, all
// or nothing, and returns how many rows changed. Every id must be a
// transaction of the wallet (ErrNotFound); flip and ignore act only on rows
// that have the problem (ErrNotApplicable), and flip only on category_sign,
// whose rows are never splits or transfer legs, and never on a row set aside.
func (s *Service) Resolve(ctx context.Context, walletID int64, typ, action string, ids []int64) (int, error) {
	p, ok := problemOf(typ)
	if !ok || len(ids) == 0 {
		return 0, ErrInvalid
	}
	switch action {
	case ActionIgnore, ActionUnignore:
	case ActionFlip:
		if typ != TypeCategorySign {
			return 0, ErrInvalid
		}
	default:
		return 0, ErrInvalid
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	changed := 0
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if seen[id] { // a repeated id must not flip back
			continue
		}
		seen[id] = true
		var owner int64
		err := tx.QueryRowContext(ctx, `SELECT wallet_id FROM transactions WHERE id = ?`, id).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != walletID) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if action != ActionUnignore {
			var has, aside bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1`+rowsFrom+p.cond+`) AND t.id = ?),
  EXISTS (SELECT 1 FROM integrity_ignored WHERE transaction_id = ? AND type = ?)`,
				walletID, id, id, typ).Scan(&has, &aside); err != nil {
				return 0, err
			}
			if !has || (aside && action == ActionFlip) {
				return 0, ErrNotApplicable
			}
		}
		var res sql.Result
		switch action {
		case ActionFlip:
			res, err = tx.ExecContext(ctx, `UPDATE transactions SET amount = -amount,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, id)
		case ActionIgnore:
			res, err = tx.ExecContext(ctx,
				`INSERT OR IGNORE INTO integrity_ignored (wallet_id, transaction_id, type) VALUES (?, ?, ?)`,
				walletID, id, typ)
		case ActionUnignore:
			res, err = tx.ExecContext(ctx,
				`DELETE FROM integrity_ignored WHERE wallet_id = ? AND transaction_id = ? AND type = ?`,
				walletID, id, typ)
		}
		if err != nil {
			return 0, err
		}
		n, _ := res.RowsAffected()
		changed += int(n)
	}
	if action == ActionFlip { // which leaves the statuses as they are
		if err := reconciled.Check(ctx, tx, ids, false); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return changed, nil
}
