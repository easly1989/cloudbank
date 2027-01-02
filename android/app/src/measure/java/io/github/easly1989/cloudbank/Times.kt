package io.github.easly1989.cloudbank

import android.app.Activity
import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView

/**
 * Only in the build that is measured: logs when the register's rows were there, in milliseconds since the app's
 * process began, as native/README.md says. A provider, because Android starts those before any screen.
 */
class Times : ContentProvider(), Application.ActivityLifecycleCallbacks {
    private val hand = Handler(Looper.getMainLooper())
    private var pause = 50L

    override fun onCreate(): Boolean {
        (context!!.applicationContext as Application).registerActivityLifecycleCallbacks(this)
        // Else Backup.kt would put made-up rows in Download/CloudBank, where the person's own backups can be.
        context!!.getSharedPreferences("backup", Context.MODE_PRIVATE).edit().putBoolean("on", false).apply()
        return true
    }

    /** The page that the app opens with is otherwise the overview. */
    override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) {
        if (activity.intent.getStringExtra("sync") == "FULL") App.of(activity).more = mapOf("CB_SYNCHRONOUS" to "FULL")
        val place = activity.intent.getStringExtra("place") ?: return
        if (activity is MainActivity) MainActivity::class.java.getDeclaredField("place").apply { isAccessible = true }.set(activity, place)
    }

    override fun onActivityResumed(activity: Activity) = look(activity)
    override fun onActivityPaused(activity: Activity) = hand.removeCallbacksAndMessages(null)

    private fun look(activity: Activity) {
        webView(activity.window.decorView)?.evaluateJavascript(SCRIPT) { answer ->
            val began = System.currentTimeMillis() - SystemClock.elapsedRealtime() + Process.getStartElapsedRealtime()
            Regex("([a-z ]+) (\\d+)").findAll(answer).forEach {
                val (_, what, time) = it.groupValues
                Log.i("cloudbank-times", "$what ${time.toLong() - began}")
                if (what == "rows") pause = 1_000 // it must not slow down what is measured next
            }
        }
        hand.postDelayed({ look(activity) }, pause)
    }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
    override fun query(uri: Uri, columns: Array<String>?, where: String?, values: Array<String>?, order: String?) = null
    override fun getType(uri: Uri) = null
    override fun insert(uri: Uri, values: ContentValues?) = null
    override fun delete(uri: Uri, where: String?, values: Array<String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, where: String?, more: Array<String>?) = 0

    private companion object {
        /** The page itself notes the times, each once the frame with the rows was drawn. Here they are only fetched. */
        const val SCRIPT = """(() => {
            if (window.cbTimes) return window.cbTimes.splice(0).join(';')
            const times = window.cbTimes = ['server ' + Math.round(performance.timeOrigin), 'page ' + Date.now()]
            const drawn = (what) => requestAnimationFrame(() => requestAnimationFrame(() => times.push(what + ' ' + Date.now())))
            const newest = () => Math.max(0, ...[...document.querySelectorAll('[data-row-id]')].map((row) => +row.dataset.rowId))
            let rows = false, before = null // the newest row at the tap on Save, until a newer one is there
            const look = () => {
                if (!rows && document.querySelector('[data-row-id]')) {
                    rows = true
                    const answer = performance.getEntriesByType('resource').find((e) => e.name.includes('/register?'))
                    if (answer) times.push('answer ' + Math.round(performance.timeOrigin + answer.responseEnd))
                    drawn('rows')
                }
                if (before !== null && newest() > before) { before = null; drawn('saved row') }
            }
            new MutationObserver(look).observe(document, { subtree: true, childList: true, attributeFilter: ['data-row-id'] })
            document.addEventListener('click', (e) => {
                if (e.target.closest('.cb-entry-foot [aria-keyshortcuts="Enter"]')) {
                    before = newest()
                    times.push('save ' + Date.now())
                }
            }, true)
            look()
        })()"""
    }
}
