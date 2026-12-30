package io.github.easly1989.cloudbank

import android.app.backup.BackupAgent
import android.app.backup.BackupDataInput
import android.app.backup.BackupDataOutput
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream

/**
 * What Android has put back on this phone, on a new one or at any later time. Only whole files are in [folder].
 * [part] is on the same disk.
 */
internal class Brought(private val folder: File, private val part: File) {
    fun files() = folder.listFiles().orEmpty().toList()

    val newest get() = files().maxByOrNull { it.lastModified() }

    /**
     * Reads a file of [size] bytes. Each has a name of its own by its date, so one that the person has not seen yet
     * stays, and the same one comes only once. [from] is read to the end even when the phone is full: Android waits for that.
     */
    fun take(from: InputStream, size: Long, date: Long) {
        synchronized(lock) {
            // Android says milliseconds and gives seconds.
            val millis = if (date < 100_000_000_000) date * 1000 else date
            if (!read(from, size) || !folder.isDirectory && !folder.mkdirs()) {
                part.delete()
                return
            }
            part.setLastModified(millis)
            part.renameTo(File(folder, "$millis.zip"))
        }
    }

    /** Returns whether all of it is in [part]. */
    private fun read(from: InputStream, size: Long): Boolean {
        var left = size
        var to = open()
        val piece = ByteArray(1 shl 16)
        while (left > 0) {
            val read = from.read(piece, 0, minOf(left, piece.size.toLong()).toInt())
            if (read < 0) break
            left -= read
            try {
                to?.write(piece, 0, read)
            } catch (_: IOException) {
                to?.close()
                to = null
            }
        }
        return try {
            to?.use { it.fd.sync() }
            to != null && left == 0L
        } catch (_: IOException) {
            false
        }
    }

    private fun open() = try {
        FileOutputStream(part)
    } catch (_: IOException) {
        null
    }

    /** Removes the half file of an app that was killed. Waits for one that is still coming. */
    fun tidy() = synchronized(lock) { part.delete() }

    companion object {
        private val lock = Any() // the agent has a Brought of its own

        fun on(files: File, noBackup: File) = Brought(File(files, "brought"), File(noBackup, "brought"))
    }
}

/**
 * Android's own backup of the app. What it gives away is in res/xml. An app without an agent loses all of its data
 * before a restore, and a restore can come at any time, also over accounts in use. With one nothing is deleted, and
 * what comes back goes to [Brought]: never over the copy that this phone has for Google.
 */
class CopyAgent : BackupAgent() {
    override fun onRestoreFile(data: ParcelFileDescriptor, size: Long, destination: File, type: Int, mode: Long, mtime: Long) {
        if (type != TYPE_FILE || destination.canonicalFile != forGoogle(filesDir).canonicalFile) {
            return super.onRestoreFile(data, size, destination, type, mode, mtime) // by res/xml it takes nothing else
        }
        Brought.on(filesDir, noBackupFilesDir).take(FileInputStream(data.fileDescriptor), size, mtime)
    }

    // Only for apps that give Android single values.
    override fun onBackup(old: ParcelFileDescriptor?, data: BackupDataOutput?, new: ParcelFileDescriptor?) = Unit

    override fun onRestore(data: BackupDataInput?, version: Int, new: ParcelFileDescriptor?) = Unit
}

/** The one file that Android gives to Google, or to the person's next phone: see res/xml. */
internal fun forGoogle(files: File) = File(files, "google/cloudbank.zip")
