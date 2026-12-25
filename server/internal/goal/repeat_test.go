package goal

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/schedule"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

func day(t *testing.T, s string) time.Time {
	t.Helper()
	d, err := schedule.ParseDate(s)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

// moves lists a goal's movements, oldest first.
func moves(t *testing.T, s *Service, wid, gid int64) []Contribution {
	t.Helper()
	out, err := s.Contributions(context.Background(), wid, gid)
	if err != nil {
		t.Fatal(err)
	}
	slices.Reverse(out)
	return out
}

// summary writes movements as "date amount".
func summary(cs []Contribution) string {
	var b []string
	for _, c := range cs {
		b = append(b, c.Date+" "+strconv.FormatInt(c.Amount, 10))
	}
	return strings.Join(b, ", ")
}

// Repeats post what is due once, catch up, stop at the target or the end date,
// and keep the day of the month past a short one.
func TestRepeatPosting(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})

	end := "2099-03-30"
	for _, in := range []RepeatInput{
		{Date: "2099-01-31", Amount: 400, Unit: "month", EveryN: 1, UntilReached: true},
		{Date: "2099-02-01", Amount: 5, Unit: "month", EveryN: 1, EndDate: &end},
	} {
		if _, err := s.CreateRepeat(ctx, wid, g.ID, in); err != nil {
			t.Fatal(err)
		}
	}
	if len(moves(t, s, wid, g.ID)) != 0 {
		t.Fatal("a future repeat added at once")
	}
	for range 2 { // a second run adds nothing
		if _, err := s.RunDue(ctx, day(t, "2099-12-01")); err != nil {
			t.Fatal(err)
		}
	}
	got := moves(t, s, wid, g.ID)
	// Catch-up runs repeat by repeat, in the order they were made.
	want := "2099-01-31 400, 2099-02-28 400, 2099-03-31 200, 2099-02-01 5, 2099-03-01 5"
	slices.SortFunc(got, func(a, b Contribution) int { return int(a.ID - b.ID) })
	if summary(got) != want {
		t.Fatalf("moves = %s, want %s", summary(got), want)
	}
	if !got[0].Scheduled {
		t.Fatal("not marked as scheduled")
	}
	if left, _ := s.Repeats(ctx, wid, g.ID); len(left) != 0 {
		t.Fatalf("finished repeats are still there: %+v", left)
	}
}

func TestRepeatFirstDateDueIsAddedAtOnce(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})
	now := schedule.FormatDate(today(time.Now().UTC()))
	in := RepeatInput{Date: now, Amount: 100, Unit: "year", EveryN: 1}
	r, err := s.CreateRepeat(ctx, wid, g.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if got := moves(t, s, wid, g.ID); summary(got) != now+" 100" {
		t.Fatalf("moves = %s", summary(got))
	}
	if r.NextDate <= now {
		t.Fatalf("returned next date = %s, want after %s", r.NextDate, now)
	}
	// Saving the sheet as it was opened before the addition does not add again.
	in.Amount = 200
	if _, err := s.UpdateRepeat(ctx, wid, g.ID, r.ID, in); err != nil {
		t.Fatal(err)
	}
	if got := moves(t, s, wid, g.ID); len(got) != 1 {
		t.Fatalf("moves after edit = %s", summary(got))
	}
}

