package io.github.easly1989.cloudbank.ui

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest

@OptIn(ExperimentalCoroutinesApi::class)
class ModelTest {
    private val files = Files()
    private var numbers = 0
    private fun TestScope.api(door: Door) = Api(door, coroutineContext)
    private fun TestScope.register(door: Door) = RegisterModel(api(door), files, this) { "2026-06-15" }
    private fun TestScope.entry(door: Door, saved: MutableList<Long> = mutableListOf()) = EntryModel(api(door), files, this, { "number ${++numbers}" }) { _, id -> saved += id }

    /** Everything on the screen is a row of the search, in its place. */
    private fun RegisterModel.check(server: Pretend, rows: IntRange, text: String = "") {
        val want = server.rows.filter { it.memo.contains(text) }
        assertEquals(want.size, total)
        rows.forEach { assertEquals(want[it], row(it), "row $it") }
    }

    @Test fun `the register comes in parts, and lets go of the far ones`() = runTest {
        val server = Pretend(57_000)
        val model = register(server).apply { connect() }
        assertTrue(model.live)
        model.check(server, 0..199)
        assertEquals("dmy", model.dates)
        model.visible(0..10)
        advanceUntilIdle()
        model.check(server, 200..399)
        // A fling asks for what is there when it ends, not for all that it passed.
        val before = server.asked.size
        for (at in 1_000..40_000 step 500) model.visible(at..at + 10)
        advanceUntilIdle()
        model.check(server, 39_800..40_399)
        assertTrue(server.asked.size - before < 6, "${server.asked.size - before} requests")
        assertNull(model.row(0))
        // The last row, where there is no next page.
        model.visible(56_990..56_999)
        advanceUntilIdle()
        model.check(server, 56_800..56_999)
    }

    @Test fun `a row that came meanwhile is in one place only`() = runTest {
        val server = Pretend(1_000)
        val model = register(server).apply { connect() }
        server.rows.add(0, server.rows[0].copy(id = 9_999))
        model.visible(150..160)
        advanceUntilIdle()
        model.check(server, 0..399)
    }

    @Test fun `a date leads to its newest row, or to the one before it`() = runTest {
        val server = Pretend(3_000)
        val model = register(server).apply { connect() }
        for (day in listOf("2026-06-15", "2026-01-31", "1990-01-01", "2030-01-01")) {
            model.jump(day)
            advanceUntilIdle()
            val want = server.rows.indexOfFirst { it.date <= day }.let { if (it < 0) server.rows.size - 1 else it }
            assertEquals(want, model.place!!.row, day)
            assertEquals(server.rows[want], model.row(want))
        }
    }

    @Test fun `an answer for an earlier search is not shown`() = runTest {
        val server = Pretend(3_000)
        server.wait = { delay(if ("q=G&" in it) 5_000 else if ("offset=200" in it) 2_000 else 1) }
        val model = register(server).apply { connect() }
        model.visible(0..10) // on its way for two seconds
        testScheduler.advanceTimeBy(10)
        model.search("G")
        testScheduler.advanceTimeBy(1_000)
        model.search("Gift")
        advanceUntilIdle()
        model.check(server, 0..59, "Gift")
        model.visible(0..10)
        model.search("")
        advanceUntilIdle()
        model.check(server, 0..199)
        assertEquals(emptyList(), server.asked.filter { "q=Gi&" in it.path }, "each letter asks for nothing")
    }

    @Test fun `the last rows are there before the server, and go when it does not start`() = runTest {
        val server = Pretend(500)
        register(server).connect()
        val next = register(server).apply { showLast() }
        assertFalse(next.live)
        next.check(server, 0..199)
        next.visible(190..210)
        advanceUntilIdle()
        assertNull(next.row(200), "nothing is asked for before the server is there")
        server.rows[0] = server.rows[0].copy(memo = "changed")
        next.connect()
        next.check(server, 0..199)

        server.dead = true
        val last = register(server).apply { showLast(); connect() }
        assertEquals(Trouble.NO_SERVER, last.trouble)
        assertEquals(0, last.total)
        assertEquals(emptyMap(), files.texts)
    }

