package io.github.easly1989.cloudbank

import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** A folder of the phone. Each of its files has an address, which a new name can change. */
internal interface Place {
    /** Makes an empty file that does not look like a backup yet, for one that will be called [name]. */
    fun create(name: String): String

    /** Writes [from] to a new file, to the disk itself. Returns its [sum]. */
    fun write(file: String, from: File): String

    /** Throws [FileNotFoundException] when the file is gone, or is no longer ours to read. */
    fun read(file: String): InputStream

    /** Shows a new file, as [name] or something like it when that is taken. Returns its address. */
    fun show(file: String, name: String): String

    fun rename(file: String, name: String): String

    /** The name that the file has got. Null when nobody says. */
    fun name(file: String): String?

    fun delete(file: String)
}

/** A backup that CloudBank has put in a folder: its address, its name there, its day, and the [sum] of what is in it. */
internal data class Kept(val file: String, val name: String, val day: String, val sum: String, val hidden: Boolean = false) {
    override fun toString() = listOf(day, sum, hidden, name.replace(Regex("\\s"), " "), file).joinToString("\t")

    companion object {
        fun of(line: String) = line.split('\t', limit = 5).takeIf { it.size == 5 }?.let { (day, sum, hidden, name, file) ->
            Kept(file, name, day, sum, hidden == "true")
        }
    }
}

internal fun backupName(day: String) = "CloudBank-$day.zip"

/**
 * The backups in one folder. [kept] are those that CloudBank has made there, the oldest first, and
 * [half] is the file that it was writing when it was killed. Each change goes to [save] before the
 * next step, so a killed app knows what is its own. The names say nothing about that: a person can
 * have a file with such a name too. So only a file from the list goes, and only while it still
 * has what CloudBank wrote.
 */
internal class Shelf(
    private val place: Place,
    kept: List<Kept>,
    half: String?,
    private val save: (List<Kept>, String?) -> Unit,
) {
    private var half = half
    private var kept = kept

    /** Whether the newest backup is still there. */
    fun hasNewest() = kept.lastOrNull()?.let { !it.hidden && there(it.file) } == true

    /**
     * Adds [zip] as the backup of [day]. Another of that day goes only when this one is whole,
     * read back and on show. Then the newest seven stay.
     */
    fun add(zip: File, day: String) {
        repair()
        val name = backupName(day)
        val file = place.create(name)
        note(half = file)
        val sum = try {
            place.write(file, zip).also { if (sum(place.read(file)) != it) throw IOException("The copy is not what was written") }
        } catch (e: Exception) {
            dropHalf()
            throw e
        }
        note(kept + Kept(file, name, day, sum, hidden = true), null)
        show(kept.last())
        tidy()
    }

    /** Ends what a killed app has begun. */
    private fun repair() {
        dropHalf()
        kept.lastOrNull()?.takeIf { it.hidden }?.let {
            if (there(it.file)) try {
                show(it)
            } catch (_: Exception) { // there is another one in a moment
            } else note(kept - it)
        }
    }

    private fun dropHalf() = half?.let {
        try {
            place.delete(it)
        } catch (_: Exception) { // gone already, or another time
        }
        if (!there(it)) note(half = null)
    }

    private fun show(new: Kept) {
        val file = try {
            place.show(new.file, new.name)
        } catch (e: Exception) { // some apps with folders cannot give a new name. Do not leave one more each time
            note(kept - new, new.file)
            dropHalf()
            throw e
        }
        note(kept.dropLast(1) + new.copy(file = file, name = place.name(file) ?: new.name, hidden = false))
    }

    private fun tidy() {
        val new = kept.last()
        note(kept.filter { it == new || there(it.file) })
        val sameDay = kept.filter { it != new && it.day == new.day }
        // Beside the older one it has got another name. Now it takes over that one's.
        val name = sameDay.filter(::remove).firstOrNull()?.name
        if (name != null) try {
            val file = place.rename(new.file, name)
            note(kept.map { if (it == new) new.copy(file = file, name = place.name(file) ?: name) else it })
        } catch (_: Exception) { // it is as good under the name that it has
        }
        kept.dropLast(KEEP).forEach(::remove)
    }

    /** Returns whether the file is gone. One that is not ours any more stays, and is forgotten. */
    private fun remove(old: Kept): Boolean {
        val gone = try {
            (sum(place.read(old.file)) == old.sum).also { if (it) place.delete(old.file) }
        } catch (_: FileNotFoundException) {
            false
        } catch (_: Exception) { // another time
            return false
        }
        note(kept - old)
        return gone
    }

    private fun there(file: String) = try {
        place.read(file).close()
        true
    } catch (_: FileNotFoundException) {
        false
    } catch (_: Exception) { // who knows
        true
    }

    private fun note(kept: List<Kept> = this.kept, half: String? = this.half) {
        this.kept = kept
        this.half = half
        save(kept, half)
    }

    companion object {
        const val KEEP = 7
    }
}

/** SHA-256 of a stream, which is closed. What comes also goes [to] another. */
internal fun sum(from: InputStream, to: OutputStream? = null): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val part = ByteArray(1 shl 16)
    from.use {
        while (true) {
            val size = it.read(part)
            if (size < 0) break
            digest.update(part, 0, size)
            to?.write(part, 0, size)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}
