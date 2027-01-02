package io.github.easly1989.cloudbank.ui

import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/** [number] goes along with a change: the server runs it once under that number, and gives the first answer again. */
class Request(val method: String, val path: String, val body: String? = null, val number: String? = null)

class Answer(val status: Int, val body: String)

/** The way to the server, which is a program of its own on Android and can be a part of the app elsewhere. */
fun interface Door {
    /** Throws [NoAnswer]. May ask for a read again by itself, but never for a change. */
    suspend fun ask(request: Request): Answer
}

sealed class Failed(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Nobody knows whether the server did what it was asked. */
class NoAnswer(cause: Throwable? = null) : Failed("no answer", cause)

class Refused(val status: Int, message: String, val code: String = "") : Failed(message)

/** The phone has no space for a file. */
class NoSpace(cause: Throwable) : Failed("no space", cause)

@Serializable data class Wallet(val id: Long)

@Serializable
data class Account(
    val id: Long,
    val name: String,
    val closed: Boolean = false,
    val currencyCode: String,
    val currencySymbol: String,
    val currencySymbolPrefix: Boolean,
    val currencyDecimalChar: String,
    val currencyGroupChar: String,
    val currencyFracDigits: Int,
)

@Serializable data class Payee(val id: Long, val name: String, val defaultCategoryId: Long? = null)
@Serializable data class Category(val id: Long, val name: String, val parentId: Long? = null)

@Serializable
data class Transaction(
    val id: Long,
    val date: String,
    val amount: Long,
    val status: Int = 0,
    val memo: String = "",
    val payeeName: String = "",
    val categoryName: String = "",
    val isSplit: Boolean = false,
    val tags: List<String> = emptyList(),
    val transferId: Long? = null,
    val transferAccountId: Long? = null,
    val attachmentCount: Int = 0,
    val fromMail: Boolean = false,
    val runningBalance: Long = 0,
)

@Serializable data class Summary(val bank: Long, val today: Long, val future: Long)
@Serializable data class RegisterPage(val rows: List<Transaction>, val summary: Summary, val total: Int)
@Serializable private data class Position(val index: Int)
@Serializable private data class Person(val preferences: JsonObject = JsonObject(emptyMap()))
@Serializable private data class Problem(val error: Words) { @Serializable data class Words(val code: String = "", val message: String = "") }

internal val json = Json { ignoreUnknownKeys = true }

/** The few calls that the screens use. */
class Api(private val door: Door, private val work: CoroutineContext = Dispatchers.Default) {
    suspend fun wallets(): List<Wallet> = get("/wallets")
    suspend fun accounts(wallet: Long): List<Account> = get("/wallets/$wallet/accounts")
    suspend fun payees(wallet: Long): List<Payee> = get("/wallets/$wallet/payees")
    suspend fun categories(wallet: Long): List<Category> = get("/wallets/$wallet/categories")
    suspend fun dateFormat() = get<Person>("/auth/me").preferences["dateFormat"]?.jsonPrimitive?.contentOrNull ?: "iso"

    suspend fun register(wallet: Long, account: Long, today: String, offset: Int, limit: Int, text: String, from: String = ""): RegisterPage =
        get("/wallets/$wallet/transactions/register?accountId=$account&today=$today&offset=$offset&limit=$limit&q=${inAddress(text)}&from=$from")

    /** Where a row is in the register, from the newest. */
    suspend fun position(wallet: Long, account: Long, today: String, transaction: Long) =
        get<Position>("/wallets/$wallet/transactions/register/position?accountId=$account&today=$today&transactionId=$transaction").index

    suspend fun create(wallet: Long, body: String, number: String): Transaction =
        read(Request("POST", "/wallets/$wallet/transactions", body, number))

    private suspend inline fun <reified T> get(path: String): T = read(Request("GET", path))

    private suspend inline fun <reified T> read(request: Request): T = withContext(work) {
        val answer = door.ask(Request(request.method, "/api/v1" + request.path, request.body, request.number))
        if (answer.status !in 200..299) {
            val why = runCatching { json.decodeFromString<Problem>(answer.body).error }.getOrDefault(Problem.Words())
            throw Refused(answer.status, why.message, why.code)
        }
        json.decodeFromString(answer.body)
    }
}

private fun inAddress(text: String) = text.encodeToByteArray().joinToString("") {
    val c = it.toInt().toChar()
    if (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9') "$c" else "%" + (it.toInt() and 0xff).toString(16).padStart(2, '0')
}
