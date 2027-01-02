package io.github.easly1989.cloudbank.ui

/** Days since 1970-01-01 of a date as YYYY-MM-DD. */
internal fun dayNumber(date: String): Long {
    val (year, month, day) = date.split("-").map { it.toLong() }
    val y = if (month <= 2) year - 1 else year // the year begins in March: the leap day is its last
    val inYear = (153 * ((month + 9) % 12) + 2) / 5 + day - 1
    return 365 * y + y / 4 - y / 100 + y / 400 + inYear - 719468
}

internal fun dateOf(dayNumber: Long): String {
    val day = dayNumber + 719468
    val era = day.floorDiv(146097)
    val inEra = day - era * 146097
    val year = (inEra - inEra / 1460 + inEra / 36524 - inEra / 146096) / 365
    val inYear = inEra - (365 * year + year / 4 - year / 100)
    val m = (5 * inYear + 2) / 153
    val month = if (m < 10) m + 3 else m - 9
    val y = year + era * 400 + if (month <= 2) 1 else 0
    fun Long.two() = toString().padStart(2, '0')
    return "${y.toString().padStart(4, '0')}-${month.two()}-${(inYear - (153 * m + 2) / 5 + 1).two()}"
}

internal fun dayAfter(date: String) = dateOf(dayNumber(date) + 1)

/** A date in the form that the person chose in the settings. */
internal fun inForm(date: String, form: String): String {
    val (y, m, d) = date.split("-")
    return when (form) {
        "dmy" -> "$d/$m/$y"
        "mdy" -> "$m/$d/$y"
        else -> date
    }
}

/** The words of a day's header. */
internal fun dayTitle(date: String, today: String, form: String, texts: Texts): String {
    val number = dayNumber(date)
    val title = "${texts.weekdays[(number + 3).mod(7)]} ${inForm(date, form)}"
    return when (dayNumber(today) - number) {
        0L -> "${texts.today} · $title"
        1L -> "${texts.yesterday} · $title"
        else -> title
    }
}
