package goal

// Scheduled put-ins and take-outs (#966): a repeat adds a contribution on a
// cadence. Occurrence n is the first date plus n intervals, so one that starts
// on the 31st returns to it after a short month.

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/easly1989/cloudbank/server/internal/dbconv"
	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

const (
	// catchUpCap bounds what one repeat adds in one run, as for schedules.
	catchUpCap = 1000
	maxEveryN  = 1000
	// maxDone is more occurrences than the years up to 9999 hold days.
	maxDone = 4_000_000
)

// ErrBadRepeat covers every way a repeat can be wrong.
var ErrBadRepeat = errors.New("goal: invalid repeat")

// Repeat is a signed movement (+ added / − withdrawn) that comes back.
type Repeat struct {
	ID     int64  `json:"id"`
	GoalID int64  `json:"goalId"`
	Amount int64  `json:"amount"`
	Note   string `json:"note"`
	Unit   string `json:"unit"`
	EveryN int    `json:"everyN"`
	// StartDate is the first date and Done how many occurrences are behind;
	// NextDate is the civil date of the next one.
	StartDate    string  `json:"startDate"`
	Done         int64   `json:"done"`
	NextDate     string  `json:"nextDate"`
	UntilReached bool    `json:"untilReached"`
	EndDate      *string `json:"endDate"`
}

// RepeatInput is the editable part of a repeat; Date is its next occurrence.
type RepeatInput struct {
	Date         string
	Amount       int64
	Note         string
	Unit         string
	EveryN       int
	UntilReached bool
	EndDate      *string
}

// today is the server's civil date, the one schedules post by.
func today(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
}

// occurrence is the date of the repeat's nth occurrence, counting from 0. A
// count out of range, or a date past the year 9999, is an error, so that no
// search over n can wrap or run away.
func occurrence(r db.GoalRepeat, n int64) (time.Time, error) {
	start, err := schedule.ParseDate(r.StartDate)
	if err != nil {
		return time.Time{}, fmt.Errorf("goal repeat %d: %w", r.ID, err)
	}
	if n >= 0 && n <= maxDone && r.EveryN >= 1 && r.EveryN <= maxEveryN {
		if d := schedule.AddInterval(start, r.Unit, int(r.EveryN*n)); d.Year() <= 9999 {
			return d, nil
		}
	}
	return time.Time{}, fmt.Errorf("goal repeat %d: occurrence %d is out of range", r.ID, n)
}

// firstFrom is the first occurrence number from lo, up to hi, whose date
// satisfies ok, or hi. ok must stay true once it is; a date out of range counts
// as satisfying it.
func firstFrom(r db.GoalRepeat, lo, hi int64, ok func(time.Time) bool) int64 {
	return lo + int64(sort.Search(int(max(hi-lo, 0)), func(i int) bool {
		d, err := occurrence(r, lo+int64(i))
		return err != nil || ok(d)
	}))
}

// ended reports whether d falls after the repeat's end date.
func ended(r db.GoalRepeat, d time.Time) bool {
	return r.EndDate.Valid && schedule.FormatDate(d) > r.EndDate.String
}

func toRepeat(r db.GoalRepeat) Repeat {
	next, err := occurrence(r, r.Done)
	date := r.StartDate
	if err == nil {
		date = schedule.FormatDate(next)
	}
	return Repeat{
		ID: r.ID, GoalID: r.GoalID, Amount: r.Amount, Note: r.Note, Unit: r.Unit, EveryN: int(r.EveryN),
		StartDate: r.StartDate, Done: r.Done, NextDate: date, UntilReached: r.UntilReached != 0, EndDate: strPtr(r.EndDate),
	}
}

// inTx runs f in one write transaction.
func (s *Service) inTx(ctx context.Context, f func(*db.Queries) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := f(s.q.WithTx(tx)); err != nil {
		return err
	}
	return tx.Commit()
}

// openGoal is the wallet's goal, if it still takes money.
func openGoal(ctx context.Context, q *db.Queries, walletID, goalID int64) (db.Goal, error) {
	g, err := q.GetGoal(ctx, goalID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && g.WalletID != walletID) {
		return db.Goal{}, ErrNotFound
	}
	if err == nil && g.ClosedOn.Valid {
		return db.Goal{}, ErrClosed
	}
	return g, err
}

// repeatOf is the goal's repeat with that id.
func repeatOf(ctx context.Context, q *db.Queries, goalID, id int64) (db.GoalRepeat, error) {
	r, err := q.GetGoalRepeat(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && r.GoalID != goalID) {
		return db.GoalRepeat{}, ErrNotFound
	}
	return r, err
}

