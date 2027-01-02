package io.github.easly1989.cloudbank.ui

/** The words of these screens, as the web pages have them (web/src/i18n/locales) where those have the same. */
class Texts(
    val weekdays: List<String>,
    val today: String, val yesterday: String,
    val reconciled: String, val future: String,
    val transfer: String, val split: String, val needsCategory: String, val noPayee: String, val attachments: String, val fromMail: String,
    val statuses: List<String>,
    val search: String, val clear: String, val jump: String, val add: String, val loading: String, val ledger: String,
    val empty: String, val noMatch: String,
    val newTransaction: String, val expense: String, val income: String, val payee: String, val amount: String, val category: String, val date: String,
    val account: String, val status: String, val memo: String, val save: String, val cancel: String, val discard: String, val close: String, val confirm: String, val none: String,
    val starting: String, val unanswered: String, val notSaved: String, val savedBefore: String, val toRegister: String, val notShown: String,
    val noAccount: String, val noServer: String, val tryAgain: String, val openBackup: String, val restoring: String, val badBackup: String,
)

private val english = Texts(
    listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"), "Today", "Yesterday",
    "Reconciled", "Future",
    "Transfer", "Split", "Needs a category", "No payee", "Attachments", "From a mail: the bank has not confirmed it yet",
    listOf("None", "Cleared", "Reconciled", "Remind", "Void"),
    "Search the register", "Clear search", "Go to a date", "Add transaction", "Loading this transaction…", "Account ledger",
    "No transactions in this account yet.", "No transaction matches the filters.",
    "New transaction", "Expense", "Income", "Payee", "Amount", "Category", "Date",
    "Account", "Status", "Memo", "Save", "Cancel", "Discard", "Close", "Confirm", "None",
    "CloudBank is starting. You can already type.",
    "CloudBank did not answer, so this may be saved or not. Tap Save again: it is never saved twice.",
    "Not saved.",
    "This transaction was saved before, as you sent it the first time. Check it in the register.", "Go to the register",
    "The transaction is saved, but CloudBank could not show it.",
    "There are no accounts here yet.", "CloudBank did not start.", "Try again", "Open a backup", "Opening the backup…", "This file cannot be used. Nothing was changed.",
)

private val italian = Texts(
    listOf("lun", "mar", "mer", "gio", "ven", "sab", "dom"), "Oggi", "Ieri",
    "Riconciliato", "Futuro",
    "Giroconto", "Suddivisa", "Serve una categoria", "Nessun beneficiario", "Allegati", "Dalla mail: la banca non l'ha ancora confermata",
    listOf("Nessuno", "Verificata", "Riconciliata", "Promemoria", "Annullata"),
    "Cerca nel registro", "Svuota la ricerca", "Vai a una data", "Aggiungi transazione", "Caricamento della transazione…", "Registro del conto",
    "Nessuna transazione in questo conto.", "Nessuna transazione corrisponde ai filtri.",
    "Nuova transazione", "Uscita", "Entrata", "Beneficiario", "Importo", "Categoria", "Data",
    "Conto", "Stato", "Note", "Salva", "Annulla", "Scarta", "Chiudi", "Conferma", "Nessuno",
    "CloudBank si sta avviando. Puoi già scrivere.",
    "CloudBank non ha risposto: può essere salvata oppure no. Tocca di nuovo Salva: non viene mai salvata due volte.",
    "Non salvata.",
    "Questa transazione era già stata salvata, come l'hai inviata la prima volta. Controllala nel registro.", "Vai al registro",
    "La transazione è salvata, ma CloudBank non è riuscito a mostrarla.",
    "Qui non ci sono ancora conti.", "CloudBank non si è avviato.", "Riprova", "Apri un backup", "Apertura del backup…", "Questo file non si può usare. Non è cambiato niente.",
)

fun textsFor(language: String) = if (language == "it") italian else english
