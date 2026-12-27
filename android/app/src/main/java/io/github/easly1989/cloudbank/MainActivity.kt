package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Insets
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
import android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/** Shows the pages of the server that the app contains. */
class MainActivity : Activity() {
    private val server by lazy { (application as App).server }
    private lateinit var root: FrameLayout
    private lateinit var status: TextView
    private lateinit var files: Files

    /** One name for this screen, kept when Android makes it again. */
    private lateinit var user: String

    /** What is open, without the server's address, which can change. */
    private var place = "/"
    private var page: WebView? = null

    /** The server that the page is for. Null when it has died and no other will take its place. */
    private var current: Running? = null

    /** The page, or something that it cannot do without, did not load. */
    @Volatile private var broken = false
    private var closedAt = 0L
    private var back: OnBackInvokedCallback? = null
    private var onScreen = false

    @Volatile private var gone = false

    /** One at a time, or a late answer could put back the secret of a server that has died. */
    private val checks = Executors.newSingleThreadExecutor()

    /** Without [check], which would start a server that keeps dying again and again. */
    private val onChange = { now: Running? ->
        runOnUiThread {
            if (onScreen) {
                current = now // a cookie may still be on its way for the one that died
                if (now != null) show(now) else say(R.string.failed)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        user = savedInstanceState?.getString("user") ?: "screen ${UUID.randomUUID()}"
        place = savedInstanceState?.getString("place") ?: place
        files = Files(this, server, savedInstanceState)
        status = TextView(this).apply { gravity = Gravity.CENTER }
        root = FrameLayout(this).apply { addView(status) }
        // Up to Android 14 the system itself keeps the bars and the keyboard off the page, and
        // nothing is left to do here. From 15 on the page would lie under them.
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener { _, insets ->
            val covers = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()
            insets.getInsets(covers).run { root.setPadding(left, top, right, bottom) }
            WindowInsets.Builder(insets).setInsets(covers, Insets.NONE).build()
        }
        setContentView(root)
        followPhone()
    }

    /** Also on every return to the app: the system may have stopped the server. */
    override fun onStart() {
        super.onStart()
        onScreen = true
        if (page == null) say(R.string.starting)
        server.onChange = onChange
        check()
    }

    override fun onStop() {
        super.onStop()
        onScreen = false
        if (server.onChange === onChange) server.onChange = null
        // It refreshes itself when it goes on, which has to wait for the next check.
        page?.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("user", user)
        outState.putString("place", place)
        files.keep(outState)
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) =
        files.answered(request, if (result == RESULT_OK) data ?: Intent() else null)

    /** Behind another app the server goes on. A closed screen lets it go. */
    override fun onDestroy() {
        gone = true
        super.onDestroy()
        checks.shutdown()
        dropPage()
        if (isFinishing) thread { server.stop(user) }
    }

    /** Gets the server, started if needed, and then the page. */
    private fun check() = checks.execute {
        var ready: Running? = null
        var failed = false
        while (ready == null && !failed && !gone) {
            try {
                ready = server.start(user)
            } catch (_: StillStarting) {
            } catch (_: IOException) {
                failed = true
            }
        }
        if (gone) {
            if (isFinishing) server.stop(user)
            return@execute
        }
        runOnUiThread { if (ready != null) show(ready) else say(R.string.failed) }
        try {
            ready?.catchUp()
        } catch (_: IOException) { // a server that takes its place does this when it starts
        }
    }

    /** An open page just goes on: the address is the same, and each request takes the new cookie. */
    private fun show(server: Running) {
        if (tooOld()) return say(R.string.old_webview)
        current = server
        val cookie = "cb_app=${server.secret}; Path=/; HttpOnly; SameSite=Strict"
        CookieManager.getInstance().setCookie(server.url, cookie) { set ->
            if (!onScreen) return@setCookie // the next onStart does all of this again
            if (current !== server) return@setCookie // it has died, and a later one has its own call
            if (!set) return@setCookie say(R.string.failed)
            if (page == null || broken) openPage(server.url)
            status.visibility = View.GONE
            page?.visibility = View.VISIBLE
            page?.onResume()
            offerBack()
        }
    }

    /** Hides the page but keeps it, with what the person typed, for when the server works again. */
    private fun say(text: Int) {
        status.setText(text)
        status.visibility = View.VISIBLE
        page?.visibility = View.GONE
        offerBack()
    }

    /** Vite builds the pages for Chrome 111 and later. Without any WebView the second call would throw. */
    private fun tooOld(): Boolean {
        if (WebView.getCurrentWebViewPackage() == null) return true
        val chrome = Regex("Chrome/(\\d+)").find(WebSettings.getDefaultUserAgent(this))
        return chrome == null || chrome.groupValues[1].toInt() < 111
    }

    /** Always a new view: Back in the old one could lead to what did not load. */
    @SuppressLint("SetJavaScriptEnabled")
    private fun openPage(origin: String) {
        dropPage()
        broken = false
        page = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            setBackgroundColor(Color.TRANSPARENT) // no white flash in the dark
            webViewClient = Client(origin)
            webChromeClient = object : WebChromeClient() { // without one, window.prompt shows nothing
                override fun onShowFileChooser(view: WebView, answer: ValueCallback<Array<Uri>>, wish: FileChooserParams): Boolean {
                    files.choose(answer, wish)
                    return true
                }
            }
            // Only for this address, and there only for the page itself, not for a frame in it.
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(this, "cloudbankApp", setOf(origin)) { _, message, _, ofPage, answer ->
                    val text = if (message.type == WebMessageCompat.TYPE_STRING) message.data else null
                    if (ofPage && text != null) files.hear(text, answer)
                }
            }
            root.addView(this)
            loadUrl(origin + place)
        }
    }

