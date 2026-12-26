package io.github.easly1989.cloudbank

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants.AF_INET
import android.system.OsConstants.AF_INET6
import android.system.OsConstants.EADDRINUSE
import android.system.OsConstants.SOCK_STREAM
import android.system.OsConstants.SOL_SOCKET
import android.system.OsConstants.SO_REUSEADDR
import java.io.File
import java.io.FileDescriptor
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import kotlin.concurrent.thread

private val HOST = InetAddress.getByName("127.0.0.1")
private const val SO_REUSEPORT = 15 // the same number on every processor that Android runs on

/**
 * Listens on a port of this phone until the app dies, and lends that to each server that
 * asks at [door]. So no other app can ever get what a page sends: while no server runs, it
 * waits for the next one. Takes any free port when another app has [saved]. Returns the port.
 */
internal fun holdPort(saved: Int, door: File): Int {
    val socket = try {
        listen(saved) ?: (1..100).firstNotNullOfOrNull { listen(0) }
    } catch (e: ErrnoException) {
        throw IOException(e)
    } ?: throw IOException("Other programs have the ports")
    door.delete() // of the app's last process
    val entry = LocalSocket().apply { bind(LocalSocketAddress(door.path, LocalSocketAddress.Namespace.FILESYSTEM)) }
    val asked = LocalServerSocket(entry.fileDescriptor)
    thread(name = "port") {
        entry.use { // or it would close when nobody refers to it any more
            while (true) asked.accept().use {
                try {
                    it.setFileDescriptorsForSend(arrayOf(socket))
                    it.outputStream.write(1)
                } catch (_: IOException) { // that server has died meanwhile
                }
            }
        }
    }
    return port(socket)
}

/** Null when another app has the [port]. */
private fun listen(port: Int): FileDescriptor? {
    val socket = tcp(AF_INET)
    try {
        Os.bind(socket, HOST, port)
        Os.listen(socket, 128)
        // Linux 6.1 to 6.1.53 does not notice here who had the port before as ::ffff:127.0.0.1, and could
        // give that one our connections. This notices. Whoever comes later is refused by every version.
        val check = tcp(AF_INET6)
        try {
            Os.bind(check, HOST, port(socket))
        } finally {
            Os.close(check)
        }
        return socket
    } catch (e: ErrnoException) {
        Os.close(socket)
        if (e.errno == EADDRINUSE) return null
        throw e
    }
}

/** Both options let in only sockets of this app: one for [listen]'s check, and what its last process left. */
private fun tcp(family: Int) = Os.socket(family, SOCK_STREAM, 0).also {
    Os.setsockoptInt(it, SOL_SOCKET, SO_REUSEADDR, 1)
    Os.setsockoptInt(it, SOL_SOCKET, SO_REUSEPORT, 1)
}

private fun port(socket: FileDescriptor) = (Os.getsockname(socket) as InetSocketAddress).port
