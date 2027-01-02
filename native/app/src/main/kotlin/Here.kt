package io.github.easly1989.cloudbank.proof

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.easly1989.cloudbank.App
import io.github.easly1989.cloudbank.patience
import io.github.easly1989.cloudbank.ui.Api
import io.github.easly1989.cloudbank.ui.Door
import io.github.easly1989.cloudbank.ui.EntryModel
import io.github.easly1989.cloudbank.ui.RegisterModel
import io.github.easly1989.cloudbank.ui.textsFor
import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val USER = "proof"

/** What the screens show, once in the app: a save goes on when Android makes the screen again. */
internal class Here private constructor(private val context: Context) {
    private val app = App.of(context).apply { backup.onScreen = true } // its server need not hold back
    private val scope: CoroutineScope = MainScope()
    private val files = Folder(File(context.filesDir, "proof"))
    private val server = ServerDoor(::start)
    private val door = Door { request -> server.ask(request).also { if ("/register?" in request.path) markOnce("answer") } }
    private val api = Api(door)
    val texts = textsFor(Locale.getDefault().language)
    val register = RegisterModel(api, files, scope) { LocalDate.now().toString() }
    val entry = EntryModel(api, files, scope, { "${UUID.randomUUID()}" }, register::saved)

    /** A restore is at work. */
    var restoring by mutableStateOf(false)
        private set
    var badBackup by mutableStateOf(false)
    private var first = true
    private var coming: Job? = null

    private fun start() = app.server.start(USER, patience(app.data) * 60_000L).also { markOnce("server") }

    /** At the start, and on each return to the app: Android may have ended the server. */
    fun enter() {
        if (restoring || coming?.isActive == true) return
        coming = scope.launch {
            if (first) {
                first = false
                launch { onServer { start() } } // beside what follows, not after it
                entry.restore() // first: with the rows there a new entry could take the place of a draft without an answer
                register.showLast()
            } else onServer { start().catchUp() } // Android may have held its timers
            register.connect()
        }
    }

    private suspend fun onServer(what: () -> Unit) = withContext(Dispatchers.IO) {
        try {
            what()
        } catch (_: IOException) { // the register says so
        }
    }

    fun leave() = scope.launch(Dispatchers.IO) { app.server.stop(USER) }

    fun tryAgain() {
        first = true
        app.server.dropUnready()
        enter()
    }

    /** Only for an app without any data, which the server checks too. */
    fun restore(from: Uri) = scope.launch {
        restoring = true
        val file = File(context.cacheDir, "backup.zip")
        badBackup = !(copy(from, file) && restore(file, ::start, door, register::forget))
        file.delete()
        restoring = false
        enter()
    }

    private suspend fun copy(from: Uri, to: File) = withContext(Dispatchers.IO) {
        try {
            context.contentResolver.openInputStream(from)!!.use { all -> to.outputStream().use(all::copyTo) }
            true
        } catch (_: IOException) {
            false
        }
    }

    companion object {
        @SuppressLint("StaticFieldLeak") // the application's own context
        private var only: Here? = null

        fun of(context: Context) = only ?: Here(context.applicationContext).also { only = it }

        private val marked = ConcurrentHashMap.newKeySet<String>()

        private fun markOnce(what: String) {
            if (marked.add(what)) mark(what)
        }

        /** The milliseconds since Android started the app's process, and nothing of the person's. */
        fun mark(what: String) {
            Log.i("cloudbank-times", "$what ${SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()}")
        }
    }
}