    private fun dropPage() {
        files.forgetPage()
        page?.let {
            root.removeView(it)
            it.destroy()
        }
        page = null
    }

    private inner class Client(origin: String) : PageClient(origin) {
        override fun openOutside(request: WebResourceRequest) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: ActivityNotFoundException) {
            }
        }

        /** Called for every step inside the page too. */
        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (inside(url, origin)) place = url.removePrefix(origin).ifEmpty { "/" }
            offerBack()
        }

        /** A new page starts with its request. onPageStarted can come after the error that it got. */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.isForMainFrame) broken = false
            return super.shouldInterceptRequest(view, request)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (broken) return
            missed(request)
            // What was asked of a dead server fails when the next one is there, maybe after show.
            // Not once the app has given up: a page that kills its server would start it for ever.
            if (broken && onScreen && current != null) check()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) =
            missed(request)

        /** The page asks for bootstrap only when it loads. Without it a sign-in form can stay. */
        private fun missed(request: WebResourceRequest) {
            val path = request.url.path.orEmpty()
            if (request.isForMainFrame || path.startsWith("/assets/") || path == "/api/v1/bootstrap") broken = true
        }

        /** Android closes what draws the page to free memory, usually behind another app. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            dropPage()
            val now = SystemClock.elapsedRealtime()
            val again = closedAt != 0L && now - closedAt < 10_000
            closedAt = now
            if (again) { // the page itself may be the cause: do not go round for ever
                place = "/"
                say(R.string.failed)
            } else {
                say(R.string.starting)
                if (onScreen) check()
            }
            return true
        }
    }

    private fun canGoBack() = page?.run { visibility == View.VISIBLE && canGoBack() } == true

    /** Android 13 and later want to know beforehand who takes Back, to show where it leads. */
    private fun offerBack() {
        if (Build.VERSION.SDK_INT < 33 || canGoBack() == (back != null)) return
        val old = back
        if (old == null) {
            back = OnBackInvokedCallback { page?.goBack() }.also {
                onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, it)
            }
        } else {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(old)
            back = null
        }
    }

    /** Only up to Android 12. */
    @SuppressLint("GestureBackNavigation")
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        @Suppress("DEPRECATION")
        if (canGoBack()) page?.goBack() else super.onBackPressed()
    }

    /** The manifest lists what comes here instead of closing the screen, and the page with it. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        followPhone()
        page?.settings?.textZoom = (newConfig.fontScale * 100).toInt()
    }

    /** Light or dark around the page. The page follows by itself. */
    private fun followPhone() {
        root.setBackgroundColor(getColor(R.color.background))
        status.setTextColor(getColor(R.color.text))
        if (Build.VERSION.SDK_INT < 35) return // there the bars have a colour of their own
        val dark = APPEARANCE_LIGHT_STATUS_BARS or APPEARANCE_LIGHT_NAVIGATION_BARS // dark signs on a light bar
        window.insetsController?.setSystemBarsAppearance(if (resources.configuration.isNightModeActive) 0 else dark, dark)
    }
}
