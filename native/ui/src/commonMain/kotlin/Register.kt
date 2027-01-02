package io.github.easly1989.cloudbank.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** Small files of the app's own. */
interface Keep {
    suspend fun read(name: String): String?

    /** When it returns, the text is on the disk; else it throws [NoSpace]. Null takes the file away, and never fails. */
    suspend fun write(name: String, text: String?)
}

internal const val PAGE = 200
private const val FAR = 10 // pages from the screen, after which one is let go
private const val SEEN = "register"

/** What the register showed last, for the next start, until the server is there. */
@Serializable private data class Seen(val wallet: Long, val account: Account, val dates: String, val page: RegisterPage)

/** With [NOT_SHOWN] a transaction is saved, but its register could not be read. */
enum class Trouble { NO_ACCOUNT, NO_SERVER, NOT_SHOWN }

/** Scrolls the list to a row. Each is another one, or the same place could not be asked for twice. */
class Place(val row: Int)

/** The register of one account. All of it runs on the thread of [scope]. */
@Stable
class RegisterModel(private val api: Api, private val keep: Keep, private val scope: CoroutineScope, val today: () -> String) {
    var wallet = 0L
        private set
    var account by mutableStateOf<Account?>(null)
        private set
    var accounts by mutableStateOf(emptyList<Account>())
        private set
    var dates by mutableStateOf("iso")
        private set
    var summary by mutableStateOf<Summary?>(null)
        private set
    var total by mutableIntStateOf(0)
        private set

    /** What is here is from the server, and not from the last time. */
    var live by mutableStateOf(false)
        private set
    var trouble by mutableStateOf<Trouble?>(null)
        private set
    var search by mutableStateOf("")
        private set

    /** The row that was saved just now. */
    var arrived by mutableStateOf<Long?>(null)
        private set
    var place by mutableStateOf<Place?>(null)
        private set

    private val pages = mutableStateMapOf<Int, List<Transaction>>()
    private var text = "" // the search that the rows are for
    private var of: Long? = null // and their account
    private var wanted = 0..0
    private var round = 0 // an answer to an earlier question is not shown
    private var loading: Job? = null
    private var searching: Job? = null

    /** Null while the row is on its way. */
    fun row(index: Int) = pages[index / PAGE]?.getOrNull(index % PAGE)

    /** Shows what was there the last time. */
    suspend fun showLast() {
        val seen = keep.read(SEEN)?.let { runCatching { json.decodeFromString<Seen>(it) }.getOrNull() } ?: return
        if (live) return
        wallet = seen.wallet
        account = seen.account
        dates = seen.dates
        show(0, seen.page)
    }

    /** Asks the server, at the start and on each return to the app. */
    suspend fun connect() {
        trouble = null
        try {
            // What is on the screen comes first.
            if (account != null) try { read() } catch (_: Refused) { }
            wallet = api.wallets().firstOrNull()?.id ?: return nothing(Trouble.NO_ACCOUNT)
            accounts = api.accounts(wallet)
            dates = api.dateFormat()
            val shown = account?.id // a save can have shown another one meanwhile
            val now = accounts.find { it.id == shown } ?: accounts.firstOrNull() ?: return nothing(Trouble.NO_ACCOUNT)
            account = now
            if (!live || now.id != shown) read()
            remember()
        } catch (_: Failed) {
            nothing(Trouble.NO_SERVER)
        }
    }

    /** The data is about to be other data. */
    suspend fun forget() {
        keep.write(SEEN, null)
        round++
        pages.clear()
        account = null
        summary = null
        total = 0
        live = false
    }

    private suspend fun nothing(why: Trouble) {
        forget()
        trouble = why
    }

    fun choose(other: Account) {
        account = other
        search = ""
        attempt { read("", 0) }
    }

    /** The rows on the screen. Their pages are loaded one after the other, with those around them. */
    fun visible(rows: IntRange) {
        wanted = rows
        if (!live || loading?.isActive == true) return
        loading = attempt {
            while (true) {
                val page = missing() ?: break
                val mine = round
                val answer = ask(text, page * PAGE)
                if (mine != round) continue
                // Rows came or went since, so its pages and those here do not fit together.
                if (answer.total == total) show(page, answer) else read()
            }
        }
    }

    private fun missing(): Int? {
        val middle = (wanted.first + wanted.last) / 2 / PAGE
        val last = (total - 1).coerceAtLeast(0) / PAGE
        return ((wanted.first - PAGE).coerceAtLeast(0) / PAGE..((wanted.last + PAGE) / PAGE).coerceAtMost(last))
            .filter { it !in pages }.minByOrNull { abs(it - middle) }
    }

    fun search(typed: String) {
        search = typed
        searching?.cancel()
        searching = attempt {
            if (typed.isNotBlank()) delay(250)
            if (read(typed.trim(), 0)) place = Place(0)
        }
    }

    /** Goes to the newest row of a day, or of the next one before it that has any. */
    fun jump(date: String) = attempt {
        val newer = api.register(wallet, account?.id ?: return@attempt, today(), 0, 1, text, from = dayAfter(date)).total
        val row = newer.coerceAtMost((total - 1).coerceAtLeast(0))
        if (row(row) != null || read(text, row)) place = Place(row)
    }

    /** Shows the register of [into] anew, at the row that was saved there: the draft can be from another one. */
    suspend fun saved(into: Account, transaction: Long) {
        account = into
        search = ""
        searching?.cancel()
        try {
            val row = api.position(wallet, into.id, today(), transaction)
            if (!read("", row)) return
            arrived = transaction
            place = Place(row)
            remember()
        } catch (_: Failed) {
            trouble = Trouble.NOT_SHOWN
        }
    }

    private fun attempt(what: suspend () -> Unit) = scope.launch {
        try {
            what()
        } catch (_: Failed) {
            if (trouble == null) trouble = Trouble.NO_SERVER
        }
    }

    private suspend fun ask(text: String, offset: Int) = api.register(wallet, account!!.id, today(), offset, PAGE, text)

    /** Reads the page that has the row [at], and lets the others go. False when something else was asked for since. */
    private suspend fun read(text: String = this.text, at: Int = wanted.first): Boolean {
        val mine = ++round
        val whose = account?.id
        val answer = ask(text, at / PAGE * PAGE)
        if (mine != round++) return false // and what was asked for meanwhile is for the rows before
        this.text = text
        of = whose
        pages.clear()
        live = true
        show(at / PAGE, answer)
        return true
    }

    private fun show(page: Int, answer: RegisterPage) {
        pages[page] = answer.rows
        pages.keys.filter { abs(it - page) > FAR }.forEach(pages::remove)
        total = answer.total
        summary = answer.summary
    }

    private suspend fun remember() {
        val account = account ?: return
        val first = pages[0].takeIf { text == "" && of == account.id }?.let { RegisterPage(it, summary!!, total) } ?: ask("", 0)
        try {
            keep.write(SEEN, json.encodeToString(Seen(wallet, account, dates, first)))
        } catch (_: NoSpace) {
        }
    }
}
