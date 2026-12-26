package io.github.easly1989.cloudbank

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.security.SecureRandom
import java.util.Base64
import java.util.TimeZone
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/** A server that answers. Both change when it starts again. Never log the secret. */
class Running(val url: String, val secret: String)

/**
 * The CloudBank server that the app contains, as a child process: the only code
 * that starts, watches and stops it. A server that dies starts again, with a new
 * secret. [start] and [stop] block, so never call them on the main thread.
 */
class LocalServer(
    private val command: List<String>,
    private val portFile: File,
    private val settings: () -> Map<String, String>,
    private val log: (String) -> Unit,
    private val retryMillis: Long = 500,
    private val stopSeconds: Long = 20,
) {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()

    // All of these only under the lock.
    private val users = mutableSetOf<String>()
    private var watcher: Thread? = null
    private var child: Process? = null
    private var running: Running? = null
    private var failure = ""

    private val lines = ArrayDeque<String>()

    /**
     * Returns the server, started if needed, after checking that it answers.
     * It then runs until each [user] has called [stop], or the app dies.
     */
    @Throws(IOException::class)
    fun start(user: String): Running {
        lock.withLock {
            users += user
            if (watcher == null) watcher = thread(name = "server") { watch() }
        }
        val server = await(null)
        if (answers(server)) return server
        lock.withLock { if (running === server) child?.destroyForcibly() }
        return await(server)
    }

    /** Lets the server go. The last user to do so waits until it has stopped. */
    fun stop(user: String) {
        val stopping = lock.withLock {
            users -= user
            if (users.isNotEmpty()) return
            running = null
            changed.signalAll()
            child
        } ?: return
        endInput(stopping)
        if (!stopping.waitFor(stopSeconds, TimeUnit.SECONDS)) stopping.destroyForcibly().waitFor()
    }

    /** The end of the server's log, for the person to send when it does not start. */
    fun lastLines(): List<String> = synchronized(lines) { lines.toList() }

    /** Waits for a server other than [old]. */
    private fun await(old: Running?): Running {
        lock.withLock {
            while (true) {
                running?.let { if (it !== old) return it }
                if (watcher == null) throw IOException(failure)
                changed.await()
            }
        }
    }

    /** Keeps one server alive while anybody uses it, until it has died too often. */
    private fun watch() {
        var deaths = 0
        while (true) {
            lock.withLock {
                if (users.isEmpty()) return end("The server was stopped")
                if (deaths > 0) changed.await(retryMillis shl deaths, TimeUnit.MILLISECONDS)
            }
            val began = System.nanoTime()
            val code = try {
                live()
            } catch (e: Exception) { // no program, no key, or it never got ready
                keep("$e")
                return lock.withLock { end("$e") }
            }
            if (System.nanoTime() - began > STEADY_NANOS) deaths = 0
            deaths++
            if (code == BAD_START_VALUES || deaths == MAX_DEATHS) {
                return lock.withLock { end("The server stopped ($code)") }
            }
        }
    }

    private fun end(why: String) {
        failure = why
        watcher = null
        changed.signalAll()
    }

    /** One server from start to death. Returns its exit code. */
    private fun live(): Int {
        val secret = ByteArray(32).also(SecureRandom()::nextBytes)
            .let(Base64.getUrlEncoder().withoutPadding()::encodeToString)
        val builder = ProcessBuilder(command)
        builder.environment() += settings()
        builder.environment() += mapOf(
            "CB_ADDR" to "127.0.0.1:${savedPort()}",
            "CB_APP_SECRET" to secret,
            // Go cannot ask Android for it. A server that runs keeps the zone it started with.
            "TZ" to TimeZone.getDefault().id,
        )
        val process = lock.withLock {
            if (users.isEmpty()) return 0
            builder.start().also { child = it }
        }
        val ready = CompletableFuture<String?>()
        thread(name = "server-log") { read(process.errorStream) { keep(it.replace(secret, "[secret]")) } }
        thread(name = "server-ready") {
            read(process.inputStream) { line -> READY.matchEntire(line)?.let { ready.complete(it.groupValues[1]) } }
            ready.complete(null)
        }
        try {
            ready.get(READY_MINUTES, TimeUnit.MINUTES)?.let { port ->
                val server = Running("http://127.0.0.1:$port", secret)
                portFile.writeText(port)
                if (!answers(server)) process.destroyForcibly()
                else lock.withLock {
                    if (users.isNotEmpty()) running = server
                    changed.signalAll()
                }
            }
            return process.waitFor().also { keep("The server stopped ($it)") }
        } catch (e: TimeoutException) {
            throw IOException("The server did not get ready", e)
        } finally {
            process.destroyForcibly()
            lock.withLock {
                running = null
                child = null
            }
        }
    }

    private fun savedPort() = try {
        portFile.readText().toInt()
    } catch (_: IOException) {
        0
    } catch (_: NumberFormatException) {
        0
    }

    private fun answers(server: Running) = try {
        val call = URL("${server.url}/healthz").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        call.setRequestProperty("Cookie", "cb_app=${server.secret}")
        call.connectTimeout = HEALTH_MILLIS
        call.readTimeout = HEALTH_MILLIS
        (call.responseCode == 200).also { call.disconnect() }
    } catch (_: IOException) {
        false
    }

    private fun keep(line: String) {
        synchronized(lines) {
            if (lines.size == MAX_LINES) lines.removeFirst()
            lines += line
        }
        log(line)
    }

    /** The streams of a process that was killed end with an error. */
    private fun read(stream: InputStream, each: (String) -> Unit) = try {
        stream.bufferedReader().forEachLine(each)
    } catch (_: IOException) {
    }

    private fun endInput(process: Process) = try {
        process.outputStream.close()
    } catch (_: IOException) {
    }

    private companion object {
        val READY = Regex("""CLOUDBANK_READY http://127\.0\.0\.1:(\d+)""")
        const val BAD_START_VALUES = 2
        const val MAX_DEATHS = 5
        const val MAX_LINES = 200
        const val HEALTH_MILLIS = 5_000

        // Long: the first start after an update may have a large database to change.
        const val READY_MINUTES = 3L
        val STEADY_NANOS = TimeUnit.MINUTES.toNanos(1)
    }
}
