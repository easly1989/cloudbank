package io.github.easly1989.cloudbank.devicetest

import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The morning reminder. The tests run its system job by hand, and give the app another day each time. */
class RemindersOnPhoneTest : PageTest() {
    private lateinit var account: Account

    @Before fun watch() = watchNotices()

    /** An app with one account, whose reminder is on. Nothing is due yet. */
    private fun begin() {
        open()
        account = Account(running())
        remindersOn()
    }

    /** Behind the home screen Android may close it, and the backup that it makes then is soon done. */
    private fun close() {
        goHome()
        untilTrue("the app is closed") {
            sh("am kill $APP")
            sh("pidof $APP").isEmpty() && servers().isEmpty()
        }
    }

    /** Android 10 lists the jobs of all apps here, and another one may have a job 3 too. */
    private fun booked() = Regex("JOB \\S+/3: .*ReminderJob") in sh("dumpsys jobscheduler $APP")

    @Test fun withTheAppClosedItComesOnce() {
        begin()
        bill(running(), account, "Rent")
        bill(running(), account, "Gym", post = true)
        close()
        morning("2031-03-03")
        assertEquals(listOf("Bills due: Phone"), Notices.posted)
        untilTrue("the server has ended") { servers().isEmpty() }
        assertTrue("the next one is booked", booked())

        morning("2031-03-04")
        assertEquals("nothing was new", 1, Notices.posted.size)

        open()
        assertEquals("posted by the job, and by nobody else", listOf("Gym"), account.saved(running()))
        bill(running(), account, "Water")
        close()
        morning("2031-03-05")
        assertEquals(List(2) { "Bills due: Phone" }, Notices.posted)
    }

    @Test fun killedHalfWayItIsNeitherLostNorRepeated() {
        begin()
        bill(running(), account, "Rent")
        close()
        fun noted() = sh("su 0 cat /data/data/$APP/shared_prefs/reminders.xml")
        // After such a death Android may run the job again by itself, soon and by the phone's own clock.
        fun killed(at: String, day: String) {
            val before = Notices.posted.size
            untilTrue("killed $at it is shown", 120_000) {
                reminders("--es clock ${day}T09:00 --es die $at")
                runReminders()
                // Not again at once: the next run would note it.
                (1..100).any { Thread.sleep(200).let { Notices.posted.size > before || at == "before" && "showing" in noted() } }
            }
        }
        killed("after", "2031-03-03")
        morning("2031-03-04")
        assertEquals("the one that is still there", 1, Notices.posted.size)
        assertEquals(1, Notices.here().size)

        open()
        bill(running(), account, "Water")
        close()
        killed("after", "2031-03-03")
        Notices.wipe()
        untilTrue("the app knows that it was wiped away") { noted().let { "gone" in it || "</map>" in it && "showing" !in it } }
        morning("2031-03-05")
        assertEquals("the one that the person has wiped away", 2, Notices.posted.size)

        open()
        bill(running(), account, "Power")
        close()
        killed("before", "2031-03-06")
        morning("2031-03-06")
        assertEquals("the one that was cut off", 3, Notices.posted.size)
    }

    @Test fun withTheAppOpenItUsesTheSameServer() {
        begin()
        bill(running(), account, "Rent", post = true)
        bill(running(), account, "Water")
        val server = running()
        morning("2031-03-03")
        assertEquals(listOf("Bills due: Phone"), Notices.posted)
        assertEquals("the screen still uses it", server.pid, running().pid)
        goHome()
        open()
        assertEquals(listOf("Rent"), account.saved(running()))
        morning("2031-03-04")
        assertEquals(1, Notices.posted.size)
    }

    @Test fun offItDoesNothing() {
        begin()
        remindersStand("on" to false)
        bill(running(), account, "Rent")
        close()
        assertFalse("a job is booked", booked())
        remindersOn()
        assertTrue("no job is booked", booked())
        remindersStand("on" to false)
        assertFalse("the job is still booked", booked())
        assertEquals(emptyList<String>(), servers() + Notices.posted)
    }

