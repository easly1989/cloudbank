package io.github.easly1989.cloudbank.proof

import io.github.easly1989.cloudbank.Running
import io.github.easly1989.cloudbank.ui.Answer
import io.github.easly1989.cloudbank.ui.Door
import io.github.easly1989.cloudbank.ui.NoAnswer
import io.github.easly1989.cloudbank.ui.Request
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The way to the server that the app contains. [start] gets it, started if needed, once it answers. It blocks. */
internal class ServerDoor(private val start: () -> Running) : Door {
    @Volatile private var last: Running? = null

    override suspend fun ask(request: Request): Answer = withContext(Dispatchers.IO) {
        try {
            try {
                send(request)
            } catch (e: IOException) {
                last = null // it may have died, and the next one has another secret
                // Only what changes nothing is asked again: nobody knows what the server had done.
                if (request.method == "GET") send(request) else throw e
            }
        } catch (e: IOException) {
            last = null
            throw NoAnswer(e)
        }
    }

    private fun send(request: Request): Answer {
        // The last one may have died since. A read then gets another try, a change does not: start looks first.
        val server = last?.takeIf { request.method == "GET" } ?: start().also { last = it }
        val answer = server.send(request)
        if (answer.status != 401) return answer
        // The first start of all: there is nobody yet, and so the server did nothing with it.
        server.send(Request("POST", "/api/v1/app/start", "{}"))
        return server.send(request)
    }

    private fun Running.send(request: Request): Answer {
        val call = open(request.path, 60_000)
        try {
            call.requestMethod = request.method
            call.setRequestProperty("X-Requested-With", "CloudBank")
            call.setRequestProperty("Accept-Language", Locale.getDefault().toLanguageTag())
            call.setRequestProperty("Accept-Encoding", "identity") // it comes from this phone
            request.number?.let { call.setRequestProperty("X-Save-Number", it) }
            if (request.method != "GET") {
                val body = request.body.orEmpty().toByteArray()
                call.setRequestProperty("Content-Type", "application/json")
                call.doOutput = true
                // Without this Android keeps the body, and sends it a second time by itself when the connection breaks.
                call.setFixedLengthStreamingMode(body.size)
                call.outputStream.use { it.write(body) }
            }
            val status = call.responseCode
            return Answer(status, (if (status < 400) call.inputStream else call.errorStream)?.use { it.readBytes().decodeToString() }.orEmpty())
        } finally {
            call.disconnect()
        }
    }
}
