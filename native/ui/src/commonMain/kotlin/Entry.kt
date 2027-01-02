package io.github.easly1989.cloudbank.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val DRAFT = "draft"

/** An entry that is not saved yet. It is kept when the app ends. */
@Serializable
data class Draft(
    /** Of this one save, however often it is sent. */
    val number: String,
    val wallet: Long,
    val account: Account,
    val date: String,
    val expense: Boolean = true,
    val amount: String = "",
    val payee: Payee? = null,
    val category: Category? = null,
    val status: Int = 0,
    val memo: String = "",
    /** What was sent, while nobody knows whether it is saved. It is sent again as it was. */
    val sent: String? = null,
) {
    val minor get() = parseAmount(amount, account.currencyFracDigits)?.takeIf { it > 0 }
}

/** The form for a new transaction. */
@Stable
class EntryModel(
    private val api: Api,
    private val keep: Keep,
    private val scope: CoroutineScope,
    private val newNumber: () -> String,
    private val onSaved: suspend (Account, Long) -> Unit,
) {
    var draft by mutableStateOf<Draft?>(null)
        private set
    var open by mutableStateOf(false)
        private set
    var saving by mutableStateOf(false)
        private set

    /** Why the server refused the last save. */
    var refusal by mutableStateOf<String?>(null)
        private set

    /** The last save had another text, and the server has that one. */
    var savedBefore by mutableStateOf(false)
        private set
    var payees by mutableStateOf(emptyList<Payee>())
        private set
    var categories by mutableStateOf(emptyList<Category>())
        private set

    /** The last save got no answer. Until it has one nothing can be changed. */
    val unanswered get() = draft?.sent != null && !saving

    /** Gets the draft of the app's last time back. */
    suspend fun restore() {
        draft = keep.read(DRAFT)?.let { runCatching { json.decodeFromString<Draft>(it) }.getOrNull() }
        open = draft?.sent != null // it waits for its answer
    }

    /** Opens the draft that is there, or a new one. */
    fun open(wallet: Long, account: Account, today: String) {
        if (draft == null) draft = Draft(newNumber(), wallet, account, today)
        refusal = null
        open = true
        val from = draft!!.wallet
        scope.launch {
            try {
                payees = api.payees(from)
                categories = api.categories(from)
            } catch (_: Failed) { // the form does without them
            }
        }
    }

    /** The draft stays for the next time. */
    fun close() {
        open = false
    }

    /** The person has read of [savedBefore]. */
    fun understood() {
        savedBefore = false
    }

    fun discard() {
        if (saving || draft?.sent != null) return
        draft = null
        open = false
        scope.launch { keep.write(DRAFT, null) }
    }

    fun change(to: Draft.() -> Draft) {
        val now = draft?.takeIf { it.sent == null && !saving } ?: return
        draft = now.to()
        scope.launch {
            try {
                keep.write(DRAFT, json.encodeToString(draft ?: return@launch))
            } catch (_: NoSpace) {
            }
        }
    }

    /** An empty category becomes the payee's usual one. */
    fun choose(payee: Payee?) = change {
        copy(payee = payee, category = category ?: categories.find { it.id == payee?.defaultCategoryId })
    }

    fun save() {
        val now = draft ?: return
        if (saving) return
        val body = now.sent ?: body(now) ?: return
        saving = true
        refusal = null
        scope.launch {
            var saved: Long? = null
            try {
                val sent = now.copy(sent = body)
                keep.write(DRAFT, json.encodeToString(sent)) // first: the app can end before the answer
                draft = sent
                saved = api.create(now.wallet, body, now.number).id
                keep.write(DRAFT, null)
                draft = null
                open = false
            } catch (_: NoAnswer) {
            } catch (_: NoSpace) {
                refusal = ""
            } catch (e: Refused) {
                if (e.code == "number_reused") {
                    keep.write(DRAFT, null)
                    draft = null
                    open = false
                    savedBefore = true
                } else if (e.status < 500) { // after an error of its own the server may have saved it, for all that this knows
                    refusal = e.message
                    val again = now.copy(sent = null)
                    draft = again
                    try {
                        keep.write(DRAFT, json.encodeToString(again))
                    } catch (_: NoSpace) {
                        keep.write(DRAFT, null) // or the next start would take it for one without an answer
                    }
                }
            } finally {
                saving = false
            }
            saved?.let { onSaved(now.account, it) } // the next entry does not wait for it
        }
    }

    private fun body(draft: Draft): String? {
        val amount = draft.minor ?: return null
        return buildJsonObject {
            put("accountId", draft.account.id)
            put("date", draft.date)
            put("amount", if (draft.expense) -amount else amount)
            put("status", draft.status)
            put("payeeId", draft.payee?.id)
            put("categoryId", draft.category?.id)
            put("memo", draft.memo)
        }.toString()
    }
}
