package io.github.easly1989.cloudbank.devicetest

import android.graphics.Rect
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assume.assumeTrue

/** The oldest Chrome that the pages are built for; the app has the same number. */
internal const val OLDEST_CHROME = 111

/** What the tests of the pages share: a script does what is typed and pressed in them. */
abstract class PageTest : PhoneTest() {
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

    /** Puts a link over the whole page, set up by a script that calls it a, and touches it. */
    protected fun touch(link: String) {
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

    protected fun says(text: String) = find { it.text?.contains(text) == true } != null

    protected fun chrome() = Regex("Current WebView package[^(]*\\(name, version\\): \\([^,]+, (\\d+)")
        .find(sh("dumpsys webviewupdate"))?.groupValues?.get(1)?.toInt()
        ?: throw AssertionError("no WebView in: ${sh("dumpsys webviewupdate")}")
}
