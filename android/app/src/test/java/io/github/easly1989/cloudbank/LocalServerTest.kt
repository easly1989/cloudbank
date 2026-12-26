package io.github.easly1989.cloudbank

import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.TimeZone
import java.util.concurrent.CompletableFuture
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LocalServerTest {
    @get:Rule val folder = TemporaryFolder()
    private val starts by lazy { File(folder.root, "starts") }
    private lateinit var server: LocalServer

    private fun server(how: String): LocalServer {
        val java = File(System.getProperty("java.home"), "bin/java").path
        return LocalServer(
            command = listOf(java, "-cp", System.getProperty("java.class.path"), "io.github.easly1989.cloudbank.StandInKt"),
            portFile = File(folder.root, "port"),
            settings = { mapOf("STAND_IN" to how, "STARTS" to starts.path) },
            log = {},
            retryMillis = 1,
            stopSeconds = 2,
        ).also { server = it }
    }

    /** The secret, the address and the time zone that each start was given. */
    private fun starts() = starts.readLines().map { it.split(" ") }

    private fun get(running: Running, path: String, secret: String = running.secret): Int? = try {
        val call = URL(running.url + path).openConnection() as HttpURLConnection
        call.setRequestProperty("Cookie", "cb_app=$secret")
        call.responseCode
    } catch (_: IOException) {
        null
    }

    /** Waits for the server that takes the place of [old]. */
    private fun next(old: Running): Running {
        repeat(200) {
            val now = server.start("test")
            if (now !== old) return now
            Thread.sleep(50)
        }
        throw AssertionError("no new server")
    }

    @After fun stop() = server.stop("test")

    @Test fun `starts a server on the port of the last time`() {
        val first = server("works").start("test")
        assertEquals(200, get(first, "/"))
        assertEquals(43, first.secret.length)
        server.stop("test")
        val second = server.start("test")
        assertEquals(first.url, second.url)
        assertEquals(listOf("127.0.0.1:0", first.url.removePrefix("http://")), starts().map { it[1] })
    }

    @Test fun `follows the server to another port when its own is taken`() {
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { other ->
            File(folder.root, "port").writeText("${other.localPort}")
            val running = server("works").start("test")
            assertNotEquals("http://127.0.0.1:${other.localPort}", running.url)
            assertEquals(200, get(running, "/"))
        }
    }

    @Test fun `each start takes the time zone of that moment`() {
        val usual = TimeZone.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("Europe/Rome"))
            val first = server("works").start("test")
            TimeZone.setDefault(TimeZone.getTimeZone("Asia/Tokyo"))
            assertSame(first, server.start("test"))
            server.stop("test")
            server.start("test")
            assertEquals(listOf("Europe/Rome", "Asia/Tokyo"), starts().map { it[2] })
        } finally {
            TimeZone.setDefault(usual)
        }
    }

    @Test fun `two starts at once give one server`() {
        server("works")
        val both = List(2) { CompletableFuture.supplyAsync { server.start("test") } }.map { it.get() }
        assertSame(both[0], both[1])
        assertEquals(1, starts().size)
    }

    @Test fun `a server that dies starts again with a new secret`() {
        val first = server("works").start("test")
        get(first, "/die")
        val second = next(first)
        assertNotEquals(first.secret, second.secret)
        assertEquals(200, get(second, "/"))
        assertEquals(403, get(second, "/", first.secret))
    }

    @Test fun `a server that lives but fails its check is replaced`() {
        val first = server("works").start("test")
        get(first, "/hang")
        val second = server.start("test")
        assertNotEquals(first.secret, second.secret)
        assertEquals(200, get(second, "/"))
    }

    @Test fun `gives up on a server that keeps dying until asked again`() {
        server("exit 1")
        assertThrows(IOException::class.java) { server.start("test") }
        assertEquals(5, starts().size)
        assertThrows(IOException::class.java) { server.start("test") }
        assertEquals(10, starts().size)
    }

    @Test fun `tries again while another server uses the data`() {
        assertThrows(IOException::class.java) { server("exit 3").start("test") }
        assertEquals(5, starts().size)
    }

    @Test fun `does not repeat a start with bad values`() {
        assertThrows(IOException::class.java) { server("exit 2").start("test") }
        assertEquals(1, starts().size)
    }

    @Test fun `keeps the log without the secret`() {
        assertThrows(IOException::class.java) { server("exit 2").start("test") }
        // The line comes from another thread.
        repeat(100) { if (server.lastLines().size < 2) Thread.sleep(50) }
        val log = server.lastLines().joinToString("\n")
        assertTrue(log, "starting with [secret]" in log)
        assertFalse(starts()[0][0] in log)
    }

    @Test fun `stops only when nobody uses it any more`() {
        val running = server("works").start("test")
        assertSame(running, server.start("job"))
        server.stop("job")
        assertEquals(200, get(running, "/"))
        server.stop("test")
        assertEquals(null, get(running, "/"))
        assertTrue(server.lastLines().toString(), server.lastLines().any { it == "The server stopped (0)" })
    }

    @Test fun `stops a server that is not ready yet or does not listen`() {
        for (how in listOf("never ready", "deaf")) {
            server(how)
            starts.delete()
            val start = CompletableFuture.supplyAsync { runCatching { server.start("test") } }
            while (!starts.exists()) Thread.sleep(20)
            val began = System.nanoTime()
            server.stop("test")
            assertTrue(start.get().isFailure)
            assertTrue(System.nanoTime() - began < 10_000_000_000)
        }
    }

    @Test fun `says when the program is missing`() {
        server = LocalServer(listOf("no-such-program"), File(folder.root, "port"), { emptyMap() }, {})
        assertThrows(IOException::class.java) { server.start("test") }
        assertTrue(server.lastLines().isNotEmpty())
    }
}
