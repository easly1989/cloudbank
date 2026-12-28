package io.github.easly1989.cloudbank.devicetest

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import java.security.MessageDigest
import java.time.LocalDate
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The automatic backup: from the app that is left to a file that another app can take. */
class BackupOnPhoneTest : PageTest() {
    private val today = "CloudBank-${LocalDate.now()}.zip"

    /** The phone remembers whose these files are, also when the app has forgotten all of its data. */
    @Before fun emptyFolders() {
        sh("content delete --uri content://media/external/downloads --where relative_path='Download/CloudBank/'")
        sh("rm -rf /sdcard/Download/CloudBank /sdcard/$CHOSEN")
    }

    @After fun leaveNothing() = emptyFolders()

    private fun files(folder: String = USUAL) = sh("su 0 ls -A $folder").lines().filter { it.isNotEmpty() }.sorted()

    private fun sumOf(path: String) = sh("su 0 sha256sum $path").substringBefore(' ')

    /** Whether this is the newest backup, all of it. */
    private fun whole(name: String, folder: String = USUAL) = sumOf(MADE).let { it.isNotEmpty() && it == sumsIn(folder)[name] }

    private fun sumsIn(folder: String) = sh("su 0 find $folder -type f -exec sha256sum {} +").lines().filter { "  " in it }
        .associate { it.substringAfterLast('/') to it.substringBefore("  ") }

    private fun untilOnly(name: String, folder: String = USUAL) = untilTrue("$name is the newest backup and the only file", 120_000) {
        files(folder) == listOf(name) && whole(name, folder)
    }

    private fun untilSaid(words: String) = page("'$words' is said", "document.body.innerText.includes('$words')")

    /** With a WebView that is too old for the pages, the app makes the backup only when it opens. */
    private fun leave() {
        goHome()
        if (chrome() < OLDEST_CHROME) open()
    }

    @Test fun leavingTheAppMakesABackupThatTheServerRestores() {
        open()
        if (chrome() >= OLDEST_CHROME) waitForPage()
        val server = running()
        val account = Account(server).apply { save(server, "first") }
        attach(account, server, "receipt.jpg", "image/jpeg", Random.nextBytes(100_000))
        leave()
        untilOnly(today)
        val first = sumOf(MADE)

        open()
        leave()
        Thread.sleep(8_000)
        assertEquals("nothing had changed", first, sumOf(MADE))

        account.save(server, "second")
        open()
        leave()
        untilTrue("another backup") { sumOf(MADE) != first }
        untilOnly(today)

        open()
        account.save(running(), "after the backup")
        val (next, seen) = restore(running(), raw("su 0 cat $USUAL/$today").use { it.readBytes() })
        assertEquals("$seen", listOf(1, 0), listOf("attachments", "missingAttachments").map(seen::getInt))
        assertEquals(listOf("first", "second"), account.saved(next).sorted())

        val before = sumOf("$USUAL/$today")
        open()
        leave()
        val beside = today.replace(".zip", " (1).zip")
        untilTrue("the backup after the restore") { files() == listOf(beside, today).sorted() && whole(beside) }
        assertEquals("the one from before the restore", before, sumOf("$USUAL/$today"))
    }

    @Test fun aFileThatThePersonRenamesOrMovesIsTheirs() {
        val account = openPages()
        val server = running()
        val moved = "${System.currentTimeMillis()}-moved.zip"
        saved += moved
        val theirs = mutableMapOf<String, String>()
        for (to in listOf("CloudBank/before-cleanup.zip", moved)) {
            account.save(server, to)
            ask("now")
            untilTrue("a backup") { whole(today) }
            theirs[to] = sumOf(MADE)
            sh("mv /sdcard/Download/CloudBank/$today /sdcard/Download/$to")
            assertEquals("the person's own file", theirs[to], sum(to))
        }
        for (i in 1..2) {
            val before = sumOf(MADE)
            account.save(server, "later $i")
            ask("now")
            untilTrue("backup $i") { sumOf(MADE) != before && whole(today) }
        }
        untilTrue("the day has one file of ours") { files() == listOf(today, "before-cleanup.zip").sorted() }
        for ((name, was) in theirs) assertEquals(name, was, sum(name))
    }

