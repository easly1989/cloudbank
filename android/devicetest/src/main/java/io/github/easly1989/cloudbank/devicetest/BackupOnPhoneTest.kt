package io.github.easly1989.cloudbank.devicetest

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.time.LocalDate
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.concurrent.thread
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The automatic backup: from the app that is left to a file that another app can take, and back on an empty phone. */
class BackupOnPhoneTest : PageTest() {
    private val today = "CloudBank-${LocalDate.now()}.zip"

    /**
     * The phone remembers whose these files are, also when the app has forgotten all of its data.
     * Android 10 also remembers those that were never finished, and says so only when asked.
     */
    @Before fun emptyFolders() {
        sh("content delete --uri $LISTED")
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

    /** As when the app is killed between the two, or when a program removes a file and does not tell Android. */
    @Test fun aNameThatAndroidKeepsWithoutAFileIsNotInTheWay() {
        assumeTrue("only Android 10 refuses such a name", Build.VERSION.SDK_INT == 29)
        sh("content insert --uri content://media/external/downloads --bind _display_name:s:$today --bind mime_type:s:application/zip " +
            "--bind relative_path:s:Download/CloudBank --bind is_pending:i:1")
        assertTrue("Android does not have the name", today in sh("content query --uri $LISTED"))
        assertEquals("there is a file", emptyList<String>(), files())
        open()
        running().let { Account(it).save(it, "first") }
        leave()
        untilTrue("the backup", 120_000) { files().singleOrNull()?.let { whole(it) } == true }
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

    /** The app as on a new phone, with the backup of the one before in Download/CloudBank. */
    private fun emptied() {
        ask("now")
        untilOnly(today)
        clearApp()
        openFirstPage()
    }

    private fun openFirstPage() {
        assumeTrue("this phone's WebView is too old for the pages", chrome() >= OLDEST_CHROME)
        open()
        waitForPage()
        goInDownloads()
    }

    /** Presses a button of the page with a real touch, without which no page may ask for a file, and picks that. */
    private fun choose(button: String, vararg way: String) {
        val found = "[...document.querySelectorAll('button')].find(b=>b.textContent=='$button')"
        page("the button '$button'", "!!$found")
        touch("a.onclick=()=>{$found.click();return false}")
        way.forEach(::pick)
        waitForPage()
    }

    @Test fun theBackupComesBackOnAnEmptyPhoneAndTheNextOnesStandBesideIt() {
        val account = openPages()
        val receipt = Random.nextBytes(100_000)
        account.save(running(), "first")
        attach(account, running(), "receipt.jpg", "image/jpeg", receipt)
        emptied()
        val old = sumOf("$USUAL/$today")
        choose("I have a backup", "CloudBank", today)
        untilSaid("Is this the right backup?")
        untilSaid("so you lose nothing")
        click("Restore these accounts")
        goHome()
        Thread.sleep(3_000)
        openAgain()
        untilSaid("Your accounts are back")
        untilSaid("1 wallet and 1 transaction, up to January 15")
        click("Open CloudBank")
        page("the account", "document.body.innerText.includes('Bank')&&!document.body.innerText.includes('are back')")
        val server = running()
        assertEquals(listOf("first"), account.saved(server))
        val photo = connect(server, "GET", "/api/v1/wallets/${account.wallet}/attachments/1", 30_000).inputStream
        assertEquals("the receipt", sum(receipt.inputStream()), sum(photo))

        account.save(server, "later")
        goHome()
        val beside = today.replace(".zip", " (1).zip")
        untilTrue("the next backup") { files() == listOf(beside, today).sorted() && whole(beside) }
        assertEquals("the file that was restored", old, sumOf("$USUAL/$today"))
    }

    @Test fun aRestoreWhoseAppIsKilledEndsAtTheNextStart() {
        val account = openPages()
        account.save(running(), "first")
        emptied()
        choose("I have a backup", "CloudBank", today)
        untilSaid("Is this the right backup?")
        val app = sh("pidof $APP")
        click("Restore these accounts")
        untilTrue("the restore has begun") { files(RESTORE).any { it.startsWith("apply-") || it == "done" } }
        kill(app)
        openAgain()
        untilSaid("Your accounts are back")
        assertEquals(listOf("first"), account.saved(running()))
    }

    @Test fun aFileOfNoUseChangesNothing() {
        openFirstPage()
        val began = System.currentTimeMillis()
        val newer = ByteArrayOutputStream()
        ZipOutputStream(newer).use {
            it.putNextEntry(ZipEntry("manifest.json"))
            it.write("""{"format":2}""".toByteArray())
        }
        put("$began-damaged.zip", Random.nextBytes(100_000))
        put("$began-newer.zip", newer.toByteArray())
        choose("I have a backup", "$began-damaged.zip")
        untilSaid("This file cannot be used")
        choose("Choose another file", "$began-newer.zip")
        untilSaid("Update CloudBank first")
        click("Update CloudBank")
        Thread.sleep(3_000)
        if (onTop() != APP) back() // this phone has a store
        waitForPage()
        back()
        untilSaid("Where do you want to keep your accounts?")
        assertEquals(emptyList<String>(), files(RESTORE))
        assertTrue("somebody has begun", call(running(), "GET", "/api/v1/setup/status").getBoolean("needsSetup"))
    }

    @Test fun aPhoneThatIsTooFullForTheBackupSaysSo() {
        fill(openPages(), running())
        emptied()
        val before = free()
        try {
            sh("su 0 fallocate -l ${before - 60_000_000} $FILLER")
            choose("I have a backup", "CloudBank", today)
            untilSaid("The phone is full")
            assertEquals("a part of it is left", emptyList<String>(), files(RESTORE))
        } finally {
            sh("su 0 rm -f $FILLER")
        }
        untilTrue("the space is back") { free() > before / 2 }
        choose("Choose the file again", today) // the picker is still in CloudBank
        untilSaid("Is this the right backup?")
    }

    /**
     * Android's own backup of the app now, by the program that Android has in the place of Google's for tests.
     * How the phone stands is one of that program's options, which it has from Android 12 on: before, the
     * phone always has no screen lock. Returns whether the app gave something.
     */
    private fun androidTakes(phone: String = ""): Boolean {
        goHome()
        sh("settings put secure backup_local_transport_parameters ${phone.ifEmpty { "none=true" }}")
        val said = sh("bmgr backupnow $APP")
        assertTrue(said, "Package $APP with result: " in said)
        return "Package $APP with result: Success" in said
    }

    /** With another program in Google's place, which is empty. */
    private fun withoutGoogle(test: () -> Unit) {
        val usual = sh("bmgr list transports").lines().firstOrNull { "* " in it }?.substringAfter("* ")?.trim()
        val enabled = "enabled" in sh("bmgr enabled")
        sh("bmgr enable true")
        assertTrue("Android has no such program", "Selected transport" in sh("bmgr transport $TRANSPORT"))
        sh("bmgr wipe $TRANSPORT $APP")
        try {
            test()
        } finally {
            sh("bmgr wipe $TRANSPORT $APP")
            sh("settings delete secure backup_local_transport_parameters")
            if (usual != null) sh("bmgr transport $usual")
            if (!enabled) sh("bmgr enable false")
        }
    }

    @Test fun onlyTheNewestBackupLeavesThePhoneAndOnlyEncrypted() = withoutGoogle {
        open()
        if (chrome() >= OLDEST_CHROME) waitForPage()
        val account = Account(running()).apply { save(running(), "first") }
        leave()
        untilOnly(today)
        untilTrue("the copy for Google") { sumOf(COPY) == sumOf(MADE) }
        assertFalse("without a screen lock", androidTakes())
        assertEquals("something has left", "", sumOf(TAKEN))
        if (Build.VERSION.SDK_INT < 31) return@withoutGoogle

        assertTrue("with a screen lock", androidTakes("is_encrypted=true"))
        fun taken() = sh("su 0 tar -tf $TAKEN").lines().filter { it.isNotEmpty() && !it.endsWith("/_manifest") }
        assertEquals(listOf("apps/$APP/f/google/cloudbank.zip"), taken())
        val first = sumOf(TAKEN)
        val old = sumOf(COPY)
        open()
        account.save(running(), "second")
        leave()
        untilTrue("the next copy") { sumOf(COPY).let { it != old && it == sumOf(MADE) } }
        assertFalse("the screen lock is gone", androidTakes())
        assertTrue("the second has left", sumOf(TAKEN) in setOf("", first)) // Android's program drops the older one
        assertTrue("to the next phone", androidTakes("is_device_transfer=true"))
        assertEquals(listOf("apps/$APP/f/google/cloudbank.zip"), taken())

        val last = sumOf(TAKEN)
        open()
        if (chrome() >= OLDEST_CHROME) {
            waitForPage()
            ask("off")
            untilTrue("the copy is gone") { sumOf(COPY).isEmpty() }
            assertFalse("with backups off", androidTakes("is_encrypted=true"))
            assertTrue("something has left", sumOf(TAKEN) in setOf("", last))
        }
    }

    @Test fun aBackupThatIsTooLargeForGoogleLeavesNoOlderOne() {
        val account = openPages()
        account.save(running(), "first")
        goHome()
        untilOnly(today)
        untilTrue("the copy for Google") { sumOf(COPY) == sumOf(MADE) }
        openAgain()
        repeat(3) { attach(account, running(), "part-$it.bin", "application/octet-stream", Random.nextBytes(9_000_000)) }
        goHome()
        untilTrue("the larger backup", 120_000) { size(MADE) > 25_000_000 && whole(today) }
        untilTrue("no older copy") { sumOf(COPY).isEmpty() }
    }

    /** The app on a new phone, where Google has brought its backup back. The test also gets the sum of that. */
    private fun brought(test: (Account, String) -> Unit) = withoutGoogle {
        assumeTrue("the program for tests cannot encrypt", Build.VERSION.SDK_INT >= 31)
        val account = openPages()
        account.save(running(), "first")
        goHome()
        untilOnly(today)
        untilTrue("the copy for Google") { sumOf(COPY) == sumOf(MADE) }
        assertTrue("it was not taken", androidTakes("is_encrypted=true"))
        val old = sumOf(COPY)
        clearApp()
        emptyFolders()
        putBack()
        assertEquals(listOf(old), sumsIn(BROUGHT).values.toList())
        assertEquals("more than the copy came back", 1, sh("su 0 find $FILES -type f").lines().count { "/files/" in it })
        openAgain()
        untilSaid("We found your backup")
        untilSaid("1 transaction")
        assertTrue("it began by itself", call(running(), "GET", "/api/v1/setup/status").getBoolean("needsSetup"))
        test(account, old)
    }

    @Test fun whatGoogleBringsBackIsRestored() = brought { account, _ ->
        goHome()
        openAgain() // nobody has decided yet
        untilSaid("We found your backup")
        click("Restore these accounts")
        untilSaid("Your accounts are back")
        assertEquals(listOf("first"), account.saved(running()))
    }

    @Test fun whatGoogleBringsBackStaysWhenThePersonStartsFromScratch() = brought { _, old ->
        click("Start from scratch")
        untilSaid("Where do you want to keep your accounts?")
        untilTrue("it is in the folder, with its date") { files() == listOf(today) && sumsIn(USUAL)[today] == old }
        untilTrue("it is still offered") { files(BROUGHT).isEmpty() }
        Account(running()).save(running(), "another")
        openAgain()
        goHome()
        untilTrue("the new backup beside the old one") { sumOf(MADE).let { it != old && sumsIn(USUAL).values.toSet() == setOf(old, it) } }
        untilTrue("the new copy for Google") { sumOf(COPY) == sumOf(MADE) }
    }

    @Test fun whatCannotBeMovedIsSaidUntilItCan() {
        openPages()
        ask("off")
        goTo("/settings/app")
        page("backups are off", "document.querySelector('[role=switch]')?.checked===false")
        sh("run-as $APP mkdir -p files/brought")
        sh("run-as $APP truncate -s 1000 files/brought/1.zip")
        sh("run-as $APP chmod 0 files/brought/1.zip") // the app cannot read it
        goHome()
        openAgain()
        untilSaid("Not moved.")
        click("Try again")
        page("the app's answer", "!document.querySelector('button[data-loading]')")
        untilSaid("Not moved.")
        assertEquals(listOf("1.zip"), files(BROUGHT))
        assertEquals(emptyList<String>(), files())
        sh("run-as $APP chmod 600 files/brought/1.zip")
        click("Try again")
        page("nothing to say any more", "!document.body.innerText.includes('Returned backup')")
        assertEquals(listOf(today), files())
        assertEquals(emptyList<String>(), files(BROUGHT))
    }

    @Test fun whatAndroidPutsBackIsMovedAlsoWhenTheBackupFails() {
        val account = openPages()
        account.save(running(), "first")
        goHome()
        untilOnly(today)
        openAgain()
        account.save(running(), "second")
        sh("su 0 chmod 500 $FILES/cloudbank/backup")
        try {
            sh("run-as $APP mkdir -p files/brought")
            sh("run-as $APP truncate -s 1000 files/brought/1.zip")
            goHome()
            untilTrue("it is beside the backup") { files(BROUGHT).isEmpty() && files().size == 2 }
            openAgain()
            goTo("/settings/app")
            untilSaid("It did not work.")
        } finally {
            sh("su 0 chmod 700 $FILES/cloudbank/backup")
        }
    }

    /** Android puts back what it has of the app. */
    private fun putBack() {
        val said = restoring().use { it.readBytes().decodeToString() }
        assertTrue(said, "restoreFinished: 0" in said)
    }

    /** After the app was killed this can take longer than [sh] waits. */
    private fun restoring() = raw("bmgr restore 1 $APP")

    /**
     * A phone with accounts, which have changed since the backup that Android has of them. The test gets the sum of
     * that one. Before Android 12 the program for tests takes nothing from the app, so its archive is made here.
     */
    private fun overAccounts(attachments: Int, test: (Account, String) -> Unit) = withoutGoogle {
        open()
        if (chrome() >= OLDEST_CHROME) waitForPage()
        val account = Account(running()).apply { save(running(), "first") }
        repeat(attachments) { attach(account, running(), "part-$it.bin", "application/octet-stream", Random.nextBytes(9_000_000)) }
        leave()
        untilOnly(today)
        untilTrue("the copy for Google") { sumOf(COPY) == sumOf(MADE) }
        val old = sumOf(COPY)
        if (Build.VERSION.SDK_INT >= 31) assertTrue("it was not taken", androidTakes("is_encrypted=true"))
        else {
            androidTakes() // Android's own list of apps has to be there too
            makeArchive()
        }
        open()
        account.save(running(), "second")
        goHome()
        test(account, old)
    }

    /** As Android writes it: who the app is, and its one file. */
    private fun makeArchive() {
        val app = context.packageManager.getPackageInfo(APP, PackageManager.GET_SIGNING_CERTIFICATES)
        val signature = app.signingInfo!!.apkContentsSigners.single().toCharsString()
        val manifest = File(context.filesDir, "manifest")
        manifest.writeText(listOf(1, APP, app.longVersionCode, Build.VERSION.SDK_INT, "", 0, 1, signature, "").joinToString("\n"))
        val (root, own) = listOf("/data/local/tmp/archive", "apps/$APP")
        sh("su 0 mkdir -p $root/$own/f/google")
        sh("su 0 cp $manifest $root/$own/_manifest")
        sh("su 0 cp $COPY $root/$own/f/google/cloudbank.zip")
        sh("su 0 tar -C $root -cf $TAKEN $own/_manifest $own/f/google/cloudbank.zip")
        sh("su 0 chmod 666 $TAKEN")
        sh("su 0 rm -r $root")
    }

    private fun assertAllAreThere(account: Account, key: String) {
        open()
        val server = running()
        assertEquals(listOf("first", "second"), account.saved(server).sorted())
        assertTrue("another key", key == server.key)
    }

    /** Without an agent of its own the app would lose all of its data first. */
    @Test fun aRestoreOverAccountsInUseChangesNothingInThem() = overAccounts(0) { account, old ->
        val key = running().key
        putBack()
        assertAllAreThere(account, key)
        leave()
        untilTrue("the old backup beside the new one") {
            val new = sumOf(MADE)
            val there = sumsIn(USUAL) // both can be there before the app has given them their names
            new != old && there.size == 2 && there.values.toSet() == setOf(old, new) &&
                there.keys.all { it.startsWith(today.removeSuffix(".zip")) }
        }
        untilTrue("the new copy for Google") { sumOf(COPY) == sumOf(MADE) }
        untilTrue("nothing is left to move") { files(BROUGHT).isEmpty() }
    }

    @Test fun anAppKilledDuringARestoreKeepsItsAccounts() = overAccounts(2) { account, old ->
        val key = running().key
        val restore = thread(isDaemon = true) { restoring().use { it.readBytes() } }
        val said = soon("[ ! -s /data/data/$APP/no_backup/brought ]", "kill -9 $(pidof $APP) && echo killed && ls $BROUGHT").lines()
        assertEquals("the restore was over", "killed", said.first())
        restore.join(120_000) // Android can wait a minute for the app
        assertAllAreThere(account, key)
        leave()
        // The old one is there again only if all of it had come back before the kill. For a moment there can be more:
        // the app may have made a backup before the kill too, which goes when the new one is whole.
        val back = if (said.size > 1) listOf(old) else emptyList()
        untilTrue("only the new backup, and what came back whole", 120_000) {
            val new = sumOf(MADE)
            val there = sumsIn(USUAL)
            // Past midnight the new one is of another day, and the old one stays as the backup of its own.
            val later = there.any { (name, sum) -> sum == new && !name.startsWith(".") && !name.startsWith(today.removeSuffix(".zip")) }
            new != old && there.values.sorted() == (back + new + if (later) listOf(old) else emptyList()).sorted()
        }
    }

    /** Android then starts a process of the app that has only a part of it. */
    @Test fun theAppCanBeOpenedDuringARestore() = overAccounts(2) { account, _ ->
        val key = running().key
        sh("am force-stop $APP")
        val restore = thread(isDaemon = true) { restoring().use { it.readBytes() } }
        soon("! pidof $APP > /dev/null", "am start -n $APP/$CODE.MainActivity")
        restore.join(120_000)
        assertFalse("the app crashed", "Process: $APP," in sh("logcat -d -b crash -T $began"))
        assertAllAreThere(account, key)
    }

    /** Does something at the moment when [until] is no longer so. A call of its own for each look would be too slow. */
    private fun soon(until: String, what: String): String {
        val script = File(context.filesDir, "soon").apply { writeText("while $until; do :; done; $what") }
        return sh("su 0 timeout 50 sh $script")
    }

    private companion object {
        const val BROUGHT = "$FILES/brought"
        const val COPY = "$FILES/google/cloudbank.zip"
        const val TRANSPORT = "com.android.localtransport/.LocalTransport"
        const val TAKEN = "/data/data/com.android.localtransport/files/1/_full/$APP"
        const val RESTORE = "$FILES/cloudbank/restore"
        const val LISTED = "content://media/external/downloads?includePending=1 --where relative_path='Download/CloudBank/'"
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