    @Test fun `after a lost answer the same save is sent, and only when the person asks`() = runTest {
        val server = Pretend(10)
        val saved = mutableListOf<Long>()
        val model = entry(server, saved).apply { open(1, euro, "2026-06-15") }
        model.change { copy(amount = "12,345") }
        server.loseAnswer = true
        model.save()
        advanceUntilIdle()
        assertTrue(model.unanswered)
        assertTrue(model.open)
        assertEquals(1, server.changes.size, "nothing is sent again by itself")
        model.change { copy(amount = "99") }
        model.discard()

        // The app ends here. The next one still knows.
        val next = entry(server, saved).apply { restore() }
        assertTrue(next.open && next.unanswered)
        next.save()
        advanceUntilIdle()
        val (first, second) = server.changes
        assertEquals(first.number to first.body, second.number to second.body)
        assertTrue("-1235" in first.body!!)
        assertEquals(11, server.rows.size)
        assertEquals(listOf(11L), saved)
        assertNull(next.draft)
        assertEquals(emptyMap(), files.texts)
    }

    @Test fun `the next entry does not wait for the register`() = runTest {
        val server = Pretend(10)
        val model = EntryModel(api(server), files, this, { "number ${++numbers}" }) { _, _ -> delay(5_000) }
        model.open(1, euro, "2026-06-15")
        model.change { copy(amount = "1") }
        model.save()
        testScheduler.advanceTimeBy(1_000)
        assertNull(model.draft)
        model.open(1, euro, "2026-06-15")
        model.change { copy(amount = "2") }
        assertEquals("number 2" to "2", model.draft!!.run { number to amount })
        model.save()
        advanceUntilIdle()
        assertEquals(12, server.rows.size)
    }

    @Test fun `a draft of another account is saved there, and shown there`() = runTest {
        val server = Pretend(10)
        val other = euro.copy(id = 2, name = "Savings")
        server.accounts = listOf(euro, other)
        val register = register(server).apply { connect() }
        val model = EntryModel(api(server), files, this, { "one" }, register::saved)
        model.open(1, euro, "2026-06-15")
        model.change { copy(amount = "1") }
        model.close()
        register.choose(other)
        advanceUntilIdle()
        assertEquals(other to 0, register.run { account to total })
        model.open(1, other, "2026-06-15")
        // Its register cannot be read at first: that is no failed save.
        server.wait = { if ("/position" in it) throw NoAnswer() }
        model.save()
        advanceUntilIdle()
        assertEquals(Trouble.NOT_SHOWN, register.trouble)
        assertNull(model.draft)
        server.wait = {}
        register.saved(euro, 11)
        register.connect()
        assertEquals(listOf(euro, 11, 11L, null), register.run { listOf(account, total, arrived, trouble) })
        assertEquals(1, server.changes.size)
    }

    @Test fun `an account shown by a save while the app connects stays`() = runTest {
        val server = Pretend(10)
        val other = euro.copy(id = 2, name = "Savings")
        server.accounts = listOf(euro, other)
        val register = register(server).apply { connect(); choose(other) }
        advanceUntilIdle()
        server.wait = { if (it.endsWith("/accounts")) { server.wait = {}; register.saved(euro, 10) } }
        register.connect()
        assertEquals(euro to 10, register.run { account to total })
        assertEquals(euro to 10, register(server).apply { showLast() }.run { account to total })
    }

    @Test fun `a number that the server has for another text ends the draft`() = runTest {
        val server = Pretend(10)
        val model = entry(server).apply { open(1, euro, "2026-06-15"); change { copy(amount = "1") } }
        server.refuse = Answer(409, """{"error":{"code":"number_reused","message":"reused"}}""")
        model.save()
        advanceUntilIdle()
        assertTrue(model.savedBefore)
        assertNull(model.draft)
        assertEquals(emptyMap(), files.texts)
        model.understood()
        model.open(1, euro, "2026-06-15")
        assertEquals("number 2", model.draft!!.number)
    }

