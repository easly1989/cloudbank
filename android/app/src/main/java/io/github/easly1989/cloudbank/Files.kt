package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.system.ErrnoException
import android.system.OsConstants.ENOSPC
import android.util.Base64
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.JavaScriptReplyProxy
import java.io.File
import java.io.IOException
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
 * Takes files out of CloudBank and into it, through the phone's own screens, for the page in
 * [activity]. Only one is saved at a time. Android may close the app while such a screen is
 * open, so what is being saved is in the screen's [state]. For the main thread only.
 */
internal class Files(private val activity: Activity, private val server: LocalServer, state: Bundle?) {
    private val folder = File(activity.cacheDir, "files")

    /** What to save, while the person picks the place: a "path" of the server, or a file "made" by the page. */
    private var saving = state?.getBundle("saving")
    private var reply: JavaScriptReplyProxy? = null
    private var choosing: ValueCallback<Array<Uri>>? = null
    private var opening = false

    /** Whether writing has begun, and the place. When it is there at a start, the app was killed half way. */
    private val unfinished = File(activity.filesDir, "unfinished-save")

    init {
        if (!writing) {
            if (state == null) folder.deleteRecursively()
            if (unfinished.exists()) thread {
                val text = unfinished.readText()
                val clean = cleanUp(Uri.parse(text.substringAfter(' ')), text.startsWith("true "))
                unfinished.delete()
                activity.runOnUiThread { say(if (clean) R.string.not_saved else R.string.half_saved) }
            }
        }
    }

    fun keep(state: Bundle) = state.putBundle("saving", saving)

    /** The page is gone, and nobody waits for an answer any more. */
    fun forgetPage() {
        reply = null
        choosing = null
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
        }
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
                folder.mkdirs()
                made = File.createTempFile("made", null, folder)
                made.writeBytes(Base64.decode(data, Base64.DEFAULT))
            }
        } catch (e: Exception) { // no space, or no Base64
            made?.delete()
            say(reason(e))
            return tell(answer, id, false)
        }
        reply = answer
        saving = Bundle().apply {
            putInt("id", id)
            putString("path", path)
            putString("made", made?.name)
        }
        val where = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type(name) ?: ANY).putExtra(Intent.EXTRA_TITLE, name)
        if (!ask(where, SAVE)) saveTo(null)
    }

    /** What a screen of the phone has answered. [data] is null when the person has cancelled it. */
    fun answered(request: Int, data: Intent?) {
        when (request) {
            SAVE -> saveTo(data?.data)
            CHOOSE -> {
                val several = data?.clipData
                val chosen = if (several == null) listOfNotNull(data?.data) else List(several.itemCount) { several.getItemAt(it).uri }
                // The app that gives them could name a private file of ours.
                give(chosen.filter { it.scheme == "content" && it.authority?.substringAfterLast('@') != authority })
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
            wish.getString("made")?.let { File(folder, it).delete() }
            activity.runOnUiThread {
                writing = false
                if (trouble != null) say(trouble)
                if (answer != null) tell(answer, wish.getInt("id"), trouble == null)
            }
        }
    }

    /** Returns what to tell the person when it fails. The place is another app's: it can throw anything. */
    private fun write(wish: Bundle, place: Uri): Int? {
        val phone = activity.contentResolver
        var begun = false
        val out = {
            unfinished.writeText("true $place")
            val stream = phone.openOutputStream(place, "wt") ?: throw IOException("Nowhere to write")
            begun = true
            stream
        }
        try {
            unfinished.writeText("false $place")
            val path = wish.getString("path")
            if (path != null) withServer { it.copy(path, out) }
            else File(folder, wish.getString("made")!!).inputStream().use { from -> out().use { from.copyTo(it) } }
            return null
        } catch (e: Exception) {
            return if (cleanUp(place, begun)) reason(e) else R.string.half_saved
        } finally {
            unfinished.delete()
        }
    }

    /** Removes what a failed save has left. False when a part of the file stays. */
    private fun cleanUp(place: Uri, begun: Boolean): Boolean {
        val phone = activity.contentResolver
        // An older file that the person chose is still whole when nothing was written.
        val spoiled = begun || try {
            phone.openFileDescriptor(place, "r")?.use { it.statSize } == 0L
        } catch (_: Exception) {
            false
        }
        return !spoiled || try {
            DocumentsContract.deleteDocument(phone, place)
        } catch (_: Exception) {
            false
        }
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
    private fun tell(page: JavaScriptReplyProxy, id: Int, saved: Boolean) =
        page.postMessage(JSONObject().put("id", id).put("saved", saved).toString())

    private fun say(text: Int) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private fun reason(e: Exception): Int {
        val full = generateSequence<Throwable>(e) { it.cause }.any { (it as? ErrnoException)?.errno == ENOSPC }
        return if (full) R.string.no_space else R.string.not_saved
    }

    private fun type(name: String) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', ""))

    private val authority = "${activity.packageName}.files"

    private fun share(file: File) = FileProvider.getUriForFile(activity, authority, file)

    private companion object {
        /** For the whole app: a closed screen still ends what it writes, and the next one leaves that alone. */
        var writing = false

        const val SAVE = 1
        const val CHOOSE = 2
        const val PHOTO = 3
        const val ANY = "application/octet-stream"

        /** In letters of Base64. A page makes only lists and pictures of charts: the server has the large files. */
        const val MAX_MADE = 32_000_000
    }
}
