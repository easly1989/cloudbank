package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Insets
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.system.Os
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
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/** Shows the pages of the server that the app contains. */
class MainActivity : Activity() {
    private val server by lazy { App.of(this).server }
    private val backup by lazy { App.of(this).backup }
    private val reminders by lazy { App.of(this).reminders }
    private lateinit var root: FrameLayout
    private lateinit var files: Files

    /** The app's own screen in front of the page, and how to make it again. Null while the page is there. */
    private var cover: View? = null
    private var makeCover: (() -> View)? = null

    /** What the failure screen is about. Null while it is not there. */
    private var trouble: Trouble? = null

    /** A copy of the data is being made: no server can start, and nothing else takes the screen. */
    private var copying = false

    /** How many times in a row the server was not ready within a minute. */
    @Volatile private var waits = 0

    /** One name for this screen, kept when Android makes it again. */
    private lateinit var user: String

    /** What is open, without the server's address, which can change. */
    private var place = "/"
    private var page: WebView? = null

    /** The server that the page is for. Null when it has died and no other will take its place. */
    private var current: Running? = null

    /** The page, or something that it cannot do without, did not load. */
    @Volatile private var broken = false

    /** The page is not there yet. After a minute that is a failure too. */
    private var loading = false
    private val tooLate = Runnable {
        if (loading && trouble == null) {
            broken = true // the next try gets a new page
            fail(Trouble.PAGE)
        }
    }

    /** The page gets another try. Until then what the WebView shows in its place stays hidden. */
    private var again = false

