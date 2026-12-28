package io.github.easly1989.cloudbank

import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LineTest {
    @Test fun `a line that is stuck is left for another, and notes nothing more`() {
        val noted = Collections.synchronizedList(mutableListOf<String>())
        val (stuck, answers) = List(2) { CountDownLatch(1) }
        val told = CountDownLatch(2)
        val old = Line("old")
        old.run({
            old.note { noted += "began" }
            stuck.countDown()
            answers.await()
            old.note { noted += "late" }
        }, told::countDown)
        old.run({ noted += "waited behind it" }, told::countDown)
        stuck.await()
        old.leave()

        val new = Line("new")
        val done = CountDownLatch(1)
        new.run({ new.note { noted += "new" } }, done::countDown)
        assertTrue("the new line waits for the old one", done.await(5, SECONDS))
        answers.countDown()
        assertTrue("both ends are told", told.await(5, SECONDS))
        assertEquals(listOf("began", "new"), noted)
        new.leave()
    }
}
