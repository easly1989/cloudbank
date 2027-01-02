package io.github.easly1989.cloudbank.proof

import io.github.easly1989.cloudbank.LocalServer
import io.github.easly1989.cloudbank.ui.Answer
import io.github.easly1989.cloudbank.ui.Api
import io.github.easly1989.cloudbank.ui.Door
import io.github.easly1989.cloudbank.ui.EntryModel
import io.github.easly1989.cloudbank.ui.NoAnswer
import io.github.easly1989.cloudbank.ui.RegisterModel
import io.github.easly1989.cloudbank.ui.Trouble
import java.io.File
import java.net.ServerSocket
import java.util.UUID
import kotlin.time.measureTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** All but the screens, with the real server of a phone (README.md, "Checks"). */
class RealServerTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun `a register with many rows, and a save whose answer is lost`() {
        val program = System.getenv("CLOUDBANK_PHONE")
        val rows = System.getenv("CLOUDBANK_ROWS") // a data folder, which stays as it is
        assumeTrue(program != null && rows != null)
        val data = folder.newFolder("data")
        File(rows).listFiles { file -> file.name.startsWith("cloudbank.db") }!!.forEach { it.copyTo(File(data, it.name)) }
        val server = server(program, data)
        val real = ServerDoor { server.start("test") }
        var lose = false
        val door = Door { request ->
            val answer: Answer = real.ask(request)
            if (lose && request.method == "POST") {
                lose = false
                server.stop("test") // and the next try finds another server
                throw NoAnswer()
            }
            answer
        }
        val files = Folder(folder.newFolder("files"))
        val times = mutableListOf<String>()
        try {
            runBlocking {
                lateinit var state: () -> Any?
                suspend fun until(what: () -> Boolean) {
                    withTimeoutOrNull(20_000) { while (!what()) delay(1); true } ?: fail("${state()}")
                }
                suspend fun timed(name: String, what: suspend () -> Unit) { times += "$name ${measureTime { what() }}" }
                val register = RegisterModel(Api(door), files, this) { "2026-12-31" }
                val entry = EntryModel(Api(door), files, this, { "${UUID.randomUUID()}" }, register::saved)
                state = { listOf(register.live, register.trouble, register.total, register.arrived, entry.refusal, entry.saving, entry.draft) }
                timed("start of the server to the first rows") { register.connect() }
                val total = register.total
                assertTrue("$total rows", total > 1_000)
                timed("the last page") { register.visible(total - 10..<total); until { register.row(total - 1) != null } }
                timed("a date") { register.jump("2020-02-29"); until { register.place != null } }
                val there = register.place!!.row
                assertTrue(register.row(there)!!.date <= "2020-02-29" && (register.row(there - 1)?.date ?: "9") > "2020-02-29")
                timed("a search") { register.search("zz nothing zz"); until { register.total == 0 } }

                entry.open(register.wallet, register.account!!, "2026-12-31")
                until { entry.payees.isNotEmpty() && entry.categories.isNotEmpty() }
                entry.change { copy(amount = "12,34", memo = "Caffè & \"più\"", category = entry.categories[0], payee = entry.payees[0]) }
                lose = true
                entry.save()
                until { !entry.saving }
                assertNull(entry.refusal)
                assertTrue(entry.unanswered)
                timed("the save again, with a start of the server") { entry.save(); until { register.arrived != null } }
                assertEquals(total + 1, register.total)
                assertNull(entry.draft)
                register.row(register.place!!.row)!!.run {
                    assertEquals(register.arrived, id)
                    assertEquals(listOf("-1234", "Caffè & \"più\"", "2026-12-31"), listOf("$amount", memo, date))
                    assertTrue(categoryName != "" && payeeName != "")
                }
                entry.open(register.wallet, register.account!!, "2026-12-31")
                entry.change { copy(amount = "1") }
                timed("a save to its row") { entry.save(); until { register.total == total + 2 && !entry.saving } }
                timed("a later start, from the file") { RegisterModel(Api(door), files, this).run { showLast(); assertEquals(total + 2, this.total) } }
                coroutineContext.job.cancelChildren()
            }
        } finally {
            server.stop("test")
        }
        println(times.joinToString("\n"))
    }

    private fun RegisterModel(api: Api, files: Folder, scope: CoroutineScope) = RegisterModel(api, files, scope) { "2026-12-31" }

    private fun server(program: String, data: File) = LocalServer(
        listOf(program), folder.newFile("port"), { saved -> if (saved > 0) saved else ServerSocket(0).use { it.localPort } },
        { mapOf("CB_DATA_DIR" to data.path, "CB_SECRET_KEY" to "only for this test, 32 or more characters") }, {}, { it.destroyForcibly() },
    )

    @Test fun `a new app opens a backup`() {
        val program = System.getenv("CLOUDBANK_PHONE")
        val backup = System.getenv("CLOUDBANK_ROWS")?.let { File(it, "backup/cloudbank.zip") }
        assumeTrue(program != null && backup?.exists() == true)
        val server = server(program, folder.newFolder("new"))
        val start = { server.start("test") }
        val door = ServerDoor(start)
        val files = Folder(folder.newFolder("files"))
        try {
            runBlocking {
                val register = RegisterModel(Api(door), files, this)
                register.connect()
                assertEquals(Trouble.NO_ACCOUNT, register.trouble)
                assertFalse(restore(folder.newFile("no.zip"), start, door, register::forget))
                assertTrue(restore(backup!!, start, door, register::forget))
                register.connect()
                assertNull(register.trouble)
                assertTrue("${register.total} rows", register.total > 1_000)
                // Now there is something to lose.
                assertFalse(restore(backup, start, door) {})
            }
        } finally {
            server.stop("test")
        }
    }
}
