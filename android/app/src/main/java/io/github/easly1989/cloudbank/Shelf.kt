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

    /** The name that the file has in this folder, or its new place when somebody has moved it. Null when nobody says. */
    fun name(file: String): String?

    fun delete(file: String)

    /** Why nothing can be written there. Null when it can. */
    fun trouble(): String?
}

/**
 * A backup that CloudBank has put in a folder: its address, its name there, its day, and the [sum] of what is
 * in it. [origin] is another one after each restore.
 */
internal data class Kept(
    val file: String, val name: String, val day: String, val sum: String, val origin: String, val hidden: Boolean = false,
) {
    override fun toString() = listOf(day, sum, origin, hidden, oneLine(name), file).joinToString("\t")

    companion object {
        fun of(line: String) = line.split('\t', limit = 6).takeIf { it.size == 6 }?.let {
            Kept(file = it[5], name = it[4], day = it[0], sum = it[1], origin = it[2], hidden = it[3] == "true")
        }
    }
}

private fun oneLine(name: String) = name.replace(Regex("\\s"), " ")

internal fun backupName(day: String) = "CloudBank-$day.zip"

/**
 * The backups in one folder. [kept] are those that CloudBank has made there, the oldest first, and
 * [half] is the file that it was writing when it was killed. Each change goes to [save] before the
 * next step, so a killed app knows what is its own. The names say nothing about that: a person can
 * have a file with such a name too. So only a file from the list goes, and only while it still
 * has what CloudBank wrote, under the name it gave: who gives another one wants to keep the file.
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
     * read back and on show, and not when a restore came between the two: it is all that is left
     * of the data from before. Then the newest seven stay.
     */
    fun add(zip: File, day: String, origin: String) {
        repair()
        val name = backupName(day)
        val file = place.create(name)
        note(half = file)
        val sum = try {
            place.write(file, zip).also { if (sum(place.read(file)) != it) throw IOException("The copy is not what was written") }
        } catch (e: Exception) {
            note() // a line that was left stops here: by now the address can be the next one's file
            dropHalf()
            throw e
        }
        note(kept + Kept(file, name, day, sum, origin, hidden = true), null)
        show(kept.last())
        tidy()
    }

    /** Ends what a killed app has begun. */
    fun repair() {
        dropHalf()
        kept.lastOrNull()?.takeIf { it.hidden }?.let {
            if (there(it.file)) try {
                show(it)
            } catch (_: Exception) { // there is another one in a moment
            } else if (place.trouble() == null) note(kept - it)
        }
    }

    private fun dropHalf() = half?.let {
        try {
            place.delete(it)
        } catch (_: Exception) { // gone already, or another time
        }
        if (gone(it)) note(half = null)
    }

    private fun show(new: Kept) {
        val file = try {
            place.show(new.file, new.name)
        } catch (e: Exception) { // some apps with folders cannot give a new name. Do not leave one more each time
            note(kept - new, new.file)
            dropHalf()
            throw e
        }
        note(kept.dropLast(1) + new.copy(file = file, name = named(file) ?: new.name, hidden = false))
    }

    private fun tidy() {
        val new = kept.last()
        note(kept.filter { old -> old == new || !gone(old.file) && named(old.file).let { it == null || it == old.name } })
        val sameDay = kept.filter { it != new && it.day == new.day && it.origin == new.origin }
        // Beside the older one it has got another name. Now it takes over that one's.
        val name = sameDay.filter(::remove).firstOrNull()?.name
        if (name != null) try {
            note(kept + new.copy(name = name)) // killed now, it can have either name. The next time forgets the wrong one
            val file = place.rename(new.file, name)
            note(kept.filter { it.file != new.file } + new.copy(file = file, name = named(file) ?: name))
        } catch (_: Exception) { // it is as good under the name that it has
            named(new.file)?.let { now -> note(kept.filter { it.file != new.file || it.name == now }) }
        }
        kept.distinctBy { it.file }.dropLast(KEEP).forEach(::remove)
    }

    /** Returns whether the file is gone. One that is not ours any more stays, and is forgotten. */
    private fun remove(old: Kept): Boolean {
        val gone = try {
            val same = sum(place.read(old.file)) == old.sum
            val name = named(old.file) ?: return false // another time
            (same && name == old.name).also { if (it) place.delete(old.file) }
        } catch (_: FileNotFoundException) {
            if (place.trouble() != null) return false
            false
        } catch (_: Exception) { // another time
            return false
        }
        note(kept - old)
        return gone
    }

    private fun named(file: String) = place.name(file)?.let(::oneLine)

    /** A card that is out takes its files along, and brings them back. */
    private fun gone(file: String) = !there(file) && place.trouble() == null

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

/**
 * Moves [file] here as [name]. [begun] is the copy that a killed app has left: half of one, or a whole one beside
 * [file], which goes last. [save] keeps the address of the new one until then.
 */
internal fun Place.move(file: File, name: String, begun: String?, save: (String?) -> Unit) {
    if (begun != null) try {
        delete(begun)
    } catch (_: Exception) { // one more file is better than none
    }
    val there = create(name)
    save(there)
    try {
        if (write(there, file) != sum(read(there))) throw IOException("The copy is not what was written")
        show(there, name)
    } catch (e: Exception) {
        delete(there)
        throw e
    }
    if (file.delete()) save(null)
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
