package io.github.easly1989.cloudbank

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URL
import java.util.Optional
import java.util.TimeZone
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotSame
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
    private lateinit var how: String
    private val savedPorts = mutableListOf<Int>()
    private var killed = 0

    private fun server(how: String, log: (String) -> Unit = {}): LocalServer {
        this.how = how
        val java = File(System.getProperty("java.home"), "bin/java").path
        return LocalServer(
            command = listOf(java, "-cp", System.getProperty("java.class.path"), "io.github.easly1989.cloudbank.StandInKt"),
            portFile = File(folder.root, "port"),
            // Only finds it: here the server opens it itself.
            holdPort = { saved -> savedPorts += saved; if (saved != 0) saved else ServerSocket(0).use { it.localPort } },
            settings = { mapOf("STAND_IN" to this.how, "STARTS" to starts.path) },
            log = log,
            kill = { if (it.isAlive) killed++; it.destroyForcibly() },
            retryMillis = 1,
            stopSeconds = 1,
        ).also { server = it }
    }

    /** The secret, the address and the time zone that each start was given. */
    /** The server's log comes from another thread, a little after the server has ended. */
    private fun assertLogged(words: String) {
        val end = System.nanoTime() + 5_000_000_000
        while (server.lastLines().none { words in it } && System.nanoTime() < end) Thread.sleep(20)
        assertTrue(server.lastLines().toString(), server.lastLines().any { words in it })
    }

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

    @Test fun `a new app asks for the port of the last time`() {
        val first = server("works").start("test")
        assertEquals(200, get(first, "/"))
        assertEquals(43, first.secret.length)
        server.stop("test")
        assertEquals("the port is held only once", first.url, server.start("test").url)
        server.stop("test")
        val second = server("works").start("test")
        assertNotEquals(first.secret, second.secret)
        assertEquals(listOf(0, URL(first.url).port), savedPorts)
        assertEquals(List(3) { first.url.removePrefix("http://") }, starts().map { it[1] })
    }

    @Test fun `a server on another port than the held one is not used`() {
        assertThrows(IOException::class.java) { server("elsewhere").start("test") }
        assertEquals(5, starts().size)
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

    @Test fun `a server that dies starts again at the same address with a new secret`() {
        val first = server("works").start("test")
        get(first, "/die")
        val second = next(first)
        assertEquals(first.url, second.url)
        assertNotEquals(first.secret, second.secret)
        assertEquals(200, get(second, "/"))
        assertEquals(403, get(second, "/", first.secret))
    }

    @Test fun `says when another server has taken the place of a dead one`() {
        val told = LinkedBlockingQueue<Optional<Running>>()
        val first = server("works").apply { onChange = { told += Optional.ofNullable(it) } }.start("test")
        assertTrue("not at the first start", told.isEmpty())
        get(first, "/die")
        val second = told.poll(20, TimeUnit.SECONDS)?.get()
        assertNotSame(first, second)
        assertSame(second, server.start("test"))
    }

    @Test fun `says when no other server will take the place of a dead one`() {
        val told = LinkedBlockingQueue<Optional<Running>>()
        val first = server("works").apply { onChange = { told += Optional.ofNullable(it) } }.start("test")
        how = "exit 1"
        get(first, "/die")
        assertEquals(Optional.empty<Running>(), told.poll(20, TimeUnit.SECONDS))
        assertEquals("nobody asked for more", 5, starts().size)
    }

    @Test fun `asks the server to catch up with its secret`() {
        val running = server("works").start("test")
        running.catchUp()
        assertThrows(IOException::class.java) { Running(running.url, "wrong").catchUp() }
    }

    @Test fun `asks what the reminder says, and tells that it was seen`() {
        val running = server("works").start("test")
        assertEquals("due", running.post("/api/v1/app/reminders"))
        assertEquals(null, running.post("/api/v1/app/reminders/seen", "up to 7"))
        assertThrows(IOException::class.java) { running.post("/api/v1/app/reminders/seen", "up to 8") }
    }

    @Test fun `the server looks at a backup and says what it is, also when it is of no use`() {
        val running = server("works").start("test")
        val file = folder.newFile().apply { writeText("half") }
        assertEquals(422 to "damaged", running.check(file))
        file.writeText("a zip")
        assertEquals(200 to "a backup", running.check(file))
        server.stop("test")
        assertThrows(IOException::class.java) { running.check(file) }
    }

    @Test fun `a file is copied whole or not at all`() {
        val running = server("works").start("test")
        val out = ByteArrayOutputStream()
        assertEquals("text/x", running.copy("/file") { out })
        assertEquals("a file", "$out")
        for (path in listOf("/half", "/pieces", "/die")) {
            assertThrows(path, IOException::class.java) { running.copy(path) { ByteArrayOutputStream() } }
        }
    }

    @Test fun `what is no file does not touch the place for it`() {
        val running = server("works").start("test")
        for ((one, path) in listOf(Running(running.url, "wrong") to "/file", running to "/away")) {
            assertThrows(IOException::class.java) { one.copy(path) { throw AssertionError("opened for $path") } }
        }
    }

    @Test fun `a crash with the code of bad start values starts again`() {
        val first = server("works").start("test")
        get(first, "/panic")
        assertEquals(200, get(next(first), "/"))
    }

    @Test fun `another program on the port of a dead server is not taken for it`() {
        // While the log waits, the watcher has not seen the death, as after a freeze.
        val died = CountDownLatch(1)
        val seen = CountDownLatch(1)
        val first = server("works") {
            if (it.startsWith("The server stopped")) {
                died.countDown()
                seen.await()
            }
        }.start("test")
        get(first, "/die")
        died.await() // its port is free a moment before the process counts as dead
        val asked = AtomicInteger()
        ServerSocket(URL(first.url).port, 50, InetAddress.getByName("127.0.0.1")).use { other ->
            thread {
                try {
                    while (true) other.accept().use {
                        asked.incrementAndGet()
                        it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    }
                } catch (_: IOException) {
                }
            }
            assertThrows(StillStarting::class.java) { server.start("test", 500) }
        }
        seen.countDown()
        assertEquals(200, get(server.start("test"), "/"))
        assertEquals(0, asked.get())
    }

    @Test fun `a slow start goes on when the caller stops waiting`() {
        server("slow")
        assertThrows(StillStarting::class.java) { server.start("test", 500) }
        assertEquals(200, get(server.start("test"), "/"))
        assertEquals(1, starts().size)
    }

    @Test fun `a slow start that nobody waits for ends by itself`() {
        server("slow")
        assertThrows(StillStarting::class.java) { server.start("test", 500) }
        server.stop("test")
        // The first one still starts, only to stop: this has to be another.
        val second = server.start("test")
        Thread.sleep(500)
        assertEquals(200, get(second, "/"))
        assertEquals(2, starts().size)
        assertLogged("The server stopped (0)")
    }

    @Test fun `a server that lives but fails its check is replaced`() {
        val first = server("works").start("test")
        get(first, "/hang")
        val second = server.start("test")
        assertNotSame(first, second)
        assertEquals(200, get(second, "/"))
    }

    @Test fun `a server that hangs is replaced when asked, and one that works is not`() {
        server("stuck")
        assertThrows(StillStarting::class.java) { server.start("test", 1_000) }
        how = "works"
        server.dropUnready()
        assertEquals("the one that hangs may not hear anything else", 1, killed)
        val second = server.start("test")
        server.dropUnready()
        assertEquals(200, get(second, "/"))
        assertSame(second, server.start("test"))
        assertEquals(2, starts().size)
    }

    @Test fun `no server runs while something else has the data`() {
        for (before in listOf("works", "stuck", "exit 1")) {
            starts.delete()
            val seen = server(before)
            val old = try {
                seen.start("test", 2_000)
            } catch (_: IOException) {
                null
            }
            var count = 0
            seen.withoutServer {
                count = starts().size // not before: the last one may only just have begun
                assertEquals(before, null, old?.let { get(it, "/") })
                if (before == "stuck") assertEquals(1, killed)
                how = "works"
                assertThrows(IOException::class.java) { seen.start("test", 5_000) }
                assertThrows(IOException::class.java) { seen.withoutServer {} }
                Thread.sleep(300)
                assertEquals("$before: one has started", count, starts().size)
            }
            Thread.sleep(300)
            assertEquals("$before: nobody asked for one", count, starts().size)
            assertEquals(before, 200, get(seen.start("test"), "/"))
            seen.stop("test")
        }
    }

    @Test fun `the data is left alone while a server that is not ours has it`() {
        assertThrows(IOException::class.java) { server("exit 3").start("test") }
        assertThrows(IOException::class.java) { server.withoutServer { throw AssertionError("it was used") } }
        how = "works"
        server.start("test")
        server.withoutServer {}
    }

    @Test fun `gives up on a server that keeps dying until asked again`() {
        server("exit 1")
        assertThrows(IOException::class.java) { server.start("test") }
        assertEquals(5, starts().size)
        assertThrows(IOException::class.java) { server.start("test") }
        assertEquals(10, starts().size)
    }

    @Test fun `what asks only for the one that is kept alive starts no other`() {
        val first = server("works").start("test")
        assertSame(first, server.start("test", anew = false))
        get(first, "/die")
        val second = server.start("test", anew = false)
        assertNotSame("the next one is on its way", first, second)
        val told = CountDownLatch(1)
        server.onChange = { if (it == null) told.countDown() }
        how = "exit 1"
        get(second, "/die")
        told.await()
        val count = starts().size
        assertThrows(IOException::class.java) { server.start("test", anew = false) }
        Thread.sleep(300)
        assertEquals(count, starts().size)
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
        assertLogged("starting with [secret]")
        assertFalse(starts()[0][0] in server.lastLines().joinToString("\n"))
    }

    @Test fun `stops only when nobody uses it any more`() {
        val running = server("works").start("test")
        assertSame(running, server.start("job"))
        server.stop("job")
        assertEquals(200, get(running, "/"))
        server.stop("test")
        assertEquals(null, get(running, "/"))
        assertLogged("The server stopped (0)")
    }

    @Test fun `stops a server that does not listen`() {
        val running = server("deaf").start("test")
        server.stop("test")
        assertEquals(null, get(running, "/"))
    }

    @Test fun `says when the program is missing`() {
        server = LocalServer(listOf("no-such-program"), File(folder.root, "port"), { 1 }, { emptyMap() }, {}, {})
        assertThrows(IOException::class.java) { server.start("test") }
        assertTrue(server.lastLines().isNotEmpty())
    }
}