func TestRepeatTakeOutNeverOverdraws(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})
	_, _ = s.AddContribution(ctx, wid, g.ID, "2099-01-01", 150, "")
	if _, err := s.CreateRepeat(ctx, wid, g.ID, RepeatInput{Date: "2099-02-01", Amount: -100, Unit: "week", EveryN: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RunDue(ctx, day(t, "2099-02-22")); err != nil {
		t.Fatal(err)
	}
	want := "2099-01-01 150, 2099-02-01 -100, 2099-02-08 -50"
	if got := moves(t, s, wid, g.ID); summary(got) != want {
		t.Fatalf("moves = %s, want %s", summary(got), want)
	}
	// The empty weeks were passed over, not owed.
	left, _ := s.Repeats(ctx, wid, g.ID)
	if len(left) != 1 || left[0].NextDate != "2099-03-01" {
		t.Fatalf("repeats = %+v", left)
	}
}

// A closed goal's repeats add nothing, and reopening does not catch up.
func TestRepeatClosedAndReopened(t *testing.T) {
	s, q, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 100000})
	if _, err := s.Close(ctx, wid, g.ID, "2020-01-01"); err != nil {
		t.Fatal(err)
	}
	// Left over from before it was closed: missed occurrences.
	row, err := q.InsertGoalRepeat(ctx, db.InsertGoalRepeatParams{
		GoalID: g.ID, Amount: 100, Unit: "day", EveryN: 1, StartDate: "2020-01-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	if n, err := s.RunDue(ctx, time.Now().UTC()); err != nil || n != 0 {
		t.Fatalf("closed goal: n=%d err=%v", n, err)
	}
	in := RepeatInput{Date: "2099-01-01", Amount: 100, Unit: "day", EveryN: 1}
	if _, err := s.CreateRepeat(ctx, wid, g.ID, in); !errors.Is(err, ErrClosed) {
		t.Fatalf("create on closed = %v", err)
	}
	if _, err := s.Reopen(ctx, wid, g.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := s.RunDue(ctx, time.Now().UTC()); err != nil || n != 0 {
		t.Fatalf("after reopening: n=%d err=%v", n, err)
	}
	left, _ := s.Repeats(ctx, wid, g.ID)
	want := schedule.FormatDate(today(time.Now().UTC()).AddDate(0, 0, 1))
	if len(left) != 1 || left[0].ID != row.ID || left[0].NextDate != want {
		t.Fatalf("repeats = %+v, want next %s", left, want)
	}
}

func TestRepeatValidationAndIsolation(t *testing.T) {
	s, q, wid := newFixture(t)
	ctx := context.Background()
	other, _ := q.CreateWallet(ctx, db.CreateWalletParams{Title: "Other"})
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})
	ok := RepeatInput{Date: "2099-01-01", Amount: 100, Unit: "month", EveryN: 1}
	early := "2098-12-31"
	for name, edit := range map[string]func(*RepeatInput){
		"unit":             func(in *RepeatInput) { in.Unit = "fortnight" },
		"every":            func(in *RepeatInput) { in.EveryN = 0 },
		"date":             func(in *RepeatInput) { in.Date = "tomorrow" },
		"amount":           func(in *RepeatInput) { in.Amount = 0 },
		"end before":       func(in *RepeatInput) { in.EndDate = &early },
		"reached take-out": func(in *RepeatInput) { in.Amount, in.UntilReached = -1, true },
	} {
		in := ok
		edit(&in)
		if _, err := s.CreateRepeat(ctx, wid, g.ID, in); !errors.Is(err, ErrBadRepeat) {
			t.Errorf("%s: %v, want ErrBadRepeat", name, err)
		}
	}
	r, err := s.CreateRepeat(ctx, wid, g.ID, ok)
	if err != nil {
		t.Fatal(err)
	}
	for name, err := range map[string]error{
		"list":   second(s.Repeats(ctx, other.ID, g.ID)),
		"create": second(s.CreateRepeat(ctx, other.ID, g.ID, ok)),
		"update": second(s.UpdateRepeat(ctx, other.ID, g.ID, r.ID, ok)),
		"delete": s.DeleteRepeat(ctx, other.ID, g.ID, r.ID),
	} {
		if !errors.Is(err, ErrNotFound) {
			t.Errorf("%s from another wallet: %v, want ErrNotFound", name, err)
		}
	}
	mine, _ := s.Create(ctx, other.ID, Input{Name: "Mine", TargetAmount: 1000})
	if err := s.DeleteRepeat(ctx, other.ID, mine.ID, r.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("another goal's repeat: %v, want ErrNotFound", err)
	}
}

