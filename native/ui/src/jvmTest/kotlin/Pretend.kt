package io.github.easly1989.cloudbank.ui

import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

internal val euro = Account(1, "Everyday", false, "EUR", "€", false, ",", ".", 2)

/** A server in memory, which does what the real one does with these few requests. */
internal class Pretend(rows: Int) : Door {
    private val newest = dayNumber("2026-06-15")
    val rows = (rows downTo 1).map { // newest first, three each day
        Transaction(it.toLong(), dateOf(newest - (rows - it) / 3), -it * 100L, payeeName = "Payee $it", categoryName = "Food", memo = if (it % 50 == 0) "Gift" else "", runningBalance = it * 1000L)
    }.toMutableList()
    val asked = mutableListOf<Request>()

    /** All rows are in the first. */
    var accounts = listOf(euro)
    private val answers = mutableMapOf<String, Pair<String?, Answer>>()

    /** What to do with the next change, or with all requests. */
    var loseAnswer = false
    var refuse: Answer? = null
    var dead = false
    var wait: suspend (String) -> Unit = { delay(1) }

    val changes get() = asked.filter { it.method != "GET" }

    override suspend fun ask(request: Request): Answer {
        asked += request
        if (dead) throw NoAnswer()
        wait(request.path)
        val path = request.path.substringBefore('?')
        val query = request.path.substringAfter('?', "").split('&').associate { it.substringBefore('=') to it.substringAfter('=') }
        return when {
            request.method == "POST" -> save(request)
            path.endsWith("/wallets") -> Answer(200, """[{"id":1,"title":"Home"}]""")
            path.endsWith("/accounts") -> Answer(200, json.encodeToString(accounts))
            path.endsWith("/me") -> Answer(200, """{"id":1,"preferences":{"dateFormat":"dmy"}}""")
            path.endsWith("/payees") -> Answer(200, json.encodeToString(listOf(Payee(7, "Bar", 3), Payee(8, "Bank"))))
            path.endsWith("/categories") -> Answer(200, json.encodeToString(listOf(Category(3, "Food"), Category(4, "Rent"))))
            path.endsWith("/position") && query["accountId"] != "1" -> Answer(404, """{"error":{"code":"not_found","message":"not found"}}""")
            path.endsWith("/position") -> Answer(200, """{"index":${rows.indexOfFirst { it.id == query["transactionId"]!!.toLong() }}}""")
            else -> {
                val kept = rows.filter { query["accountId"] == "1" && it.memo.contains(query["q"]!!) && it.date >= query["from"]!! }
                Answer(200, json.encodeToString(RegisterPage(kept.drop(query["offset"]!!.toInt()).take(query["limit"]!!.toInt()), Summary(1, 2, 3), kept.size)))
            }
        }
    }

    private fun save(request: Request): Answer {
        refuse?.let { refuse = null; return it }
        val before = answers[request.number!!]
        val answer = when {
            before == null -> {
                val body = json.decodeFromString<JsonObject>(request.body!!)
                val row = Transaction(rows.size + 1L, body["date"]!!.jsonPrimitive.content, body["amount"]!!.jsonPrimitive.long)
                rows.add(rows.indexOfFirst { it.date <= row.date }, row)
                Answer(201, json.encodeToString(row)).also { answers[request.number] = request.body to it }
            }
            before.first == request.body -> before.second
            else -> Answer(409, """{"error":{"code":"number_reused","message":"reused"}}""")
        }
        if (loseAnswer) { loseAnswer = false; throw NoAnswer() }
        return answer
    }
}

internal class Files : Keep {
    val texts = mutableMapOf<String, String>()
    var full = false
    override suspend fun read(name: String) = texts[name]
    override suspend fun write(name: String, text: String?) {
        if (text == null) texts.remove(name) else if (full) throw NoSpace(Exception()) else texts[name] = text
    }
}