// CheckRepeat refuses a repeat that could not have been saved here, as one
// from a hand-made backup.
func CheckRepeat(r db.InsertGoalRepeatParams) error {
	switch r.Unit {
	case schedule.UnitDay, schedule.UnitWeek, schedule.UnitMonth, schedule.UnitYear:
	default:
		return ErrBadRepeat
	}
	if r.Amount == 0 || r.EveryN < 1 || r.EveryN > maxEveryN {
		return ErrBadRepeat
	}
	// The start date parses, and the occurrences behind lead to a real date.
	if _, err := occurrence(db.GoalRepeat{StartDate: r.StartDate, Unit: r.Unit, EveryN: r.EveryN}, r.Done); err != nil {
		return ErrBadRepeat
	}
	if r.EndDate.Valid {
		if _, err := schedule.ParseDate(r.EndDate.String); err != nil || r.EndDate.String < r.StartDate {
			return ErrBadRepeat
		}
	}
	// Only a put-in works towards the target, and that is its end.
	if r.UntilReached != 0 && (r.Amount < 0 || r.EndDate.Valid) {
		return ErrBadRepeat
	}
	return nil
}

// validateRepeat checks what a reader sends. A new "until reached" needs a
// target not met yet; one that already is stays so when edited.
func validateRepeat(ctx context.Context, q *db.Queries, g db.Goal, in RepeatInput, wasUntilReached bool) error {
	if err := CheckRepeat(db.InsertGoalRepeatParams{
		Amount: in.Amount, Unit: in.Unit, EveryN: int64(in.EveryN), StartDate: in.Date,
		UntilReached: dbconv.B2i(in.UntilReached), EndDate: nullStr(in.EndDate),
	}); err != nil {
		return err
	}
	if in.UntilReached && !wasUntilReached {
		saved, err := q.GoalSaved(ctx, g.ID)
		if err != nil {
			return err
		}
		if saved >= g.TargetAmount {
			return ErrBadRepeat
		}
	}
	return nil
}

// Repeats lists a goal's repeats.
func (s *Service) Repeats(ctx context.Context, walletID, goalID int64) ([]Repeat, error) {
	if _, err := s.inWallet(ctx, walletID, goalID); err != nil {
		return nil, err
	}
	rows, err := s.rq.ListRepeatsForGoal(ctx, goalID)
	if err != nil {
		return nil, err
	}
	out := make([]Repeat, 0, len(rows))
	for _, r := range rows {
		out = append(out, toRepeat(r))
	}
	return out, nil
}

// CreateRepeat stores a repeat and adds what is already due, all or nothing.
func (s *Service) CreateRepeat(ctx context.Context, walletID, goalID int64, in RepeatInput) (Repeat, error) {
	var out Repeat
	err := s.inTx(ctx, func(q *db.Queries) error {
		g, err := openGoal(ctx, q, walletID, goalID)
		if err != nil {
			return err
		}
		if err := validateRepeat(ctx, q, g, in, false); err != nil {
			return err
		}
		row, err := q.InsertGoalRepeat(ctx, db.InsertGoalRepeatParams{
			GoalID: goalID, Amount: in.Amount, Note: in.Note, Unit: in.Unit, EveryN: int64(in.EveryN),
			StartDate: in.Date, UntilReached: dbconv.B2i(in.UntilReached), EndDate: nullStr(in.EndDate),
		})
		if err != nil {
			return err
		}
		out, err = postDue(ctx, q, row)
		return err
	})
	if err != nil {
		return Repeat{}, err
	}
	return out, nil
}

// postDue adds what is due of a repeat just saved and returns it as it is then,
// or as saved when that was the last of it.
func postDue(ctx context.Context, q *db.Queries, saved db.GoalRepeat) (Repeat, error) {
	day := today(time.Now().UTC())
	for range catchUpCap {
		_, more, err := postNext(ctx, q, saved.ID, day)
		if err != nil {
			return Repeat{}, err
		}
		if !more {
			break
		}
	}
	r, err := q.GetGoalRepeat(ctx, saved.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return toRepeat(saved), nil
	}
	return toRepeat(r), err
}

// UpdateRepeat changes a repeat and adds what that makes due, all or nothing.
func (s *Service) UpdateRepeat(ctx context.Context, walletID, goalID, id int64, in RepeatInput) (Repeat, error) {
	var out Repeat
	err := s.inTx(ctx, func(q *db.Queries) error {
		g, err := openGoal(ctx, q, walletID, goalID)
		if err != nil {
			return err
		}
		cur, err := repeatOf(ctx, q, goalID, id)
		if err != nil {
			return err
		}
		if err := validateRepeat(ctx, q, g, in, cur.UntilReached != 0); err != nil {
			return err
		}
		start, done := in.Date, int64(0)
		// With the cadence left alone, a date that is one of the repeat's own,
		// past or next, counts as left alone: the first date stays, and with it
		// the day of the month, and nothing is added again. The sheet may have
		// been filled in, or the change queued offline, long before.
		if in.Unit == cur.Unit && int64(in.EveryN) == cur.EveryN {
			n := firstFrom(cur, 0, cur.Done, func(d time.Time) bool { return schedule.FormatDate(d) >= in.Date })
			if d, err := occurrence(cur, n); err == nil && schedule.FormatDate(d) == in.Date {
				start, done = cur.StartDate, cur.Done
			}
		}
		row := db.GoalRepeat{
			ID: id, GoalID: goalID, Amount: in.Amount, Note: in.Note, Unit: in.Unit, EveryN: int64(in.EveryN),
			StartDate: start, Done: done, UntilReached: dbconv.B2i(in.UntilReached), EndDate: nullStr(in.EndDate),
		}
		if err := q.UpdateGoalRepeat(ctx, db.UpdateGoalRepeatParams{
			Amount: row.Amount, Note: row.Note, Unit: row.Unit, EveryN: row.EveryN, StartDate: row.StartDate,
			Done: row.Done, UntilReached: row.UntilReached, EndDate: row.EndDate, ID: id,
		}); err != nil {
			return err
		}
		out, err = postDue(ctx, q, row)
		return err
	})
	if err != nil {
		return Repeat{}, err
	}
	return out, nil
}