// An edit filled in long ago, or replayed late, adds nothing again.
func TestRepeatStaleEditAddsNothingAgain(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 100000})
	in := RepeatInput{Date: "2099-01-31", Amount: 100, Unit: "month", EveryN: 1}
	r, _ := s.CreateRepeat(ctx, wid, g.ID, in)
	if _, err := s.RunDue(ctx, day(t, "2099-04-30")); err != nil {
		t.Fatal(err)
	}
	for _, date := range []string{"2099-01-31", "2099-02-28", "2099-05-31"} {
		in.Date = date
		got, err := s.UpdateRepeat(ctx, wid, g.ID, r.ID, in)
		if err != nil || got.Done != 4 || got.StartDate != "2099-01-31" {
			t.Fatalf("edit at %s = %+v, %v", date, got, err)
		}
	}
	in.Date = "2099-06-15" // not one of its dates: it starts afresh
	if got, _ := s.UpdateRepeat(ctx, wid, g.ID, r.ID, in); got.Done != 0 || got.StartDate != in.Date {
		t.Fatalf("new date = %+v", got)
	}
}

func TestRepeatUntilReachedStaysEditable(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})
	in := RepeatInput{Date: "2099-01-01", Amount: 100, Unit: "month", EveryN: 1, UntilReached: true}
	r, _ := s.CreateRepeat(ctx, wid, g.ID, in)
	_, _ = s.AddContribution(ctx, wid, g.ID, "2026-01-01", 1000, "")
	in.Note = "by hand"
	if _, err := s.UpdateRepeat(ctx, wid, g.ID, r.ID, in); err != nil {
		t.Fatalf("edit after the goal was reached: %v", err)
	}
	if _, err := s.CreateRepeat(ctx, wid, g.ID, in); !errors.Is(err, ErrBadRepeat) {
		t.Fatalf("new one on a reached goal: %v", err)
	}
}

// An occurrence past the end date is not added, and a repeat that cannot be
// read blocks neither the others nor reopening.
func TestRepeatPastEndAndUnreadable(t *testing.T) {
	s, q, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 100000})
	for _, p := range []db.InsertGoalRepeatParams{
		{StartDate: "abc"},
		{StartDate: "2020-01-01", Done: 2e14},
		{StartDate: "2020-01-01", Done: 5, EndDate: sql.NullString{String: "2020-01-03", Valid: true}},
		{StartDate: "2020-01-01", EndDate: sql.NullString{String: "2020-01-01", Valid: true}},
	} {
		p.GoalID, p.Amount, p.Unit, p.EveryN = g.ID, 1, "day", 1
		if _, err := q.InsertGoalRepeat(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	n, err := s.RunDue(ctx, time.Now().UTC())
	if n != 1 || err == nil {
		t.Fatalf("n=%d err=%v, want the good one added and the bad ones reported", n, err)
	}
	if left, _ := s.Repeats(ctx, wid, g.ID); len(left) != 2 {
		t.Fatalf("left = %+v", left)
	}
	_, _ = s.Close(ctx, wid, g.ID, "2026-01-01")
	if _, err := s.Reopen(ctx, wid, g.ID); err != nil {
		t.Fatalf("reopen: %v", err)
	}
}

// Saving and adding what is due is all or nothing.
func TestRepeatFailedCatchUpSavesNothing(t *testing.T) {
	s, _, wid := newFixture(t)
	ctx := context.Background()
	g, _ := s.Create(ctx, wid, Input{Name: "Trip", TargetAmount: 1000})
	if _, err := s.db.ExecContext(ctx, `CREATE TRIGGER no BEFORE INSERT ON goal_contributions BEGIN SELECT RAISE(ABORT, 'no'); END`); err != nil {
		t.Fatal(err)
	}
	now := schedule.FormatDate(today(time.Now().UTC()))
	if _, err := s.CreateRepeat(ctx, wid, g.ID, RepeatInput{Date: now, Amount: 1, Unit: "day", EveryN: 1}); err == nil {
		t.Fatal("want the failure")
	}
	if left, _ := s.Repeats(ctx, wid, g.ID); len(left) != 0 {
		t.Fatalf("half saved: %+v", left)
	}
}

func second[T any](_ T, err error) error { return err }
