package io.github.easly1989.cloudbank.proof

import io.github.easly1989.cloudbank.Running
import io.github.easly1989.cloudbank.ui.Door
import io.github.easly1989.cloudbank.ui.NoAnswer
import io.github.easly1989.cloudbank.ui.Request
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Puts a backup in the place of no data. The server refuses when there is any. [before] runs once the file is good. */
internal suspend fun restore(backup: File, start: () -> Running, door: Door, before: suspend () -> Unit): Boolean {
    val good = withContext(Dispatchers.IO) {
        try {
            start().check(backup).first == 200
        } catch (_: IOException) {
            false
        }
    }
    if (!good) return false
    before()
    try {
        if (door.ask(Request("POST", "/api/v1/app/restore/apply?ifEmpty=true")).status != 204) return false
    } catch (_: NoAnswer) { // what follows tells
    }
    // That server ends, and the next one puts the data in its place.
    repeat(40) {
        delay(300)
        try {
            val outcome = door.ask(Request("GET", "/api/v1/app/restore")).body
            if ("\"waiting\"" !in outcome) return "\"done\"" in outcome
        } catch (_: NoAnswer) { // between the two
        }
    }
    return false
}
