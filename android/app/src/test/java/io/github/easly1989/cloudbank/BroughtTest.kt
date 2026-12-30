package io.github.easly1989.cloudbank

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BroughtTest {
    @get:Rule val folder = TemporaryFolder()
    private val part by lazy { File(folder.root, "part") }
    private val brought by lazy { Brought(File(folder.root, "brought"), part) }

    private fun take(what: String, date: Long, size: Int = what.length) = "$what, and the next file".byteInputStream().let {
        brought.take(it, size.toLong(), date)
        it.readBytes().decodeToString()
    }

    @Test fun `one that is not decided yet stays beside the next, and the newest is offered`() {
        assertEquals("only its own bytes are read", ", and the next file", take("new", 1_800_000_000))
        take("old", 1_700_000_000)
        assertEquals("new", brought.newest?.readText())
        assertEquals("Android gives seconds", 1_800_000_000_000, brought.newest?.lastModified())
        assertEquals(listOf("new", "old"), brought.files().map(File::readText).sorted())
        take("new", 1_800_000_000_000)
        assertEquals("the same one again, in milliseconds", 2, brought.files().size)
    }

    @Test fun `half a file is none`() {
        take("cut off", 1_800_000_000, size = 1_000)
        assertNull(brought.newest)
        assertFalse(part.exists())
    }

    @Test fun `what has no place is read to its end`() {
        part.mkdirs() // no file can be written there
        assertEquals(", and the next file", take("new", 1_800_000_000))
        assertNull(brought.newest)
    }

    @Test fun `what a killed app has left is removed`() {
        part.writeText("half")
        brought.tidy()
        assertFalse(part.exists())
    }
}