    @Test fun `a second tap sends nothing`() = runTest {
        val server = Pretend(10)
        val model = entry(server).apply { open(1, euro, "2026-06-15"); change { copy(amount = "1") } }
        repeat(3) { model.save() }
        advanceUntilIdle()
        model.save()
        advanceUntilIdle()
        assertEquals(1, server.changes.size)
    }

    @Test fun `a draft is kept, and a refused one can be changed`() = runTest {
        val server = Pretend(10)
        entry(server).run {
            open(1, euro, "2026-06-15")
            advanceUntilIdle()
            choose(payees[0])
            change { copy(amount = "5", memo = "Perché") }
        }
        advanceUntilIdle()
        val model = entry(server).apply { restore() }
        assertFalse(model.open)
        model.open(1, euro, "2026-06-16")
        val draft = assertNotNull(model.draft)
        assertEquals(listOf("number 1", "2026-06-15", "Perché", "Food"), listOf(draft.number, draft.date, draft.memo, draft.category?.name))

        server.refuse = Answer(400, """{"error":{"code":"invalid_date","message":"invalid date"}}""")
        model.save()
        advanceUntilIdle()
        assertEquals("invalid date", model.refusal)
        entry(server).run { restore(); assertEquals("5" to null, draft!!.run { amount to sent }) }
        model.change { copy(amount = "6") }
        // What an error of the server's own did is not known.
        server.refuse = Answer(500, "")
        model.save()
        advanceUntilIdle()
        assertTrue(model.unanswered)
        model.save()
        advanceUntilIdle()
        assertEquals(11, server.rows.size)
    }

    @Test fun `without space for the draft nothing is sent`() = runTest {
        val server = Pretend(10)
        val model = entry(server).apply { open(1, euro, "2026-06-15"); change { copy(amount = "1") } }
        advanceUntilIdle()
        files.full = true
        model.save()
        advanceUntilIdle()
        assertEquals(emptyList(), server.changes)
        assertNotNull(model.refusal)
        assertFalse(model.unanswered)
    }

    @Test fun `amounts are whole cents`() {
        val yen = euro.copy(currencySymbol = "¥", currencySymbolPrefix = true, currencyFracDigits = 0, currencyGroupChar = " ")
        val written = mapOf(0L to "0,00 €", -5L to "-0,05 €", 123456789L to "1.234.567,89 €", -100000L to "-1.000,00 €", Long.MIN_VALUE to "-92.233.720.368.547.758,08 €")
        written.forEach { (amount, text) -> assertEquals(text, euro.format(amount)) }
        assertEquals("-¥1\u00a0234", yen.format(-1234))
        val typed = mapOf("12,40" to 1240L, "12.40" to 1240L, "1.234,56" to 123456L, "1,234.56" to 123456L, "3" to 300L, ",5" to 50L, "0,005" to 1L, "0,0049" to 0L, "" to null, "," to null, "99999999999999999999" to null)
        typed.forEach { (text, amount) -> assertEquals(amount, parseAmount(text, 2), text) }
        assertEquals(1234, parseAmount("1.234", 0))
    }

    @Test fun `days are those of the calendar`() {
        for (number in -200_000L..200_000L step 37) {
            val day = LocalDate.ofEpochDay(number)
            assertEquals(day.toString(), dateOf(number))
            assertEquals(number, dayNumber(day.toString()))
        }
        assertEquals("2028-02-29", dayAfter("2028-02-28"))
        assertEquals("Today · Mon 15/06/2026", dayTitle("2026-06-15", "2026-06-15", "dmy", textsFor("en")))
        assertEquals("Ieri · dom 2026-06-14", dayTitle("2026-06-14", "2026-06-15", "iso", textsFor("it")))
    }
}
