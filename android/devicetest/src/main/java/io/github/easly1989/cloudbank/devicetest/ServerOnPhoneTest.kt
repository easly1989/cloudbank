package io.github.easly1989.cloudbank.devicetest

import android.hardware.display.DisplayManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.Display
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

private const val APP = "io.github.easly1989.cloudbank.dev"
private const val CODE = "io.github.easly1989.cloudbank"
private const val FILES = "/data/data/$APP/files"

/**
 * Drives the installed app from outside, as the system and other apps do. It
 * needs an emulator image with `su`, to kill processes and read the secret.
 */
class ServerOnPhoneTest {
    /** The one server process, with the secret and key that the app gave it. */
    private class Server(val pid: String, environment: String, private val port: String) {
        val secret = value(environment, "CB_APP_SECRET")
        val key = value(environment, "CB_SECRET_KEY")
        val url get() = "http://127.0.0.1:$port"

        private fun value(environment: String, name: String) =
            environment.split('\u0000').firstOrNull { it.startsWith("$name=") }?.substringAfter('=').orEmpty()
    }

    @Before fun freshApp() {
        sh("pm clear $APP")
    }

    @After fun closeApp() {
        sh("am force-stop $APP")
    }

    @Test fun afterAMinuteInTheBackgroundAChangeIsSavedOnce() {
        open()
        val before = running()
        val account = Account(before).apply { save(before, "before leaving") }
        leaveUntilFrozen()
        answer("The server answers while the app is frozen: ${answers(before, 3_000)}")
        SystemClock.sleep(60_000)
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
        assertNotEquals(before.secret, after.secret)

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

    /** Ends the app and opens it again. Returns the new server. */
    private fun endApp(server: Server, end: String): Server {
        goHome()
        val processes = started()
        if (end == "force-stop") sh("am force-stop $APP") else kill(sh("pidof $APP"))
        if (end != "kill and return at once") untilTrue("no server after $end") { servers().isEmpty() }
        open()
        // For some milliseconds Android still has the screen of the dead app. It
        // gives the start to that one, then removes it: a person taps again. An
        // app that did start gets no second chance.
        SystemClock.sleep(1_000)
        if ((started() - processes).isEmpty()) {
            answer("Android dropped the start after: $end")
            open()
        }
        val next = until("a new server after $end") { running().takeIf { it.pid != server.pid } }
        assertNotEquals(server.secret, next.secret)
        assertTrue("no key", server.key.isNotEmpty())
        assertEquals("the key after $end", server.key, next.key)
        return next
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
        assertNotEquals(before.key, after.key)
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
            SystemClock.sleep(3_000)
            assertEquals(before.pid, running().pid)
        } finally {
            sh("settings put system user_rotation 0")
        }
        untilTrue("the phone is turned back") { rotation() == 0 }
        // Later versions only put the app behind the home screen.
        if (Build.VERSION.SDK_INT > 30) return
        SystemClock.sleep(1_000)
        sh("input keyevent KEYCODE_BACK")
        untilTrue("no server") { servers().isEmpty() }
        assertTrue("the app itself goes on", sh("pidof $APP").isNotEmpty())
    }

    @Test fun aPortTakenByAnotherAppIsNotUsed() {
        open()
        val before = running()
        sh("am force-stop $APP")
        untilTrue("no server") { servers().isEmpty() }
        val port = URL(before.url).port
        ServerSocket(port, 50, InetAddress.getByName("127.0.0.1")).use {
            open()
            assertNotEquals(before.url, running().url)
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
        open()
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
        }.onEach { if (it.has("providerError")) SystemClock.sleep(10_000) }.take(3)
        val last = answers.firstOrNull { !it.has("providerError") }
        assertEquals("$last", "USD", last?.getJSONArray("updated")?.optString(0))
    }

    /** One wallet with one account, on a phone that has just chosen "Phone". */
    private inner class Account(server: Server) {
        val wallet: Int
        private val id: Int

        init {
            post(server, "/api/v1/app/start", JSONObject())
            wallet = post(server, "/api/v1/wallets", JSONObject().put("title", "Phone").put("baseCurrency", "EUR"))
                .getInt("id")
            id = post(server, "/api/v1/wallets/$wallet/accounts", JSONObject().put("name", "Bank").put("type", "bank"))
                .getInt("id")
        }

        fun save(server: Server, memo: String) {
            val change = JSONObject().put("accountId", id).put("date", "2026-01-15").put("amount", -100)
            post(server, "/api/v1/wallets/$wallet/transactions", change.put("memo", memo))
        }

        fun saved(server: Server): List<String> {
            val rows: JSONArray = call(server, "GET", "/api/v1/wallets/$wallet/transactions?accountId=$id&limit=100")
                .getJSONArray("transactions")
            return List(rows.length()) { rows.getJSONObject(it).getString("memo") }
        }
    }

