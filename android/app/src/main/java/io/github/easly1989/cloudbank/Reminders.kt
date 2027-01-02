package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import java.io.File
import java.io.IOException
import java.time.Duration
import java.time.LocalDate
import java.time.ZonedDateTime
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * How long until the next reminder: the first 8 in the morning of a day that has had none. Only the same
 * day counts as done, so a clock that was wrong for a while does not keep the app quiet.
 */
internal fun untilNext(now: ZonedDateTime, done: LocalDate?): Duration {
    val today = now.toLocalDate()
    val next = (if (done == today) today.plusDays(1) else today).atTime(8, 0).atZone(now.zone)
    return maxOf(Duration.between(now, next), Duration.ZERO)
}

/**
 * The morning reminder: once a day, also with the app closed, what is new in CloudBank's bell. The server knows
 * what that is and keeps what was told (/api/v1/app/reminders). Around 8: Android picks the moment, to save battery.
 */
internal class Reminders(
    private val context: Context,
    private val server: LocalServer,
    private val data: File,
    private val onScreen: () -> Boolean,
) {
    private val saved = context.getSharedPreferences("reminders", Context.MODE_PRIVATE)
    private val jobs = context.getSystemService(JobScheduler::class.java)
    private val notices = context.getSystemService(NotificationManager::class.java)
    private val line = Executors.newSingleThreadExecutor()

    /** Called on any thread when [state] is another. */
    @Volatile var onChange: (() -> Unit)? = null

    /** While Android asks the person whether CloudBank may send notifications. */
    @Volatile var asking = false
        set(value) {
            field = value
            onChange?.invoke()
        }

    /** The clock, and what comes "before" and "after" a reminder is shown. Only the tests on the emulator change them. */
    @Volatile var now: () -> ZonedDateTime = ZonedDateTime::now
    @Volatile var step: (String) -> Unit = {}

    /** What the person wants. It stays when the phone blocks it, so allowing it there is enough. */
    private val on get() = saved.getBoolean("on", false)
    private val done get() = saved.getString("done", null)?.let(LocalDate::parse)
    private val blocked get() = !notices.areNotificationsEnabled() ||
        notices.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE

    /** For the page, see saveFile.ts. */
    fun state(): JSONObject = JSONObject().put("on", on).put("asking", asking).put("blocked", blocked)
        .put("today", done != now().toLocalDate())

    /** At once and to the disk: Android can close the app at any moment. */
    @SuppressLint("ApplySharedPref")
    private fun note(change: SharedPreferences.Editor.() -> Unit) {
        saved.edit().apply(change).commit()
        onChange?.invoke()
    }

    fun turn(on: Boolean) {
        note {
            putBoolean("on", on)
            if (on && !this@Reminders.on && untilNext(now(), done) == Duration.ZERO) putString("done", "${now().toLocalDate()}") // not at once, but tomorrow
        }
        if (on) openChannel()
        book()
    }

    /** Again each time: its name follows the phone's language. */
    private fun openChannel() = notices.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.reminders), NotificationManager.IMPORTANCE_DEFAULT),
    )

    /** At each opening. Android has dropped the job if the person has stopped the app in the phone's settings. */
    fun check() {
        if (jobs.getPendingJob(JOB) == null) book()
    }

    /** Takes the place of what was booked. One at a time, or a job could be left after the person has turned it off. */
    @Synchronized fun book() {
        if (!on) return jobs.cancel(JOB)
        jobs.schedule(
            JobInfo.Builder(JOB, ComponentName(context, ReminderJob::class.java))
                .setMinimumLatency(untilNext(now(), done).toMillis())
                .setBackoffCriteria(TimeUnit.MINUTES.toMillis(10), JobInfo.BACKOFF_POLICY_EXPONENTIAL).build(),
        )
    }

    /** What the job does. [end] hears whether it has to come again soon. One at a time: a job can be booked anew while it runs. */
    fun run(end: (Boolean) -> Unit) = line.execute {
        val again = try {
            if (on && untilNext(now(), done) == Duration.ZERO) remind()
            false
        } catch (_: Exception) { // no server, or it has died: what is not noted as told comes the next time
            true
        }
        // Before the end: after it Android may close the app at any moment, and nothing would be booked.
        if (!again) book()
        end(again)
    }

    private fun remind() {
        val today = now().toLocalDate()
        if (!blocked) {
            // A start that is cut off would use up one of the tries of a restore.
            if (restoring(data)) throw IOException("A restore waits")
            try {
                tell(server.start(USER, anew = !onScreen()))
            } finally {
                server.stop(USER)
            }
        }
        note { putString("done", "$today") }
    }

    /**
     * What is about to be shown is noted here before, and with the server after. If the app is killed between the two,
     * the next time the reminder is there, or the person has dealt with it, or it was never shown.
     */
    private fun tell(server: Running) {
        fun seen(upTo: Long) {
            server.post("/api/v1/app/reminders/seen", """{"upTo":$upTo}""")
            note { remove("showing").remove("gone") }
        }
        val last = saved.getLong("showing", 0)
        if (last != 0L && (saved.getBoolean("gone", false) || notices.activeNotifications.any { it.tag == "$last" })) seen(last)
        val news = JSONObject(server.post("/api/v1/app/reminders") ?: return)
        if (!on || blocked) return // turned off meanwhile
        val upTo = news.getLong("upTo")
        note { putLong("showing", upTo).remove("gone") }
        step("before")
        show(upTo, news)
        step("after")
        seen(upTo)
    }

    private fun show(upTo: Long, news: JSONObject) {
        openChannel()
        val body = news.getString("body")
        val open = Intent().setClassName(context, TAP).putExtra(ENTRY, news.optLong("entry")).putExtra(UP_TO, upTo)
        val drop = Intent(context, ReminderGone::class.java).putExtra(UP_TO, upTo)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val notice = Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.reminder)
            .setContentTitle(news.getString("title")).setContentText(body).setStyle(Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_REMINDER).setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, upTo.toInt(), open, flags))
            .setDeleteIntent(PendingIntent.getBroadcast(context, upTo.toInt(), drop, flags))
        notices.notify("$upTo", 1, notice.build())
    }

    /** The person has opened a reminder or wiped it away, maybe before it was noted as told. */
    fun gone(reminder: Intent) {
        if (reminder.getLongExtra(UP_TO, 0) == saved.getLong("showing", -1)) note { putBoolean("gone", true) }
    }

    companion object {
        /** The app's screen by a name that no other app can open. */
        const val TAP = "io.github.easly1989.cloudbank.ReminderTap"

        /** On the way to the app: the entry of the bell to open, or 0 for all of it. */
        const val ENTRY = "entry"
        private const val UP_TO = "upTo"
        private const val CHANNEL = "reminders"
        private const val USER = "reminders"
        private const val JOB = 3 // 2 is the backup's
    }
}

class ReminderJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        App.of(this).reminders.run { jobFinished(params, it) }
        return true
    }

    /** Android wants the phone for itself: once more, later. */
    override fun onStopJob(params: JobParameters) = true
}

class ReminderGone : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = App.of(context).reminders.gone(intent)
}

/** After a start of the phone or an update nothing is booked, and with another clock 8 o'clock is at another time. */
class ReminderClock : BroadcastReceiver() {
    @SuppressLint("UnsafeProtectedBroadcastReceiver") // not exported, and booking again changes nothing
    override fun onReceive(context: Context, intent: Intent) = App.of(context).reminders.book()
}