    /** Android holds an app still ten seconds after it was left, from Android 14 on. */
    @Test fun aLongBackupGoesOnAfterTheAppIsLeft() {
        val account = openPages()
        val server = running()
        fill(account, server)
        ask("on")
        goHome()
        untilTrue("the server is at it") { files(WORK).isNotEmpty() || files().isNotEmpty() }
        sh("su 0 kill -STOP ${server.pid}")
        try {
            assumeTrue("this phone was too fast", files().isEmpty())
            Thread.sleep(25_000)
            assertFalse("Android holds the app still", "isFrozen=true" in sh("dumpsys activity processes $APP"))
        } finally {
            sh("su 0 kill -CONT ${server.pid}")
        }
        untilOnly(today)
    }

    @Test fun theNewestSevenStayAndAFileOfAnotherAppIsNotTouched() {
        val account = openPages()
        val server = running()
        val foreign = Random.nextBytes(1_000)
        put(FOREIGN, foreign, "Download/CloudBank")
        // The third day has its name taken. Its second backup replaces our own and not that one.
        for ((i, day) in listOf(1, 2, 3, 3, 4, 5, 6, 7, 8).withIndex()) {
            sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es day 2026-03-0$day")
            val before = sumOf(MADE)
            account.save(server, "entry $i")
            ask("now")
            untilTrue("the backup of day $day") { sumOf(MADE) != before && whole(name(day)) }
        }
        val left = (2..8).map(::name) + FOREIGN
        untilTrue("the oldest one is gone") { files() == left.sorted() }
        assertEquals("the file of the other app", sum(foreign.inputStream()), sumOf("$USUAL/$FOREIGN"))
    }

    private fun name(day: Int) = "CloudBank-2026-03-0$day${if (day == 3) " (1)" else ""}.zip"

    @Test fun aFullPhoneKeepsTheOlderBackup() {
        val account = openPages()
        val server = running()
        ask("now")
        untilOnly(today)
        val old = sumOf("$USUAL/$today")
        fill(account, server)
        ask("on") // the page says other things when it is off
        goTo("/settings/app")
        // Too little for the server's file, then enough for that but not for the copy of it.
        for ((left, button) in listOf(60_000_000 to "Back up now", 170_000_000 to "Try again")) {
            val before = free()
            try {
                sh("su 0 fallocate -l ${before - left} $FILLER")
                click(button)
                if (button == "Try again") untilTrue("the server's file", 120_000) { size(MADE) > PARTS * 9_000_000L }
                untilSaid("It did not work: the phone is full.")
                if (button == "Back up now") {
                    click("Send a copy")
                    Thread.sleep(5_000)
                    assertEquals("an older copy is offered", null, find { "${it.text}" == BOX })
                    page("no copy counts", "document.getElementById('sent-copy').innerText.includes('Never')")
                }
                assertEquals("the older backup", old, sumOf("$USUAL/$today"))
                assertEquals("a part of the new one is left", listOf(today), files())
            } finally {
                sh("su 0 rm -f $FILLER")
            }
            untilTrue("the space is back") { free() > before / 2 }
        }
        click("Try again")
        untilOnly(today)
        untilSaid("Last: today")
    }

    @Test fun aBackupThatIsCutOffKeepsTheOlderOneAndTheNextStartMakesIt() {
        val account = openPages()
        ask("now")
        untilOnly(today)
        val old = sumOf("$USUAL/$today")
        fill(account, running())
        ask("on")
        val app = sh("pidof $APP")
        ask("now")
        until("a second file", 120_000) { files().takeIf { it.size > 1 } }
        kill(app)
        assumeTrue("this phone was too fast: the older one was replaced", sumOf("$USUAL/$today") == old)
        try {
            sh("su 0 fallocate -l ${free() - 60_000_000} $FILLER") // too little for a new one
            open()
            untilTrue("the half file is gone") { files().none { it.startsWith(".pending") } }
            assertEquals("the older backup", old, sumOf("$USUAL/$today"))
        } finally {
            sh("su 0 rm -f $FILLER")
        }
        openAgain()
        ask("now")
        untilOnly(today)
    }