    private fun open() {
        sh("am start -W -n $APP/$CODE.MainActivity")
    }

    /** The processes that Android has started for the app, by its own log. */
    private fun started() = Regex("Start proc (\\d+):$APP/")
        .findAll(sh("logcat -d -s ActivityManager:I")).map { it.groupValues[1] }.toSet()

    private fun rotation() = InstrumentationRegistry.getInstrumentation().targetContext
        .getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).rotation

    private fun goHome() {
        sh("input keyevent KEYCODE_HOME")
    }

    /** From Android 14 on, the system freezes an app that is not in use. */
    private fun leaveUntilFrozen() {
        // The app used just before this one is spared for a while.
        sh("am start -W -a android.settings.SETTINGS")
        goHome()
        if (Build.VERSION.SDK_INT < 34) return
        // Says whether this image can freeze apps at all, if the wait below fails.
        answer(sh("dumpsys activity cao").lines().firstOrNull { "use_freezer" in it }?.trim() ?: "use_freezer not shown")
        val began = SystemClock.elapsedRealtime()
        untilTrue("the app is frozen", 180_000) {
            assertTrue("Android closed the app before it froze it", sh("pidof $APP").isNotEmpty())
            "isFrozen=true" in sh("dumpsys activity processes $APP")
        }
        answer("The app was frozen ${(SystemClock.elapsedRealtime() - began) / 1000} s after leaving it")
    }

    private fun bookJob() {
        sh("am broadcast --include-stopped-packages -n $APP/$CODE.ProbeReceiver")
        untilTrue("the job is booked") { "$CODE.ProbeJob" in sh("dumpsys jobscheduler $APP") }
    }

    private fun runJob() {
        sh("cmd jobscheduler run -f $APP 1")
    }

    private fun jobOutcome() = sh("su 0 cat $FILES/probe").ifEmpty { null }

    private fun servers() = sh("pidof libcloudbank.so").split(' ').filter { it.isNotEmpty() }

    private fun kill(pid: String) {
        assertFalse("nothing to kill", pid.isEmpty())
        sh("su 0 kill -9 $pid")
    }

    /** Waits for exactly one server, which the app has checked and which answers. */
    private fun running(): Server = until("one server that answers") {
        servers().singleOrNull()
            ?.let { Server(it, sh("su 0 cat /proc/$it/environ"), sh("su 0 cat $FILES/port")) }
            ?.takeIf { answers(it, 5_000) }
    }

    private fun answers(server: Server, millis: Int) = try {
        connect(server, "GET", "/healthz", millis).responseCode == 200
    } catch (_: IOException) {
        false
    }

    private fun post(server: Server, path: String, body: JSONObject) = call(server, "POST", path, body)

    private fun call(server: Server, method: String, path: String, body: JSONObject? = null): JSONObject {
        val call = connect(server, method, path, 30_000)
        if (body != null) {
            call.setRequestProperty("Content-Type", "application/json")
            call.doOutput = true
            call.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = call.responseCode
        val text = (if (status < 400) call.inputStream else call.errorStream)?.use { it.readBytes().decodeToString() }
        assertTrue("$method $path: $status $text", status in 200..299)
        return if (text.isNullOrBlank()) JSONObject() else JSONObject(text)
    }

    private fun connect(server: Server, method: String, path: String, millis: Int): HttpURLConnection {
        val call = URL(server.url + path).openConnection() as HttpURLConnection
        call.requestMethod = method
        call.connectTimeout = millis
        call.readTimeout = millis
        call.setRequestProperty("Cookie", "cb_app=${server.secret}")
        call.setRequestProperty("X-Requested-With", "XMLHttpRequest")
        return call
    }

    private fun untilTrue(what: String, millis: Long = 60_000, done: () -> Boolean) {
        until(what, millis) { if (done()) true else null }
    }

    private fun <T : Any> until(what: String, millis: Long = 60_000, find: () -> T?): T {
        val end = SystemClock.elapsedRealtime() + millis
        while (SystemClock.elapsedRealtime() < end) {
            find()?.let { return it }
            SystemClock.sleep(200)
        }
        throw AssertionError("waited too long for: $what")
    }

    /** What the emulator answered to an open question: CI shows these lines. */
    private fun answer(text: String) {
        Log.i("cloudbank-answers", "Android ${Build.VERSION.RELEASE}: $text")
    }

    /** Runs one command as adb does. There is no shell: words only, no quotes. */
    private fun sh(command: String): String {
        val out = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        return ParcelFileDescriptor.AutoCloseInputStream(out).use { it.readBytes().decodeToString() }.trim()
    }
}
