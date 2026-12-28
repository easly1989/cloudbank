package io.github.easly1989.cloudbank

import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Ends a task whose [Line] was left. An Error, or it would pass for a file that did not work. */
internal class Left : Error()

/**
 * Does one task at a time, on a thread of its own. The app of a folder may never answer, and nothing ends
 * such a task. So the line is left for a new one, and what the old one still finds out is not noted. For its
 * files that is the same as when the app is killed there.
 */
internal class Line(val name: String) {
    private val thread = Executors.newSingleThreadExecutor()
    private var left = false

    /** How many tasks the person waits for. */
    val asked = AtomicInteger()

    /** Calls [done] at the end, also when there was no time for [task]. */
    fun run(task: () -> Unit, done: () -> Unit) = thread.execute {
        try {
            note {}
            task()
        } catch (_: Left) {
        } finally {
            done()
        }
    }

    @Synchronized fun note(write: () -> Unit) {
        if (left) throw Left()
        write()
    }

    @Synchronized fun leave() {
        left = true
        thread.shutdown()
    }
}