    /** Presses through the phone's own screen for folders. When nobody has used it, it opens where all of them are. */
    private fun choose(folder: String) {
        click("Change folder")
        val screen = until("the phone's folders") { onTop().takeIf { it != null && it != APP } }
        back()
        waitForPage()
        sh("pm clear $screen")
        click("Change folder")
        pick(folder)
        press("Use this folder")
        press("Allow")
        waitForPage()
    }

    @Test fun aChosenFolderIsUsedUntilItIsGone() {
        val account = openPages()
        val server = running()
        ask("off") // the screen for folders would be a reason for a backup too
        sh("mkdir /sdcard/$CHOSEN")
        goTo("/settings/app")
        choose(CHOSEN)
        ask("on")
        val folder = "/data/media/0/$CHOSEN"
        untilOnly(today, folder)
        untilSaid("Every day, in the folder $CHOSEN")
        val first = sumOf(MADE)
        account.save(server, "a change")
        goHome()
        untilTrue("another backup") { sumOf(MADE) != first }
        untilOnly(today, folder)

        sh("rm -rf /sdcard/$CHOSEN")
        openAgain() // it finds that the newest backup is not there
        untilSaid("The folder is no longer there.")
        assertEquals("another folder was used", emptyList<String>(), files())
        click("Use CloudBank")
        untilOnly(today)
        untilSaid("Every day, in the folder CloudBank")
    }

    @Test fun aCopyIsSentToTheAppThatThePersonPicks() {
        val account = openPages()
        account.save(running(), "a change")
        goTo("/settings/app")
        untilSaid("Never")
        FakeMail.name = null
        click("Send a copy")
        until("the app that takes it") { find { "${it.text}" == BOX } }
        Thread.sleep(2_000) // the list of apps settles
        press(until("the app that takes it") { find { "${it.text}" == BOX } })
        assertEquals("CloudBank-${LocalDate.now()}.zip", until("the other app has it") { FakeMail.name })
        assertEquals(sumOf(MADE), FakeMail.read)
        openAgain()
        page("the day of the copy", "document.getElementById('sent-copy').innerText.includes('Last: today')")
    }

    /** Android opens no screen for an app that is behind another. */
    @Test fun aCopyThatIsReadyTooLateWaitsForTheAppToBeSeen() {
        val account = openPages()
        val server = running()
        fill(account, server)
        ask("send")
        untilTrue("the server is at it") { files(WORK).isNotEmpty() || size(MADE) > 0 }
        sh("su 0 kill -STOP ${server.pid}")
        try {
            assumeTrue("this phone was too fast", size(MADE) == 0L)
            goHome()
            Thread.sleep(15_000) // for as long as this an app that was just left may still open something
        } finally {
            sh("su 0 kill -CONT ${server.pid}")
        }
        untilOnly(today)
        Thread.sleep(2_000)
        assertEquals("it opens over another app", null, find { "${it.text}" == BOX })
        start()
        until("the app that takes it") { find { "${it.text}" == BOX } }
    }

    private companion object {
        const val USUAL = "$DOWNLOADS/CloudBank"
        const val MADE = "$FILES/cloudbank/backup/cloudbank.zip"
        const val WORK = "$FILES/cloudbank/backup/work"
        const val CHOSEN = "0-backups" // the first in the list
        const val FOREIGN = "CloudBank-2026-03-03.zip"
        const val BOX = "A box for tests"
    }
}

/** Takes a zip as a mail app does. */
class FakeMail : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        @Suppress("DEPRECATION") // the other one needs Android 13
        val file = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)!!
        val bytes = contentResolver.openInputStream(file)!!.use { it.readBytes() }
        read = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        name = contentResolver.query(file, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)!!.use {
            it.moveToFirst()
            it.getString(0)
        }
        finish()
    }

    companion object {
        /** Set last. */
        @Volatile var name: String? = null

        @Volatile var read: String? = null
    }
}
