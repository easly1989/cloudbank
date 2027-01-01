package io.github.easly1989.cloudbank

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.security.SecureRandom
import java.util.Base64
import java.util.TimeZone
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/** A server that answers. The next one has the same address and another secret. Never log the secret. */
class Running(val url: String, val secret: String) {
    /** Has it do now what became due while Android held its timers still. Blocks. */
    @Throws(IOException::class)
    fun catchUp() {
        post("/api/v1/app/catch-up", millis = 30_000)
    }

    /** Returns what it answers, or null when that is nothing. Blocks. */
    @Throws(IOException::class)
    fun post(path: String, body: String = "", millis: Int = 300_000): String? {
        val call = open(path, millis)
        try {
            call.requestMethod = "POST"
            call.doOutput = true
            call.outputStream.use { it.write(body.toByteArray()) }
            return when (val status = call.responseCode) {
                204 -> null
                200 -> call.inputStream.bufferedReader().use { it.readText() }
                else -> throw IOException("The server could not do $path ($status)")
            }
        } finally {
            call.disconnect()
        }
    }

    /**
     * Copies the file at [path] to what [to] opens, which it does only once the server gives it.
     * Returns its type. Throws when not all of it came: a server can die half way. Blocks.
     */
    @Throws(IOException::class)
    fun copy(path: String, to: () -> OutputStream): String? {
        val call = open(path, 300_000) // a large backup takes a while to begin
        call.instanceFollowRedirects = false
        call.setRequestProperty("Accept-Encoding", "identity") // or it does not say how long the file is
        try {
            if (call.responseCode != 200) throw IOException("The server gives no file (${call.responseCode})")
            val size = to().use { call.inputStream.copyTo(it) }
            if (call.contentLengthLong !in listOf(-1, size)) throw IOException("Only $size bytes came")
            return call.contentType
        } finally {
            call.disconnect()
        }
    }

