package io.github.easly1989.cloudbank

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

/** Why there is no new backup, in the word for the page. */
internal class NoBackup(val word: String) : IOException(word)

/** A folder that Android or another app keeps, and which can answer with any exception. */
internal abstract class SharedPlace(protected val resolver: ContentResolver) : Place {
    /** Whether a full folder means a full phone. */
    abstract val onPhone: Boolean

    override fun write(file: String, from: File): String {
        val to = resolver.openFileDescriptor(Uri.parse(file), "w") ?: throw IOException("Nowhere to write")
        return ParcelFileDescriptor.AutoCloseOutputStream(to).use {
            val size = from.length()
            if ((if (to.statSize < 0) null else free(to.fileDescriptor)).let { left -> left != null && left < size + spare(size) }) throw full()
            sum(from.inputStream(), it).also { settle(to, size) }
        }
    }

    override fun read(file: String): InputStream = try {
        resolver.openInputStream(Uri.parse(file))
    } catch (_: SecurityException) { // another app's by now, or access was taken away
        null
    } catch (_: IllegalArgumentException) { // its card or its app is gone
        null
    } ?: throw FileNotFoundException()

    override fun name(file: String): String? = resolver.text(Uri.parse(file), Document.COLUMN_DISPLAY_NAME)
}

/** What the phone says of one file or folder. Null when it does not. */
internal fun ContentResolver.text(uri: Uri, column: String): String? = try {
    query(uri, arrayOf(column), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
} catch (_: Exception) {
    null
}

/**
 * Download/CloudBank, which needs no permission. Android gives an app only the files there that it has made
 * itself, until it is uninstalled. It hides a new one until [show], and removes it if that does not come in a week.
 */
internal class Downloads(resolver: ContentResolver) : SharedPlace(resolver) {
    override val onPhone = true

    override fun trouble() = null

    // Android 10 refuses a name that it still has for a file that is gone, such as one that was never finished.
    override fun create(name: String) =
        (listOf(name) + (2..9).map { name.replace(".zip", " ($it).zip") }).firstNotNullOfOrNull(::insert)?.toString()
            ?: throw IOException("No new file")

    private fun insert(name: String) = resolver.insert(
        MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
        ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, ZIP)
            put(MediaStore.Downloads.RELATIVE_PATH, FOLDER)
            put(MediaStore.Downloads.IS_PENDING, 1)
        },
    )

    // The address stays the same when somebody moves the file.
    override fun name(file: String): String? {
        val folder = resolver.text(Uri.parse(file), MediaStore.Downloads.RELATIVE_PATH)?.trimEnd('/') ?: return null
        return super.name(file)?.let { if (folder == FOLDER) it else "$folder/$it" }
    }

    // Without the name: Android takes the one of [create], or the next free one.
    override fun show(file: String, name: String) = change(file, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) })

    override fun rename(file: String, name: String) = change(file, ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, name) })

    private fun change(file: String, to: ContentValues): String {
        if (resolver.update(Uri.parse(file), to, null, null) == 0) throw FileNotFoundException()
        return file
    }

    override fun delete(file: String) {
        resolver.delete(Uri.parse(file), null, null)
    }

    private companion object {
        val FOLDER = "${Environment.DIRECTORY_DOWNLOADS}/CloudBank"
    }
}

/** A folder that the person has chosen in the phone's own screen. */
internal class Tree(private val context: Context, private val tree: Uri) : SharedPlace(context.contentResolver) {
    private val id = DocumentsContract.getTreeDocumentId(tree)
    private val folder = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    /** Which of the phone's disks it is on. Null when another app has the folder, such as a cloud drive's. */
    private val disk = if (tree.authority == "com.android.externalstorage.documents") id.substringBefore(':') else null

    override val onPhone = disk == "primary"

    override fun trouble(): String? {
        // Android takes the permission away too when the folder is deleted in its own app for files.
        if (resolver.persistedUriPermissions.none { it.uri == tree && it.isReadPermission && it.isWritePermission }) return "access"
        if (resolver.text(folder, Document.COLUMN_MIME_TYPE) != null) return null
        val disks = context.getSystemService(StorageManager::class.java).storageVolumes
        val out = disk != null && !onPhone && disks.none { it.uuid == disk && it.state == Environment.MEDIA_MOUNTED }
        return if (out) "card" else "gone"
    }

    // Half a file must not look like a backup. The kind is one that adds no ending of its own.
    override fun create(name: String) =
        address(DocumentsContract.createDocument(resolver, folder, "application/octet-stream", name.removeSuffix(".zip") + ".part"))

    override fun show(file: String, name: String) = rename(file, name)

    override fun rename(file: String, name: String) = address(DocumentsContract.renameDocument(resolver, Uri.parse(file), name))

    private fun address(file: Uri?) = file?.toString() ?: throw FileNotFoundException()

    override fun delete(file: String) {
        DocumentsContract.deleteDocument(resolver, Uri.parse(file))
    }
}

internal const val ZIP = "application/zip"
