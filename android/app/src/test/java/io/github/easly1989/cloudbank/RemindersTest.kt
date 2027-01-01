package io.github.easly1989.cloudbank

import java.time.Duration
import java.time.LocalDate
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Test

class RemindersTest {
    private fun hours(now: String, done: String? = null) =
        untilNext(ZonedDateTime.parse(now), done?.let(LocalDate::parse)).toMinutes() / 60.0

    @Test fun `the next reminder is at eight of a day that had none`() {
        assertEquals(1.5, hours("2027-01-10T06:30+01:00[Europe/Rome]"), 0.0)
        assertEquals(1.5, hours("2027-01-10T06:30+01:00[Europe/Rome]", "2027-01-09"), 0.0)
        assertEquals(24.0, hours("2027-01-10T08:00+01:00[Europe/Rome]", "2027-01-10"), 0.0)
        assertEquals(9.0, hours("2027-01-10T23:00+01:00[Europe/Rome]", "2027-01-10"), 0.0)
    }

    @Test fun `one that was missed comes as soon as the phone is there`() {
        assertEquals(0.0, hours("2027-01-10T08:00+01:00[Europe/Rome]", "2027-01-09"), 0.0)
        assertEquals(0.0, hours("2027-01-10T21:40+01:00[Europe/Rome]", "2027-01-07"), 0.0)
    }

    @Test fun `it stays at eight when the clocks change`() {
        assertEquals(11.0, hours("2027-03-27T20:00+01:00[Europe/Rome]", "2027-03-27"), 0.0)
        assertEquals(13.0, hours("2027-10-30T20:00+02:00[Europe/Rome]", "2027-10-30"), 0.0)
    }

    @Test fun `a clock that was ahead does not keep it quiet`() {
        assertEquals(Duration.ZERO, untilNext(ZonedDateTime.parse("2027-01-10T09:00+01:00[Europe/Rome]"), LocalDate.parse("2031-05-01")))
    }
}
