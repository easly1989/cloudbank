package io.github.easly1989.cloudbank.devicetest

import android.graphics.Rect
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import java.time.LocalDate
import kotlin.random.Random
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's own screens: while the server starts, and when it does not. They need no WebView. */
class StartOnPhoneTest : PageTest() {
    @Test fun aServerThatKeepsDyingIsSaidAndTryAgainStartsIt() {
        open()
        val before = running()
        val account = Account(before).apply { save(before, "still here") }
        killAllServers()
        untilTrue("the failure screen") { says(FAILED) }
        assertTrue("the data is there, and the screen does not say so", says("Your data is still on this phone"))
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        for (button in listOf("Try again", COPY, REPORT)) {
            val place = Rect().also(until(button) { find { "${it.text}" == button } }::getBoundsInScreen)
            assertTrue("$button is too low for a finger: $place", place.height() >= (48 * density).toInt())
        }

        press(REPORT)
        val report = until("the report") { find { "Problem: " in "${it.text}" }?.text?.toString() }
        for (part in listOf("Android ${Build.VERSION.RELEASE}", Build.MODEL, "starting cloudbank", "The server stopped (")) {
            assertTrue("$part is not in: $report", part in report)
        }
        for (part in listOf(before.secret, before.key, "/data/", "127.0.0.1", "still here")) assertFalse("the report has what it must not", part in report)
        press("Cancel")

        press("Try again")
        val after = running()
        assertNotEquals(before.pid, after.pid)
        assertEquals(listOf("still here"), account.saved(after))
        assertFalse("something was sent", CHOOSER in activityLog(began))
    }

    @Test fun aServerThatHangsIsSaidAndTryAgainReplacesIt() {
        val hung = openHung()
        untilTrue("the failure screen", 130_000) { says(FAILED) }
        assertEquals("it may still get ready", listOf(hung), servers())
        assertTrue("the screen asks for the wrong thing", says("taking longer than usual") && !says("Trying again is usually enough"))

        press(REPORT)
        press("Share…")
        untilTrue("the phone asks where to send it") { CHOOSER in activityLog(began) }
        open() // Android closes what is over the app's screen
        press("Try again")
        assertNotEquals(hung, running().pid)
    }

    @Test fun aWebViewThatIsTurnedOffIsSaidAndThePageComesWhenItIsOnAgain() {
        open()
        running()
        withoutWebView("Android System WebView is missing or too old") {
            press("Update WebView")
            untilTrue("another app opens") { onTop().let { it != null && it != APP } }
        }
        open()
        if (chrome() >= OLDEST_CHROME) waitForPage()
    }

    /** The first servers were killed, so their last changes are only in the database's -wal. */
    @Test fun theDataSavedWithoutAServerIsRestoredByTheNext() {
        open()
        val first = running()
        val account = Account(first).apply { save(first, "before the copy") }
        attach(account, first, "receipt.jpg", "image/jpeg", Random.nextBytes(100_000))
        killAllServers()
        untilTrue("the failure screen") { says(FAILED) }
        assertTrue("the -wal is empty", size("$FILES/cloudbank/cloudbank.db-wal") > 0)
        press(COPY)
        val name = saveAs("cloudbank-${LocalDate.now()}.zip")
        untilTrue("the copy is saved") { size("$DOWNLOADS/$name") > 0 && "unfinished-save" !in sh("su 0 ls $FILES") }
        untilTrue("our copy is gone") { sh("su 0 ls /data/data/$APP/no_backup/saving").isEmpty() }

        val server = running() // the return from "Save as" has started it
        account.save(server, "after the copy")
        val zip = raw("su 0 cat $DOWNLOADS/$name").use { it.readBytes() }
        val put = connect(server, "PUT", "/api/v1/app/restore", 60_000)
        put.setRequestProperty("Content-Type", "application/zip")
        put.doOutput = true
        put.setFixedLengthStreamingMode(zip.size)
        put.outputStream.use { it.write(zip) }
        val status = put.responseCode
        val seen = (if (status == 200) put.inputStream else put.errorStream).use { it.readBytes().decodeToString() }
        assertEquals(seen, 200, status)
        assertEquals(seen, 1, JSONObject(seen).getJSONArray("wallets").getJSONObject(0).getInt("transactions"))
        assertEquals(seen, listOf(1, 0), listOf("attachments", "missingAttachments").map(JSONObject(seen)::getInt))
        call(server, "POST", "/api/v1/app/restore/apply")
        val next = until("the server with the copy") { running().takeIf { it.pid != server.pid } }
        assertEquals("done", call(next, "GET", "/api/v1/app/restore").getString("outcome"))
        assertEquals(listOf("before the copy"), account.saved(next))
    }

    private companion object {
        const val FAILED = "CloudBank did not open"
        const val COPY = "Save a copy of the data"
        const val REPORT = "Report the problem"
        const val CHOOSER = "android.intent.action.CHOOSER"
    }
}
