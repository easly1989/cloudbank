package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.KeyguardManager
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
import java.io.FileOutputStream
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.json.JSONException
import org.json.JSONObject

/**
 * The automatic backup: the server makes one file of everything, and this keeps a copy of it in a
 * folder that stays when the app is uninstalled. One at a time.
 */
internal class Backup(private val context: Context, private val server: LocalServer, private val data: File) {
    private val saved = context.getSharedPreferences("backup", Context.MODE_PRIVATE)
    private var lines = 0

    @Volatile private var line = newLine()

    /** Whether no app of this phone takes the file. */
    @Volatile var nobody = false
        set(value) {
            field = value
            changed()
        }

    /** Called on any thread when [state] is another. */
    @Volatile var onChange: (() -> Unit)? = null

    /**
     * While the app is on the screen it starts the server by itself, and shows when it gives up on one. Then
     * no backup may start another.
     */
    @Volatile var onScreen = false

    /** The day of a backup. Only the tests on the emulator change it. */
    @Volatile var today: () -> LocalDate = LocalDate::now

    /** The newest file with everything. Only the server writes it, and replaces it only with a whole one. */
    val file = File(data, "backup/cloudbank.zip")

    /**
     * The one file that Android gives to Google, or to the person's next phone: see res/xml. On that phone it comes
     * back here before the first start. Then it is not ours, and stays until [putAside].
     */
    val forGoogle = File(context.filesDir, "google/cloudbank.zip")

    /** "google" says which backup ours is. It never leaves the phone. */
    private val brought get() = !saved.contains("google") && forGoogle.exists()

    private val on get() = saved.getBoolean("on", true)
    private val tree get() = saved.getString("tree", null)

    /** For the page, see saveFile.ts. */
    fun state(): JSONObject = JSONObject()
        .put("on", on).put("folder", saved.getString("folder", null)).put("running", line.asked.get() > 0) // not what runs by itself
        .put("last", time("last")).put("missing", saved.getInt("missing", 0)).put("trouble", saved.getString("trouble", null))
        .put("sent", time("sent")).put("nobody", nobody).put("google", google()).put("size", file.length()).put("brought", brought)

    /** Why Google gets no copy. Nobody can know whether it takes one: the person may have turned that off in the phone. */
    private fun google() = when {
        !on -> "off"
        !context.getSystemService(KeyguardManager::class.java).isDeviceSecure -> "noLock"
        file.length() > GOOGLE_TAKES -> "tooLarge"
        else -> "on"
    }

    private fun time(name: String) = saved.getLong(name, 0).takeIf { it > 0 }

    private fun newLine() = Line("backup ${++lines}")

    private fun changed() {
        onChange?.invoke()
    }

    /** At once and to the disk: Android can close the app at any moment. */
    @SuppressLint("ApplySharedPref")
    private fun note(change: SharedPreferences.Editor.() -> Unit) {
        saved.edit().apply(change).commit()
        changed()
    }

    private fun Line.noteThat(change: SharedPreferences.Editor.() -> Unit) = note { this@Backup.note(change) }

    fun turn(on: Boolean) {
        note { putBoolean("on", on) }
        if (!on && !brought) forGoogle.delete()
    }

    /** The person leaves the app. Soon Android holds it still, unless a job of its own runs. */
    fun leave() {
        if (!on) return
        val job = JobInfo.Builder(JOB, ComponentName(context, BackupJob::class.java)).setMinimumLatency(0)
        context.getSystemService(JobScheduler::class.java).schedule(job.build())
    }

    /** Makes a backup if anything has changed since the last, or that one is gone. */
    fun check(done: () -> Unit = {}) = put(done) {
        // A start that is cut off would use up one of the tries of a restore.
        if (on && !restoring(data)) it.make(always = false)
    }

    fun now() = ask { it.make(always = true) }

    /**
     * Keeps the backups in [chosen] from now on, or in Download/CloudBank. The ones in the old folder stay
     * there. Does not wait for that one, which may never answer.
     */
    fun moveTo(chosen: Uri?) {
        synchronized(this) {
            line.leave()
            line = newLine()
        }
        ask { it.move(chosen) }
    }

    private fun Line.move(chosen: Uri?) {
        val old = tree
        if (chosen != null) try {
            context.contentResolver.takePersistableUriPermission(chosen, ACCESS)
        } catch (_: SecurityException) { // not every app gives it. Then the backup says so
        }
        val name = chosen?.let {
            val folder = DocumentsContract.buildDocumentUriUsingTree(it, DocumentsContract.getTreeDocumentId(it))
            context.contentResolver.text(folder, Document.COLUMN_DISPLAY_NAME) ?: "…"
        }
        noteThat { putString("tree", chosen?.toString()).putString("folder", name).remove("kept") }
        if (old != null && old != tree) try {
            context.contentResolver.releasePersistableUriPermission(Uri.parse(old), ACCESS)
        } catch (_: SecurityException) { // taken away already
        }
        make(always = true)
    }

    /** Brings [file] up to date and then calls [then]. An older one would pass for what there is now, so it is not enough. */
    fun fresh(then: () -> Unit) = ask { if (it.make(always = false)) then() }

    /** The person has picked an app for a copy. Android does not say what that app does with it. */
    fun sent() = note { putLong("sent", System.currentTimeMillis()) }

    @Synchronized private fun put(done: () -> Unit, task: (Line) -> Unit) = line.let { it.run({ task(it) }, done) }

    @Synchronized private fun ask(task: (Line) -> Unit) {
        val asked = line.asked
        asked.incrementAndGet()
        changed()
        put({
            asked.decrementAndGet()
            changed()
        }, task)
    }

