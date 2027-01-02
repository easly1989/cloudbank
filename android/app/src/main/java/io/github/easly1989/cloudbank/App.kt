package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Process
import android.util.Log
import java.io.File

/**
 * What the app has once. Not Android's Application: in a process that Android has started for a backup or a restore
 * there is only a plain one, and the person can open the app in just that moment.
 */
class App private constructor(private val context: Context) {
    /** The server's folder, with all that the person has. */
    val data by lazy { File(context.filesDir, "cloudbank") }

    /** What else the server gets. Only the apps that are measured set it (native/README.md). */
    internal var more = emptyMap<String, String>()

    val server: LocalServer by lazy {
        val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val door = File(context.filesDir, "port-door")
        LocalServer(
            command = listOf(File(context.applicationInfo.nativeLibraryDir, "libcloudbank.so").path),
            portFile = File(context.filesDir, "port"),
            holdPort = { saved -> holdPort(saved, door) },
            settings = {
                mapOf(
                    "CB_DATA_DIR" to data.path,
                    "CB_SECRET_KEY" to serverKey(context.filesDir),
                    "CB_APP_SOCKET" to door.path,
                    "TMPDIR" to context.cacheDir.path,
                    "GOMEMLIMIT" to "200MiB",
                    // Started for a backup or a reminder, it sends nothing by itself until the app is opened.
                    "CB_APP_CLOSED" to if (backup.onScreen) "" else "1",
                ) + more
            },
            // The phone's log ends up in bug reports.
            log = { if (debuggable) Log.i("cloudbank", it) },
            kill = ::kill,
        )
    }

    internal val backup by lazy { Backup(context, server, data) }

    internal val reminders by lazy { Reminders(context, server, data) { backup.onScreen } }

    companion object {
        @SuppressLint("StaticFieldLeak") // the application's own context
        private var only: App? = null

        fun of(context: Context) = synchronized(this) { only ?: App(context.applicationContext).also { only = it } }
    }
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
