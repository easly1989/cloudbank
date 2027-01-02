package io.github.easly1989.cloudbank

import android.Manifest.permission.POST_NOTIFICATIONS
import android.annotation.SuppressLint
import android.app.Activity
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants.EINVAL
import android.system.OsConstants.ENOSPC
import android.util.Base64
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import java.io.File
import java.io.FileDescriptor
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlin.concurrent.thread
import org.json.JSONException
import org.json.JSONObject

/** A name for a file, from what a page says: no folders, nothing that hides or turns letters, not too long. */
internal fun cleanName(name: String): String {
    val safe = name.replace(Regex("""[\\/:*?"<>|\p{C}]"""), "_").trim(' ', '.')
    val ending = safe.substringAfterLast('.', "").let { if (it.length in 1..8) ".$it" else "" }
    // A file system takes 255 bytes, and a letter can have three.
    return (safe.removeSuffix(ending).take(70) + ending).ifEmpty { "cloudbank" }
}

/**
 * The kind of file to offer, from what the page accepts. When that names an ending (".ofx") it
 * is every kind: Android does not know most of them, and would hide what the person needs.
 */
internal fun kind(accept: Array<String>) = accept.singleOrNull()?.takeIf { '/' in it } ?: "*/*"

/**
 * Whether an address that another app gives is one of another app's content. It could name a
 * private file of ours instead, by its path or by [own], the authority of our own files.
 */
internal fun isForeign(scheme: String?, authority: String?, own: String) =
    scheme == "content" && authority?.substringAfterLast('@') != own

/**
 * Whether a file is gone for sure. [delete] says true too when the app that should do it has
 * died. A file that is gone has no [size]; an empty one that is left has.
 */
internal fun removed(delete: () -> Boolean, size: () -> Long?) = try {
    delete() && size() == null
} catch (_: Exception) { // no access to it any more
    false
}

/**
 * Android writes to shared storage later, and closing hides that this has failed: without
 * asking, half a file on a full phone would count as saved.
 */
internal fun settle(file: ParcelFileDescriptor, size: Long) {
    if (file.statSize < 0) return // no file, but a line to another app
    try {
        Os.fsync(file.fileDescriptor)
    } catch (e: ErrnoException) {
        if (e.errno == EINVAL) return // an app that keeps its files elsewhere need not answer this
        throw e
    }
    if (file.statSize != size) throw IOException("Only ${file.statSize} bytes were written")
}

/**
 * What a file of [size] bytes leaves free on the phone. When nothing is left Android's
 * own programs crash, and Android closes the apps that use them, this one too. A small
 * file may still take some of the last space.
 */
internal fun spare(size: Long) = minOf(size, SPARE)

internal const val SPARE = 20_000_000L

/** The free bytes where an open file is. Null when that place has no size. */
internal fun free(file: FileDescriptor) = Os.fstatvfs(file).run { if (f_blocks > 0) f_bavail * f_frsize else null }

/** The free bytes on the phone. */
internal fun free(folder: File) = Os.statvfs(folder.path).run { f_bavail * f_frsize }

internal fun full() = IOException(ErrnoException("write", ENOSPC))

internal fun isFull(e: Exception) = generateSequence<Throwable>(e) { it.cause }.any { (it as? ErrnoException)?.errno == ENOSPC }

/**
 * Takes files out of CloudBank and into it, through the phone's own screens, for the page in
 * [activity]. Only one is saved at a time. Android may close the app while such a screen is
 * open, so what is being saved is in the screen's [state]. For the main thread only.
 */
