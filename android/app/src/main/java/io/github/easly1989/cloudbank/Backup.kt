package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION
import android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION
import android.content.SharedPreferences
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.File
import java.time.LocalDate
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONException
import org.json.JSONObject

/**
 * The automatic backup: the server makes one file of everything, and this keeps a copy of it in a
 * folder that stays when the app is uninstalled. One at a time, on a thread of its own.
 */
internal class Backup(private val context: Context, private val server: LocalServer, private val data: File) {
    private val saved = context.getSharedPreferences("backup", Context.MODE_PRIVATE)
    private val line = Executors.newSingleThreadExecutor()

    /** How many the person has asked for that are not done. What runs by itself is not shown. */
    private val asked = AtomicInteger()

    /** Whether no app of this phone takes the file. */
    @Volatile var nobody = false
        set(value) {
            field = value
            changed()
        }

    /** Called on any thread when [state] is another. */
    @Volatile var onChange: (() -> Unit)? = null

    /** The day of a backup. Only the tests on the emulator change it. */
    @Volatile var today: () -> LocalDate = LocalDate::now

    /** The newest file with everything. Only the server writes it, and replaces it only with a whole one. */
    val file = File(data, "backup/cloudbank.zip")

    private val on get() = saved.getBoolean("on", true)
    private val tree get() = saved.getString("tree", null)

    /** For the page, see saveFile.ts. */
    fun state(): JSONObject = JSONObject()
        .put("on", on).put("folder", saved.getString("folder", null)).put("running", asked.get() > 0)
        .put("last", time("last")).put("missing", saved.getInt("missing", 0)).put("trouble", saved.getString("trouble", null))
        .put("sent", time("sent")).put("nobody", nobody)

    private fun time(name: String) = saved.getLong(name, 0).takeIf { it > 0 }

    private fun changed() {
        onChange?.invoke()
    }

    /** At once and to the disk: Android can close the app at any moment. */
    @SuppressLint("ApplySharedPref")
    private fun note(change: SharedPreferences.Editor.() -> Unit) {
        saved.edit().apply(change).commit()
        changed()
    }

    fun turn(on: Boolean) = note { putBoolean("on", on) }

    /** The person leaves the app. Soon Android holds it still, unless a job of its own runs. */
    fun leave() {
        if (!on) return
        val job = JobInfo.Builder(JOB, ComponentName(context, BackupJob::class.java)).setMinimumLatency(0)
        context.getSystemService(JobScheduler::class.java).schedule(job.build())
    }

    /** Makes a backup if anything has changed since the last, or that one is gone. */
    fun check(done: () -> Unit = {}) = line.execute {
        // A start that is cut off would use up one of the tries of a restore.
        if (on && !restoring(data)) make(false)
        done()
    }

    fun now() = ask { make(true) }

    /** Keeps the backups in [chosen] from now on, or in Download/CloudBank. The ones in the old folder stay there. */
    fun moveTo(chosen: Uri?) = ask {
        val old = tree
        if (chosen != null) try {
            context.contentResolver.takePersistableUriPermission(chosen, ACCESS)
        } catch (_: SecurityException) { // not every app gives it. Then the backup says so
        }
        val name = chosen?.let {
            val folder = DocumentsContract.buildDocumentUriUsingTree(it, DocumentsContract.getTreeDocumentId(it))
            context.contentResolver.text(folder, Document.COLUMN_DISPLAY_NAME) ?: "…"
        }
        note { putString("tree", chosen?.toString()).putString("folder", name).remove("kept") }
        if (old != null && old != tree) try {
            context.contentResolver.releasePersistableUriPermission(Uri.parse(old), ACCESS)
        } catch (_: SecurityException) { // taken away already
        }
        make(true)
    }

    /** Brings [file] up to date and then calls [then] with whether there is one. */
    fun fresh(then: (Boolean) -> Unit) = ask {
        make(false)
        then(file.exists())
    }

    /** The person has picked an app for a copy. Android does not say what that app does with it. */
    fun sent() = note { putLong("sent", System.currentTimeMillis()) }

    private fun ask(what: () -> Unit) {
        asked.incrementAndGet()
        changed()
        line.execute {
            try {
                what()
            } finally {
                asked.decrementAndGet()
                changed()
            }
        }
    }

    private fun make(always: Boolean) {
        val trouble = try {
            if (!refresh(always)) return
            keep(always)
            null
        } catch (e: NoBackup) {
            e.word
        } catch (e: Exception) { // on a full phone other things fail too, each with an error of its own
            if (isFull(e) || free(context.filesDir) < SPARE) "full" else "failed"
        }
        note { putString("trouble", trouble) }
    }

    /** Has the server bring [file] up to date. False when nobody has begun to use the app. */
    private fun refresh(always: Boolean): Boolean {
        val made = saved.getString("made", null).takeIf { !always && file.exists() }
        try {
            // It can take minutes, so there is no limit. A server that dies ends the call.
            val call = server.start(USER).open("/api/v1/app/backup" + made?.let { "?unless=$it" }.orEmpty(), 0)
            call.requestMethod = "POST"
            try {
                val status = call.responseCode
                if (status == 204) return true
                val answer = (if (status == 200) call.inputStream else call.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (status == 200) JSONObject(answer).let {
                    note { putString("made", it.getString("state")).putInt("missing", it.getInt("missingAttachments")) }
                    return true
                }
                when (code(answer)) {
                    "no_accounts" -> return false
                    "disk_full" -> throw NoBackup("full")
                    "busy" -> throw NoBackup("busy")
                    else -> throw NoBackup("failed")
                }
            } finally {
                call.disconnect()
            }
        } finally {
            server.stop(USER)
        }
    }

    private fun code(answer: String) = try {
        JSONObject(answer).getJSONObject("error").getString("code")
    } catch (_: JSONException) {
        null
    }

    /** Puts a copy of [file] in the folder, if its newest has something else, or is gone. */
    private fun keep(always: Boolean) {
        val tree = tree
        val place = if (tree == null) Downloads(context.contentResolver) else Tree(context, Uri.parse(tree))
        val (files, half) = listOf("files", "half").map { it + tree.orEmpty() } // each folder has its own
        val shelf = Shelf(place, saved.getString(files, null).orEmpty().lines().mapNotNull(Kept::of), saved.getString(half, null)) { kept, now ->
            note { putString(files, kept.joinToString("\n")).putString(half, now) }
        }
        val made = saved.getString("made", null)
        if (!always && saved.getString("kept", null) == made && shelf.hasNewest()) return
        place.trouble()?.let { throw NoBackup(it) }
        try {
            shelf.add(file, today().toString())
        } catch (e: Exception) {
            throw NoBackup(place.trouble() ?: if (isFull(e) && !place.onPhone) "folderFull" else throw e)
        }
        note { putString("kept", made).putLong("last", System.currentTimeMillis()) }
    }

    private companion object {
        const val USER = "backup"
        const val JOB = 2 // 1 is the tests'
        const val ACCESS = FLAG_GRANT_READ_URI_PERMISSION or FLAG_GRANT_WRITE_URI_PERMISSION
    }
}

/** Runs after the person has left: without a job Android holds the app still after ten seconds. */
class BackupJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        (application as App).backup.check { jobFinished(params, false) }
        return true
    }

    /** What is cut off here is done at the next opening. */
    override fun onStopJob(params: JobParameters) = false
}

/** Hears from Android that the person has picked an app for the copy. */
class CopySent : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = (context.applicationContext as App).backup.sent()
}
