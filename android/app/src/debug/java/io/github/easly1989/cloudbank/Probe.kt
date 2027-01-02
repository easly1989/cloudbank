package io.github.easly1989.cloudbank

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import android.webkit.CookieManager
import android.webkit.WebView
import java.io.File
import java.security.MessageDigest
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject

/** Test builds only: books a system job, which the tests on the emulator then run. */
class ProbeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val job = JobInfo.Builder(1, ComponentName(context, ProbeJob::class.java))
        context.getSystemService(JobScheduler::class.java)
            .schedule(job.setMinimumLatency(TimeUnit.DAYS.toMillis(1)).build())
    }
}

/**
 * Test builds only: runs the script "js" in the open page and answers with what
 * it gives, as JSON. With "html" it shows that instead, as a page of the server
 * without the server's Content-Security-Policy. With "cookies" it answers the
 * SHA-256 of each cookie that the WebView sends to that address: Android writes answers in
 * its log. All are Base64: adb has no quotes.
 *
 * With "check" the app does what its system job for the backup does. With "day" the
 * backups are of that day from now on. With "backup" they stand as
 * that JSON says, which a page shows when it asks next.
 *
 * With "reminders" the morning reminder stands as that JSON says. With "clock" it goes by that time from now on, and
 * with "die" the app kills itself just "before" or "after" the next one is shown. Each of these answers how it then stands.
 */
class PageProbe : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val backup = App.of(context).backup
        if (intent.hasExtra("check")) return backup.check()
        intent.getStringExtra("day")?.let { day -> return backup.run { today = { LocalDate.parse(day) } } }
        text(intent, "backup")?.let {
            backup.nobody = JSONObject(it).optBoolean("nobody")
            return fill(context, "backup", it)
        }
        if (listOf("reminders", "clock", "die").any(intent::hasExtra)) {
            val reminders = App.of(context).reminders
            intent.getStringExtra("clock")?.let { clock -> reminders.now = { LocalDateTime.parse(clock).atZone(ZoneId.systemDefault()) } }
            intent.getStringExtra("die")?.let { at -> reminders.step = { if (it == at) Process.killProcess(Process.myPid()) } }
            text(intent, "reminders")?.let {
                fill(context, "reminders", it)
                reminders.book()
            }
            resultData = "${reminders.state()}"
            return
        }
        text(intent, "cookies")?.let {
            resultData = CookieManager.getInstance().getCookie(it).orEmpty().split("; ").joinToString(" ") { cookie ->
                MessageDigest.getInstance("SHA-256").digest(cookie.toByteArray()).joinToString("") { "%02x".format(it) }
            }
            return
        }
        val page = WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull(::webView) ?: return
        text(intent, "html")?.let { page.loadDataWithBaseURL(text(intent, "base") ?: page.url, it, "text/html", null, null) }
        val script = text(intent, "js") ?: return
        val answer = goAsync()
        var open = true
        fun finish(data: String?) {
            if (!open) return
            open = false
            answer.resultData = data
            answer.finish()
        }
        page.evaluateJavascript(script) { finish(it) }
        // A page that closes meanwhile never answers. After ten seconds Android would blame the app for it.
        Handler(Looper.getMainLooper()).postDelayed({ finish(null) }, 5_000)
    }

    private fun fill(context: Context, name: String, state: String) =
        context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().apply {
            val all = JSONObject(state)
            for (key in all.keys()) when (val value = all.get(key)) {
                is Boolean -> putBoolean(key, value)
                is Long -> putLong(key, value)
                is Int -> putInt(key, value)
                else -> putString(key, "$value")
            }
        }.apply()

    private fun text(intent: Intent, name: String) =
        intent.getStringExtra(name)?.let { String(Base64.decode(it, Base64.DEFAULT)) }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }
}

/** Uses the server for two seconds and writes the outcome in the file "probe". */
class ProbeJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread {
            val server = App.of(this).server
            val outcome = try {
                server.start("job")
                Thread.sleep(2_000)
                "ok"
            } catch (e: Exception) {
                "$e"
            }
            server.stop("job")
            File(filesDir, "probe").writeText(outcome)
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters) = false
}
