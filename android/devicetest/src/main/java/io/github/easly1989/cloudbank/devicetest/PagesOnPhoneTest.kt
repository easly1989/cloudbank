package io.github.easly1989.cloudbank.devicetest

import android.graphics.Rect
import android.os.Build
import android.util.Base64
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.security.MessageDigest
import java.time.LocalDate
import java.util.Collections
import kotlin.concurrent.thread
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** The oldest Chrome that the pages are built for; the app has the same number. */
private const val OLDEST_CHROME = 111

/**
 * The pages, in the app as a person sees them. A script does what is typed and
 * pressed in them. Where Android asks for a person, as for links and Back, the
 * tests touch the screen.
 */
class PagesOnPhoneTest : PhoneTest() {
    /** JUnit makes a new object for each test. */
    private val began = now()

    @Test fun afterAMinuteInTheBackgroundThePageSavesOnceWhatWasTyped() {
        val account = openPages()
        startEntry(account, "after a minute")
        leaveUntilFrozen()
        Thread.sleep(60_000)
        openAgain()
        assertStillTyped("after a minute")
        saveEntry("after a minute")
        assertEquals(listOf("after a minute"), account.saved(running()))
    }

    @Test fun afterTheServerWasKilledInTheBackgroundThePageGoesOn() {
        val account = openPages()
        val before = running()
        startEntry(account, "typed before")
        leaveUntilFrozen()
        kill(before.pid)
        assertEquals("another app gets the port", emptyList<String>(), waysToListen(URL(before.url).port))
        openAgain()
        val after = running()
        assertNotEquals(before.pid, after.pid)
        assertEquals("the address stays, so the page may stay", before.url, after.url)
        assertStillTyped("typed before")
        saveEntry("typed before")
        assertEquals(listOf("typed before"), account.saved(after))
    }

    @Test fun aServerThatDiesUnderAnOpenPageDoesNotStopIt() {
        val account = openPages()
        val before = running()
        startEntry(account, "typed before")
        kill(before.pid)
        val after = until("a new server") { running().takeIf { it.pid != before.pid } }
        assertEquals(before.url, after.url)
        page("the page reaches the new server", "fetch('/healthz').then(r=>window.health=r.status,()=>0);window.health==200")
        assertStillTyped("typed before")
        saveEntry("typed before")
        assertEquals(listOf("typed before"), account.saved(after))
    }

    /** The browser sends such a request again by itself, to the next server. */
    @Test fun whatADyingServerHasSavedIsNotSavedAgain() {
        val account = openPages()
        startEntry(account, "typed before")
        val before = running()
        fun saved(server: Server) = call(server, "GET", "/api/v1/ai/sends").getJSONArray("sends").length()
        // The server saves what it asks an AI, then waits for the answer. This one never gives any.
        listen(0).use { silent ->
            val ai = JSONObject().put("enabled", true).put("baseUrl", "http://127.0.0.1:${silent.localPort}/v1")
            ai.put("model", "test").put("apiKey", "test").put("features", JSONObject().put("entry", true))
            call(before, "PUT", "/api/v1/ai/settings", ai)
            js("""fetch('/healthz').then(r=>r.text()).then(()=>fetch('/api/v1/wallets/${account.wallet}/ai/parse-entry',{
                method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},
                body:JSON.stringify({text:'coffee 3',confirm:true})})).then(r=>window.outcome=r.status,()=>window.outcome='failed');0""")
            untilTrue("the server has saved it") { saved(before) == 1 }
            kill(before.pid)
            val after = until("a new server") { running().takeIf { it.pid != before.pid } }
            page("the page reaches the new server", "fetch('/healthz').then(r=>window.health=r.status,()=>0);window.health==200")
            Thread.sleep(3_000)
            assertEquals("times saved", 1, saved(after))
            assertEquals("the page is told", "failed", js("window.outcome"))
            assertStillTyped("typed before")
            saveEntry("typed before")
            assertEquals(listOf("typed before"), account.saved(after))
        }
    }

