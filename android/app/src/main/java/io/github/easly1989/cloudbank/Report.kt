package io.github.easly1989.cloudbank

/** Why the app shows its failure screen, with the words for it in the report. */
internal enum class Trouble(val words: String) {
    STOPPED("The server does not start"),
    SLOW("The server is not ready after a long wait"),
    FULL("No space left on the phone"),
    DAMAGED("The database is damaged"),
    WEB_VIEW("Android System WebView is missing or too old"),
    PAGE("The page does not open"),
}

/** What the server's last words say of why it does not start. [free] is the space left, in bytes. */
internal fun trouble(lines: List<String>, free: Long): Trouble {
    val last = lines.lastOrNull { !it.startsWith("The server ") }.orEmpty()
    return when {
        // With less than this SQLite cannot even open a database, and calls that an I/O error.
        free < 1_000_000 || Regex("no space left|disk is full|ENOSPC", RegexOption.IGNORE_CASE) in last -> Trouble.FULL
        Regex("database disk image is malformed|file is not a database") in last -> Trouble.DAMAGED
        else -> Trouble.STOPPED
    }
}

/** What the person may send, word for word. It is for who looks into it, so it is always in English. */
internal fun report(app: String, android: String, phone: String, webView: String, trouble: Trouble, lines: List<String>): String {
    val log = lines.map(::harmless).fold(listOf<String>()) { all, line -> if (line == LEFT_OUT && all.lastOrNull() == line) all else all + line }
    return """
        |CloudBank $app
        |Android $android
        |Phone: $phone
        |Android System WebView: $webView
        |Problem: ${trouble.words}
        |
        |The server's last lines ($LEFT_OUT is what was left out):
        |
    """.trimMargin() + log.takeLast(100).joinToString("\n")
}

private const val LEFT_OUT = "[…]"

/**
 * Of a line of the log only what is known to be harmless, whatever else is in it. An error can
 * name a payee, a file or an address, so no part of one passes because it looks like none.
 */
private fun harmless(line: String): String {
    val parts = HARMLESS.findAll(line).map { it.value }.toList()
    return (if (parts.all(WHEN::matches)) parts + LEFT_OUT else parts).joinToString(" ")
}

/** What says nothing without the words after it. */
private val WHEN = Regex("[0-9:]{8}|DEBUG|INFO|WARN|ERROR")

private val HARMLESS = Regex(
    listOf(
        // The time and level of a line of the server.
        """(?<=^\{"time":"\d{4}-\d\d-\d\dT)\d\d:\d\d:\d\d""", """(?<="level":")(?:DEBUG|INFO|WARN|ERROR)(?=")""",
        // What it says while it starts and stops.
        "starting cloudbank", "no container memory limit read", "database ready", "secret encryption", "shutdown signal received", """(?<="msg":")fatal(?=")""",
        "the restored data is in place", "the restored data did not open", "the restored database is not there",
        "could not remove what a backup or a restore left", "the phone's time zone is not known", "ready line",
        "web push disabled", "closing database", "http: panic serving",
        // Where it failed.
        """\bapply \d{4}_""", "create data dir", "lock the data dir", "another server uses the data folder",
        "open (?:write|read|health) pool", "create schema_migrations", "read migrations", "begin sync epoch",
        "borrow the app's socket", "the app's socket is", "CB_(?:APP_SECRET|ADDR) must",
        // What the system and SQLite say.
        "no space left on device", "permission denied", "operation not permitted", "read-only file system", "input/output error",
        "no such file or directory", "not a directory", "too many open files", "cannot allocate memory", "connection refused",
        "i/o timeout", "database or disk is full", "disk I/O error", "database disk image is malformed", "file is not a database",
        "unable to open database file", "database is locked", "attempt to write a readonly database", "constraint failed",
        "no such table", "no such column", """\b(?:ENOSPC|EACCES|EPERM|EROFS|EIO|ENOENT|EMFILE|ENOMEM)\b""",
        // A crash of the server: what kind, and where in its code.
        "^panic:", "^fatal error:", "runtime error", "index out of range", "slice bounds out of range", "integer divide by zero",
        "invalid memory address or nil pointer dereference", "assignment to entry in nil map",
        "concurrent map (?:writes|iteration and map write|read and map write)", "out of memory", "stack overflow",
        "all goroutines are asleep - deadlock", """\bSIG(?:SEGV|ABRT|BUS|ILL|SYS|KILL)\b""", """^goroutine \d+""",
        """^(?:main|runtime|net|os|io|sync|syscall|internal|database|encoding|reflect|github\.com|golang\.org)[./](?:[\w./-]|\(\*\w+\))+(?=\()""",
        """(?<=/)[a-z0-9_]+\.go:\d+(?= \+0x)""",
        // What the app itself says.
        """^The server stopped \(-?\d+\)$""", "The server refused to start", "Other programs have the ports", "Cannot run program",
        """^(?:java|javax|android)\.[\w.$]+(?:Exception|Error)\b""",
    ).joinToString("|"),
)
