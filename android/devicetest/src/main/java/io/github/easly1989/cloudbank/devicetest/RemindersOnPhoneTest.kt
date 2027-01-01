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

    private fun booked() = Regex("JOB \\S+/3:") in sh("dumpsys jobscheduler $APP")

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
        // Shown, but not noted.
        fun shownAndKilled() {
            val before = Notices.posted.size
            untilTrue("a reminder is shown", 120_000) {
                reminders("--es clock 2031-03-03T09:00 --ez die true")
                runReminders()
                // Not again at once: the next run would note it.
                (1..100).any { Thread.sleep(200).let { Notices.posted.size > before } }
            }
        }
        shownAndKilled()
        morning("2031-03-04")
        assertEquals("the one that is still there", 1, Notices.posted.size)
        assertEquals(1, Notices.here().size)

        open()
        bill(running(), account, "Water")
        close()
        shownAndKilled()
        Notices.wipe()
        untilTrue("the app knows that it was wiped away") { "gone" in sh("su 0 cat /data/data/$APP/shared_prefs/reminders.xml") }
        morning("2031-03-05")
        assertEquals("the one that the person has wiped away", 2, Notices.posted.size)

        open()
        bill(running(), account, "Power")
        close()
        // Before it is shown: the server has only just begun.
        until("the job's server") {
            reminders("--es clock 2031-03-06T09:00")
            runReminders()
            servers().firstOrNull()
        }
        sh("pidof $APP").let { if (it.isNotEmpty()) kill(it) }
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
    }

    @Test fun refusedItSaysSoUntilThePhoneAllowsIt() {
        assumeTrue("before Android 13 there is nothing to ask for", Build.VERSION.SDK_INT >= 33)
        sh("pm revoke $APP $NOTIFY")
        account = openPages()
        bill(running(), account, "Rent")
        goTo("/settings/app")
        page("the switch", "(s=>!!s&&(s.click(),true))(document.querySelector('#reminders [role=switch]'))")
        press(until("Android's question") { find { it.viewIdResourceName.orEmpty().endsWith(":id/permission_deny_button") } })
        page("the phone blocks it", "document.body.innerText.includes('The phone blocks')")
        morning("2031-03-03")
        assertEquals(emptyList<String>(), Notices.posted)

        click("Open the phone’s settings")
        untilTrue("the phone's settings") { onTop() == "com.android.settings" }
        allowNotices() // as the person does there
        openAgain()
        page("it is on", "document.body.innerText.includes('The next one')&&document.querySelector('#reminders [role=switch]').checked")
        morning("2031-03-04")
        assertEquals("what was due meanwhile is not lost", listOf("Bills due: Phone"), Notices.posted)
    }
}
