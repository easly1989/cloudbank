package io.github.easly1989.cloudbank.devicetest

import android.accessibilityservice.AccessibilityServiceInfo
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants.AF_INET
import android.system.OsConstants.AF_INET6
import android.system.OsConstants.EADDRINUSE
import android.system.OsConstants.SOCK_STREAM
import android.system.OsConstants.SOL_SOCKET
import android.system.OsConstants.SO_REUSEADDR
import android.system.OsConstants._SC_PAGESIZE
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityWindowInfo
import androidx.test.platform.app.InstrumentationRegistry
import java.io.FileDescriptor
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TestRule
import org.junit.rules.Timeout
import org.junit.runners.model.Statement

internal const val APP = "io.github.easly1989.cloudbank.dev"
internal const val CODE = "io.github.easly1989.cloudbank"
internal const val FILES = "/data/data/$APP/files"
private const val SO_REUSEPORT = 15 // Android's Java has no name for it

/**
 * Drives the installed app from outside, as the system and other apps do. It
 * needs an emulator image with `su`, to kill processes and read the secret.
 */
abstract class PhoneTest {
    /** The one server process, with the secret and key that the app gave it. */
    protected class Server(val pid: String, environment: String, private val port: String) {
        val secret = value(environment, "CB_APP_SECRET")
        val key = value(environment, "CB_SECRET_KEY")
        val url get() = "http://127.0.0.1:$port"

        private fun value(environment: String, name: String) =
            environment.split('\u0000').firstOrNull { it.startsWith("$name=") }?.substringAfter('=').orEmpty()
    }

    /**
     * WebView gets fonts from Google Play services. Those start again by themselves, mostly on a
     * new phone, and Android then closes each app that still holds on to them.
     *
     * On the image with 16 KB pages a page's process can die in its first seconds: Android's own
     * runtime calls userfaultfd there (0x143), which WebView's sandbox forbids.
     *
     * Only a test that one of these has hit runs once more.
     */
    @get:Rule(order = 0) val again = TestRule { test, _ ->
        object : Statement() {
            override fun evaluate() {
                val start = now()
                try {
                    test.evaluate()
                } catch (e: Throwable) {
                    val log = sh("logcat -d -T $start -s ActivityManager:I cr_seccomp:E")
                    val pages = Regex("Start proc (\\d+):\\S*:sandboxed_process\\S* for +\\{$APP/").findAll(log).map { it.groupValues[1] }.toSet()
                    val closed = Regex("Killing \\d+:$APP/.*depends on provider com\\.google\\.android\\.gms/.*").find(log)
                        ?: Regex(" (\\d+) +\\d+ E cr_seccomp: nr=0x143 .*").findAll(log)
                            .find { Os.sysconf(_SC_PAGESIZE) == 16384L && it.groupValues[1] in pages }
                        ?: throw e
                    answer("A test runs again after: ${closed.value}")
                    test.evaluate()
                }
            }
        }
    }

    /** A test that hangs fails by its name, and the ones after it still run. */
    @get:Rule(order = 1) val limit: Timeout get() = Timeout.seconds(seconds)
    protected open val seconds = 240L

    protected var began = ""

    /** The test before may have failed anywhere, or have left another app in front. */
    @Before fun freshApp() {
        began = now()
        sh("am force-stop $picker") // one that is still open keeps the old task of the app
        goHome()
        clearApp()
    }

    /** One second after Android has removed a task it kills all that the app then runs, also what has just begun. */
    protected fun clearApp() {
        sh("pm clear $APP")
        Thread.sleep(1_500)
    }

    /** The phone's own screen for files. */
    protected val picker by lazy {
        sh("cmd package resolve-activity --brief -a android.intent.action.CREATE_DOCUMENT -c android.intent.category.OPENABLE -t text/plain")
            .lines().last().substringBefore('/').also { assertTrue("the picker is $it", "documentsui" in it) }
    }

    @After fun closeApp() {
        sh("am force-stop $APP")
    }

    /** Ends the app and opens it again. Returns the new server. */
    protected fun endApp(server: Server, end: String): Server {
        goHome()
        if (end == "force-stop") sh("am force-stop $APP") else kill(sh("pidof $APP"))
        if (end != "kill and return at once") untilTrue("no server after $end") { servers().isEmpty() }
        open()
        val next = until("a new server after $end") { running().takeIf { it.pid != server.pid } }
        // Without the values: what fails is written in the log.
        assertTrue("the same secret after $end", server.secret != next.secret)
        assertTrue("no key", server.key.isNotEmpty())
        assertTrue("another key after $end", server.key == next.key)
        answer("The address stays after $end: ${server.url == next.url}")
        return next
    }

