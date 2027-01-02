package io.github.easly1989.cloudbank.devicetest

import android.app.UiAutomation
import android.content.ContentValues
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.platform.app.InstrumentationRegistry
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneOffset
import kotlin.random.Random
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue

/** The oldest Chrome that the pages are built for; the app has the same number. */
internal const val OLDEST_CHROME = 111
internal const val DOWNLOADS = "/data/media/0/Download"

/** What the tests of the pages share: a script does what is typed and pressed in them. */
abstract class PageTest : PhoneTest() {
    protected val automation: UiAutomation = InstrumentationRegistry.getInstrumentation().uiAutomation
    protected val context: Context = InstrumentationRegistry.getInstrumentation().targetContext

    /** Files of the tests in Download, which go away afterwards. */
    protected val saved = mutableListOf<String>()

    @After fun tidy() {
        for (name in saved) sh("rm -f /sdcard/Download/$name")
    }

    /** Opens the app on a wallet with one account. Skips the test where the WebView is too old. */
    protected fun openPages(): Account {
        assumeTrue("this phone's WebView is too old for the pages", chrome() >= OLDEST_CHROME)
        open()
        waitForPage()
        val server = running()
        val account = Account(server)
        val quiet = JSONObject().put("tutorialSeen", true).put("tourOffers", false)
        call(server, "PATCH", "/api/v1/auth/me", JSONObject().put("preferences", quiet))
        goTo("/accounts")
        page("the account", "document.body.innerText.includes('Bank')")
        return account
    }

    protected fun openAgain() {
        open()
        waitForPage()
    }

    /** While the app checks the server, the page is there but not yet visible. It does not know when a text hides it. */
    protected fun waitForPage() {
        page("the page", "document.visibilityState=='visible'&&!!document.querySelector('#root')?.firstElementChild")
        pageBounds()
    }

    /** Loads another page in place of this one, so that Back does not lead to it. */
    protected fun goTo(path: String) {
        js("window.leaving=true;location.replace('$path')")
        page(path, "!window.leaving&&location.pathname=='${path.substringBefore('?')}'")
        waitForPage()
    }

    /** Waits until the script gives something other than false and null. */
    protected fun page(what: String, script: String) {
        try {
            until(what) { js(script).takeIf { it != false } }
        } catch (e: AssertionError) {
            throw AssertionError("${e.message}. The page: ${js("location.href")}", e)
        }
    }

    /** What a script gives in the open page. Null while there is no page. */
    protected fun js(script: String): Any? {
        val out = sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es js ${word(script)}")
        val json = out.substringAfter("data=\"", "").substringBeforeLast('"')
        return if (json.isEmpty()) null else JSONTokener(json).nextValue().takeIf { it != JSONObject.NULL }
    }

    protected fun word(text: String) = Base64.encodeToString(text.toByteArray(), Base64.NO_WRAP)

    /**
     * Puts a link over the whole page, set up by a script that calls it a, and touches it. A page
     * that has not drawn yet drops a touch: one that has not come to the link is done again.
     */
    protected fun touch(link: String) {
        js("var a=document.createElement('a');a.id='way';a.style='position:fixed;inset:0;z-index:99999';" +
            "a.onpointerdown=e=>{e.target.dataset.touched=1};$link;document.body.append(a)")
        var touches = 0
        untilTrue("the touch comes to the page") {
            // More than a few would hide an app that drops them.
            if (++touches > 4) throw AssertionError("The page got none of ${touches - 1} touches")
            if (touches > 1) answer("touch $touches: the page did not get the one before")
            val page = pageBounds()
            tap(page.width() / 2, page.height() / 2)
            Thread.sleep(1_000)
            // Nothing is said while the link loads another page.
            js("(way=>!way||!!way.dataset.touched&&(way.remove(),true))(document.getElementById('way'))") != false
        }
    }

    /**
     * At a place in the page, in pixels. After a return, Android shows a picture of the
     * app over it for a moment, and drops what is touched through that. Such a picture of
     * an app behind this one can stay, unseen. What Android says of its last hang is old.
     */
    protected fun tap(x: Int, y: Int) {
        val page = pageBounds()
        var over = emptyList<String>()
        try {
            untilTrue("nothing covers the page") {
                over = sh("dumpsys input").substringBefore("at time of last ANR").lines().filter {
                    ("SnapshotStartingWindow" in it || "Splash Screen" in it) && "frame=[" in it &&
                        "NOT_VISIBLE" !in it && "visible=false" !in it
                }
                over.isEmpty()
            }
        } catch (e: AssertionError) {
            throw AssertionError("${e.message}. Over the page: $over", e)
        }
        sh("input tap ${page.left + x} ${page.top + y}")
    }

