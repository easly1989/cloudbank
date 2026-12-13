// Package pin keeps the items a user pins to a wallet's dashboard (#903): an
// account, a budget line, a goal or a report, shown small in the dashboard's
// "Mine" band. Pins are each user's own in each wallet, at most MaxPins.
package pin

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"time"

	"github.com/easly1989/cloudbank/server/internal/store/db"
	"github.com/easly1989/cloudbank/server/internal/walletref"
)

// MaxPins is how many pins a user has in a wallet: two rows of three.
const MaxPins = 6

// maxReport bounds a report's query string.
const maxReport = 1000

// The kinds of item a pin names.
const (
	KindAccount = "account"
	KindBudget  = "budget"
	KindGoal    = "goal"
	KindReport  = "report"
)

var (
	// ErrInvalid is an unknown kind, or not the one target that kind needs.
	ErrInvalid = errors.New("pin: invalid pin")
	// ErrFull means the user has MaxPins in this wallet already.
	ErrFull = errors.New("pin: the dashboard's pins are full")
	// ErrNotFound means no pin of this user in this wallet by that id.
	ErrNotFound = errors.New("pin: not found")
)

// Pin is one pinned item. Exactly one of the targets is set, the one Kind names.
type Pin struct {
	ID         int64  `json:"id"`
	Kind       string `json:"kind"`
	AccountID  *int64 `json:"accountId,omitempty"`
	CategoryID *int64 `json:"categoryId,omitempty"`
	GoalID     *int64 `json:"goalId,omitempty"`
	Report     string `json:"report,omitempty"`
	CreatedAt  string `json:"createdAt"`
}

// Input names the item to pin.
type Input struct {
	Kind       string
	AccountID  *int64
	CategoryID *int64
	GoalID     *int64
	Report     string
}

// Service reads and writes pins.
type Service struct {
	read, write *db.Queries
}

// NewService builds a Service on one pool.
func NewService(pool *sql.DB) *Service { return NewServiceWithRead(pool, pool) }

// NewServiceWithRead builds a Service that lists on the read pool.
func NewServiceWithRead(read, write *sql.DB) *Service {
	return &Service{read: db.New(read), write: db.New(write)}
}

// List returns the user's pins in the wallet, oldest first.
func (s *Service) List(ctx context.Context, walletID, userID int64) ([]Pin, error) {
	rows, err := s.read.ListDashboardPins(ctx, db.ListDashboardPinsParams{WalletID: walletID, UserID: userID})
	if err != nil {
		return nil, err
	}
	out := make([]Pin, len(rows))
	for i, r := range rows {
		out[i] = toPin(r)
	}
	return out, nil
}

// Add pins an item for the user in the wallet. An item already pinned comes
// back as it is, with created false, and does not count again. A target of
// another wallet is walletref.ErrForeign; a seventh pin is ErrFull.
func (s *Service) Add(ctx context.Context, walletID, userID int64, in Input) (Pin, bool, error) {
	p := db.InsertDashboardPinParams{WalletID: walletID, UserID: userID, Kind: in.Kind, MaxPins: MaxPins}
	refs := &walletref.Refs{}
	var target *int64
	switch in.Kind {
	case KindAccount:
		target = in.AccountID
		refs.Account(target)
		p.AccountID = nullID(target)
	case KindBudget:
		target = in.CategoryID
		refs.Category(target)
		p.CategoryID = nullID(target)
	case KindGoal:
		target = in.GoalID
		refs.Goal(target)
		p.GoalID = nullID(target)
	case KindReport:
		report, ok := normalReport(in.Report)
		if !ok {
			return Pin{}, false, ErrInvalid
		}
		p.Report = sql.NullString{String: report, Valid: true}
	default:
		return Pin{}, false, ErrInvalid
	}
	// One target, the kind's own.
	set := 0
	for _, id := range []*int64{in.AccountID, in.CategoryID, in.GoalID} {
		if id != nil {
			set++
		}
	}
	if in.Kind == KindReport {
		if set != 0 {
			return Pin{}, false, ErrInvalid
		}
	} else if set != 1 || target == nil || *target <= 0 || in.Report != "" {
		return Pin{}, false, ErrInvalid
	}
	if err := walletref.Check(ctx, s.write, walletID, refs); err != nil {
		return Pin{}, false, err
	}

	// Find on the write pool: a pin just made is there before the read pool sees it.
	find := func() (db.DashboardPin, error) {
		return s.write.FindDashboardPin(ctx, db.FindDashboardPinParams{
			WalletID: walletID, UserID: userID, Kind: in.Kind,
			TargetID: sql.NullInt64{Int64: derefOr(target, 0), Valid: true},
			Report:   sql.NullString{String: p.Report.String, Valid: true},
		})
	}
	if row, err := find(); err == nil {
		return toPin(row), false, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return Pin{}, false, err
	}
	p.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	row, err := s.write.InsertDashboardPin(ctx, p)
	if errors.Is(err, sql.ErrNoRows) {
		return Pin{}, false, ErrFull
	}
	if err != nil {
		// The same item pinned at the same moment: the other one won.
		if row, ferr := find(); ferr == nil {
			return toPin(row), false, nil
		}
		return Pin{}, false, err
	}
	return toPin(row), true, nil
}

// Remove unpins one of the user's pins in the wallet.
func (s *Service) Remove(ctx context.Context, walletID, userID, id int64) error {
	n, err := s.write.DeleteDashboardPin(ctx, db.DeleteDashboardPinParams{ID: id, WalletID: walletID, UserID: userID})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// reportKeys are the query keys the Reports page writes (reportStateToParams
// in web/src/components/reports/reportState.ts, with the tab always set).
var reportKeys = map[string]bool{
	"tab": true, "p": true, "at": true, "xf": true, "st": true, "pe": true,
	"cat": true, "tg": true, "amin": true, "amax": true, "q": true, "hf": true,
	"nf": true, "unc": true, "ty": true, "by": true, "b": true, "acc": true, "v": true,
}

// normalReport checks a report's query string and writes it one way, keys
// sorted, so the same report pinned twice is one pin. A key the Reports page
// does not write, or one written twice, makes it invalid.
func normalReport(s string) (string, bool) {
	if s == "" || len(s) > maxReport {
		return "", false
	}
	v, err := url.ParseQuery(s)
	if err != nil || v.Get("tab") == "" {
		return "", false
	}
	for k, vals := range v {
		if !reportKeys[k] || len(vals) != 1 {
			return "", false
		}
	}
	return v.Encode(), true
}

func toPin(r db.DashboardPin) Pin {
	return Pin{
		ID: r.ID, Kind: r.Kind,
		AccountID: idOf(r.AccountID), CategoryID: idOf(r.CategoryID), GoalID: idOf(r.GoalID),
		Report: r.Report.String, CreatedAt: r.CreatedAt,
	}
}

func idOf(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	v := n.Int64
	return &v
}

func nullID(id *int64) sql.NullInt64 {
	if id == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *id, Valid: true}
}

func derefOr(id *int64, d int64) int64 {
	if id == nil {
		return d
	}
	return *id
}
