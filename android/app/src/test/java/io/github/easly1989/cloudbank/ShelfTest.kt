package io.github.easly1989.cloudbank

import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ShelfTest {
    @get:Rule val temp = TemporaryFolder()

    private lateinit var folder: File
    private lateinit var zip: File

    /** What the app has on its own disk, which outlives it. */
    private var lines = ""
    private var half: String? = null

    /** The step at which the app is killed. */
    private var dies = Int.MAX_VALUE
    private var steps = 0

    private class Killed : Error()

    private fun step() {
        if (++steps == dies) throw Killed()
    }

    @Before fun begin() {
        folder = temp.newFolder("backups")
        zip = temp.newFile("cloudbank.zip")
    }

    /** A folder that gives addresses by path and other names as Android does. */
    private open inner class Folder : Place {
        override fun create(name: String) = free("$name.part").also { step(); it.createNewFile(); step() }.path

        override fun write(file: String, from: File): String {
            val bytes = from.readBytes()
            File(file).writeBytes(bytes.copyOf(bytes.size / 2))
            step()
            File(file).writeBytes(bytes)
            step()
            return sum(from.inputStream())
        }

        override fun read(file: String) = File(file).takeIf { it.exists() }?.inputStream() ?: throw FileNotFoundException()

        override fun show(file: String, name: String) = rename(file, name)

        override fun rename(file: String, name: String): String {
            step()
            return free(name).also { File(file).renameTo(it); step() }.path
        }

        override fun name(file: String) = File(file).name

        override fun delete(file: String) {
            step()
            File(file).delete()
            step()
        }

        private fun free(name: String) = generateSequence(0) { it + 1 }
            .map { File(folder, if (it == 0) name else name.replace(".zip", " ($it).zip")) }.first { !it.exists() }
    }

    private fun shelf(place: Place = Folder()) = Shelf(place, lines.lines().mapNotNull(Kept::of), half) { kept, now ->
        step()
        lines = kept.joinToString("\n")
        half = now
    }

    private fun add(day: String, what: String, place: Place = Folder()) {
        zip.writeText(what)
        shelf(place).add(zip, day)
    }

    private fun files() = folder.listFiles()!!.associate { it.name to it.readText() }.toSortedMap()

    @Test fun `a day has one file and the newest seven stay`() {
        for (day in 10..18) add("2026-12-$day", "first of $day")
        add("2026-12-18", "second of 18")
        val want = (12..17).associate { "CloudBank-2026-12-$it.zip" to "first of $it" } + ("CloudBank-2026-12-18.zip" to "second of 18")
        assertEquals(want, files())
    }

    @Test fun `a clock that was wrong does not cost the newest`() {
        for (day in 1..7) add("2030-01-0$day", "$day")
        add("2026-12-18", "new")
        assertEquals("new", files()["CloudBank-2026-12-18.zip"])
        assertEquals(7, files().size)
        assertTrue(shelf().hasNewest())
    }

    @Test fun `a file that CloudBank did not make stays as it is`() {
        val foreign = listOf("CloudBank-2026-12-18.zip", "CloudBank-2020-01-01.zip").associateWith { "of somebody" }
        for ((name, text) in foreign) File(folder, name).writeText(text)
        for (day in 10..18) add("2026-12-$day", "$day")
        add("2026-12-18", "again")
        assertEquals("again", files()["CloudBank-2026-12-18 (1).zip"])
        // Another file under the name of ours.
        File(folder, "CloudBank-2026-12-12.zip").writeText("put here instead")
        File(folder, "CloudBank-2026-12-18 (1).zip").writeText("this too")
        add("2026-12-19", "19")
        add("2026-12-18", "third")
        val now = files()
        assertEquals("put here instead", now["CloudBank-2026-12-12.zip"])
        assertEquals("this too", now["CloudBank-2026-12-18 (1).zip"])
        assertEquals("third", now["CloudBank-2026-12-18 (2).zip"])
        for ((name, text) in foreign) assertEquals(text, now[name])
    }

    @Test fun `files from before a reinstall are not counted`() {
        for (day in 10..16) add("2026-12-$day", "old")
        lines = ""
        for (day in 16..22) add("2026-12-$day", "new")
        assertEquals(7, files().values.count { it == "old" })
        assertEquals(7, files().values.count { it == "new" })
    }

    @Test fun `a deleted file is not one of the seven, and the newest is missed`() {
        for (day in 10..16) add("2026-12-$day", "$day")
        for (day in 12..16) File(folder, "CloudBank-2026-12-$day.zip").delete()
        assertFalse(shelf().hasNewest())
        add("2026-12-17", "17")
        assertEquals(setOf("10", "11", "17"), files().values.toSet())
    }

    /** At every step at once, for a new day and for the same: some whole file is there, and the next backup puts all in order. */
    @Test fun `an app that is killed loses no file`() {
        for (day in listOf("2026-12-17", "2026-12-18")) {
            var at = 1
            do {
                folder.listFiles()!!.forEach(File::delete)
                lines = ""
                half = null
                dies = Int.MAX_VALUE
                for (d in 11..17) add("2026-12-$d", "$d")
                steps = 0
                dies = at++
                val killed = try {
                    add(day, "new")
                    false
                } catch (_: Killed) {
                    true
                }
                dies = Int.MAX_VALUE
                val left = files().filterKeys { it.endsWith(".zip") }.values
                assertTrue("$day, step $at: $left", left.containsAll((12..16).map { "$it" }) && ("17" in left || "new" in left))
                assertEquals("a broken file that looks good", emptyList<String>(), left.filter { it != "new" && it !in (11..17).map { "$it" } })
                add(day, "last")
                val now = files()
                assertEquals("$day, step $at: $now", "last", now.entries.single { it.value == "last" && day in it.key }.value)
                // Killed before it could write down the new name, it leaves an empty file, and does not know whose that is.
                val parts = now.filterKeys { it.endsWith(".part") }
                assertTrue("$day, step $at: $now", parts.values.all { it.isEmpty() } && now.size - parts.size in 7..8)
                assertTrue(shelf().hasNewest())
            } while (killed)
            assertTrue("no step was looked at", at > 8)
        }
    }

    @Test fun `a full or failing folder keeps what it has`() {
        add("2026-12-18", "good")
        for (broken in listOf(
            object : Folder() {
                override fun write(file: String, from: File) = super.write(file, from).also { throw IOException("full") }
            },
            object : Folder() { // it says that all is written, and has something else
                override fun write(file: String, from: File) = super.write(file, from).also { File(file).writeText("zeros") }
            },
            object : Folder() {
                override fun show(file: String, name: String) = throw UnsupportedOperationException()
            },
        )) {
            assertTrue(runCatching { add("2026-12-18", "bad", broken) }.isFailure)
            assertEquals(mapOf("CloudBank-2026-12-18.zip" to "good"), files())
            assertTrue(shelf().hasNewest())
        }
    }

    @Test fun aBackupIsNotedOnOneLineWhateverItsNameAndAddress() {
        val kept = Kept("content://a/b\tc", "CloudBank-2026-12-24\t(1).zip", "2026-12-24", "aa", hidden = true)
        val line = "$kept"
        assertEquals(1, line.lines().size)
        assertEquals(kept.copy(name = "CloudBank-2026-12-24 (1).zip"), Kept.of(line))
        assertEquals("CloudBank-2026-12-24.zip", backupName("2026-12-24"))
        assertEquals("nothing noted yet", null, Kept.of(""))
    }
}