    @Test fun aServerThatKeepsDyingIsSaidAndTheNextReturnTriesAgain() {
        val account = openPages()
        startEntry(account, "typed before")
        killAllServers()
        untilTrue("the reason") { says("does not start") }
        goHome()
        openAgain()
        assertStillTyped("typed before")
        js(SAVE)
        page("the form closes", "!document.querySelector('[role=dialog]')")
        assertEquals(listOf("typed before"), account.saved(running()))
    }

    @Test fun aPageThatTheServerRefusedIsLoadedAgainOnReturn() {
        openPages()
        js("location.href='/api/v1/wallets/999'")
        // First after a link, then after the app's own loading: Android may tell of the two in another order.
        repeat(2) {
            page("the refusal", "document.body.innerText.includes('wallet not found')")
            js("window.mark='old'")
            goHome()
            open()
            page("the page is loaded again", "window.mark!='old'")
        }
    }

    @Test fun aPageThatDidNotGetItsFirstAnswerIsLoadedAgain() {
        openPages()
        js("window.mark='old';var f=()=>fetch('/api/v1/bootstrap').then(()=>setTimeout(f,20),()=>{});f()")
        kill(running().pid)
        page("the page is loaded again", "window.mark!='old'")
        waitForPage()
    }

    @Test fun afterTheAppWasKilledTheNextStartShowsAllTheData() {
        val account = openPages()
        val server = running()
        account.save(server, "still here")
        endApp(server, "kill")
        waitForPage()
        goTo("/transactions?account=${account.id}")
        page("the entry", "document.body.innerText.includes('still here')")
        assertNoError()
    }

    @Test fun nobodyElseGetsInAndNoPageReachesTheSecret() {
        openPages()
        val server = running()
        for ((cookie, answer) in listOf("" to 403, "cb_app=" to null, "cb_app=${"x".repeat(43)}" to null)) {
            for (path in listOf("/", "/healthz", "/api/v1/wallets", "/assets/none.js")) {
                val call = URL(server.url + path).openConnection() as HttpURLConnection
                call.setRequestProperty("Cookie", cookie)
                val got = try { call.responseCode } catch (_: IOException) { null }
                assertEquals("$path with '$cookie'", answer, got)
            }
        }
        page("the page itself gets in", "fetch('/healthz').then(r=>window.health=r.status);window.health==200")
        assertEquals("", js("document.cookie"))

        OtherServer(listen(0)).use { other ->
            (URL("${other.url}/control").openConnection() as HttpURLConnection).responseCode
            assertEquals("the other server hears what is sent to it", 1, other.heard.size)
            other.heard.clear()
            // The server's own pages have a policy that forbids all of this, but the app stops it without that
            // too. Not so WebSockets and what a service worker asks for: there is only the policy.
            val html = """
                <script>window.tried=0</script>
                <img src="${other.url}/image" onerror="tried++">
                <iframe src="${other.url}/frame"></iframe>
                <iframe name="form"></iframe>
                <form method="post" target="form" action="${other.url}/form"></form>
                <script>
                  document.forms[0].submit();
                  fetch("${other.url}/fetch",{mode:"no-cors",credentials:"include"}).then(()=>tried++,()=>tried++);
                </script>"""
            sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es html ${word(html)}")
            page("the hostile page has tried", "window.tried==2")
            Thread.sleep(2_000)
            assertEquals("asked from inside a page", emptyList<String>(), other.heard)

            js("location.href='${other.url}/main'")
            untilTrue("the address goes to the phone's browser") { asked(other.url) }
            Thread.sleep(2_000)
            assertFalse("the browser has the secret", other.heard.any { "cb_app" in it })
        }

        val digest = MessageDigest.getInstance("SHA-256").digest("cb_app=${server.secret}".toByteArray())
        val sent = sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es cookies ${word(server.url)}")
        assertTrue("the WebView has the secret", digest.joinToString("") { "%02x".format(it) } in sent)
        for (record in listOf("logcat -d -b all -T $began", "dumpsys activity broadcasts")) {
            assertFalse("the secret is in: $record", server.secret in sh(record))
        }
    }

