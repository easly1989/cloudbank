package io.github.easly1989.cloudbank

import java.io.File
import java.security.ProviderException
import java.security.SecureRandom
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

    /** What the Keystore holds, and whether it works. */
    private var wrapping: SecretKey? = null
    private var down = false
    private lateinit var first: String

    private fun works() {
        if (down) throw ProviderException("down")
    }

    private fun key(load: () -> SecretKey? = { works(); wrapping }) = serverKey(
        folder.root,
        load,
        create = {
            // As Android does: the old key goes first.
            wrapping = null
            works()
            SecretKeySpec(ByteArray(32).also(SecureRandom()::nextBytes), "AES").also { wrapping = it }
        },
        check = ::works,
    )

    @Before fun firstStart() {
        first = key()
    }

    private fun assertKept() {
        assertEquals(first, key())
        assertFalse(unreadable(folder.root).exists())
    }

    private fun assertReplaced(load: () -> SecretKey? = { wrapping }) {
        val old = file.readBytes()
        val second = key(load)
        assertNotEquals(first, second)
        assertEquals(second, key())
        assertArrayEquals(old, unreadable(folder.root).readBytes())
    }

    @Test fun `the key stays the same`() = assertKept()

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

    @Test fun `an entry that fails while the Keystore works gives a new key`() =
        assertReplaced { throw UnrecoverableKeyException("invalid key blob") }

    @Test fun `an error that passes keeps the key`() {
        val answers = ArrayDeque(listOf(null, wrapping))
        assertEquals(first, key { answers.removeFirst() })
        assertKept()
    }

    @Test fun `while the Keystore is down nothing changes`() {
        down = true
        assertThrows(ProviderException::class.java) { key() }
        // Android 10 and 11 say then that there is no key.
        assertThrows(ProviderException::class.java) { key { null } }
        down = false
        assertKept()
    }

    @Test fun `the old file stays until there is a new key`() {
        val old = file.readBytes()
        assertThrows(ProviderException::class.java) {
            serverKey(folder.root, { null }, create = { throw ProviderException("down") }, check = {})
        }
        assertArrayEquals(old, file.readBytes())
        assertFalse(unreadable(folder.root).exists())
    }
}
