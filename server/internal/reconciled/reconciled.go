// Package reconciled counts the reconciled transactions a change touches, and
// refuses the change when they are more than its sender knows of. Only a request
// that says how many it knows of is ever refused.
package reconciled

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
)

// Account is how many of an account's reconciled transactions a change touches.
type Account struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// Found is every reconciled transaction a change touches, by account.
type Found struct {
	Count    int       `json:"count"`
	Accounts []Account `json:"accounts"`
}

// Refused is the error of a change that touches more than its limit.
type Refused struct{ Found }

func (e *Refused) Error() string {
	return fmt.Sprintf("the change touches %d reconciled transactions", e.Count)
}

type limitKey struct{}

type limit struct {
	walletID int64
	most     int
}

// WithLimit makes Check refuse what touches more than most reconciled
// transactions of this wallet.
func WithLimit(ctx context.Context, walletID int64, most int) context.Context {
	return context.WithValue(ctx, limitKey{}, limit{walletID, most})
}

// Querier is a database, or the transaction that also makes the change.
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// Check refuses a change to ids that goes over the limit in ctx, and nothing
// when there is none. Call it in the transaction that makes the change, before a
// status changes or a row goes. bothSides counts the other side of a transfer
// too, for a change that reaches it.
func Check(ctx context.Context, q Querier, ids []int64, bothSides bool) error {
	l, ok := ctx.Value(limitKey{}).(limit)
	if !ok {
		return nil
	}
	found, err := Count(ctx, q, l.walletID, ids, bothSides)
	if err == nil && found.Count > l.most {
		return &Refused{found}
	}
	return err
}

// Count finds the reconciled transactions among ids. Another wallet's are not
// counted.
func Count(ctx context.Context, q Querier, walletID int64, ids []int64, bothSides bool) (Found, error) {
	found := Found{Accounts: []Account{}}
	list, err := json.Marshal(ids)
	if err != nil {
		return found, err
	}
	// The ids are one parameter: a selection may have more than SQLite takes.
	rows, err := q.QueryContext(ctx, `WITH named AS (SELECT value AS id FROM json_each(?1)),
touched AS (
  SELECT id FROM named
  UNION SELECT tr.txn_to_id FROM named JOIN transfers tr ON tr.txn_from_id = named.id WHERE ?2
  UNION SELECT tr.txn_from_id FROM named JOIN transfers tr ON tr.txn_to_id = named.id WHERE ?2)
SELECT a.id, a.name, COUNT(*) FROM touched
JOIN transactions t ON t.id = touched.id
JOIN accounts a ON a.id = t.account_id
WHERE t.wallet_id = ?3 AND t.status = 2
GROUP BY a.id ORDER BY a.name, a.id`, string(list), bothSides, walletID)
	if err != nil {
		return found, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var a Account
		if err := rows.Scan(&a.ID, &a.Name, &a.Count); err != nil {
			return found, err
		}
		found.Count += a.Count
		found.Accounts = append(found.Accounts, a)
	}
	return found, rows.Err()
}