    @Test fun linksToElsewhereOpenOutsideTheApp() {
        openPages()
        js("window.mark='here'")
        touch("a.href='https://example.com/out';a.target='_blank';a.rel='noreferrer'")
        untilTrue("the link is given to the phone") { asked("https://example.com") }
        openAgain()
        touch("a.href='mailto:someone@example.com'")
        untilTrue("the mail address is given to the phone") { asked("mailto:") }
        openAgain()
        touch("a.href='intent://example.com/in#Intent;scheme=cloudbanktest;end'")
        Thread.sleep(3_000)
        assertFalse("other schemes are refused", asked("cloudbanktest:") || asked("intent:"))
        assertEquals("the app stays open", APP, onTop())
        assertEquals("the page was never left", "here", js("window.mark"))
    }

    @Test fun backGoesThroughThePagesThenLeavesTheApp() {
        openPages()
        goTo("/")
        touch("a.href='/accounts'")
        page("the second page", "location.pathname=='/accounts'")
        waitForPage()
        // A step inside the app loads no page: this is what its own links do.
        touch("a.onclick=()=>{history.pushState({},'','/payees');dispatchEvent(new PopStateEvent('popstate'));return false}")
        page("the third page", "location.pathname=='/payees'")
        for (path in listOf("/accounts", "/")) {
            back()
            page("back to $path", "location.pathname=='$path'")
            assertEquals(APP, onTop())
        }
        waitForPage()
        back()
        untilTrue("the app is left") { onTop().let { it != null && it != APP } }
    }

    @Test fun turningDarkModeTextSizeAndKeyboardKeepThePage() {
        val account = openPages()
        startEntry(account, "typed before")
        sh("settings put system accelerometer_rotation 0")
        try {
            sh("settings put system user_rotation 1")
            page("the page is wide", "innerWidth>innerHeight")
            assertStillTyped("typed before")
            sh("settings put system user_rotation 0")
            page("the page is tall again", "innerWidth<innerHeight")

            for ((night, scheme) in listOf("yes" to "dark", "no" to "light")) {
                untilTrue("the page is $scheme") {
                    // While a phone is still starting, something in it can undo this.
                    if ("Night mode: $night" !in sh("cmd uimode night")) sh("cmd uimode night $night")
                    js("document.documentElement.dataset.mantineColorScheme=='$scheme'") == true
                }
            }
            assertStillTyped("typed before")

            js("var s=document.body.appendChild(document.createElement('span'));s.id='sample';s.textContent='a sample of text'")
            val width = "document.getElementById('sample').getBoundingClientRect().width"
            val usual = js(width)
            sh("settings put system font_scale 1.3")
            Thread.sleep(5_000)
            assertStillTyped("typed before")
            answer("The width of a text in the page: $usual, and ${js(width)} with the phone's text at 130 %")

            sh("settings put secure show_ime_with_hard_keyboard 1")
            val tall = js("document.querySelector('[role=dialog] .cb-amount input').scrollIntoView({block:'center'});innerHeight") as Int
            val field = js("(r=>[r.left+r.width/2,r.top+r.height/2].map(x=>x*devicePixelRatio).join())" +
                "(document.querySelector('[role=dialog] .cb-amount input').getBoundingClientRect())").toString()
                .split(',').map { it.toDouble().toInt() }
            tap(field[0], field[1])
            page("the page makes room for the keyboard", "innerHeight<$tall-50")
            assertStillTyped("typed before")
        } finally {
            sh("settings put system user_rotation 0")
            sh("cmd uimode night no")
            sh("settings put system font_scale 1.0")
        }
    }

