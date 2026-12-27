package io.github.easly1989.cloudbank

import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.time.Instant
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

private const val DATABASE = "cloudbank.db"
private const val MARK = "apply-"

/** The only attachments that a restore takes, see entryName in server/internal/phone/backup.go. */
private val WALLET = Regex("[1-9][0-9]{0,18}")
private val KEY = Regex("[0-9a-f]{32}")

/** Whether the server's folder [data] has a database to save. */
internal fun hasData(data: File) = File(home(data, DATABASE), DATABASE).length() > 0

/** Whether a restore waits for a start to put it in place: after three that fail or are killed, the old data comes back. */
internal fun restoring(data: File) = File(data, "restore").list().orEmpty().any { it.startsWith(MARK) }

/** How often [LocalServer.start], a minute each time, may say that the server is not ready before the person hears of it. */
internal fun patience(data: File) = if (restoring(data)) 10 else 2

/**
 * Writes the server's [data] to [to] as it is, without SQLite: a zip that a restore takes like
 * any backup. Only while no server runs. The -wal has the last changes, so it goes along.
 */
internal fun packData(data: File, version: String, to: OutputStream) {
    if (!hasData(data)) throw IOException("There is nothing to save")
    fun now() = listOf(DATABASE, "$DATABASE-wal").map { File(home(data, it), it) }.map { Triple(it, it.length(), it.lastModified()) }
    val before = now()
    ZipOutputStream(to).use { zip ->
        fun add(name: String, file: File) {
            zip.putNextEntry(ZipEntry(name))
            file.inputStream().use { it.copyTo(zip) }
        }
        for ((file) in before) if (file.exists()) add(file.name, file)
        for (wallet in list(File(home(data, "attachments"), "attachments"))) if (WALLET.matches(wallet.name)) {
            for (file in list(wallet)) if (KEY.matches(file.name) && file.isFile) add("attachments/${wallet.name}/${file.name}", file)
        }
        zip.putNextEntry(ZipEntry("manifest.json"))
        zip.write("""{"format":1,"raw":true,"version":"$version","createdAt":"${Instant.now()}"}""".toByteArray())
    }
    if (now() != before) throw IOException("The data has changed meanwhile")
}

/**
 * The folder that has [name]. While a restore was stopped half way, what the person had before
 * it is the data, and may be aside already: see swap in server/internal/phone/restore.go.
 */
private fun home(data: File, name: String): File {
    val restore = File(data, "restore")
    if (list(restore).none { it.name.startsWith(MARK) }) return data
    val old = File(restore, "old")
    if (old.exists()) return old
    return File(restore, "old-part").takeIf { File(it, name).exists() } ?: data
}

/** Empty when there is no such folder. One that cannot be read must not look like that. */
private fun list(folder: File): Array<File> =
    folder.listFiles() ?: if (folder.isDirectory) throw IOException("A folder cannot be read") else emptyArray()
