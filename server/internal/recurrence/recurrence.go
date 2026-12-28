// Package recurrence is the calendar arithmetic of a repeating interval. It is
// apart from the schedule package, which imports transaction, so that
// transaction can use it too.
package recurrence

import "time"

// Recurrence units.
const (
	UnitDay   = "day"
	UnitWeek  = "week"
	UnitMonth = "month"
	UnitYear  = "year"
)

// AddInterval returns d advanced by n units. Month and year steps clamp to the
// end of the target month, so Jan 31 + 1 month is Feb 28 (or Feb 29 in a leap
// year) and Feb 29 + 1 year is Feb 28.
func AddInterval(d time.Time, unit string, n int) time.Time {
	switch unit {
	case UnitWeek:
		return d.AddDate(0, 0, 7*n)
	case UnitMonth:
		return addMonths(d, n)
	case UnitYear:
		return addMonths(d, 12*n)
	default: // UnitDay
		return d.AddDate(0, 0, n)
	}
}

func addMonths(d time.Time, months int) time.Time {
	y, m, day := d.Date()
	total := int(m) - 1 + months
	ny := y + floorDiv(total, 12)
	nm := time.Month(mod(total, 12) + 1)
	if last := daysInMonth(ny, nm); day > last {
		day = last
	}
	return time.Date(ny, nm, day, 0, 0, 0, 0, time.UTC)
}

func daysInMonth(y int, m time.Month) int {
	return time.Date(y, m+1, 0, 0, 0, 0, 0, time.UTC).Day()
}

func floorDiv(a, b int) int {
	q := a / b
	if (a%b != 0) && ((a < 0) != (b < 0)) {
		q--
	}
	return q
}

func mod(a, b int) int {
	m := a % b
	if m < 0 {
		m += b
	}
	return m
}
