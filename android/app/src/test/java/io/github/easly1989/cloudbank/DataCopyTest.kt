package io.github.easly1989.cloudbank

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.zip.ZipInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DataCopyTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = "0123456789abcdef".repeat(2)

    private fun put(vararg names: String) = names.forEach {
        File(folder.root, it).run {
            parentFile!!.mkdirs()
            writeText(it)
        }
    }

    /** What is in the copy, by name. Each file of these tests has its own path in it. */
    private fun copy(): Map<String, String> {
        val out = ByteArrayOutputStream()
        packData(folder.root, "3.22.0", out)
        val zip = ZipInputStream(out.toByteArray().inputStream())
        return generateSequence { zip.nextEntry }.associate { it.name to zip.readBytes().decodeToString() }
    }

    @Test fun `the copy has the data with its last changes and nothing else`() {
        put("cloudbank.db", "cloudbank.db-wal", "cloudbank.db-shm", "attachments/1/$key", "attachments/20/$key")
        put("server-key", "cloudbank.lock", "cloudbank.db-journal", "backup/cloudbank.zip", "backup/work/cloudbank.db", "restore/done")
        // The server refuses the whole file for one of these.
        put("attachments/note.txt", "attachments/01/$key", "attachments/1/$key.tmp", "attachments/2/${key.uppercase()}", "attachments/x/$key")
        put("attachments/1/sub/$key")
        val copy = copy()
        val same = listOf("cloudbank.db", "cloudbank.db-wal", "attachments/1/$key", "attachments/20/$key")
        assertEquals((same + "manifest.json").toSet(), copy.keys)
        for (name in same) assertEquals(name, copy[name])
        val manifest = Regex("""\{"format":1,"raw":true,"version":"3.22.0","createdAt":"(.*)"}""").matchEntire(copy.getValue("manifest.json"))
        Instant.parse(manifest!!.groupValues[1])
    }

    @Test fun `half way through a restore the copy has what was there before it`() {
        put("cloudbank.db", "cloudbank.db-wal", "attachments/1/$key", "restore/new/cloudbank.db")
        assertFalse("it is only being checked", restoring(folder.root))
        assertEquals(2, patience(folder.root))
        put("restore/apply-1")
        assertTrue(restoring(folder.root))
        assertEquals(10, patience(folder.root))
        assertEquals("nothing is aside yet", "cloudbank.db", copy()["cloudbank.db"])

        put("restore/old-part/cloudbank.db-wal", "restore/old-part/attachments/2/$key")
        assertEquals(
            mapOf("cloudbank.db" to "cloudbank.db", "cloudbank.db-wal" to "restore/old-part/cloudbank.db-wal", "attachments/2/$key" to "restore/old-part/attachments/2/$key"),
            copy() - "manifest.json",
        )

        File(folder.root, "restore/old-part").deleteRecursively() // it gets the name "old" when all is in it
        put("restore/old/cloudbank.db", "restore/old/cloudbank.db-wal", "restore/old/attachments/2/$key")
        assertEquals(
            mapOf("cloudbank.db" to "restore/old/cloudbank.db", "cloudbank.db-wal" to "restore/old/cloudbank.db-wal", "attachments/2/$key" to "restore/old/attachments/2/$key"),
            copy() - "manifest.json",
        )

        File(folder.root, "restore/apply-1").renameTo(File(folder.root, "restore/done"))
        assertFalse(restoring(folder.root))
        assertEquals("the restore is over", "cloudbank.db", copy()["cloudbank.db"])
    }

    @Test fun `data that changes while it is copied gives no copy`() {
        for (name in listOf("cloudbank.db", "cloudbank.db-wal")) {
            put("cloudbank.db")
            val out = object : ByteArrayOutputStream() {
                override fun write(bytes: ByteArray, from: Int, size: Int) {
                    super.write(bytes, from, size)
                    File(folder.root, name).appendText("x")
                }
            }
            assertThrows(name, IOException::class.java) { packData(folder.root, "3.22.0", out) }
        }
    }

    @Test fun `without a database there is nothing to save`() {
        assertFalse(hasData(folder.root))
        put("attachments/1/$key", "restore/apply-0", "restore/old/cloudbank.db-wal", "cloudbank.db")
        assertFalse("the new one is not the person's data yet", hasData(folder.root))
        val out = ByteArrayOutputStream()
        assertThrows(IOException::class.java) { packData(folder.root, "3.22.0", out) }
        assertEquals(0, out.size())
        put("restore/old/cloudbank.db")
        assertTrue(hasData(folder.root))
        File(folder.root, "restore/old/cloudbank.db").writeText("")
        assertFalse("a full phone leaves an empty one at the first start", hasData(folder.root))
    }
}
