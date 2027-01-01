package io.github.easly1989.cloudbank

import org.junit.Assert.assertEquals
import org.junit.Test

class PageClientTest {
    private val origin = "http://127.0.0.1:4321"

    private fun fate(address: String) = when {
        inside(address, origin) -> "inside"
        goesOut(address, origin) -> "out"
        else -> "refused"
    }

    @Test fun `only the exact address of the server stays inside`() {
        for (address in listOf(origin, "$origin/", "$origin/transactions?account=1#top")) {
            assertEquals(address, "inside", fate(address))
        }
        val others = listOf(
            "http://127.0.0.1/", "http://127.0.0.1:43210/", "http://127.0.0.1:432/", "https://127.0.0.1:4321/",
            "http://127.0.0.1:4321@example.com/", "http://127.0.0.1:4321.example.com/", "http://localhost:4321/",
            "http://127.0.0.2:4321/", "https://example.com/?$origin/",
        )
        for (address in others) {
            assertEquals(address, "out", fate(address))
            assertEquals(address, true, refused(address, origin))
        }
    }

    @Test fun `the app opens again at a page, not at a file`() {
        for (place in listOf("/", "/settings/app", "/transactions?q=1.50", "/settings/app#a.b")) assertEquals(place, true, isPage(place))
        for (place in listOf("/licences.txt", "/licences.txt?x=1")) assertEquals(place, false, isPage(place))
    }

    @Test fun `a page that always fails gets no more tries, and one that fails now and then does`() {
        val tries = Tries(6)
        assertEquals(List(6) { true } + false, List(7) { tries.another(1_000_000L + it * 100) })
        assertEquals("a minute later", true, tries.another(1_061_000))
        repeat(20) { assertEquals(true, tries.another(2_000_000L + it * 60_000)) }
        repeat(6) { tries.another(4_000_000) }
        tries.forget() // the person tries again
        assertEquals(true, tries.another(4_000_100))
    }

    @Test fun `only web and mail links open outside`() {
        assertEquals("out", fate("mailto:someone@example.com"))
        val others = listOf(
            "file:///data/data/x", "content://media/1", "intent://x#Intent;scheme=http;end", "tel:123",
            "javascript:alert(1)", "data:text/html,x", "about:blank", "market://details?id=x", "",
        )
        for (address in others) assertEquals(address, "refused", fate(address))
    }

    @Test fun `a page may use its own files and what it holds itself`() {
        for (address in listOf("$origin/assets/x.js", "data:image/png;base64,AA==", "blob:$origin/1")) {
            assertEquals(address, false, refused(address, origin))
        }
    }
}
