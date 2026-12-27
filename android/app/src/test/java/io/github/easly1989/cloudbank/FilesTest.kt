package io.github.easly1989.cloudbank

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FilesTest {
    @Test fun `a name from a page leads nowhere else`() {
        for ((name, clean) in listOf(
            "wallet-1-backup.json" to "wallet-1-backup.json",
            "Conto à vista (2026).csv" to "Conto à vista (2026).csv",
            "../../files/port" to "_.._files_port",
            "a\\b:c*?.txt" to "a_b_c__.txt",
            "..." to "cloudbank",
            "" to "cloudbank",
            " .hidden " to "hidden",
            "line\nbreak\u0000.csv" to "line_break_.csv",
            "gpj.\u202Eexe" to "gpj._exe", // would show as gpj.exe turned round
        )) assertEquals(clean, cleanName(name))
    }

    @Test fun `a long name fits and keeps its ending`() {
        val name = cleanName("界".repeat(500) + ".json")
        assertTrue(name, name.endsWith("界.json") && name.toByteArray().size < 255)
        assertTrue(cleanName("a." + "b".repeat(500)).length < 255)
    }

    @Test fun `no app can name a file of ours`() {
        val own = "io.github.easly1989.cloudbank.files"
        for ((scheme, authority, foreign) in listOf(
            Triple("content", "com.android.externalstorage.documents", true),
            Triple("content", "10@com.android.externalstorage.documents", true), // of a work profile
            Triple("file", "", false),
            Triple("file", null, false),
            Triple(null, null, false),
            Triple("content", own, false),
            Triple("content", "0@$own", false),
        )) assertEquals("$scheme://$authority", foreign, isForeign(scheme, authority, own))
    }

    @Test fun `a file counts as removed only when that is sure`() {
        assertTrue(removed({ true }) { null })
        assertFalse("no access", removed({ throw SecurityException() }) { null })
        assertFalse("refused", removed({ false }) { null })
        assertFalse("a part is left", removed({ true }) { 5 })
        assertFalse("an empty file is left", removed({ true }) { 0 })
    }

    @Test fun `only a single known kind narrows what is offered`() {
        for ((accept, kind) in listOf(
            arrayOf("image/*") to "image/*",
            arrayOf("") to "*/*",
            arrayOf<String>() to "*/*",
            arrayOf(".ofx") to "*/*",
            arrayOf(".json", "application/json") to "*/*",
            arrayOf(".xhb", "application/xml", "text/xml") to "*/*",
        )) assertEquals(accept.joinToString(), kind, kind(accept))
    }
}
