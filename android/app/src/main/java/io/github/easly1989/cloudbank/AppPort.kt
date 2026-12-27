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
    val entry = LocalSocket()
    val asked = try {
        door.delete() // of the app's last process
        entry.bind(LocalSocketAddress(door.path, LocalSocketAddress.Namespace.FILESYSTEM))
        LocalServerSocket(entry.fileDescriptor)
    } catch (e: IOException) {
        entry.close()
        Os.close(socket)
        throw e
    }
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

/**
 * Null when another app has the [port]. Linux 6.1 to 6.1.53 does not tell an IPv4 socket about
 * one that has it as ::ffff:127.0.0.1, and could give that one our connections. So an IPv6 one
 * asks first, and keeps the port until IPv4 listens: whoever comes after that is refused by
 * every version. Only sockets of this app can share a port with SO_REUSEPORT.
 */
private fun listen(port: Int): FileDescriptor? {
    val check = Os.socket(AF_INET6, SOCK_STREAM, 0)
    val socket = Os.socket(AF_INET, SOCK_STREAM, 0)
    try {
        Os.setsockoptInt(check, SOL_SOCKET, SO_REUSEPORT, 1)
        Os.bind(check, HOST, port)
        Os.setsockoptInt(socket, SOL_SOCKET, SO_REUSEPORT, 1)
        Os.setsockoptInt(socket, SOL_SOCKET, SO_REUSEADDR, 1)
        Os.bind(socket, HOST, port(check))
        Os.listen(socket, 128)
        return socket
    } catch (e: ErrnoException) {
        Os.close(socket)
        if (e.errno == EADDRINUSE) return null
        throw e
    } finally {
        Os.close(check)
    }
}

private fun port(socket: FileDescriptor) = (Os.getsockname(socket) as InetSocketAddress).port
