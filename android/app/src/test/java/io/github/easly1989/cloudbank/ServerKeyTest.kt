package io.github.easly1989.cloudbank

import java.io.File
import java.security.UnrecoverableKeyException
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ServerKeyTest {
    @get:Rule val folder = TemporaryFolder()
    private val file by lazy { File(folder.root, "server-key") }

    /** What the Keystore holds. */
    private var wrapping: SecretKey? = null
    private lateinit var first: String

    private fun key(load: () -> SecretKey? = { wrapping }) = serverKey(folder.root, load) {
        SecretKeySpec(ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }, "AES").also { wrapping = it }
    }

    @Before fun firstStart() {
        first = key()
    }

    private fun assertReplaced(load: () -> SecretKey? = { wrapping }) {
        val old = file.readBytes()
        val second = key(load)
        assertNotEquals(first, second)
        assertEquals(second, key())
        assertArrayEquals(old, unreadable(folder.root).readBytes())
    }

    @Test fun `the key stays the same`() {
        assertEquals(first, key())
        assertFalse(unreadable(folder.root).exists())
    }

    @Test fun `a file cut short gives a new key`() {
        for (size in listOf(20, 12, 0)) {
            first = key()
            file.writeBytes(file.readBytes().copyOf(size))
            assertReplaced()
        }
    }

    @Test fun `a file from another phone gives a new key`() = assertReplaced { null }

    @Test fun `a file for another Keystore key gives a new key`() =
        assertReplaced { SecretKeySpec(ByteArray(32), "AES") }

    @Test fun `a Keystore entry that is broken for good gives a new key`() =
        assertReplaced { throw UnrecoverableKeyException("invalidated") }

    @Test fun `an error that may pass keeps the key`() {
        assertThrows(UnrecoverableKeyException::class.java) {
            key { throw UnrecoverableKeyException("busy").apply { initCause(Exception("system error")) } }
        }
        assertEquals(first, key())
        assertFalse(unreadable(folder.root).exists())
    }
}