    /** What Android says after a start of the phone. Stopping the app drops its jobs, as such a start does. */
    @Test fun afterAStartOfThePhoneItIsBookedAgain() {
        begin()
        assertTrue("no job is booked", booked())
        goHome()
        sh("am force-stop $APP")
        untilTrue("no job") { !booked() }
        sh("su 0 am broadcast --include-stopped-packages -a android.intent.action.BOOT_COMPLETED -p $APP")
        untilTrue("the job is booked again") { booked() }
    }

    @Test fun aTapOpensWhatItIsAbout() {
        account = openPages()
        remindersOn()
        bill(running(), account, "Rent")
        close()
        morning("2031-03-03")
        sh("cmd statusbar expand-notifications")
        press(until("the reminder in the shade") { find { "${it.text}" == "Bills due" } })
        page("the bill's page", "location.pathname=='/schedules'")
        untilTrue("it is read") { call(running(), "GET", "/api/v1/notifications").getInt("unread") == 0 }
        assertTrue("it is still in the shade", Notices.here().isEmpty())

        // Another app can open the screen too, but that is no tap on the reminder.
        bill(running(), account, "Water")
        goTo("/settings/app")
        close()
        morning("2031-03-04")
        fun bell() = call(running(), "GET", "/api/v1/notifications")
        start("--el entry ${Notices.here().single().tag}")
        openAgain()
        page("the bell has one", "!!document.querySelector('button[aria-label*=\\'1 unread\\']')")
        assertEquals("it is not read", 1, bell().getInt("unread"))
        assertEquals("/settings/app", js("location.pathname"))
        sh("cmd statusbar expand-notifications")
        press(until("the reminder in the shade, with the app open") { find { "${it.text}" == "Bills due" } })
        page("the bill's page again", "location.pathname=='/schedules'")
        untilTrue("it is read too") { bell().getInt("unread") == 0 }
    }

    @Test fun refusedItSaysSoUntilThePhoneAllowsIt() {
        assumeTrue("before Android 13 there is nothing to ask for", Build.VERSION.SDK_INT >= 33)
        sh("pm revoke $APP $NOTIFY")
        account = openPages()
        goTo("/settings/app")
        page("the switch", "(s=>!!s&&(s.click(),true))(document.querySelector('#reminders [role=switch]'))")
        press(until("Android's question") { find { it.viewIdResourceName.orEmpty().endsWith(":id/permission_deny_button") } })
        page("the phone blocks it", "document.body.innerText.includes('The phone blocks')")
        // Only now: what the bell has when the switch is pressed counts as told, and the app can catch up at any moment.
        bill(running(), account, "Rent")
        call(running(), "POST", "/api/v1/app/catch-up") // in the bell, and not told
        morning("2031-03-03")
        assertEquals(emptyList<String>(), Notices.posted)

        click("Open the phone’s settings")
        untilTrue("the phone's settings") { onTop() == "com.android.settings" }
        allowNotices() // as the person does there
        openAgain()
        page("it is on", "document.body.innerText.includes('The next one')&&document.querySelector('#reminders [role=switch]').checked")
        morning("2031-03-04")
        val came = Notices.posted.toList()
        val why = if (came.isEmpty()) whyNone("2031-03-04") else ""
        assertEquals("what was due meanwhile is not lost$why", listOf("Bills due: Phone"), came)
    }

    /**
     * For a failure that did not come again by day. It tells apart a notification that is late, one that Android
     * dropped (told, but never here), one not told yet (the server answers 200) and a bell without the bill.
     */
    private fun whyNone(day: String) = runCatching {
        val state = reminders("--es clock ${day}T09:00")
        val noted = sh("su 0 cat /data/data/$APP/shared_prefs/reminders.xml")
        val bell = call(running(), "GET", "/api/v1/notifications")
        Thread.sleep(5_000)
        val late = "posted ${Notices.posted}, here ${Notices.here().size}"
        val asked = connect(running(), "POST", "/api/v1/app/reminders", 30_000).responseCode
        ". State $state. Noted $noted. Bell $bell. 5 s later: $late. The server answers $asked."
    }.getOrElse { ". And no more to say: $it" }
}
