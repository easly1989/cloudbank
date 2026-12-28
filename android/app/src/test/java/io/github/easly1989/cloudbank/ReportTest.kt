package io.github.easly1989.cloudbank

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReportTest {
    private fun log(vararg lines: String) =
        report("3.22.0", "16 (API 36)", "Google Pixel 9", "com.google.android.webview 143.0", Trouble.STOPPED, lines.toList())
            .substringAfter("left out):\n").split("\n")

    private fun line(level: String, msg: String, more: String = "") = """{"time":"2026-12-27T08:13:05.123456+01:00","level":"$level","msg":"$msg"$more}"""

    @Test fun `the report says what is needed to find the fault`() {
        val text = report("3.22.0", "16 (API 36)", "Google Pixel 9", "com.google.android.webview 143.0", Trouble.FULL, listOf("The server stopped (1)"))
        for (part in listOf("3.22.0", "16 (API 36)", "Google Pixel 9", "143.0", Trouble.FULL.words, "The server stopped (1)")) assertTrue(part, part in text)

        assertEquals(
            listOf(
                "08:13:05 INFO starting cloudbank",
                "08:13:05 ERROR fatal apply 0088_ database or disk is full",
                "The server stopped (1)",
            ),
            log(
                line("INFO", "starting cloudbank", ""","version":"dev","addr":"127.0.0.1:38211","data_dir":"/data/user/0/io.github.easly1989.cloudbank/files/cloudbank","demo":false"""),
                line("ERROR", "fatal", ""","error":"apply 0088_import_ref_days.sql: database or disk is full""""),
                "The server stopped (1)",
            ),
        )
        assertEquals(listOf("08:13:05 WARN […]"), log(line("WARN", "Mario Rossi paid 123456")))
        assertEquals(
            listOf("java.io.IOException Cannot run program permission denied"),
            log("java.io.IOException: Cannot run program \"/data/app/~~x==/lib/arm64/libcloudbank.so\": permission denied"),
        )
    }

    @Test fun `a crash says where in the code it was`() = assertEquals(
        listOf(
            "panic: runtime error index out of range",
            "goroutine 1",
            "main.(*phoneServer).apply",
            "phone_on.go:92",
            "github.com/easly1989/cloudbank/server/internal/ai.Read",
            "SIGSYS",
        ),
        log(
            "panic: runtime error: index out of range [5] with length 3",
            "goroutine 1 [running]:",
            "main.(*phoneServer).apply(0xc000012345, {0x7b, 0x1234})",
            "\t/home/mario/cloudbank/server/cmd/cloudbank/phone_on.go:92 +0x1d",
            "github.com/easly1989/cloudbank/server/internal/ai.Read(0x12)",
            "SIGSYS: bad system call",
        ),
    )

    @Test fun `nothing of the person is in the report`() {
        val personal = listOf(
            "Mario", "Rossi", "1.234,56", "123456", "-1250", "EUR", "IT60X0542811101000000123456", "mario.rossi@example.com", "sk-typed-by-hand",
            "192.168.1.20", "127.0.0.1", "fe80::1", "/storage", "Affitto", "example.com", "3K9x_secret-of-43",
        )
        val lines = listOf(
            line("ERROR", "fatal", ""","error":"payee \"Mario Rossi\" of 1.234,56 EUR: constraint failed: Affitto""""),
            line("WARN", "Mario Rossi paid 123456", ""","iban":"IT60X0542811101000000123456""""),
            line("ERROR", "app: backup or restore", ""","error":"open /storage/emulated/0/Mario Rossi/conto.zip: permission denied""""),
            line("WARN", "AI payee cleanup", ""","err":"Post \"http://192.168.1.20:11434/v1\": Bearer sk-typed-by-hand: connection refused""""),
            line("INFO", "http: panic serving 127.0.0.1:38211: Mario -1250\\ngoroutine 7 [running]:"),
            "panic: Mario Rossi mario.rossi@example.com",
            "panic: unexpected amount -1250",
            "Mario.Rossi(1.234,56)",
            "main: Affitto (1.234,56)",
            "\t/home/Mario/Rossi.go:12",
            "Affitto",
            "CB_APP_SECRET=3K9x_secret-of-43",
            "java.io.IOException: http://example.com/ fe80::1 failed",
            "The server stopped (1) Mario",
            """{"time":"Mario","level":"Rossi"}""",
        )
        val text = log(*lines.toTypedArray()).joinToString("\n")
        for (part in personal) assertFalse("$part in:\n$text", part.lowercase() in text.lowercase())
        assertTrue(text, "permission denied" in text && "connection refused" in text && "constraint failed" in text)
    }

    @Test fun `what is left out takes one line, however much it is`() = assertEquals(
        listOf("[…]", "The server stopped (2)", "[…]"),
        log("one", "two", "The server stopped (2)", "three", "four"),
    )

    @Test fun `the screen promises only what is known`() {
        val here = R.string.data_is_here
        assertEquals(listOf(here, R.string.try_again_helps), lead(Trouble.STOPPED, true))
        assertEquals(listOf(R.string.try_again_helps), lead(Trouble.PAGE, false))
        assertEquals("a try would begin an update again", listOf(here, R.string.slow), lead(Trouble.SLOW, true))
        assertEquals(listOf(R.string.data_damaged), lead(Trouble.DAMAGED, true))
        for (known in listOf(Trouble.FULL, Trouble.WEB_VIEW)) assertEquals(listOf(here), lead(known, true))
    }

    @Test fun `the cause is what the last server said`() {
        val full = line("ERROR", "fatal", ""","error":"apply 0088_x.sql: database or disk is full"""")
        val stopped = "The server stopped (1)"
        for ((lines, free, trouble) in listOf(
            Triple(listOf(full, stopped), 9_000_000L, Trouble.FULL),
            Triple(listOf("java.io.IOException: write failed: ENOSPC (No space left on device)"), 9_000_000L, Trouble.FULL),
            Triple(listOf(stopped), 0L, Trouble.FULL),
            Triple(listOf(line("ERROR", "fatal", ""","error":"file is not a database"""), stopped), 9_000_000L, Trouble.DAMAGED),
            Triple(listOf(line("ERROR", "http: malformed response"), stopped), 9_000_000L, Trouble.STOPPED),
            Triple(listOf(full, stopped, line("INFO", "starting cloudbank"), stopped), 9_000_000L, Trouble.STOPPED),
            Triple(emptyList(), 9_000_000L, Trouble.STOPPED),
        )) assertEquals("$lines", trouble, trouble(lines, free))
    }
}