    /** Has it look at a backup, as before a restore. Returns the status and what it says. Blocks. */
    @Throws(IOException::class)
    fun check(backup: File): Pair<Int, String> {
        val call = open("/api/v1/app/restore", 300_000)
        try {
            call.requestMethod = "PUT"
            call.setRequestProperty("Content-Type", ZIP)
            call.doOutput = true
            call.setFixedLengthStreamingMode(backup.length())
            backup.inputStream().use { from -> call.outputStream.use(from::copyTo) }
            val status = call.responseCode
            return status to (if (status < 400) call.inputStream else call.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
        } finally {
            call.disconnect()
        }
    }

    internal fun open(path: String, millis: Int) =
        (URL(url + path).openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
            setRequestProperty("Cookie", "cb_app=$secret")
            setRequestProperty("Connection", "close") // or the next request could go to a server that has died
            connectTimeout = millis
            readTimeout = millis
        }
}

/** The server is not ready yet, but goes on: ask again to get it. */
class StillStarting : IOException("The server is still starting")

/**
 * The CloudBank server that the app contains, as a child process: the only code
 * that starts, watches and stops it. A server that dies starts again. [holdPort] gets
 * the port of the last time, or 0, and returns the one that no other app can have from
 * then on. The secret is new each time: a browser sends a request again by itself when its
 * server dies, and the next one must not do again what the first may have done.
 * [kill] ends one at once, also one that hangs. [start] and [stop] block: never call them on the main thread.
 */
class LocalServer(
    private val command: List<String>,
    private val portFile: File,
    private val holdPort: (Int) -> Int,
    private val settings: () -> Map<String, String>,
    private val log: (String) -> Unit,
    private val kill: (Process) -> Unit,
    private val retryMillis: Long = 500,
    private val stopSeconds: Long = 20,
) {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()

    // All of these only under the lock.
    private val users = mutableSetOf<String>()
    private var watcher: Thread? = null
    private var child: Process? = null
    private var stopped: Process? = null // was told to stop, but may still be at it
    private var running: Running? = null
    private var failure = ""
    private var held = false // while something else has the data
    private var lastCode = 0

    private var port = 0 // only the watcher uses it

    private val lines = ArrayDeque<String>()

    /**
     * Called on another thread with the server that has taken the place of one
     * that died, or with null when no other will. Must not wait for anything.
     */
    @Volatile var onChange: ((Running?) -> Unit)? = null

    /**
     * Returns the server, started if needed, after checking that it answers.
     * It then runs until each [user] has called [stop], or the app dies.
     * Throws [StillStarting] after [patienceMillis]: the first start after an
     * update may have a large database to change, and must not begin again.
     * Without [anew], fails when the last one has died too often.
     */
    @Throws(IOException::class)
    fun start(user: String, patienceMillis: Long = 60_000, anew: Boolean = true): Running {
        val end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(patienceMillis)
        lock.withLock {
            users += user
            if (watcher == null && anew) watcher = thread(name = "server") { watch() }
        }
        val server = await(null, end)
        val good = answers(server)
        lock.withLock {
            // It may have died since it answered.
            if (good && running === server && child?.isAlive == true) return server
            if (running === server) child?.let(kill)
        }
        return await(server, end)
    }

    /**
     * Lets the server go. The last user to do so waits until it has stopped. One
     * that is not ready may be changing its database: it stops after that.
     */
    fun stop(user: String) {
        val wasReady: Boolean
        val stopping = lock.withLock {
            users -= user
            if (users.isNotEmpty()) return
            wasReady = running != null
            running = null
            stopped = child
            changed.signalAll()
            child
        } ?: return
        endInput(stopping)
        if (!stopping.waitFor(stopSeconds, TimeUnit.SECONDS) && wasReady) {
            kill(stopping)
            stopping.waitFor()
        }
    }

    /** Ends a server that is not ready, so that the next one takes its place. That loses nothing that was saved. */
    fun dropUnready() = lock.withLock {
        if (running == null) child?.let(kill)
        Unit
    }

    /**
     * Runs [use] while no server has the data: the one that runs ends first, and until [use] is
     * over [start] fails. Afterwards none runs until somebody asks for it. Blocks.
     */
    @Throws(IOException::class)
    fun <T> withoutServer(use: () -> T): T {
        val last = lock.withLock {
            if (held) throw IOException("The data is in use")
            held = true
            running = null
            stopped = child
            changed.signalAll()
            child
        }
        try {
            if (last != null) {
                endInput(last)
                if (!last.waitFor(stopSeconds, TimeUnit.SECONDS)) kill(last)
                last.waitFor()
            }
            // One that the app's last process has left behind: only the server can see it, by its lock.
            val code = last?.exitValue() ?: lock.withLock { lastCode }
            if (code == IN_USE) throw IOException("Another server uses the data")
            return use()
        } finally {
            lock.withLock { held = false }
        }
    }

    /** The end of the server's log, for the person to send when it does not start. */
    fun lastLines(): List<String> = synchronized(lines) { lines.toList() }

    /** Waits until [end] for a server other than [old]. One that has died gets no request. */
    private fun await(old: Running?, end: Long): Running {
        lock.withLock {
            while (true) {
                running?.let { if (it !== old && child?.isAlive == true) return it }
                if (watcher == null) throw IOException(failure)
                if (changed.awaitNanos(end - System.nanoTime()) <= 0) throw StillStarting()
            }
        }
    }

    /** Keeps one server alive while anybody uses it, until it has died too often. */
    private fun watch() {
        var deaths = 0
        while (true) {
            lock.withLock {
                if (users.isEmpty() || held) return end("The server was stopped")
                if (deaths > 0) changed.await(retryMillis shl deaths, TimeUnit.MILLISECONDS)
            }
            val began = System.nanoTime()
            val code = try {
                live(again = deaths > 0)
            } catch (e: Exception) { // no program, no key, or bad start values
                keep("$e")
                return giveUp("$e")
            }
            if (System.nanoTime() - began > STEADY_NANOS) deaths = 0
            deaths++
            if (deaths == MAX_DEATHS) return giveUp("The server stopped ($code)")
        }
    }

    /** Tells it under the lock, or the next [start] could have its server told of first. */
    private fun giveUp(why: String) = lock.withLock {
        end(why)
        onChange?.invoke(null)
        Unit
    }

    private fun end(why: String) {
        failure = why
        watcher = null
        changed.signalAll()
    }

    /** One server from start to death. Returns its exit code. */
    private fun live(again: Boolean): Int {
        if (port == 0) {
            port = holdPort(savedPort())
            portFile.writeText("$port")
        }
        val secret = ByteArray(32).also(SecureRandom()::nextBytes)
            .let(Base64.getUrlEncoder().withoutPadding()::encodeToString)
        val address = "127.0.0.1:$port"
        val builder = ProcessBuilder(command)
        builder.environment() += settings()
        builder.environment() += mapOf(
            "CB_ADDR" to address,
            "CB_APP_SECRET" to secret,
            // Go cannot ask Android for it. A server that runs keeps the zone it started with.
            "TZ" to TimeZone.getDefault().id,
        )
        val process = lock.withLock {
            if (users.isEmpty() || held) return 0
            builder.start().also { child = it }
        }
        val ready = CompletableFuture<String?>()
        val words = thread(name = "server-log") { read(process.errorStream) { keep(it.replace(secret, "[secret]")) } }
        thread(name = "server-ready") {
            read(process.inputStream) { line -> READY.matchEntire(line)?.let { ready.complete(it.groupValues[1]) } }
            ready.complete(null)
        }
        try {
            val got = ready.get()
            if (got != null) {
                val server = Running("http://$address", secret)
                if (got != address || !answers(server)) kill(process)
                else {
                    lock.withLock {
                        if (process !== stopped && process.isAlive) running = server
                        changed.signalAll()
                    }
                    if (again) onChange?.invoke(server)
                }
            }
            val code = process.waitFor()
            lock.withLock { lastCode = code }
            words.join(1_000) // its last ones say why it died
            keep("The server stopped ($code)")
            // A crash of a Go program gives the same code, but later.
            if (code == BAD_START_VALUES && got == null) throw IOException("The server refused to start")
            return code
        } finally {
            kill(process)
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
        val call = server.open("/healthz", HEALTH_MILLIS)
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
        val READY = Regex("""CLOUDBANK_READY http://(\S+)""")
        const val BAD_START_VALUES = 2
        const val IN_USE = 3
        const val MAX_DEATHS = 5
        const val MAX_LINES = 200
        const val HEALTH_MILLIS = 5_000
        val STEADY_NANOS = TimeUnit.MINUTES.toNanos(1)
    }
}