    /** More than the times that a server may die, each of which can break a page. */
    private val tries = Tries(6)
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
                if (now != null) show(now) else fail()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        user = savedInstanceState?.getString("user") ?: "screen ${UUID.randomUUID()}"
        place = savedInstanceState?.getString("place") ?: place
        files = Files(this, server, backup, reminders, savedInstanceState)
        root = FrameLayout(this)
        // Up to Android 14 the system itself keeps the bars and the keyboard off the page, and
        // nothing is left to do here. From 15 on the page would lie under them.
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener { _, insets ->
            val covers = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()
            insets.getInsets(covers).run { root.setPadding(left, top, right, bottom) }
            WindowInsets.Builder(insets).setInsets(covers, Insets.NONE).build()
        }
        setContentView(root)
        followPhone()
        // The same intent comes again when Android makes the screen again, or the person picks it among the last apps.
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) fromReminder(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        fromReminder(intent)
    }

    /** The person has opened a reminder: the page shows what it is about. Any app may open this screen, but not by that name. */
    private fun fromReminder(intent: Intent) {
        if (intent.component?.className != Reminders.TAP) return
        reminders.gone(intent)
        files.openBell(intent.getLongExtra(Reminders.ENTRY, 0))
        if (onScreen) files.giveTap() // else show does
    }

    /** Also on every return to the app: the system may have stopped the server. */
    override fun onStart() {
        super.onStart()
        onScreen = true
        waits = 0
        tries.forget()
        if (cover == null && (page == null || broken)) starting(R.string.starting)
        files.onScreen()
        backup.onScreen = true
        server.onChange = onChange
        reminders.check()
        check()
    }

    override fun onStop() {
        super.onStop()
        onScreen = false
        files.offScreen()
        root.removeCallbacks(tooLate) // behind another app the page may get no time
        if (server.onChange === onChange) { // else a new screen is there already
            server.onChange = null
            backup.onScreen = false
        }
        // It refreshes itself when it goes on, which has to wait for the next check.
        page?.onPause()
        // Without a page nothing can have changed, and a server that was given up on stays so.
        if (page != null && trouble == null && !copying) backup.leave()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("user", user)
        outState.putString("place", place)
        files.keep(outState)
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) =
        files.answered(request, if (result == RESULT_OK) data ?: Intent() else null)

    /** The answer is in what the phone now allows. */
    override fun onRequestPermissionsResult(request: Int, permissions: Array<String>, results: IntArray) {
        reminders.asking = false
    }

    /** Behind another app the server goes on. A closed screen lets it go. */
    override fun onDestroy() {
        gone = true
        super.onDestroy()
        checks.shutdown()
        dropPage()
        if (isFinishing) thread { server.stop(user) }
    }

    /** Gets the server, and then the page. With [anew] it is started if needed. */
    private fun check(anew: Boolean = true) {
        root.removeCallbacks(tooLate) // show gives the page its time when the server is there
        checks.execute { getServer(anew) }
    }

    private fun getServer(anew: Boolean) {
        var ready: Running? = null
        var failed = false
        while (ready == null && !failed && !gone) {
            try {
                ready = server.start(user, anew = anew)
            } catch (_: StillStarting) {
                // It goes on, and its page takes the place of the failure screen when it is ready after all.
                if (++waits >= patience(App.of(this).data)) runOnUiThread { fail(Trouble.SLOW) }
            } catch (_: IOException) {
                failed = true
            }
        }
        if (gone) {
            if (isFinishing) server.stop(user)
            return
        }
        runOnUiThread { if (ready != null) show(ready) else fail() }
        if (ready != null) backup.check() // when the one after the last visit did not come
        try {
            ready?.catchUp()
        } catch (_: IOException) { // a server that takes its place does this when it starts
        }
    }

    /** An open page just goes on: the address is the same, and each request takes the new cookie. */
    private fun show(server: Running) {
        if (copying) return
        if (tooOld()) return fail(Trouble.WEB_VIEW)
        current = server
        val cookie = "cb_app=${server.secret}; Path=/; HttpOnly; SameSite=Strict"
        CookieManager.getInstance().setCookie(server.url, cookie) { set ->
            if (!onScreen) return@setCookie // the next onStart does all of this again
            if (current !== server) return@setCookie // it has died, and a later one has its own call
            if (copying) return@setCookie
            if (!set) return@setCookie fail(Trouble.PAGE)
            if (page == null || broken) {
                if (cover == null || trouble != null) starting(R.string.starting) // until the page has something to show
                openPage(server.url)
            } else if (!loading) uncover()
            if (loading) {
                root.removeCallbacks(tooLate)
                root.postDelayed(tooLate, 60_000)
            }
            page?.visibility = View.VISIBLE
            page?.onResume()
            files.giveTap()
            offerBack()
        }
    }

    /** Hides the page but keeps it, with what the person typed, for when the server works again. */
    private fun coverWith(make: () -> View) {
        makeCover = make
        page?.visibility = View.GONE
        drawCover()
        offerBack()
    }

    private fun drawCover() {
        root.removeView(cover)
        cover = makeCover?.invoke()?.also(root::addView)
        followPhone()
    }

    private fun uncover() {
        makeCover = null
        trouble = null
        drawCover()
    }

    /** The start screen. Its picture is where the splash screen has it, so that one becomes the other. */
    private fun starting(text: Int) {
        trouble = null
        coverWith {
            layoutInflater.inflate(R.layout.start, root, false).apply {
                findViewById<TextView>(R.id.status).setText(text)
                addOnLayoutChangeListener { view, _, top, _, bottom, _, _, _, _ ->
                    // The splash screen fills the window, the bars of the phone included.
                    val middle = IntArray(2).also(root::getLocationInWindow)[1] + (top + bottom) / 2f
                    view.translationY = window.decorView.height / 2f - middle
                }
            }
        }
    }

    /** The failure screen. It stays until the person or a return to the app tries again. */
    private fun fail(why: Trouble? = null) {
        if (copying) return
        val now = when (why) {
            null, Trouble.SLOW -> trouble(server.lastLines(), Os.statvfs(filesDir.path).run { f_bavail * f_frsize })
                .let { if (it == Trouble.STOPPED && why != null) why else it }
            else -> why
        }
        page?.visibility = View.GONE
        if (trouble == now) return
        trouble = now
        val saved = try {
            hasData(App.of(this).data)
        } catch (_: IOException) {
            false
        }
        coverWith { failure(now, saved) }
    }

    /** [saved] says whether there is any data. Nothing on the screen may promise more than is known. */
    private fun failure(why: Trouble, saved: Boolean): View = layoutInflater.inflate(R.layout.failure, root, false).apply {
        fun show(id: Int, text: Int?) = findViewById<TextView>(id).run {
            if (text == null) visibility = View.GONE else setText(text)
        }
        val known = why == Trouble.FULL || why == Trouble.WEB_VIEW
        val lead = lead(why, saved).joinToString(" ", transform = ::getString)
        findViewById<TextView>(R.id.lead).run { if (lead.isEmpty()) visibility = View.GONE else text = lead }
        val web = why == Trouble.WEB_VIEW
        show(R.id.cause, if (web) R.string.old_webview else R.string.phone_full.takeIf { known })
        show(R.id.help, if (web) R.string.update_webview else R.string.free_space.takeIf { known })
        findViewById<Button>(R.id.help).setOnClickListener { if (web) openWebViewPage() else openFirst(Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)) }
        findViewById<Button>(R.id.again).setOnClickListener { tryAgain() }
        findViewById<Button>(R.id.copy).setOnClickListener { saveCopy(why) }
        if (!saved) findViewById<View>(R.id.copy_group).visibility = View.GONE
        findViewById<Button>(R.id.report).setOnClickListener { showReport(why) }
    }

    private fun tryAgain() {
        val data = App.of(this).data
        // While a restore waits, ending a start that has only just begun would waste one of its tries.
        val end = trouble == Trouble.SLOW || waits >= patience(data) || !restoring(data)
        waits = 0
        tries.forget()
        starting(R.string.starting)
        if (end) server.dropUnready()
        check()
    }

    private fun saveCopy(why: Trouble) {
        copying = true
        starting(R.string.copying)
        val app = App.of(this)
        files.save("cloudbank-${LocalDate.now()}.zip", { server.withoutServer { packData(app.data, version(), it) } }) {
            copying = false
            fail(why)
            waits = 0
            if (onScreen) check() // the server that was there has ended
            onScreen
        }
    }

    /** Shows what would leave the phone. Only the button sends it on, to the app that the person picks. */
    private fun showReport(why: Trouble) {
        val web = WebView.getCurrentWebViewPackage()?.run { "$packageName $versionName" } ?: "none"
        val text = report(
            version(), "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})", "${Build.MANUFACTURER} ${Build.MODEL}", web, why, server.lastLines(),
        )
        AlertDialog.Builder(this).setTitle(R.string.report_title).setMessage(text)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.share) { _, _ ->
                startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
            }.show()
    }

    private fun version() = packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()

    private fun openWebViewPage() {
        val name = WebView.getCurrentWebViewPackage()?.packageName ?: "com.google.android.webview"
        openFirst(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$name")), Intent(Settings.ACTION_WEBVIEW_SETTINGS))
    }

    /** Vite builds the pages for Chrome 111 and later. */
    private fun tooOld(): Boolean {
        if (WebView.getCurrentWebViewPackage() == null) return true
        val agent = try {
            WebSettings.getDefaultUserAgent(this)
        } catch (_: RuntimeException) { // there is one, but the person has turned it off
            return true
        }
        val chrome = Regex("Chrome/(\\d+)").find(agent)
        return chrome == null || chrome.groupValues[1].toInt() < 111
    }

    /** Always a new view: Back in the old one could lead to what did not load. */
    @SuppressLint("SetJavaScriptEnabled")
    private fun openPage(origin: String) {
        dropPage()
        broken = false
        again = false
        loading = true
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
            root.addView(this, 0)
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
        loading = false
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
            if (inside(url, origin)) url.removePrefix(origin).ifEmpty { "/" }.let { if (isPage(it)) place = it }
            offerBack()
        }

        /** A new page starts with its request. onPageStarted can come after the error that it got. */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.isForMainFrame) broken = false
            return super.shouldInterceptRequest(view, request)
        }

        /** Now it has drawn itself: before, it would be an empty screen after the start screen. */
        override fun onPageFinished(view: WebView, url: String) {
            if (view !== page || again || broken && !onScreen) return // onStart sees to the last
            loading = false
            if (view.visibility == View.VISIBLE) uncover()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (broken) return
            missed(request)
            // What was asked of a dead server fails when the next one is there, maybe after show.
            // Not once the app has given up: a page that kills its server would start it again and again.
            // This can come before the app knows that it has, so check does not start one either.
            if (!broken || !onScreen || current == null) return
            again = tries.another(SystemClock.elapsedRealtime())
            if (again) check(anew = false) else fail(Trouble.PAGE)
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
            val soon = closedAt != 0L && now - closedAt < 10_000
            closedAt = now
            if (soon) { // the page itself may be the cause: do not go round for ever
                place = "/"
                fail(Trouble.PAGE)
            } else if (!copying) {
                starting(R.string.starting)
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
        drawCover()
        page?.settings?.textZoom = (newConfig.fontScale * 100).toInt()
    }

    /** Light or dark around the page or the app's own screen. The page follows by itself. */
    private fun followPhone() {
        root.setBackgroundColor(getColor(if (cover == null) R.color.background else R.color.cover))
        if (Build.VERSION.SDK_INT < 35) return // there the bars have a colour of their own
        val dark = APPEARANCE_LIGHT_STATUS_BARS or APPEARANCE_LIGHT_NAVIGATION_BARS // dark signs on a light bar
        window.insetsController?.setSystemBarsAppearance(if (resources.configuration.isNightModeActive) 0 else dark, dark)
    }
}

/** Opens the first of these that the phone has, or its settings. */
internal fun Activity.openFirst(vararg screens: Intent) {
    for (screen in screens.toList() + Intent(Settings.ACTION_SETTINGS)) try {
        return startActivity(screen)
    } catch (_: ActivityNotFoundException) {
    } catch (_: SecurityException) { // it is there, but not for other apps
    }
}

/** What the failure screen says above its buttons. [saved] says whether there is any data. */
internal fun lead(why: Trouble, saved: Boolean): List<Int> = listOfNotNull(
    R.string.data_is_here.takeIf { saved && why != Trouble.DAMAGED },
    R.string.try_again_helps.takeIf { why == Trouble.STOPPED || why == Trouble.PAGE },
    R.string.slow.takeIf { why == Trouble.SLOW }, // each try begins the work of an update again
    R.string.data_damaged.takeIf { saved && why == Trouble.DAMAGED },
)
