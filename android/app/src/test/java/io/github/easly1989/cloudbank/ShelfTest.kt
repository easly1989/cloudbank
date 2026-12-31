package io.github.easly1989.cloudbank

import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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

    /** Where the files with an id are: Android's own list, which knows each one under any name. Null for a folder whose addresses are paths. */
    private var ids: MutableMap<String, File>? = mutableMapOf()

    private fun at(file: String) = ids?.let { it[file] ?: File(folder, "gone") } ?: File(file)

    /** What a person does in the phone's app for files. */
    private fun move(from: String, to: File) {
        val old = File(folder, from)
        assertTrue(old.renameTo(to))
        ids?.entries?.filter { it.value == old }?.forEach { it.setValue(to) }
    }

    /** Gives other names as Android does. */
    private open inner class Folder : Place {
        override fun create(name: String): String {
            val file = free("$name.part")
            step()
            file.createNewFile()
            val address = ids?.let { all -> "${all.size}".also { all[it] = file } } ?: file.path
            step()
            return address
        }

        override fun write(file: String, from: File): String {
            val bytes = from.readBytes()
            at(file).writeBytes(bytes.copyOf(bytes.size / 2))
            step()
            at(file).writeBytes(bytes)
            step()
            return sum(from.inputStream())
        }

        override fun read(file: String) = at(file).takeIf { it.exists() }?.inputStream() ?: throw FileNotFoundException()

        override fun show(file: String, name: String) = rename(file, name)

        override fun rename(file: String, name: String): String {
            step()
            val to = free(name)
            at(file).renameTo(to)
            ids?.set(file, to)
            step()
            return if (ids == null) to.path else file
        }

        override fun name(file: String): String? = at(file).run { if (parentFile == folder) name else path }

        override fun delete(file: String) {
            step()
            at(file).delete()
            step()
        }

        override fun trouble(): String? = null

        private fun free(name: String) = generateSequence(0) { it + 1 }
            .map { File(folder, if (it == 0) name else name.replace(".zip", " ($it).zip")) }.first { !it.exists() }
    }

    private fun shelf(place: Place = Folder()) = Shelf(place, lines.lines().mapNotNull(Kept::of), half) { kept, now ->
        step()
        lines = kept.joinToString("\n")
        half = now
    }

    private fun add(day: String, what: String, place: Place = Folder(), origin: String = "") {
        zip.writeText(what)
        shelf(place).add(zip, day, origin)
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

    @Test fun `a file that the person renamed or moved is theirs, and not one of the seven`() {
        for (byPath in listOf(false, true)) {
            folder.listFiles()!!.forEach(File::delete)
            lines = ""
            ids = if (byPath) null else mutableMapOf()
            val away = temp.newFolder()
            for (day in 10..16) add("2026-12-$day", "$day")
            move("CloudBank-2026-12-16.zip", File(folder, "before cleanup.zip"))
            move("CloudBank-2026-12-12.zip", File(away, "CloudBank-2026-12-12.zip"))
            add("2026-12-16", "second of 16")
            assertEquals("16", files()["before cleanup.zip"])
            assertEquals("the other five stay", setOf("10", "11", "13", "14", "15", "16", "second of 16"), files().values.toSet())
            for (day in 17..25) add("2026-12-$day", "$day")
            assertEquals("16", files()["before cleanup.zip"])
            assertEquals("12", File(away, "CloudBank-2026-12-12.zip").readText())
            assertEquals((19..25).map { "$it" } + "16", files().values.sortedBy { if (it == "16") "z" else it })
        }
    }

    @Test fun `the file from before a restore stays beside the ones after it`() {
        for (day in 11..16) add("2026-12-$day", "$day", origin = "A")
        add("2026-12-17", "before", origin = "A")
        add("2026-12-17", "after", origin = "B")
        add("2026-12-17", "later", origin = "B")
        assertEquals("before", files()["CloudBank-2026-12-17.zip"])
        assertEquals("later", files()["CloudBank-2026-12-17 (1).zip"])
        assertEquals("still seven", setOf("12", "13", "14", "15", "16", "before", "later"), files().values.toSet())
        for (day in 18..23) add("2026-12-$day", "$day", origin = "B")
        assertEquals((18..23).map { "$it" } + "later", files().values.toList().sorted())
    }

    @Test fun `half a file goes before anything new is written`() {
        add("2026-12-17", "good")
        dies = steps + 4 // while it writes
        assertTrue(runCatching { add("2026-12-18", "new") }.exceptionOrNull() is Killed)
        dies = Int.MAX_VALUE
        assertEquals(2, files().size)
        shelf().repair()
        assertEquals(mapOf("CloudBank-2026-12-17.zip" to "good"), files())
    }

    /** The app of a folder answers after minutes, when the same folder was chosen once more and has newer files. */
    @Test fun `a late answer changes nothing in what came after`() {
        for (day in 10..16) add("2026-12-$day", "$day")
        val line = Line("stuck")
        val (stuck, answers, over) = List(3) { CountDownLatch(1) }
        val slow = object : Folder() {
            override fun write(file: String, from: File) = super.write(file, from).also {
                stuck.countDown()
                answers.await()
            }
        }
        zip.writeText("late")
        val shelf = Shelf(slow, lines.lines().mapNotNull(Kept::of), half) { kept, now ->
            line.note {
                lines = kept.joinToString("\n")
                half = now
            }
        }
        line.run({ shelf.add(zip, "2026-12-17", "") }, over::countDown)
        stuck.await()
        line.leave()
        for (day in 17..18) add("2026-12-$day", "new $day")
        val (seen, noted) = files() to lines
        answers.countDown()
        assertTrue("the end of the task was not told", over.await(5, TimeUnit.SECONDS))
        assertEquals(seen, files())
        assertEquals(noted, lines)
        assertEquals((12..16).map { "$it" } + listOf("new 17", "new 18"), files().values.toList())
    }

    @Test fun `a late answer leaves the file of the same folder chosen again`() {
        ids = null
        val line = Line("stuck")
        val (stuck, answers, over) = List(3) { CountDownLatch(1) }
        val slow = object : Folder() {
            override fun write(file: String, from: File) = super.write(file, from).also {
                stuck.countDown()
                answers.await()
            }
        }
        zip.writeText("late")
        val shelf = Shelf(slow, emptyList(), null) { kept, now ->
            line.note {
                lines = kept.joinToString("\n")
                half = now
            }
        }
        line.run({ shelf.add(zip, "2026-12-18", "") }, over::countDown)
        stuck.await()
        line.leave()
        add("2026-12-18", "new", object : Folder() {
            override fun write(file: String, from: File) = super.write(file, from).also {
                answers.countDown()
                assertTrue("the end of the task was not told", over.await(5, TimeUnit.SECONDS))
            }
        })
        assertEquals(mapOf("CloudBank-2026-12-18.zip" to "new"), files())
    }

    @Test fun `a card that is pulled out leaves nothing behind when it is back`() {
        for (day in 10..16) add("2026-12-$day", "$day")
        // Out while the file is written, on its way to its name, and when the older ones have their turn. Or the app is killed too.
        for ((day, at) in listOf(17 to "write", 18 to "show", 19 to "shown", 20 to "killed")) {
            val card = object : Folder() {
                var out = false
                private fun <T> pull(now: String, then: () -> T): T {
                    if (now == at) out = true
                    return if (out) throw FileNotFoundException() else then()
                }
                override fun write(file: String, from: File) = super.write(file, from).also { pull("write") {} }
                override fun read(file: String) = pull("") { super.read(file) }
                override fun show(file: String, name: String): String {
                    if (at == "killed" && !out) throw Error().also { out = true }
                    return pull("show") { super.show(file, name) }.also { if (at == "shown") out = true }
                }
                override fun rename(file: String, name: String) = pull("") { super.rename(file, name) }
                override fun name(file: String) = if (out) null else super.name(file)
                override fun delete(file: String) = pull("") { super.delete(file) }
                override fun trouble() = if (out) "card" else null
            }
            runCatching { add("2026-12-$day", "$day", card) }
            assertTrue(card.out)
            shelf(card).repair() // the next check, with the card still out
            assertFalse(shelf(card).hasNewest())
            add("2026-12-$day", "$day again")
            assertEquals((day - 6..day).associate { "CloudBank-2026-12-$it.zip" to if (it > 16) "$it again" else "$it" }, files())
        }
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
    @Test fun `a file that is noted twice counts once`() {
        ids = null
        for (day in 11..17) add("2026-12-$day", "$day")
        var renamed = false
        val killed = object : Folder() {
            override fun rename(file: String, name: String): String {
                if (" (" !in File(file).name) return super.rename(file, name)
                super.rename(file, name)
                renamed = true
                throw Killed()
            }
        }
        runCatching { add("2026-12-17", "new", killed) }
        assertTrue(renamed)
        add("2026-12-17", "new")
        assertTrue("${files()}", files().values.containsAll((12..16).map { "$it" } + "11" + "new"))
    }

    @Test fun `an app that is killed loses no file`() {
        for ((day, byPath) in listOf("2026-12-17", "2026-12-18").flatMap { listOf(it to true, it to false) }) {
            var at = 1
            do {
                folder.listFiles()!!.forEach(File::delete)
                ids = if (byPath) null else mutableMapOf()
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
                // Where an address is a path, it does not know a file any more that got a new name just before.
                assertTrue("$day, by path: $byPath, step $at: $now", parts.values.all { it.isEmpty() } && now.size - parts.size in 7..if (byPath) 8 else 7)
                assertTrue(shelf().hasNewest())
            } while (killed)
            assertTrue("no step was looked at", at > 8)
        }
    }

    /** At every step at once: the next start ends the move, and nothing stays beside the file. */
    @Test fun `a move of an app that is killed is ended by the next`() {
        var at = 1
        do {
            folder.listFiles()!!.forEach(File::delete)
            val old = temp.newFile().apply { writeText("old") }
            var begun: String? = null
            fun move() = Folder().move(old, "CloudBank-2026-12-18.zip", begun) {
                step()
                begun = it
            }
            steps = 0
            dies = at++
            val killed = try {
                move()
                false
            } catch (_: Killed) {
                true
            }
            dies = Int.MAX_VALUE
            if (old.exists()) move()
            // Killed before it could write down the address, it leaves an empty file.
            assertEquals("step $at", mapOf("CloudBank-2026-12-18.zip" to "old"), files().filterValues { it.isNotEmpty() })
            assertFalse(old.exists())
        } while (killed)
        assertTrue("no step was looked at", at > 8)
    }

    @Test fun `a full or failing folder keeps what it has`() {
        add("2026-12-18", "good")
        for (broken in listOf(
            object : Folder() {
                override fun write(file: String, from: File) = super.write(file, from).also { throw IOException("full") }
            },
            object : Folder() { // it says that all is written, and has something else
                override fun write(file: String, from: File) = super.write(file, from).also { at(file).writeText("zeros") }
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
        val kept = Kept("content://a/b\tc", "CloudBank-2026-12-24\t(1).zip", "2026-12-24", "aa", "B", hidden = true)
        val line = "$kept"
        assertEquals(1, line.lines().size)
        assertEquals(kept.copy(name = "CloudBank-2026-12-24 (1).zip"), Kept.of(line))
        assertEquals("CloudBank-2026-12-24.zip", backupName("2026-12-24"))
        assertEquals("nothing noted yet", null, Kept.of(""))
    }
}
