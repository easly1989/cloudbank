package io.github.easly1989.cloudbank.proof

import io.github.easly1989.cloudbank.Running
import io.github.easly1989.cloudbank.ui.NoAnswer
import io.github.easly1989.cloudbank.ui.Request
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Runs on this computer and on Android (README.md, "Checks"), whose own HTTP code is another. */
class ServerDoorTest {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))

    /** Each request's first line, number and body. */
    private val seen = mutableListOf<String>()

    /** The status for each request in turn. 0 closes the connection once the request was read, -1 breaks it. */
    private val statuses = ArrayDeque<Int>()

    /** The server with this secret closes each connection. */
    private var dead = ""
    private var starts = 0
    private val door = ServerDoor { Running("http://127.0.0.1:${socket.localPort}", "secret ${++starts}") }

    init {
        thread(isDaemon = true) {
            while (true) try {
                socket.accept().use { call ->
                    val from = call.getInputStream().bufferedReader()
                    val head = generateSequence(from::readLine).takeWhile { it != "" }.toList()
                    fun header(name: String) = head.find { it.startsWith("$name: ") }?.substringAfter(": ")
                    val body = String(CharArray(header("Content-Length")?.toInt() ?: 0) { from.read().toChar() })
                    seen += listOfNotNull(head[0].substringBeforeLast(' '), header("X-Save-Number"), body, header("Cookie")).joinToString("|")
                    val status = if (header("Cookie") == "cb_app=$dead") 0 else statuses.removeFirstOrNull() ?: 200
                    if (status < 0) call.setSoLinger(true, 0)
                    if (status > 0) call.getOutputStream().write("HTTP/1.1 $status X\r\nContent-Length: 2\r\n\r\nok".toByteArray())
                }
            } catch (_: Exception) {
                if (socket.isClosed) break
            }
        }
    }

    @After fun close() = socket.close()

    private fun ask(request: Request) = runBlocking { door.ask(request) }

    private val save = Request("POST", "/save", """{"a":1}""", "one")

    @Test fun `a change whose answer is lost is not sent again`() {
        for (end in listOf(0, -1)) {
            statuses += listOf(end, 201)
            seen.clear()
            val next = starts + 1
            try {
                ask(save)
                fail("it had no answer")
            } catch (_: NoAnswer) {
            }
            assertEquals(listOf("""POST /save|one|{"a":1}|cb_app=secret $next"""), seen)
            // The person's second try goes to the server that is there now.
            assertEquals(201, ask(save).status)
            assertEquals(listOf("""POST /save|one|{"a":1}|cb_app=secret ${next + 1}"""), seen.drop(1))
        }
    }

    @Test fun `a read is asked for once more`() {
        dead = "secret 1" // Java asks it once more by itself
        assertEquals("ok", ask(Request("GET", "/rows")).body)
        assertEquals("GET /rows||cb_app=secret 2", seen.last())
        statuses += List(9) { 0 }
        assertTrue(runCatching { ask(Request("GET", "/rows")) }.exceptionOrNull() is NoAnswer)
    }

    @Test fun `the first start of all makes the person`() {
        statuses += listOf(401, 204, 201)
        assertEquals(201, ask(save).status)
        assertEquals(listOf("POST /save", "POST /api/v1/app/start", "POST /save"), seen.map { it.substringBefore('|') })
        // A refusal is an answer.
        statuses += 409
        assertEquals(409, ask(save).status)
    }
}