    /** One wallet with one account, on a phone that has just chosen "Phone". */
    protected inner class Account(server: Server) {
        val wallet: Int
        val id: Int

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

    /**
     * Opens the app and waits for its screen. For some milliseconds after an app has died Android
     * still has its screen: it gives the start to that one, then removes it. A person sees
     * nothing come and taps again. A second after a task was removed Android 14 can also kill the
     * new process of the app, and leaves its screen without one. An app that crashed, or whose
     * screen came and went by itself, gets no second chance.
     */
    protected fun open() {
        val began = now()
        start()
        var gone = 0
        var tapped = false
        untilTrue("the app's screen") {
            val screen = screen()
            val alive = sh("pidof $APP")
            gone = if (screen == null || alive.isEmpty()) gone + 1 else 0
            if (gone == 5 && !tapped) {
                assertFalse("the app crashed", "Process: $APP," in sh("logcat -d -b crash -T $began"))
                val removed = Regex("Killing (\\d+):$APP/.*: remove task").findAll(sh("logcat -d -b system -T $began"))
                    .map { it.groupValues[1] }.toSet()
                // Android 10 says am_, later ones wm_. The process that says so is the third word.
                val created = sh("logcat -d -b events -T $began").lines()
                    .filter { Regex("[aw]m_on_create_called.*\\.MainActivity") in it }
                    .find { it.split(Regex(" +")).getOrNull(2) !in removed }
                assertNull("the app opened and went away", created)
                answer("Android dropped a start of the app")
                tapped = true
                start()
            }
            // The process too: this may still be the screen of a dead one.
            val process = Regex("app=ProcessRecord\\{\\S+ (\\d+):").find(screen.orEmpty())?.groupValues?.get(1)
            process != null && process == alive && Regex("\\bstate=RESUMED\\b") in screen.orEmpty()
        }
    }

    /** Does not wait for anything. am start -W has no limit. */
    protected fun start(extras: String = "") {
        sh("am start -n $APP/$CODE.MainActivity $extras")
    }

    /** What Android knows of the app's screen. Null when it has none. */
    protected fun screen() = sh("dumpsys activity activities").split("* Hist").drop(1).find { "$APP/" in it.lineSequence().first() }

    /** In seconds, as logcat takes it. */
    protected fun now() = System.currentTimeMillis().toString().run { dropLast(3) + "." + takeLast(3) }

    /** What Android has started since then, and what it failed to start, by its own log. */
    protected fun activityLog(since: String) = sh("logcat -d -T $since -s ActivityTaskManager:I")

    protected fun rotation() = InstrumentationRegistry.getInstrumentation().targetContext
        .getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).rotation

    /**
     * Leaves the app, and waits until it knows: a return before that is none for the app.
     * Android acts on the key only after the command has ended. Without a wait for that,
     * an app that is opened next goes behind the home screen at once.
     */
    protected fun goHome() {
        val pressed = now()
        sh("input keyevent KEYCODE_HOME")
        untilTrue("Android goes to the home screen") { "cat=[android.intent.category.HOME]" in activityLog(pressed) }
        untilTrue("the app has stopped") { "mStopped=false" !in sh("dumpsys activity $APP/$CODE.MainActivity") }
    }

    /**
     * What is on the screen. Asks for all windows: without that, Android 12 can go
     * on for ever to take a window that is gone for the active one.
     */
    protected fun windows(): List<AccessibilityWindowInfo> {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val info = automation.serviceInfo
        if (info.flags and AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS == 0) {
            info.flags = info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            automation.serviceInfo = info
        }
        return automation.windows
    }

    protected fun onTop() = windows().firstOrNull { it.isFocused }?.root?.packageName?.toString()

    /** From Android 14 on, the system freezes an app that is not in use. */
    protected fun leaveUntilFrozen() {
        // The app used just before this one is spared for a while.
        sh("am start -a android.settings.SETTINGS")
        untilTrue("the phone's settings") { onTop() == "com.android.settings" }
        goHome()
        if (Build.VERSION.SDK_INT < 34) return
        val began = SystemClock.elapsedRealtime()
        untilTrue("the app is frozen", 180_000) {
            assertTrue("Android closed the app before it froze it", sh("pidof $APP").isNotEmpty())
            "isFrozen=true" in sh("dumpsys activity processes $APP")
        }
        answer("The app was frozen ${(SystemClock.elapsedRealtime() - began) / 1000} s after leaving it")
    }

    protected fun servers() = sh("pidof libcloudbank.so").split(' ').filter { it.isNotEmpty() }

    /** Kills this many servers, each when it is ready. */
    protected fun killServers(count: Int) {
        val dead = mutableSetOf<String>()
        repeat(count) {
            dead += until("server ${it + 1}") { running().pid.takeIf { it !in dead } }
            kill(dead.last())
        }
    }