    /** Returns whether [file] now has all that there is. */
    private fun Line.make(always: Boolean): Boolean {
        var fresh = false
        val trouble = try {
            val tree = tree
            val place = if (tree == null) Downloads(context.contentResolver) else Tree(context, Uri.parse(tree))
            val shelf = shelf(place, tree)
            shelf.repair() // first of all: half a file can be what fills the phone
            fresh = refresh(always)
            if (!fresh) return false
            try {
                keep(place, shelf, always)
            } finally { // Google's copy does not need the folder
                copyForGoogle()
            }
            null
        } catch (e: NoBackup) {
            e.word
        } catch (e: Exception) { // on a full phone other things fail too, each with an error of its own
            if (isFull(e) || free(context.filesDir) < SPARE) "full" else "failed"
        }
        noteThat { putString("trouble", trouble) }
        return fresh
    }

    /** Has the server bring [file] up to date. False when there is no wallet yet. */
    private fun Line.refresh(always: Boolean): Boolean {
        val made = saved.getString("made", null).takeIf { !always && file.exists() }
        try {
            // It can take minutes, so there is no limit. A server that dies ends the call.
            val call = server.start(name, anew = !onScreen).open("/api/v1/app/backup" + made?.let { "?unless=$it" }.orEmpty(), 0)
            call.requestMethod = "POST"
            try {
                val status = call.responseCode
                if (status == 204) return true
                val answer = (if (status == 200) call.inputStream else call.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (status == 200) JSONObject(answer).let {
                    noteThat { putString("made", it.getString("state")).putInt("missing", it.getInt("missingAttachments")) }
                    return true
                }
                when (code(answer)) {
                    "no_accounts", "restarting" -> return false // nothing yet, or a restore that puts all of it there soon
                    "disk_full" -> throw NoBackup("full")
                    "busy" -> throw NoBackup("busy")
                    else -> throw NoBackup("failed")
                }
            } finally {
                call.disconnect()
            }
        } finally {
            server.stop(name)
        }
    }

    private fun code(answer: String) = try {
        JSONObject(answer).getJSONObject("error").getString("code")
    } catch (_: JSONException) {
        null
    }

    private fun Line.shelf(place: Place, tree: String?): Shelf {
        val (files, half) = listOf("files", "half").map { it + tree.orEmpty() } // each folder has its own
        return Shelf(place, saved.getString(files, null).orEmpty().lines().mapNotNull(Kept::of), saved.getString(half, null)) { kept, now ->
            noteThat { putString(files, kept.joinToString("\n")).putString(half, now) }
        }
    }

    /** Puts a copy of [file] in the folder, if its newest has something else, or is gone. */
    private fun Line.keep(place: SharedPlace, shelf: Shelf, always: Boolean) {
        val made = saved.getString("made", null)
        if (!always && saved.getString("kept", null) == made && shelf.hasNewest()) return
        place.trouble()?.let { throw NoBackup(it) }
        try {
            shelf.add(file, today().toString(), origin = made.orEmpty().substringBefore('-'))
        } catch (e: Exception) {
            throw NoBackup(place.trouble() ?: if (isFull(e) && !place.onPhone) "folderFull" else throw e)
        }
        noteThat { putString("kept", made).putLong("last", System.currentTimeMillis()) }
    }

    /**
     * Brings [forGoogle] up to date. Only here is decided what may leave the phone by itself: the newest backup, and
     * nothing when backups are off or it is too large. An older one would pass for the newest. A phone whose
     * accounts are on a server, once there are any, has to give nothing here.
     */
    private fun Line.copyForGoogle() = synchronized(forGoogle) {
        if (brought) moveAside()
        val made = saved.getString("made", null)
        if (!on || file.length() > GOOGLE_TAKES) {
            forGoogle.delete()
            return
        }
        if (saved.getString("google", null) == made && forGoogle.exists()) return
        val part = File(context.noBackupFilesDir, "for-google")
        part.delete() // of a killed app: it takes the space that is needed
        if (free(context.filesDir) < file.length() + spare(file.length())) throw full()
        val sum = FileOutputStream(part).use { to -> sum(file.inputStream(), to).also { to.fd.sync() } }
        if (sum(part.inputStream()) != sum) throw IOException("The copy is not what was written")
        noteThat { putString("google", "") } // a killed app must not take its own for one that was brought
        forGoogle.parentFile!!.mkdirs()
        if (!part.renameTo(forGoogle)) throw IOException("The copy has no place")
        noteThat { putString("google", made) }
        if (!on) forGoogle.delete() // turned off meanwhile
    }

    /**
     * The person does not want what Google has brought back, or not now. It goes to Download/CloudBank, where "I have
     * a backup" finds it, and is not on the list of the backups that go. When that fails, the next start offers it again.
     */
    fun putAside() = put({}) {
        try {
            synchronized(forGoogle) { if (brought) moveAside() }
        } catch (_: Exception) {
        }
        changed()
    }

    private fun moveAside() {
        val place = Downloads(context.contentResolver)
        val day = Instant.ofEpochMilli(forGoogle.lastModified()).atZone(ZoneId.systemDefault()).toLocalDate()
        val name = backupName("$day")
        val there = place.create(name)
        try {
            if (place.write(there, forGoogle) != sum(place.read(there))) throw IOException("The copy is not what was written")
            place.show(there, name)
        } catch (e: Exception) {
            place.delete(there)
            throw e
        }
        forGoogle.delete()
    }

    private companion object {
        const val JOB = 2 // 1 is the tests'
        const val GOOGLE_TAKES = 25_000_000L // of one app. Android counts in 1024s, and adds a little to the file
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