// DeleteRepeat stops a repeat; what it added stays.
func (s *Service) DeleteRepeat(ctx context.Context, walletID, goalID, id int64) error {
	if _, err := s.inWallet(ctx, walletID, goalID); err != nil {
		return err
	}
	if _, err := repeatOf(ctx, s.q, goalID, id); err != nil {
		return err
	}
	return s.q.DeleteGoalRepeat(ctx, id)
}

// RunDue adds every due occurrence on every open goal, catching up after
// downtime. It returns the number of contributions added; a repeat that fails
// does not stop the others.
func (s *Service) RunDue(ctx context.Context, now time.Time) (int, error) {
	ids, err := s.q.ListOpenGoalRepeatIDs(ctx)
	if err != nil {
		return 0, err
	}
	total := 0
	var failed []error
	for _, id := range ids {
		n, err := s.catchUp(ctx, id, today(now))
		total += n
		failed = append(failed, err)
	}
	return total, errors.Join(failed...)
}

// catchUp adds a repeat's due occurrences, one transaction each.
func (s *Service) catchUp(ctx context.Context, id int64, day time.Time) (int, error) {
	total := 0
	for range catchUpCap {
		added, more := 0, false
		if err := s.inTx(ctx, func(q *db.Queries) (err error) {
			added, more, err = postNext(ctx, q, id, day)
			return err
		}); err != nil {
			return total, err
		}
		total += added
		if !more {
			break
		}
	}
	return total, nil
}

// postNext adds the repeat's next occurrence if it is due, and moves past it.
// q is a transaction, and everything it goes by is read inside it, so an
// occurrence is added exactly once. added is 0 for a take-out from an empty
// goal; more is false when there is nothing left to do now.
func postNext(ctx context.Context, q *db.Queries, id int64, day time.Time) (added int, more bool, err error) {
	r, err := q.GetGoalRepeat(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	g, err := q.GetGoal(ctx, r.GoalID)
	if err != nil || g.ClosedOn.Valid {
		return 0, false, err
	}
	date, err := occurrence(r, r.Done)
	if err != nil {
		return 0, false, err
	}
	if ended(r, date) {
		return 0, false, q.DeleteGoalRepeat(ctx, id)
	}
	if date.After(day) {
		return 0, false, nil
	}
	saved, err := q.GoalSaved(ctx, g.ID)
	if err != nil {
		return 0, false, err
	}
	// No date after this one, or one past the end, makes it the last.
	next, err := occurrence(r, r.Done+1)
	amount, over := r.Amount, err != nil || ended(r, next)
	switch {
	case amount < 0: // never more than what is there
		amount = max(amount, -max(saved, 0))
	case r.UntilReached != 0 && g.TargetAmount-saved <= amount: // only what is missing
		amount, over = max(g.TargetAmount-saved, 0), true
	}
	if amount != 0 {
		if _, err := q.InsertContribution(ctx, db.InsertContributionParams{
			GoalID: g.ID, Date: schedule.FormatDate(date), Amount: amount, Note: r.Note, Scheduled: 1,
		}); err != nil {
			return 0, false, err
		}
		added = 1
	}
	if over {
		return added, false, q.DeleteGoalRepeat(ctx, id)
	}
	return added, true, q.SetGoalRepeatDone(ctx, db.SetGoalRepeatDoneParams{Done: r.Done + 1, ID: id})
}

// skipPast moves a reopened goal's repeats to their first date after day, so
// that the time it was closed is not caught up.
func skipPast(ctx context.Context, q *db.Queries, goalID int64, day time.Time) error {
	rows, err := q.ListRepeatsForGoal(ctx, goalID)
	if err != nil {
		return err
	}
	for _, r := range rows {
		n := firstFrom(r, r.Done, maxDone, func(d time.Time) bool { return d.After(day) })
		next, err := occurrence(r, n)
		if err != nil {
			continue // one that cannot be read does not keep the goal closed
		}
		if ended(r, next) {
			err = q.DeleteGoalRepeat(ctx, r.ID)
		} else {
			err = q.SetGoalRepeatDone(ctx, db.SetGoalRepeatDoneParams{Done: n, ID: r.ID})
		}
		if err != nil {
			return err
		}
	}
	return nil
}