    @Test fun theBarsOfThePhoneDoNotCoverThePage() {
        assumeTrue("before Android 15 the system sees to it", Build.VERSION.SDK_INT >= 35)
        openPages()
        val metrics = InstrumentationRegistry.getInstrumentation().targetContext
            .getSystemService(WindowManager::class.java).maximumWindowMetrics
        val bars = metrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.systemBars())
        assertTrue("this phone has bars: $bars", bars.top > 0 && bars.bottom > 0)
        val page = pageBounds()
        assertTrue("$page, bars $bars", page.top >= bars.top && page.bottom <= metrics.bounds.bottom - bars.bottom)
    }

    @Test fun aPageThatAndroidClosedIsShownAgain() {
        val account = openPages()
        val app = sh("pidof $APP")
        goTo("/transactions?account=${account.id}")
        for (hidden in listOf(false, true)) {
            js("window.mark='old'")
            if (hidden) goHome()
            kill(until("what draws the page") { renderer() })
            if (hidden) {
                Thread.sleep(2_000)
                open()
            }
            page("the page again", "window.mark!='old'&&location.search=='?account=${account.id}'")
            page("the register", "document.body.innerText.includes('Bank')")
            assertEquals("the app itself went on", app, sh("pidof $APP"))
            Thread.sleep(11_000) // twice within ten seconds, the app would take it for the page's fault
        }
    }

    @Test fun onReturnTheServerCatchesUpWithWhatIsDue() {
        open()
        val server = running()
        val account = Account(server)
        val wallet = "/api/v1/wallets/${account.wallet}"
        Thread.sleep(3_000) // the catch-up of the start is over
        goHome()
        val payee = post(server, "$wallet/payees", JSONObject().put("name", "Landlord")).getInt("id")
        val entry = JSONObject().put("name", "Rent").put("amount", -100).put("accountId", account.id).put("payeeId", payee)
        val template = post(server, "$wallet/templates", entry).getInt("id")
        val due = LocalDate.now().minusDays(2).toString()
        val monthly = JSONObject().put("templateId", template).put("unit", "month").put("everyN", 1)
        post(server, "$wallet/schedules", monthly.put("nextDue", due).put("autoPost", true))
        Thread.sleep(2_000)
        assertEquals("the server by itself looks only once an hour", 0, account.saved(server).size)
        open()
        untilTrue("the entry that is due") { account.saved(server).size == 1 }
        assertEquals("the same server", server.pid, running().pid)
    }

    @Test fun aWebViewTooOldForThePagesIsSaid() {
        assumeTrue("this phone's WebView is new enough", chrome() < OLDEST_CHROME)
        open()
        untilTrue("the reason") { says("Android System WebView") }
    }

    /** Opens the app on a wallet with one account. Skips the test where the WebView is too old. */
    private fun openPages(): Account {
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

    private fun openAgain() {
        open()
        waitForPage()
    }

    /** While the app checks the server, the page is there but not yet visible. It does not know when a text hides it. */
    private fun waitForPage() {
        page("the page", "document.visibilityState=='visible'&&!!document.querySelector('#root')?.firstElementChild")
        pageBounds()
    }

    /** Loads another page in place of this one, so that Back does not lead to it. */
    private fun goTo(path: String) {
        js("window.leaving=true;location.replace('$path')")
        page(path, "!window.leaving&&location.pathname=='${path.substringBefore('?')}'")
        waitForPage()
    }

    /** Fills in a new transaction, and leaves it there. */
    private fun startEntry(account: Account, memo: String) {
        goTo("/transactions?account=${account.id}&new=1")
        page("the form", "!!document.querySelector('[role=dialog] .cb-amount input')")
        page("all the fields", "var b=[...document.querySelectorAll('[role=dialog] button')]" +
            ".find(b=>b.textContent.startsWith('More details'));!!b&&(b.ariaExpanded=='true'||(b.click(),false))")
        fill("document.querySelector('[role=dialog] .cb-amount input')", "12")
        fill(MEMO, memo)
        js("window.mark='here'")
    }

    private fun fill(field: String, text: String) = page("typing $text", "var f=$field;f.focus();f.select();" +
        "document.execCommand('insertText',false,'$text');f.value=='$text'")

    private fun assertStillTyped(memo: String) {
        assertEquals("the page was loaded again", "here", js("window.mark"))
        assertEquals(memo, js("$MEMO.value"))
    }

    private fun saveEntry(memo: String) {
        js(SAVE)
        page("the form closes", "!document.querySelector('[role=dialog]')")
        page("the entry is in the list", "document.body.innerText.includes('$memo')")
        assertNoError()
    }

    private fun assertNoError() = assertEquals("", js(
        "[...document.querySelectorAll('.cb-page-error,.mantine-Notification-root[style*=\"-red-\"]')].map(e=>e.innerText).join()",
    ))

    /** Waits until the script gives something other than false and null. */
    private fun page(what: String, script: String) {
        try {
            until(what) { js(script).takeIf { it != false } }
        } catch (e: AssertionError) {
            throw AssertionError("${e.message}. The page: ${js("location.href")}", e)
        }
    }

    /** What a script gives in the open page. Null while there is no page. */
    private fun js(script: String): Any? {
        val out = sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es js ${word(script)}")
        val json = out.substringAfter("data=\"", "").substringBeforeLast('"')
        return if (json.isEmpty()) null else JSONTokener(json).nextValue().takeIf { it != JSONObject.NULL }
    }

    private fun word(text: String) = Base64.encodeToString(text.toByteArray(), Base64.NO_WRAP)

    /** Puts a link over the whole page, set up by a script that calls it a, and touches it. */
    private fun touch(link: String) {
        js("var a=document.createElement('a');a.id='way';a.style='position:fixed;inset:0;z-index:99999';$link;document.body.append(a)")
        val page = pageBounds()
        tap(page.width() / 2, page.height() / 2)
        Thread.sleep(1_000)
        js("document.getElementById('way')?.remove()")
    }

    /**
     * At a place in the page, in pixels. After a return, Android shows a picture of the
     * app over it for a moment, and drops what is touched through that. Such a picture of
     * an app behind this one can stay, unseen. What Android says of its last hang is old.
     */
    private fun tap(x: Int, y: Int) {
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

    private fun back() {
        Thread.sleep(1_000) // Android has to know who takes it
        sh("input keyevent KEYCODE_BACK")
    }

    private fun pageBounds() = until("the page on the screen") {
        find { it.packageName == APP && it.className == "android.webkit.WebView" }?.let { Rect().apply(it::getBoundsInScreen) }
    }

    private fun find(good: (AccessibilityNodeInfo) -> Boolean) =
        windows().firstNotNullOfOrNull { window -> window.root?.let { find(it, good) } }

    private fun find(node: AccessibilityNodeInfo, good: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
        if (good(node)) node
        else (0 until node.childCount).firstNotNullOfOrNull { i -> node.getChild(i)?.let { find(it, good) } }

    private fun says(text: String) = find { it.text?.contains(text) == true } != null

    /** Whether Android was asked during this test to open an address that begins so, by its own log. */
    private fun asked(address: String) = activityLog(began).lines()
        .any { "android.intent.action.VIEW" in it && "dat=$address" in it }

    /** What draws our page, by Android's own log: other apps have such processes too. */
    private fun renderer() = Regex("Start proc (\\d+):\\S*:sandboxed_process\\S* for .*\\{$APP/")
        .findAll(sh("logcat -d -s ActivityManager:I")).lastOrNull()?.groupValues?.get(1)

    private fun chrome() = Regex("Current WebView package[^(]*\\(name, version\\): \\([^,]+, (\\d+)")
        .find(sh("dumpsys webviewupdate"))?.groupValues?.get(1)?.toInt()
        ?: throw AssertionError("no WebView in: ${sh("dumpsys webviewupdate")}")

    /** Another app's server on this phone: it keeps what it hears. */
    private class OtherServer(private val socket: ServerSocket) : AutoCloseable {
        val url = "http://127.0.0.1:${socket.localPort}"
        val heard: MutableList<String> = Collections.synchronizedList(mutableListOf())

        init {
            thread {
                while (!socket.isClosed) try {
                    socket.accept().use { call ->
                        call.soTimeout = 2_000
                        val lines = call.getInputStream().bufferedReader()
                        heard += generateSequence(lines::readLine).takeWhile { it.isNotEmpty() }.joinToString("\n")
                        call.getOutputStream().write("HTTP/1.1 204 No\r\nConnection: close\r\n\r\n".toByteArray())
                    }
                } catch (_: IOException) {
                }
            }
        }

        override fun close() = socket.close()
    }

    private companion object {
        const val SAVE = "document.querySelector('[role=dialog] button[aria-keyshortcuts=Enter]').click()"
        const val MEMO = "[...document.querySelectorAll('[role=dialog] label')].find(l=>l.textContent=='Memo').control"
    }
}
