package schedule

import (
	"time"

	"github.com/easly1989/cloudbank/server/internal/recurrence"
)

// DateLayout is the civil-date format used throughout (no timezone).
const DateLayout = "2006-01-02"

// Recurrence units.
const (
	UnitDay   = recurrence.UnitDay
	UnitWeek  = recurrence.UnitWeek
	UnitMonth = recurrence.UnitMonth
	UnitYear  = recurrence.UnitYear
)

// Weekend adjustment modes.
const (
	WeekendNone   = 0 // post on the weekend, unchanged
	WeekendBefore = 1 // move to the previous Friday
	WeekendAfter  = 2 // move to the following Monday
	WeekendSkip   = 3 // skip an occurrence that lands on a weekend
)

// ParseDate parses a civil date (YYYY-MM-DD) as UTC midnight.
func ParseDate(s string) (time.Time, error) {
	return time.Parse(DateLayout, s)
}

// FormatDate renders a civil date.
func FormatDate(t time.Time) string { return t.Format(DateLayout) }

// AddInterval returns d advanced by n units, clamping to month ends.
func AddInterval(d time.Time, unit string, n int) time.Time {
	return recurrence.AddInterval(d, unit, n)
}

// AdjustWeekend applies a weekend mode to a due date. It returns the adjusted
// post date and whether the occurrence should be skipped entirely (only the
// "skip" mode can set this).
func AdjustWeekend(d time.Time, mode int) (time.Time, bool) {
	switch mode {
	case WeekendBefore:
		switch d.Weekday() {
		case time.Saturday:
			return d.AddDate(0, 0, -1), false
		case time.Sunday:
			return d.AddDate(0, 0, -2), false
		}
	case WeekendAfter:
		switch d.Weekday() {
		case time.Saturday:
			return d.AddDate(0, 0, 2), false
		case time.Sunday:
			return d.AddDate(0, 0, 1), false
		}
	case WeekendSkip:
		if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday {
			return d, true
		}
	}
	return d, false
}