    protected fun back() {
        Thread.sleep(1_000) // Android has to know who takes it
        sh("input keyevent KEYCODE_BACK")
    }

    protected fun pageBounds() = until("the page on the screen") {
        find { it.packageName == APP && it.className == "android.webkit.WebView" }?.let { Rect().apply(it::getBoundsInScreen) }
    }

    protected fun find(good: (AccessibilityNodeInfo) -> Boolean) =
        windows().firstNotNullOfOrNull { window -> window.root?.let { find(it, good) } }

    protected fun find(node: AccessibilityNodeInfo, good: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
        if (good(node)) node
        else (0 until node.childCount).firstNotNullOfOrNull { i -> node.getChild(i)?.let { find(it, good) } }

    protected fun attach(account: Account, server: Server, name: String, type: String, bytes: ByteArray) =
        attach(account, server, name, type) { bytes.inputStream().copyTo(it) } // in pieces: one write would copy all of it first

    private fun attach(account: Account, server: Server, name: String, type: String, write: (OutputStream) -> Unit) {
        val call = connect(server, "POST", "/api/v1/wallets/${account.wallet}/attachments", 60_000)
        call.setRequestProperty("Content-Type", "multipart/form-data; boundary=edge")
        call.doOutput = true
        call.setChunkedStreamingMode(0) // or all of it is held in memory twice, and the tests can have as little as 16 MB
        call.outputStream.use {
            it.write("--edge\r\nContent-Disposition: form-data; name=\"transactionId\"\r\n\r\n1\r\n".toByteArray())
            it.write("--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$name\"\r\nContent-Type: $type\r\n\r\n".toByteArray())
            write(it)
            it.write("\r\n--edge--\r\n".toByteArray())
        }
        assertEquals(201, call.responseCode)
        call.disconnect()
    }

    /** Attachments of 9 MB each, which do not get smaller in a zip. None is ever whole in the memory of the tests. */
    protected fun attachParts(account: Account, server: Server, count: Int) = repeat(count) { part ->
        attach(account, server, "part-$part.bin", "application/octet-stream") { out -> repeat(90) { out.write(Random.nextBytes(100_000)) } }
    }

    /** Presses a button of the page by its words. */
    protected fun click(label: String) = page("the button '$label'", "(b=>!!b&&(b.click(),true))" +
        "([...document.querySelectorAll('button,[role=menuitem]')].find(b=>(b.ariaLabel||b.textContent).trim()=='$label'&&!b.disabled&&!b.dataset.disabled))")

    /** Attachments that make the wallet's backup a little larger than 100 MB. */
    protected fun fill(account: Account, server: Server) {
        ask("off") // or each look at the phone's files would make a backup of all this meanwhile
        account.save(server, "with files")
        attachParts(account, server, PARTS)
    }

    /** Puts a file in Download, as a browser does. */
    protected fun put(name: String, bytes: ByteArray, folder: String = "Download") {
        val place = context.contentResolver.insert(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.RELATIVE_PATH, folder)
            },
        )
        context.contentResolver.openOutputStream(place!!)!!.use { it.write(bytes) }
        saved += name
    }

    /**
     * The phone's picker opens where this app was last, also after the app has lost its data:
     * without its own memory, and after this, in Download.
     */
    protected fun goInDownloads() {
        sh("pm clear $picker")
        js("""cloudbankApp.postMessage('{"do":"save","id":1,"name":"first.txt","data":"eA=="}')""")
        val name = saveAs("first.txt")
        untilTrue("the first file") { sum(name).isNotEmpty() }
        waitForPage()
    }

    protected fun title(name: String) = find { it.viewIdResourceName == "android:id/title" && "${it.text}" == name }

    protected fun pick(name: String) = press(until(name) { title(name) })

    protected fun centre(node: AccessibilityNodeInfo) = Rect().apply(node::getBoundsInScreen).run { centerX() to centerY() }

    /**
     * Not by a touch where the node or what holds it takes a click: near the edge of a small screen
     * the launcher gets the touch too, and brings back the app from before. Android's file picker
     * takes clicks on rows that it does not call clickable.
     */
    protected fun press(node: AccessibilityNodeInfo, long: Boolean = false) {
        val click = if (long) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
        val takes = generateSequence(node) { it.parent }.find { up -> up.actionList.any { it.id == click } }
        if (takes?.performAction(click) == true) return
        centre(node).let { (x, y) -> sh(if (long) "input swipe $x $y $x $y 1200" else "input tap $x $y") }
    }

    /** Has the app do something about its backups, as the page of its settings does. */
    protected fun ask(what: String) = js("""cloudbankApp.postMessage('{"do":"backup","what":"$what"}')""")

    /** Lets the tests see the app's notifications, and the app send them. */
    protected fun watchNotices() {
        val us = context.packageName
        sh("cmd notification allow_listener $us/$us.Notices")
        untilTrue("the notifications can be seen") { Notices.works }
        allowNotices()
        Notices.wipe()
        untilTrue("no notification") { Notices.here().isEmpty() }
        Notices.posted.clear()
    }

    /** Before Android 13 each app may. */
    protected fun allowNotices() {
        if (Build.VERSION.SDK_INT >= 33) sh("pm grant $APP $NOTIFY")
    }

    /** Has the reminder stand like this, or go by another clock. Returns how it then stands, as the page gets it. */
    protected fun reminders(vararg extras: String): JSONObject {
        val out = sh("am broadcast --receiver-foreground --include-stopped-packages -n $APP/$CODE.PageProbe ${extras.joinToString(" ")}")
        return JSONObject(out.substringAfter("data=\"", "{}").substringBeforeLast('"'))
    }

    protected fun remindersStand(vararg state: Pair<String, Any>) = reminders("--es reminders ${word("${JSONObject(state.toMap())}")}")

    /** On, and the one of today is done: else, after 8, the job would come by itself in the middle of a test. */
    protected fun remindersOn() = remindersStand("on" to true, "done" to "${LocalDate.now()}")

    /** The bell tells when the account has less than this. */
    protected fun lowBalance(server: Server, account: Account, under: Int) {
        val wish = JSONObject().put("kind", "low_balance").put("channel", "inapp").put("enabled", true)
        call(server, "PUT", "/api/v1/notifications/preferences", wish)
        call(server, "PUT", "/api/v1/wallets/${account.wallet}/notifications/thresholds/${account.id}", JSONObject().put("lowUnder", under))
    }

    protected fun runReminders() = sh("cmd jobscheduler run -f $APP 3")

    /**
     * The job at nine in the morning of that day, to its end. Running it once more does nothing when it has ended, so
     * this goes on until it has: Android may close the app, and the clock of the test with it, at any moment.
     */
    protected fun morning(day: String) = untilTrue("the morning of $day", 120_000) {
        val ended = !reminders("--es clock ${day}T09:00").optBoolean("today", true)
        if (!ended) {
            runReminders()
            Thread.sleep(1_000)
        }
        ended
    }

    /** A bill that was due yesterday. With [post] the server adds its transaction by itself. */
    protected fun bill(server: Server, account: Account, payee: String, post: Boolean = false) {
        val wallet = "/api/v1/wallets/${account.wallet}"
        val who = post(server, "$wallet/payees", JSONObject().put("name", payee)).getInt("id")
        val template = JSONObject().put("name", payee).put("amount", -98765).put("accountId", account.id).put("payeeId", who).put("memo", payee)
        val made = post(server, "$wallet/templates", template).getInt("id")
        val due = LocalDate.now(ZoneOffset.UTC).minusDays(1)
        post(
            server, "$wallet/schedules",
            JSONObject().put("templateId", made).put("unit", "month").put("everyN", 1).put("nextDue", "$due").put("autoPost", post),
        )
    }

    /** Puts a backup in the place of the data. Returns the server with it, and what the one before saw in the file. */
    protected fun restore(server: Server, zip: ByteArray): Pair<Server, JSONObject> {
        val put = connect(server, "PUT", "/api/v1/app/restore", 60_000)
        put.setRequestProperty("Content-Type", "application/zip")
        put.doOutput = true
        put.setFixedLengthStreamingMode(zip.size)
        put.outputStream.use { it.write(zip) }
        val status = put.responseCode
        val seen = (if (status == 200) put.inputStream else put.errorStream).use { it.readBytes().decodeToString() }
        assertEquals(seen, 200, status)
        call(server, "POST", "/api/v1/app/restore/apply")
        val next = until("the server with the copy") { running().takeIf { it.pid != server.pid } }
        assertEquals("done", call(next, "GET", "/api/v1/app/restore").getString("outcome"))
        return next to JSONObject(seen)
    }

    /** The name in the phone's "Save as". */
    protected fun saveField() = until("the phone's Save as") { find { it.viewIdResourceName == "android:id/title" && it.isEditable } }

    /** Saves under a name of its own, in Download. Returns it. */
    protected fun saveAs(offered: String): String {
        val field = saveField()
        assertEquals("the name that is offered", offered, "${field.text}")
        val name = "${System.currentTimeMillis()}-$offered"
        saved += name
        field.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, name) },
        )
        untilTrue("the button Save") {
            find { it.viewIdResourceName == "android:id/button1" && it.isEnabled }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        }
        return name
    }

    /** The space left on the phone, in bytes. */
    protected fun free() = sh("df -k /data").lines().last().split(Regex("\\s+"))[3].toLong() * 1024

    protected fun size(file: String) = sh("su 0 stat -c %s $file").toLongOrNull() ?: 0

    /** What a command writes, however much that is. */
    protected fun raw(command: String): InputStream = ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))

    /** SHA-256 of a file in Download. Empty when it is not there. */
    protected fun sum(name: String) = sh("su 0 sha256sum $DOWNLOADS/$name").substringBefore(' ')

    protected fun sum(stream: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val part = ByteArray(1 shl 16)
        stream.use { while (true) digest.update(part, 0, it.read(part).also { size -> if (size < 0) return hex(digest) }) }
    }

    protected fun hex(digest: MessageDigest) = digest.digest().joinToString("") { "%02x".format(it) }

    /** Opens the app with a server that hangs before it is ready. Returns the server's process. */
    protected fun openHung(): String {
        open()
        running() // the first start of all takes longest
        return until("a server that hangs before it is ready", 50_000) {
            sh("am force-stop $APP")
            untilTrue("no server") { servers().isEmpty() }
            Thread.sleep(1_000)
            start()
            var pid: String? = null
            for (i in 1..200) {
                pid = servers().singleOrNull() ?: continue
                break
            }
            sh("su 0 kill -STOP $pid")
            Thread.sleep(8_000) // one that was ready would be replaced by now
            pid?.takeIf { servers() == listOf(it) && says("Opening your accounts") }
        }
    }

    /**
     * Turns the phone's WebView off, opens the app until it says so in these words, and runs [use].
     * Skips the test where Android turns the WebView on again each time.
     */
    protected fun withoutWebView(words: String, use: () -> Unit) {
        val name = Regex("Current WebView package[^(]*\\(name, version\\): \\(([^,]+),").find(sh("dumpsys webviewupdate"))!!.groupValues[1]
        try {
            val off = (1..4).any { // Android 16 turns it on again the first time
                sh("am force-stop $APP")
                sh("su 0 pm disable $name")
                start()
                try {
                    untilTrue("the reason", 15_000) { says(words) }
                    true
                } catch (_: AssertionError) {
                    false
                }
            }
            assertFalse("the app crashed", "Process: $APP," in sh("logcat -d -b crash -T $began"))
            if (!off) answer("The WebView cannot be turned off: Android turns it on again each time")
            assumeTrue("the WebView cannot be turned off", off)
            use()
        } finally {
            sh("su 0 pm enable $name")
            untilTrue("the WebView is back") { try { chrome() > 0 } catch (_: AssertionError) { false } }
        }
    }

    /** Presses a button of the app's own screens, or of a message over them. */
    protected fun press(words: String) = untilTrue("the button '$words'") {
        find { "${it.text}".equals(words, ignoreCase = true) && it.isClickable }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
    }

    protected fun says(text: String) = find { it.text?.contains(text) == true } != null

    protected fun chrome() = Regex("Current WebView package[^(]*\\(name, version\\): \\([^,]+, (\\d+)")
        .find(sh("dumpsys webviewupdate"))?.groupValues?.get(1)?.toInt()
        ?: throw AssertionError("no WebView in: ${sh("dumpsys webviewupdate")}")

    protected companion object {
        const val NOTIFY = "android.permission.POST_NOTIFICATIONS"
        const val FILLER = "/data/local/tmp/filler"
        const val PARTS = 9
    }
}
