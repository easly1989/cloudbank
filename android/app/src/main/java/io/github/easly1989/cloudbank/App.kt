package io.github.easly1989.cloudbank

import android.app.Application
import android.content.pm.ApplicationInfo
import android.os.Process
import android.util.Log
import java.io.File

class App : Application() {
    /** The server's folder, with all that the person has. */
    val data by lazy { File(filesDir, "cloudbank") }

    val server by lazy {
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val door = File(filesDir, "port-door")
        LocalServer(
            command = listOf(File(applicationInfo.nativeLibraryDir, "libcloudbank.so").path),
            portFile = File(filesDir, "port"),
            holdPort = { saved -> holdPort(saved, door) },
            settings = {
                mapOf(
                    "CB_DATA_DIR" to data.path,
                    "CB_SECRET_KEY" to serverKey(filesDir),
                    "CB_APP_SOCKET" to door.path,
                    "TMPDIR" to cacheDir.path,
                    "GOMEMLIMIT" to "200MiB",
                )
            },
            // The phone's log ends up in bug reports.
            log = { if (debuggable) Log.i("cloudbank", it) },
            kill = ::kill,
        )
    }

    internal val backup by lazy { Backup(this, server, data) }
}

/**
 * Android's destroyForcibly only asks (SIGTERM), and a program that hangs does not hear that. The
 * older ones have no Process.pid() yet, but all of them name it in their text.
 */
private fun kill(process: java.lang.Process) {
    val pid = Regex("pid=(\\d+)").find("$process")?.groupValues?.get(1)?.toInt()
    if (pid != null && process.isAlive) Process.killProcess(pid)
    process.destroy() // closes what is open to it
}
