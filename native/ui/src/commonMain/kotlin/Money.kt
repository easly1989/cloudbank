package io.github.easly1989.cloudbank.ui

private fun scale(digits: Int) = (1..digits).fold(1L) { all, _ -> all * 10 }

/** An amount in the account's form, as the web pages write it (web/src/money.ts). */
fun Account.format(amount: Long): String {
    val scale = scale(currencyFracDigits)
    // Not the absolute value: the lowest Long has none.
    val whole = (amount / scale).toString().removePrefix("-")
    val part = (amount % scale).toString().removePrefix("-").padStart(currencyFracDigits, '0')
    val group = if (currencyGroupChar == " ") "\u00a0" else currencyGroupChar
    val figure = whole.reversed().chunked(3).joinToString(group.reversed()).reversed() +
        if (currencyFracDigits > 0) currencyDecimalChar.ifEmpty { "." } + part else ""
    val before = if (currencySymbolPrefix) currencySymbol else ""
    val after = if (!currencySymbolPrefix && currencySymbol != "") " $currencySymbol" else ""
    return (if (amount < 0) "-" else "") + before + figure + after
}

/**
 * Reads what a person typed, without its sign. The last point or comma is the decimal one, and more
 * digits than the currency has are rounded, half away from zero. Null when there is no amount, or too large a one.
 */
fun parseAmount(text: String, digits: Int): Long? {
    val kept = text.filter { it in '0'..'9' || it == '.' || it == ',' }
    val point = if (digits > 0) kept.indexOfLast { it !in '0'..'9' } else -1
    val whole = (if (point < 0) kept else kept.take(point)).filter { it in '0'..'9' }
    val part = if (point < 0) "" else kept.drop(point + 1)
    if (whole.isEmpty() && part.isEmpty()) return null
    val exact = (whole + part.take(digits).padEnd(digits, '0')).toLongOrNull() ?: return null
    return if (part.length > digits && part[digits] >= '5') exact + 1 else exact
}
