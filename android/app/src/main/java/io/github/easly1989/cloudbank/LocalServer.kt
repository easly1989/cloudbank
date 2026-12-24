package io.github.easly1989.cloudbank

import android.content.Context
import android.util.Log
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.util.TimeZone

/** The CloudBank server, running inside the phone on an address only the phone can reach. */
object LocalServer {
    private var process: Process? = null
    private var address: String? = null

    /** Starts the server unless it runs already; blocks until it answers. */
    @Synchronized
    fun start(context: Context): String {
        address?.let { if (process?.isAlive == true) return it }
        val began = System.nanoTime()
        val prefs = context.getSharedPreferences("app", Context.MODE_PRIVATE)
        // The same port each time: the sign-in cookie and saved choices belong to the address.
        val port = prefs.getInt("port", 0).takeIf { it != 0 && free(it) }
            ?: ServerSocket(0).use { it.localPort }.also { prefs.edit().putInt("port", it).apply() }
        val data = File(context.filesDir, "cloudbank").apply { mkdirs() }
        val builder = ProcessBuilder(File(context.applicationInfo.nativeLibraryDir, "libcloudbank.so").path)
        builder.redirectErrorStream(true)
        builder.environment().apply {
            put("CB_ADDR", "127.0.0.1:$port")
            put("CB_DATA_DIR", data.path)
            put("CB_SECURE_COOKIES", "false")
            put("CB_UPDATE_CHECK", "false")
            put("TMPDIR", context.cacheDir.path)
            put("TZ", TimeZone.getDefault().id)
        }
        val p = builder.start()
        process = p
        Thread { p.inputStream.bufferedReader().forEachLine { Log.i("cloudbank", it) } }.start()
        val url = "http://127.0.0.1:$port"
        repeat(600) {
            if (!p.isAlive) error("The server stopped (${p.exitValue()})")
            if (healthy(url)) {
                Log.i("cloudbank", "ready in ${(System.nanoTime() - began) / 1_000_000} ms")
                address = url
                return url
            }
            Thread.sleep(50)
        }
        error("The server did not answer")
    }

    private fun free(port: Int) = runCatching { ServerSocket(port).close() }.isSuccess

    private fun healthy(url: String) = runCatching {
        (URL("$url/healthz").openConnection() as HttpURLConnection).run {
            connectTimeout = 500
            readTimeout = 500
            (responseCode == 200).also { disconnect() }
        }
    }.getOrDefault(false)
}
