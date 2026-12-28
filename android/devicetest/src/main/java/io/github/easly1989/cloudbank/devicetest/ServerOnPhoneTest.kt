package io.github.easly1989.cloudbank.devicetest

import android.os.Build
import android.system.Os
import java.net.URL
import java.util.concurrent.FutureTask
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The server under the app: Android stops, kills and freezes both. */
class ServerOnPhoneTest : PhoneTest() {
    @Test fun afterAMinuteInTheBackgroundAChangeIsSavedOnce() {
        open()
        val before = running()
        val account = Account(before).apply { save(before, "before leaving") }
        leaveUntilFrozen()
        answer("The server answers while the app is frozen: ${answers(before, 3_000)}")
        Thread.sleep(60_000)
        open()
        val after = running()
        answer("The same server goes on after a minute in the background: ${before.pid == after.pid}")
        account.save(after, "after a minute")
        assertEquals(listOf("after a minute", "before leaving"), account.saved(after).sorted())
    }

    @Test fun aServerKilledInTheBackgroundStartsAgain() {
        open()
        val before = running()
        leaveUntilFrozen()
        kill(before.pid)
        open()
        val after = running()
        assertNotEquals(before.pid, after.pid)
        assertTrue("the same secret", before.secret != after.secret)

        val account = Account(after).apply { save(after, "before") }
        goHome()
        kill(after.pid)
        open()
        val last = until("a new server") { running().takeIf { it.pid != after.pid } }
        assertEquals(listOf("before"), account.saved(last))
    }

    @Test fun aKilledAppLeavesNoServerAndLosesNothing() {
        val ends = listOf("kill", "force-stop", "kill and return at once")
        open()
        var server = running()
        for (end in ends) server = endApp(server, end)

        val account = Account(server)
        for ((i, end) in ends.withIndex()) {
            account.save(server, end)
            server = endApp(server, end)
            assertEquals(ends.take(i + 1).sorted(), account.saved(server).sorted())
        }
    }

    @Test fun aBrokenKeyFileGivesANewKey() {
        open()
        val before = running()
        goHome()
        sh("am force-stop $APP")
        untilTrue("no server") { servers().isEmpty() }
        sh("su 0 truncate -s 20 $FILES/server-key")
        open()
        val after = running()
        assertTrue("the same key", before.key != after.key) // without the values, for the log
        assertEquals("20", sh("su 0 stat -c %s $FILES/server-key.unreadable"))
        endApp(after, "force-stop") // checks that the new key stays
    }

    @Test fun turningThePhoneKeepsTheServerAndClosingTheScreenStopsIt() {
        open()
        val before = running()
        sh("settings put system accelerometer_rotation 0")
        sh("settings put system user_rotation 1")
        try {
            untilTrue("the phone is turned") { rotation() == 1 }
            Thread.sleep(3_000)
            assertEquals(before.pid, running().pid)
        } finally {
            sh("settings put system user_rotation 0")
        }
        untilTrue("the phone is turned back") { rotation() == 0 }
        // Later versions only put the app behind the home screen.
        if (Build.VERSION.SDK_INT > 30) return
        Thread.sleep(1_000)
        sh("input keyevent KEYCODE_BACK")
        untilTrue("no server") { servers().isEmpty() }
        assertTrue("the app itself goes on", sh("pidof $APP").isNotEmpty())
    }

    @Test fun whileNoServerRunsItsPortIsTakenAndTheNextDoesNotAnswerForIt() {
        open()
        val before = running()
        answer("Linux ${sh("uname -r")}")
        assertEquals("a free port", 16, waysToListen(listen(0).use { it.localPort }).size)
        assertEquals("while the server runs", emptyList<String>(), waysToListen(URL(before.url).port))
        killAllServers()
        assertEquals("while no server runs", emptyList<String>(), waysToListen(URL(before.url).port))
        val asked = FutureTask { answers(before, 60_000) }
        thread { asked.run() }
        Thread.sleep(3_000)
        assertFalse("nobody can answer yet", asked.isDone)
        goHome()
        open()
        assertFalse("the next server did what the dead one was asked", asked.get())
        assertEquals(before.url, running().url)
    }

    @Test fun aPortThatAnotherAppHadBeforeTheStartIsNotUsed() {
        open()
        var last = running()
        for (place in places) {
            sh("am force-stop $APP")
            val stranger = takePort(last, place)
            try {
                open()
                val next = running()
                assertNotEquals("another app listens as $place", last.url, next.url)
                last = next
            } finally {
                Os.close(stranger)
            }
        }
    }

    @Test fun aSystemJobRunsTheServerWithTheAppClosed() {
        bookJob()
        untilTrue("the app is closed") {
            sh("am kill $APP")
            sh("pidof $APP").isEmpty()
        }
        runJob()
        until("the job's server") { servers().singleOrNull() }
        assertEquals("ok", until("the job ends") { jobOutcome() })
        assertEquals(emptyList<String>(), servers())
    }

    @Test fun twoStartsAtOnceGiveOneServer() {
        bookJob()
        val job = thread { runJob() }
        start() // without waiting: what the two do at once is looked at below
        job.join()
        val seen = mutableSetOf<String>()
        val outcome = until("the job ends") {
            val now = servers()
            assertTrue("$now", now.size <= 1)
            seen += now
            jobOutcome()
        }
        assertEquals("ok", outcome)
        // The job let go of the server; the screen still uses it.
        assertEquals(setOf(running().pid), seen)
    }

    @Test fun theServerCallsAnHttpsAddress() {
        open()
        val server = running()
        val account = Account(server)
        post(server, "/api/v1/wallets/${account.wallet}/currencies", JSONObject().put("isoCode", "USD"))
        // Another service answers this one: give it a second chance.
        val answers = generateSequence {
            post(server, "/api/v1/wallets/${account.wallet}/currencies/refresh", JSONObject())
        }.onEach { if (it.has("providerError")) Thread.sleep(10_000) }.take(3)
        val last = answers.firstOrNull { !it.has("providerError") }
        assertEquals("$last", "USD", last?.getJSONArray("updated")?.optString(0))
    }

    private fun bookJob() {
        // Up to a second after the last screen was removed, Android closes the app, a new process too.
        Thread.sleep(2_000)
        sh("am broadcast --include-stopped-packages -n $APP/$CODE.ProbeReceiver")
        untilTrue("the job is booked") { "$CODE.ProbeJob" in sh("dumpsys jobscheduler $APP") }
    }

    private fun runJob() {
        sh("cmd jobscheduler run -f $APP 1")
    }

    private fun jobOutcome() = sh("su 0 cat $FILES/probe").ifEmpty { null }
}
