package io.github.easly1989.cloudbank.proof

import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** On Android too: writing down a folder itself is not the same there as on this computer. */
class FolderTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun `a text takes the place of the one before and goes`() = runBlocking {
        val place = File(temporary.root, "new")
        val folder = Folder(place)
        assertNull(folder.read("draft"))
        folder.write("draft", "first")
        folder.write("draft", "Perché")
        assertEquals("Perché", Folder(place).read("draft"))
        folder.write("draft", null)
        assertNull(folder.read("draft"))
        assertEquals(emptyList<String>(), place.list()!!.toList())
    }
}
