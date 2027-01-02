package io.github.easly1989.cloudbank.proof

import io.github.easly1989.cloudbank.ui.Keep
import io.github.easly1989.cloudbank.ui.NoSpace
import java.io.File
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardOpenOption.READ
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** The app's small files. They have what the database has, so they are in the app's own storage too. */
internal class Folder(private val folder: File) : Keep {
    private val turn = Mutex() // in the order of the calls: an older draft must not take the place of a newer one

    override suspend fun read(name: String) = turn.withLock {
        withContext(Dispatchers.IO) {
            try {
                File(folder, name).readText()
            } catch (_: IOException) {
                null
            }
        }
    }

    override suspend fun write(name: String, text: String?) = turn.withLock {
        withContext(NonCancellable + Dispatchers.IO) {
            val file = File(folder, name)
            if (text == null) file.delete()
            else try {
                if (folder.mkdirs()) sync(folder.parentFile!!)
                val part = File(folder, "$name.part")
                part.outputStream().use {
                    it.write(text.toByteArray())
                    it.fd.sync()
                }
                Files.move(part.toPath(), file.toPath(), ATOMIC_MOVE)
                sync(folder)
            } catch (e: IOException) {
                throw NoSpace(e)
            }
            Unit
        }
    }

    /** Without it a phone that loses its power can have the file under its old name. Windows, in the tests, cannot. */
    private fun sync(folder: File) {
        if (File.separatorChar == '/') FileChannel.open(folder.toPath(), READ).use { it.force(true) }
    }
}
