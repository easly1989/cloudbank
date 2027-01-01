package io.github.easly1989.cloudbank

import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread
import kotlin.system.exitProcess

/** A small program that keeps the server's side of the contract, or breaks it as STAND_IN says. */
fun main() {
    val env = System.getenv()
    val how = env.getValue("STAND_IN")
    val secret = env.getValue("CB_APP_SECRET")
    File(env.getValue("STARTS")).appendText("$secret ${env.getValue("CB_ADDR")} ${env["TZ"]}\n")
    System.err.println("starting with $secret")
    if (how.startsWith("exit ")) exitProcess(how.removePrefix("exit ").toInt())
    if (how == "slow") Thread.sleep(3_000)
    if (how == "stuck") Thread.sleep(600_000)

    val address = InetAddress.getByName("127.0.0.1")
    val wanted = if (how == "elsewhere") 0 else env.getValue("CB_ADDR").substringAfter(':').toInt()
    val socket = ServerSocket(wanted, 50, address)
    println("not the line you wait for")
    println("CLOUDBANK_READY http://127.0.0.1:${socket.localPort}")
    // Like the server: it looks at its input only when it is ready, and takes a moment to stop.
    if (how != "deaf") thread {
        while (System.`in`.read() != -1) Unit
        Thread.sleep(300)
        exitProcess(0)
    }
    var silent = false
    while (true) socket.accept().use { call ->
        val from = call.getInputStream().bufferedReader()
        val head = generateSequence(from::readLine).takeWhile { it != "" }.toList()
        when {
            silent -> answer(call, 500)
            "Cookie: cb_app=$secret" !in head -> answer(call, 403)
            head[0].startsWith("POST /api/v1/app/catch-up ") ->
                answer(call, if ("Connection: close" in head) 204 else 400)
            head[0].startsWith("POST /api/v1/app/reminders ") -> answer(call, 200, "due")
            head[0].startsWith("POST /api/v1/app/reminders/seen ") -> {
                val size = head.first { it.startsWith("Content-Length: ") }.substringAfter(": ").toInt()
                answer(call, if (String(CharArray(size) { from.read().toChar() }) == "up to 7") 204 else 400)
            }
            head[0].startsWith("PUT /api/v1/app/restore ") -> {
                val size = head.first { it.startsWith("Content-Length: ") }.substringAfter(": ").toInt()
                val good = String(CharArray(size) { from.read().toChar() }) == "a zip"
                if (good) answer(call, 200, "a backup") else answer(call, 422, "damaged")
            }
            head[0].startsWith("GET /die ") -> exitProcess(1)
            head[0].startsWith("GET /panic ") -> exitProcess(2)
            head[0].startsWith("GET /file ") -> answer(call, 200, "a file")
            head[0].startsWith("GET /half ") -> answer(call, 200, "half", "Content-Length: 100")
            head[0].startsWith("GET /pieces ") -> answer(call, 200, "4\r\nhalf\r\n", "Transfer-Encoding: chunked")
            head[0].startsWith("GET /away ") -> answer(call, 302, more = "Location: /file\r\nContent-Length: 0")
            head[0].startsWith("GET /hang ") -> { answer(call, 200); silent = true }
            else -> answer(call, 200)
        }
    }
}

private fun answer(call: Socket, status: Int, body: String = "", more: String = "Content-Length: ${body.length}") =
    call.getOutputStream().write("HTTP/1.1 $status X\r\n$more\r\nContent-Type: text/x\r\nConnection: close\r\n\r\n$body".toByteArray())