    /** Kills each new server until the app starts no other. */
    protected fun killAllServers() {
        killServers(5)
        Thread.sleep(3_000)
        assertEquals("nobody asked for another one", emptyList<String>(), servers())
    }

    protected fun kill(pid: String) {
        assertFalse("nothing to kill", pid.isEmpty())
        sh("su 0 kill -9 $pid")
    }

    /** Listens on [port] of this phone, as another app could. 0 is any free one. */
    protected fun listen(port: Int) = ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))

    protected val places = listOf(AF_INET to "127.0.0.1", AF_INET to "0.0.0.0", AF_INET6 to "127.0.0.1", AF_INET6 to "::")

    /** The same with all that Android offers for it. Null when it does not allow this. */
    protected fun listen(port: Int, place: Pair<Int, String>, options: List<Int>): FileDescriptor? {
        val socket = Os.socket(place.first, SOCK_STREAM, 0)
        try {
            for (option in options) Os.setsockoptInt(socket, SOL_SOCKET, option, 1)
            Os.bind(socket, InetAddress.getByName(place.second), port)
            Os.listen(socket, 1)
            return socket
        } catch (e: ErrnoException) {
            Os.close(socket)
            if (e.errno != EADDRINUSE) throw e
            return null
        }
    }

    /** Tries to listen on [port] in 16 ways, as another app could. Returns the ones that Android allowed. */
    protected fun waysToListen(port: Int) = places.flatMap { place ->
        listOf(listOf(), listOf(SO_REUSEADDR), listOf(SO_REUSEPORT), listOf(SO_REUSEADDR, SO_REUSEPORT)).mapNotNull {
            listen(port, place, it)?.let { socket ->
                Os.close(socket)
                "$place, options $it"
            }
        }
    }

    /**
     * Takes the port of a server whose app was killed too. The system lets go of the name
     * of a dead process first, and closes its socket some milliseconds later.
     */
    protected fun takePort(dead: Server, place: Pair<Int, String>): FileDescriptor {
        untilTrue("no server") { servers().isEmpty() }
        return until("the port of the dead server as $place", 10_000) {
            listen(URL(dead.url).port, place, listOf(SO_REUSEADDR, SO_REUSEPORT))
        }
    }

    /** Waits for exactly one server, which the app has checked and which answers. */
    protected fun running(): Server = until("one server that answers") {
        servers().singleOrNull()
            ?.let { Server(it, sh("su 0 cat /proc/$it/environ"), sh("su 0 cat $FILES/port")) }
            ?.takeIf { answers(it, 5_000) }
    }

    protected fun answers(server: Server, millis: Int) = try {
        connect(server, "GET", "/healthz", millis).responseCode == 200
    } catch (_: IOException) {
        false
    }

    protected fun post(server: Server, path: String, body: JSONObject) = call(server, "POST", path, body)

    protected fun call(server: Server, method: String, path: String, body: JSONObject? = null): JSONObject {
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

    protected fun connect(server: Server, method: String, path: String, millis: Int): HttpURLConnection {
        val call = URL(server.url + path).openConnection() as HttpURLConnection
        call.requestMethod = method
        call.connectTimeout = millis
        call.readTimeout = millis
        call.setRequestProperty("Cookie", "cb_app=${server.secret}")
        call.setRequestProperty("X-Requested-With", "XMLHttpRequest")
        return call
    }

    protected fun untilTrue(what: String, millis: Long = 60_000, done: () -> Boolean) {
        until(what, millis) { if (done()) true else null }
    }

    protected fun <T : Any> until(what: String, millis: Long = 60_000, find: () -> T?): T {
        val end = SystemClock.elapsedRealtime() + millis
        while (SystemClock.elapsedRealtime() < end) {
            find()?.let { return it }
            Thread.sleep(200)
        }
        val seen = windows().joinToString { window ->
            val texts = window.root?.findAccessibilityNodeInfosByText("CloudBank")?.map { it.text }
            "${window.title} of ${window.root?.packageName}${if (window.isFocused) " (in use)" else ""} ${texts.orEmpty()}"
        }
        throw AssertionError("waited too long for: $what. On the screen: $seen")
    }

    /** What the emulator answered to an open question: CI shows these lines. */
    protected fun answer(text: String) {
        Log.i("cloudbank-answers", "Android ${Build.VERSION.RELEASE}: $text")
    }

    /** Runs one command as adb does. There is no shell: words only, no quotes. */
    protected fun sh(command: String): String {
        val out = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        val answer = FutureTask<String> {
            ParcelFileDescriptor.AutoCloseInputStream(out).use { it.readBytes().decodeToString() }.trim()
        }
        thread(isDaemon = true) { answer.run() }
        try {
            return answer.get(60, TimeUnit.SECONDS)
        } catch (_: TimeoutException) {
            throw AssertionError("no answer within a minute: ${command.take(200)}")
        }
    }
}