internal class Files(
    private val activity: Activity,
    private val server: LocalServer,
    private val backup: Backup,
    private val reminders: Reminders,
    state: Bundle?,
) {
    /** For what other apps read. Android may empty it when space is short. */
    private val folder = File(activity.cacheDir, "files")

    /** For what is being saved: a full phone would take it out of the cache while it is written. */
    private val own = File(activity.noBackupFilesDir, "saving")

    /**
     * What to save, while the person picks the place: a "path" of the server, or a file "made" by the
     * page or the app. With a "name" it still waits for the app to be on the screen, to ask for the place.
     */
    private var saving = state?.getBundle("saving")
    private var reply: JavaScriptReplyProxy? = null
    private var choosing: ValueCallback<Array<Uri>>? = null
    private var opening = false

    /** The page that shows how the backup stands. */
    private var watching: JavaScriptReplyProxy? = null
    private val tellBackup: () -> Unit = {
        activity.runOnUiThread { watching?.let { tell(it, JSONObject().put("backup", backup.state())) } }
    }

    /** The page that shows the switch of the reminders. */
    private var minding: JavaScriptReplyProxy? = null
    private val tellReminders: () -> Unit = {
        activity.runOnUiThread { minding?.let { tell(it, JSONObject().put("reminders", reminders.state())) } }
    }

    /** The page with the bell, and what the person has tapped while there was none. */
    private var bell: JavaScriptReplyProxy? = null
    private var tapped: Long? = null

    /** Whether the app is on the screen, and whether a copy to send waits for that: from behind another app no screen opens. */
    private var visible = false
    private var sending = false

    /** Why a copy failed, until the app is on the screen: Android can drop what an app says from behind another. */
    private var failed: Int? = null

    /**
     * Whether writing has begun, whether the place had something before, and the place. When it
     * is there at a start, the app was killed half way.
     */
    private val unfinished = File(activity.filesDir, "unfinished-save")

    init {
        if (!writing) {
            // What the page has made for a save that goes on is still needed.
            val needed = saving?.getString("made")
            val lost = own.listFiles().orEmpty().filter { it.name != needed }
            lost.forEach(File::delete)
            // Android has closed the app or its screen before the person could pick the place.
            if (lost.isNotEmpty() && !unfinished.exists()) say(R.string.not_saved)
            if (state == null) folder.deleteRecursively()
            if (unfinished.exists()) thread {
                val (begun, old, place) = (unfinished.readText().split(' ', limit = 3) + listOf("", "", "")).take(3)
                val trouble = cleanUp(Uri.parse(place), begun == "true", old != "false")
                keepAccess(Uri.parse(place), false)
                unfinished.delete()
                activity.runOnUiThread { say(trouble ?: R.string.not_saved) }
            }
        }
    }

    fun keep(state: Bundle) = state.putBundle("saving", saving)

    /** The page is gone, and nobody waits for an answer any more. */
    fun forgetPage() {
        reply = null
        choosing = null
        watching = null
        minding = null
        bell = null
        if (backup.onChange === tellBackup) backup.onChange = null
        if (reminders.onChange === tellReminders) reminders.onChange = null
    }

    /** Has the page open an entry of its bell, or with 0 the bell, as soon as [giveTap] finds one. */
    fun openBell(entry: Long) {
        tapped = entry
    }

    /** When the page can ask its server: after the app was away it may be another one. */
    fun giveTap() {
        val entry = tapped ?: return
        val page = bell ?: return
        tapped = null
        tell(page, JSONObject().put("tapped", entry))
    }

    /** A wish of the page, see saveFile.ts. Nothing that it says is trusted. */
    fun hear(message: String, answer: JavaScriptReplyProxy) {
        val wish = try {
            JSONObject(message)
        } catch (_: JSONException) {
            return
        }
        val name = cleanName(wish.optString("name"))
        // With this beginning it cannot lead to another server, which would get the secret.
        val path = wish.optString("path").takeIf { it.startsWith("/api/v1/") && it.length < 2_000 }
        when (wish.optString("do")) {
            "save" -> save(wish.optInt("id"), name, path, wish.optString("data"), answer)
            "open" -> if (path != null) open(name, path)
            "store" -> try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=${activity.packageName}")))
            } catch (_: ActivityNotFoundException) {
                say(R.string.no_store)
            }
            "google" -> check(wish.optInt("id"), answer)
            "backup" -> {
                watching = answer
                backup.onChange = tellBackup
                change(wish.optString("what"))
            }
            "reminders" -> {
                minding = answer
                reminders.onChange = tellReminders
                changeReminders(wish.optString("what"))
            }
            "bell" -> {
                bell = answer
                giveTap()
            }
        }
    }

    private fun changeReminders(what: String) {
        when (what) {
            "on" -> {
                reminders.turn(true)
                // Before Android 13 there is nothing to ask for.
                if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(POST_NOTIFICATIONS) != PERMISSION_GRANTED) {
                    reminders.asking = true
                    activity.requestPermissions(arrayOf(POST_NOTIFICATIONS), NOTIFY)
                }
            }
            "off" -> reminders.turn(false)
            "settings" -> activity.openFirst(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName),
            )
            else -> tellReminders()
        }
    }

    private fun change(what: String) {
        when (what) {
            "on", "off" -> backup.turn(what == "on")
            "now" -> backup.now()
            "usual" -> backup.moveTo(null)
            "aside" -> backup.putAside()
            "folder" -> if (!ask(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), FOLDER)) say(R.string.not_opened)
            "send" -> {
                backup.nobody = false
                backup.fresh { activity.runOnUiThread(::send) }
            }
            else -> tellBackup()
        }
    }

    /** Has the server look at what Google has brought back. Status 0: it gave no answer. */
    private fun check(id: Int, answer: JavaScriptReplyProxy) = thread {
        val (status, said) = try {
            withServer { it.check(backup.brought.newest ?: throw IOException("It is gone")) }
        } catch (_: IOException) {
            0 to ""
        }
        activity.runOnUiThread { tell(answer, JSONObject().put("id", id).put("status", status).put("said", said)) }
    }

    /**
     * Opens the phone's own choice of an app for the newest backup. The app reads the server's file, which
     * always is a whole one: the copy in the folder can be replaced while it is on its way.
     */
    private fun send() {
        if (activity.isDestroyed) return
        sending = !visible
        if (sending) return
        val day = Instant.ofEpochMilli(backup.file.lastModified()).atZone(ZoneId.systemDefault()).toLocalDate()
        val file = FileProvider.getUriForFile(activity, authority, backup.file, backupName("$day"))
        val give = Intent(Intent.ACTION_SEND).setType(ZIP).putExtra(Intent.EXTRA_STREAM, file)
        give.clipData = ClipData.newRawUri(null, file)
        give.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (activity.packageManager.queryIntentActivities(give, 0).isEmpty()) {
            backup.nobody = true
            return
        }
        val chosen = PendingIntent.getBroadcast(activity, 0, Intent(activity, CopySent::class.java), PendingIntent.FLAG_IMMUTABLE)
        activity.startActivity(Intent.createChooser(give, null, chosen.intentSender))
    }

    private fun save(id: Int, name: String, path: String?, data: String, answer: JavaScriptReplyProxy) {
        if (saving != null || writing) {
            if (writing) say(R.string.not_saved)
            return tell(answer, id, false)
        }
        var made: File? = null
        try {
            if (path == null) {
                require(data.length in 1..MAX_MADE)
                own.mkdirs()
                made = File.createTempFile("made", null, own)
                made.writeBytes(Base64.decode(data, Base64.DEFAULT))
            }
        } catch (e: Exception) { // no space, or no Base64
            made?.delete()
            say(reason(e))
            return tell(answer, id, false)
        }
        reply = answer
        askWhere(name, Bundle().apply {
            putInt("id", id)
            putString("path", path)
            putString("made", made?.name)
        })
    }

    /**
     * Saves what [make] writes. That is ready before the person picks the place. [made] is
     * called when it is, or has failed, and says whether the app is on the screen.
     */
    fun save(name: String, make: (OutputStream) -> Unit, made: () -> Boolean) {
        if (saving != null || writing) {
            made()
            return say(R.string.not_saved)
        }
        writing = true
        thread {
            var file: File? = null
            val trouble = try {
                own.mkdirs()
                file = File.createTempFile("made", null, own)
                SparingStream(file).buffered(1 shl 16).use(make)
                null
            } catch (e: Exception) {
                file?.delete()
                if (free(activity.filesDir) < SPARE) R.string.no_space else reason(e)
            }
            activity.runOnUiThread {
                writing = false
                if (activity.isDestroyed) { // the next one does not know of this file
                    file?.delete()
                    return@runOnUiThread say(trouble ?: R.string.not_saved)
                }
                if (trouble != null) failed = trouble
                else saving = Bundle().apply {
                    putString("made", file?.name)
                    putString("name", name)
                }
                if (made()) onScreen()
            }
        }
    }

    /** Opens what was ready while the app was not on the screen: a copy to send, "Save as", or why there is no file. */
    fun onScreen() {
        visible = true
        if (sending) send()
        failed?.let(::say)
        failed = null
        val wish = saving ?: return
        val name = wish.getString("name") ?: return
        wish.remove("name")
        askWhere(name, wish)
    }

    fun offScreen() {
        visible = false
    }

    private fun askWhere(name: String, wish: Bundle) {
        saving = wish
        val where = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type(name) ?: ANY).putExtra(Intent.EXTRA_TITLE, name)
        if (!ask(where, SAVE)) saveTo(null)
    }

    /** What a screen of the phone has answered. [data] is null when the person has cancelled it. */
    fun answered(request: Int, data: Intent?) {
        when (request) {
            FOLDER -> data?.data?.takeIf { isForeign(it) && DocumentsContract.isTreeUri(it) }?.let(backup::moveTo)
            SAVE -> saveTo(data?.data?.takeIf(::isForeign))
            CHOOSE -> {
                val several = data?.clipData
                val chosen = if (several == null) listOfNotNull(data?.data) else List(several.itemCount) { several.getItemAt(it).uri }
                give(chosen.filter(::isForeign))
            }
            PHOTO -> {
                val photo = File(folder, "photo").listFiles()?.singleOrNull() ?: return give(emptyList())
                val waits = choosing != null
                val taken = data != null && photo.length() > 0
                give(if (taken) listOf(share(photo)) else emptyList())
                // The page reads it at once, and does not say when it is done.
                if (taken && waits) Handler(Looper.getMainLooper()).postDelayed({ photo.delete() }, 30_000) else photo.delete()
            }
        }
    }

    private fun saveTo(place: Uri?) {
        val wish = saving ?: return
        val answer = reply
        saving = null
        reply = null
        writing = true
        thread {
            val trouble = if (place == null) R.string.not_saved else write(wish, place)
            copyFor(wish).delete()
            activity.runOnUiThread {
                writing = false
                if (trouble != null) say(trouble)
                if (answer != null) tell(answer, wish.getInt("id"), trouble == null)
            }
        }
    }

    /** Our own copy of what is saved, while that takes. */
    private fun copyFor(wish: Bundle) = File(own, wish.getString("made") ?: "copy")

    /**
     * Returns what to tell the person when it fails. The place is another app's: it can throw
     * anything. It can also be last week's backup, and to open it for writing empties it. So
     * that comes last, when all of the new file is here and there is space for it.
     */
    private fun write(wish: Bundle, place: Uri): Int? {
        val copy = copyFor(wish)
        val old = size(place) != 0L // also when nobody knows
        var whole = false
        var begun = false
        try {
            unfinished.writeText("false $old $place")
            keepAccess(place, true)
            wish.getString("path")?.let { path ->
                own.mkdirs()
                withServer { it.copy(path) { SparingStream(copy) } }
            }
            whole = true
            if (space(place) < copy.length() + spare(copy.length())) throw full()
            copy.inputStream().use { from ->
                unfinished.writeText("true $old $place")
                val to = activity.contentResolver.openFileDescriptor(place, "wt") ?: throw IOException("Nowhere to write")
                begun = true
                ParcelFileDescriptor.AutoCloseOutputStream(to).use {
                    from.copyTo(it)
                    settle(to, copy.length())
                }
            }
            return null
        } catch (e: Exception) {
            // On a full phone other things fail too, each with an error of its own. What the place has already took its space.
            val short = if (whole) space(place) < copy.length() + spare(copy.length()) - (size(place) ?: 0) else free(activity.filesDir) < SPARE
            copy.delete() // first: on a full phone Android's own programs fail, also the one that removes the file
            return cleanUp(place, begun, old) ?: if (short) R.string.no_space else reason(e)
        } finally {
            unfinished.delete() // first: without access, the next start would call a good save lost
            keepAccess(place, false)
        }
    }

    /** Without this the next start could not remove what a killed app has left. Not every app allows it. */
    private fun keepAccess(place: Uri, keep: Boolean) {
        val all = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        try {
            activity.contentResolver.run {
                if (keep) takePersistableUriPermission(place, all) else releasePersistableUriPermission(place, all)
            }
        } catch (_: SecurityException) {
        }
    }

    /**
     * After a failed save. Removes a new file. One that had something before stays, whatever is
     * in it now. Returns what to tell the person when anything is spoiled.
     */
    private fun cleanUp(place: Uri, begun: Boolean, old: Boolean): Int? {
        if (old) return if (begun || size(place) == 0L) R.string.chosen_lost else null
        val gone = removed({ DocumentsContract.deleteDocument(activity.contentResolver, place) }) { size(place) }
        return if (gone) null else R.string.half_saved
    }

    /** In bytes. Null when nobody knows: the place need not be a file on this phone. */
    private fun size(place: Uri) = look(place) { it.statSize }?.takeIf { it >= 0 }

    /** The free bytes where the place is. Without an answer, enough. */
    private fun space(place: Uri) = look(place) { if (it.statSize < 0) null else free(it.fileDescriptor) } ?: Long.MAX_VALUE

    private fun look(place: Uri, at: (ParcelFileDescriptor) -> Long?) = try {
        activity.contentResolver.openFileDescriptor(place, "r")?.use(at)
    } catch (_: Exception) {
        null
    }

    /** Shows a file of the server in one of the phone's apps, which may only read it. */
    private fun open(name: String, path: String) {
        if (opening) return
        opening = true
        thread {
            val file = File(folder, "open/$name")
            val type = try {
                file.parentFile!!.run {
                    deleteRecursively() // the one opened before
                    mkdirs()
                }
                val told = withServer { it.copy(path, file::outputStream) }
                type(name) ?: told?.substringBefore(';') ?: ANY
            } catch (_: IOException) {
                file.delete()
                null
            }
            activity.runOnUiThread {
                opening = false
                if (type == null) return@runOnUiThread say(R.string.not_opened)
                val show = Intent(Intent.ACTION_VIEW).setDataAndType(share(file), type)
                try {
                    activity.startActivity(show.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                } catch (_: ActivityNotFoundException) {
                    say(R.string.no_viewer)
                }
            }
        }
    }

    /** The page wants a file, or a photo. [answer] hears of it exactly once, also when there is none. */
    fun choose(answer: ValueCallback<Array<Uri>>, wish: FileChooserParams) {
        give(emptyList())
        choosing = answer
        val kind = kind(wish.acceptTypes)
        if (wish.isCaptureEnabled && kind.startsWith("image/") && takePhoto()) return
        val files = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(kind)
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, wish.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
        if (ask(files, CHOOSE)) return
        give(emptyList())
        say(R.string.not_opened)
    }

    /** With the phone's camera app, which needs no permission of ours. False when there is none. */
    private fun takePhoto(): Boolean {
        val photo = File(folder, "photo/${System.currentTimeMillis()}.jpg")
        photo.parentFile!!.run {
            deleteRecursively()
            mkdirs()
        }
        val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, share(photo))
        // Android gives access to what is here. Until Android 18 it also does so by itself.
        camera.clipData = ClipData.newRawUri(null, share(photo))
        camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        return ask(camera, PHOTO)
    }

    private fun give(files: List<Uri>) {
        val answer = choosing
        choosing = null
        if (answer != null) answer.onReceiveValue(files.toTypedArray().takeIf { it.isNotEmpty() })
        else if (files.isNotEmpty()) say(R.string.choose_again) // the page that wanted them is gone
    }

    private fun ask(screen: Intent, request: Int) = try {
        activity.startActivityForResult(screen, request)
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

    /** The server stays as long as this takes, also when the screen closes meanwhile. */
    private fun <T> withServer(use: (Running) -> T): T {
        val user = "file ${UUID.randomUUID()}"
        try {
            return use(server.start(user))
        } finally {
            server.stop(user)
        }
    }

    @SuppressLint("RequiresFeature") // a WebView without the feature never gives a page to answer
    private fun tell(page: JavaScriptReplyProxy, what: JSONObject) = page.postMessage("$what")

    private fun tell(page: JavaScriptReplyProxy, id: Int, saved: Boolean) = tell(page, JSONObject().put("id", id).put("saved", saved))

    private fun say(text: Int) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private fun reason(e: Exception) = if (isFull(e)) R.string.no_space else R.string.not_saved

    private fun type(name: String) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', ""))

    private val authority = "${activity.packageName}.files"

    private fun isForeign(place: Uri) = isForeign(place.scheme, place.authority, authority)

    private fun share(file: File) = FileProvider.getUriForFile(activity, authority, file)

    /** Writes our own copy, and stops before the phone is full. */
    private class SparingStream(file: File) : FileOutputStream(file) {
        private var written = 0L

        override fun write(bytes: ByteArray, from: Int, count: Int) {
            if ((free(fd) ?: Long.MAX_VALUE) < spare(written)) throw full()
            super.write(bytes, from, count)
            written += count
        }
    }

    private companion object {
        /** For the whole app: a closed screen still ends what it writes, and the next one leaves that alone. */
        var writing = false

        const val SAVE = 1
        const val CHOOSE = 2
        const val PHOTO = 3
        const val FOLDER = 4
        const val NOTIFY = 5
        const val ANY = "application/octet-stream"

        /** In letters of Base64. A page makes only lists and pictures of charts: the server has the large files. */
        const val MAX_MADE = 32_000_000
    }
}
