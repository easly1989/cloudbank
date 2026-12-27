package io.github.easly1989.cloudbank.devicetest

import android.app.Activity
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.ContentValues
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.MediaStore
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.test.platform.app.InstrumentationRegistry
import java.io.DataInputStream
import java.io.EOFException
import java.io.InputStream
import java.net.HttpURLConnection
import java.security.MessageDigest
import java.util.Collections
import kotlin.random.Random
import org.json.JSONArray
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** Files out of the app and into it, through the phone's own screens, which the tests press as a person does. */
class FilesOnPhoneTest : PageTest() {
    private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    /** The short messages that Android has shown over the screen: they are gone too soon to look for them there. */
    private val said: MutableList<String> = Collections.synchronizedList(mutableListOf())
    private val saved = mutableListOf<String>()

    @Before fun listen() = automation.setOnAccessibilityEventListener {
        if (it.eventType == AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED) said += it.text.joinToString()
    }

    @After fun tidy() {
        automation.setOnAccessibilityEventListener(null)
        for (name in saved) sh("rm -f /sdcard/Download/$name")
    }

    @Test fun whatThePageMakesIsSavedAsABrowserWouldGetIt() {
        val account = openPages()
        account.save(running(), "one") // on 15 January 2026
        goTo("/reports?tab=cashflow&p=month&at=2026-01-15")
        // The page's own list and picture, before they become a file.
        js("""var hex=b=>crypto.subtle.digest('SHA-256',b).then(d=>[...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join(''));
            var B=Blob;window.Blob=function(p,o){hex(new TextEncoder().encode(p.join(''))).then(h=>window.csv=h);return new B(p,o)};
            var U=HTMLCanvasElement.prototype.toDataURL;HTMLCanvasElement.prototype.toDataURL=function(...a){
              var u=U.apply(this,a);hex(Uint8Array.from(atob(u.split(',')[1]),c=>c.charCodeAt(0))).then(h=>window.png=h);return u};0""")
        for ((label, ending) in listOf("Download the figures (CSV)" to "csv", "Download the chart (PNG)" to "png")) {
            page("the page's menu", "(b=>!!b&&(b.click(),true))(document.querySelector('[data-tour~=reports-more]'))")
            click(label)
            saveField()
            sh("pm trim-caches 999G") // what Android does by itself when space is short
            val name = saveAs("cash-flow-2026-01.$ending")
            untilTrue("the $ending is saved") { sum(name) == js("window.$ending") }
            waitForPage()
        }
    }

    @Test fun aCancelledSaveIsSaidAndIsNoBackup() {
        openPages()
        val server = running()
        fun backups() = call(server, "GET", "/api/v1/auth/me").getJSONObject("preferences").optJSONObject("lastBackupAt")?.length() ?: 0
        goTo("/settings/wallet/backup")
        js("window.mark='here'")
        click("Download backup")
        saveField()
        leavePicker()
        untilSaid("was not saved")
        waitForPage()
        assertEquals("a backup that was not made", 0, backups())
        click("Download backup")
        val name = saveAs("wallet-1-backup.json")
        untilTrue("the backup counts") { backups() == 1 }
        assertEquals(sumOfBackup(answer(server, "/api/v1/wallets/1/backup")), sumOfBackup(raw("su 0 cat $DOWNLOADS/$name")))
        assertEquals("the page was never left", "here", js("window.mark"))
    }

    @Test fun aSaveGoesOnWhenAndroidHasClosedTheAppMeanwhile() {
        val account = openPages()
        val before = running()
        account.save(before, "still here")
        val file = sum(answer(before, "/api/v1/wallets/1/export/xhb"))
        goTo("/settings/wallet/backup")
        click("Export .xhb")
        saveField()
        endBehindPicker()
        untilTrue("no server") { servers().isEmpty() }
        val name = saveAs("wallet-1.xhb")
        untilTrue("the file is saved") { sum(name) == file }
        waitForPage()
        assertEquals("nothing went wrong", emptyList<String>(), said.filter { "saved" in it })
    }

    @Test fun aHundredMegabytesAreSavedAndRestoredWithoutHoldingThemInMemory() {
        val account = openPages()
        val server = running()
        fill(account, server)
        goTo("/settings/wallet/backup")
        val app = sh("pidof $APP")
        val before = peak(app)
        val served = peak(server.pid)
        click("Download backup")
        val name = saveAs("wallet-1-backup.json")
        val copy = sumOfBackup(answer(server, "/api/v1/wallets/1/backup"))
        // The answer above took as long as the app's own, so that one is over or about to be.
        untilTrue("the backup is saved", 90_000) { sumOfBackup(raw("su 0 cat $DOWNLOADS/$name")) == copy }
        val after = peak(app)
        answer("Saving 100 MB: the app had $before MB of memory at most, then $after MB. The server had ${peak(server.pid)} MB")
        assertTrue("the app held the file in memory: $before MB, then $after MB", after - before < 80)
        // Android closes other programs, the page too, when the server takes much more.
        assertTrue("the server held the file in memory: $served MB, then ${peak(server.pid)} MB", peak(server.pid) - served < 100)

        waitForPage()
        val pages = renderers()
        assertFalse("no process of a page was found", pages.isEmpty())
        chooseIn("#restore input[type=file]")
        pick(name)
        waitForPage()
        click("Restore")
        untilTrue("the second wallet", 90_000) { rows(server, "/api/v1/wallets").length() == 2 }
        val wallet = rows(server, "/api/v1/wallets").getJSONObject(1).getInt("id")
        val entry = call(server, "GET", "/api/v1/wallets/$wallet/transactions?limit=10").getJSONArray("transactions").getJSONObject(0)
        assertEquals(PARTS, rows(server, "/api/v1/wallets/$wallet/attachments?transactionId=${entry.getInt("id")}").length())
        val restored = renderers()
        answer("Restoring them: the app had ${peak(app)} MB of memory at most, the server ${peak(server.pid)} MB, the page $pages, then $restored")
        assertEquals("the page went on", pages.keys, restored.keys)
        // Text of 100 MB takes that much at least, and once more to become a document.
        for ((pid, most) in restored) assertTrue("the page held the file in memory: $pages, then $restored", most - pages.getValue(pid) < 80)
        assertTrue("the app held the file in memory: $after MB, then ${peak(app)} MB", peak(app) - after < 80)
        assertEquals("the app went on", app, sh("pidof $APP"))
        assertEquals("the server went on", server.pid, running().pid)
    }

    @Test fun aFullPhoneIsSaidAndLeavesNoHalfFile() {
        val account = openPages()
        fill(account, running())
        goTo("/settings/wallet/backup")
        js("window.mark='here'")
        fun free() = sh("df -k /data").lines().last().split(Regex("\\s+"))[3].toLong() * 1024
        // Space for a part of our own copy, then for that but not for the file in its place.
        for (left in listOf(60_000_000, 160_000_000)) {
            val before = free()
            said.clear()
            try {
                sh("su 0 fallocate -l ${before - left} $FILLER")
                click("Download backup")
                val name = saveAs("wallet-1-backup.json")
                untilSaid("no space left")
                assertEquals("a part of the file is left", "", sum(name))
                assertEquals("our copy is left", 0, size(COPY))
            } finally {
                sh("su 0 rm -f $FILLER")
            }
            untilTrue("the space is back") { free() > before - 50_000_000 }
            waitForPage()
        }
        assertFalse("other apps failed for want of space", says("keeps stopping"))
        assertEquals("here", js("window.mark"))
        click("Export .xhb")
        val name = saveAs("wallet-1.xhb")
        untilTrue("with space again, a file is saved") { sum(name).isNotEmpty() }
    }

    @Test fun aSaveOverAFileKeepsTheOldOneWhenTheServerDies() {
        val account = openPages()
        val server = running()
        goTo("/settings/wallet/backup")
        click("Download backup")
        val name = saveAs("wallet-1-backup.json")
        val lastWeek = sumOfBackup(answer(server, "/api/v1/wallets/1/backup"))
        untilTrue("the first backup") { sumOfBackup(raw("su 0 cat $DOWNLOADS/$name")) == lastWeek }
        val old = sum(name)
        waitForPage()
        fill(account, server)

        click("Download backup")
        saveField()
        pick(name)
        untilTrue("its name is taken") { "${saveField().text}" == name }
        // Android asks whether to replace it, with a button that has the same id.
        untilTrue("the picker is left") {
            find { it.viewIdResourceName == "android:id/button1" && it.isEnabled }?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            Thread.sleep(1_000)
            onTop() == APP
        }
        untilBegun(COPY)
        kill(server.pid)
        untilTrue("the end") { synchronized(said) { said.any { "saved" in it } } || size("$DOWNLOADS/$name") > WHOLE }
        assumeTrue("this phone was too fast: the whole file was saved", size("$DOWNLOADS/$name") < WHOLE)
        untilSaid("was not saved")
        assertEquals("the old file", old, sum(name))
        assertEquals("our copy is left", 0, size(COPY))
        waitForPage()
    }

    @Test fun aSaveThatIsCutOffIsSaidAtTheNextStart() = cutOffApp { COPY }

    @Test fun aSaveThatIsCutOffInItsPlaceIsSaidAtTheNextStart() = cutOffApp { "$DOWNLOADS/$it" }

    /** Kills the app while it writes the file that [where] gives for the name of the backup. */
    private fun cutOffApp(where: (String) -> String) {
        val account = openPages()
        fill(account, running())
        goTo("/settings/wallet/backup")
        click("Download backup")
        val name = saveAs("wallet-1-backup.json")
        val app = sh("pidof $APP")
        untilBegun(where(name))
        kill(app)
        val ended = size("/data/data/$APP/files/unfinished-save") == 0L && size("$DOWNLOADS/$name") > WHOLE
        assumeTrue("this phone was too fast: the whole file was saved", !ended)
        open()
        untilTrue("it is said") { synchronized(said) { said.any { "was not saved" in it || "Only a part" in it } } }
        if (said.none { "Only a part" in it }) assertEquals("a part of the file is left", "", sum(name))
        assertEquals("our copy is left", 0, size(COPY))
        waitForPage()
    }

    private fun untilBegun(file: String) {
        val limit = SystemClock.elapsedRealtime() + 90_000
        while (size(file) == 0L) {
            assertTrue("nothing came in $file", SystemClock.elapsedRealtime() < limit)
            Thread.sleep(10)
        }
    }

    private fun size(file: String) = sh("su 0 stat -c %s $file").toLongOrNull() ?: 0

    @Test fun severalFilesOfKindsThatAndroidDoesNotKnowAreAttached() {
        val account = openPages()
        val server = running()
        account.save(server, "with files")
        goInDownloads()
        val files = listOf("ofx", "qif").associate { "${System.currentTimeMillis()}-statement.$it" to Random.nextBytes(100_000) }
        for ((name, bytes) in files) put(name, bytes)
        openEntry(account, "with files")
        js("window.mark='here'")

        chooseIn(ATTACH)
        until("the phone's files") { title(files.keys.first()) }
        leavePicker()
        waitForPage()
        // A page that is not told of the cancel would never ask again.
        chooseIn(ATTACH)
        val (first, second) = files.keys.map { name -> until(name) { title(name) } }
        centre(first).let { (x, y) -> sh("input swipe $x $y $x $y 1200") }
        until("the first is marked") { find { "${it.viewIdResourceName}".endsWith("action_menu_select") } }
        press(second)
        until("the button that takes both") { find { "${it.viewIdResourceName}".endsWith("action_menu_select") } }.let(::press)
        waitForPage()
        val list = "/api/v1/wallets/${account.wallet}/attachments"
        untilTrue("both are attached") { rows(server, "$list?transactionId=1").length() == 2 }
        val attached = rows(server, "$list?transactionId=1").let { all -> List(2) { all.getJSONObject(it) } }
        for (one in attached) {
            val bytes = files.getValue(one.getString("filename"))
            assertEquals(sum(bytes.inputStream()), sum(answer(server, "$list/${one.getInt("id")}")))
        }
        assertEquals("the page was never left", "here", js("window.mark"))
    }

    @Test fun aFileChosenAfterAndroidClosedTheAppIsAskedForAgain() {
        openPages()
        goInDownloads()
        val name = "${System.currentTimeMillis()}-statement.ofx"
        put(name, ByteArray(10))
        goTo("/settings/wallet/backup")
        chooseIn("#restore input[type=file]")
        until("the phone's files") { title(name) }
        endBehindPicker()
        pick(name)
        untilSaid("choose the file again")
        waitForPage()
    }

    @Test fun aPhotoIsTakenWithoutThePermissionAndDoesNotStay() {
        openPages()
        assertFalse("android.permission.CAMERA" in sh("dumpsys package $APP"))
        // From Android 11 on, another camera app than the phone's own answers only when the owner of the device says so.
        val answer = sh("dpm set-device-owner ${context.packageName}/.Owner")
        assumeTrue("Android does not let the test choose the camera app: $answer", "Success" in answer)
        val policy = context.getSystemService(DevicePolicyManager::class.java)
        try {
            val camera = IntentFilter(MediaStore.ACTION_IMAGE_CAPTURE).apply { addCategory(Intent.CATEGORY_DEFAULT) }
            val owner = ComponentName(context, Owner::class.java)
            policy.addPersistentPreferredActivity(owner, camera, ComponentName(context, FakeCamera::class.java))
            js("""var i=document.body.appendChild(document.createElement('input'));i.type='file';i.accept='image/*';i.capture='environment';i.id='photo';
                i.onchange=()=>i.files[0].arrayBuffer().then(b=>crypto.subtle.digest('SHA-256',b))
                .then(d=>window.photo=[...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join(''));0""")
            FakeCamera.photo = null // the person goes back
            FakeCamera.asked = false
            chooseIn("#photo")
            untilTrue("the camera opens") { FakeCamera.asked }
            untilTrue("no photo is left") { photos().isEmpty() }
            waitForPage()
            FakeCamera.photo = Random.nextBytes(3_000_000)
            chooseIn("#photo")
            page("the photo", "window.photo=='${sum(FakeCamera.photo!!.inputStream())}'")
            assertFalse("the photo was here", photos().isEmpty())
            untilTrue("the photo is removed") { photos().isEmpty() }
        } finally {
            policy.clearPackagePersistentPreferredActivities(ComponentName(context, Owner::class.java), context.packageName)
            @Suppress("DEPRECATION") // it is for tests
            policy.clearDeviceOwnerApp(context.packageName)
        }
    }

    @Test fun anAttachmentOpensInAnotherAppWhichMayOnlyReadIt() {
        val account = openPages()
        val server = running()
        account.save(server, "with files")
        val bytes = Random.nextBytes(2_000_000)
        attach(account, server, "a receipt.cbtest", FakeViewer.TYPE, bytes)
        attach(account, server, "unknown.cbnobody", "application/x-cloudbank-nobody", bytes)
        openEntry(account, "with files")
        js("window.mark='here'")
        val place = js("location.href")

        FakeViewer.read = null
        clickAttachment("a receipt.cbtest")
        assertEquals(sum(bytes.inputStream()), until("the other app has it") { FakeViewer.read })
        assertFalse("the other app could change it", FakeViewer.changed)
        untilTrue("the other app is on the screen") { onTop() == context.packageName }
        back()
        waitForPage()
        assertEquals("the page was never left", listOf("here", place), listOf(js("window.mark"), js("location.href")))

        clickAttachment("unknown.cbnobody")
        untilSaid("No app on this phone")
        assertEquals(listOf("here", place), listOf(js("window.mark"), js("location.href")))
    }

    @Test fun onlyThePageItselfCanAskForAFile() {
        openPages()
        val wish = """{"do":"save","id":1,"name":"asked.txt","data":"eA=="}"""
        // A frame of the same address has what the page has, but the app does not hear it.
        js("var f=document.createElement('iframe');f.srcdoc='x';f.onload=()=>{f.contentWindow.cloudbankApp?.postMessage('$wish');window.asked=1};document.body.append(f)")
        page("the frame has asked", "window.asked==1")
        Thread.sleep(3_000)
        assertFalse("a frame of ours was heard", askedForAPlace())
        js("cloudbankApp.postMessage('$wish')")
        saveAs("asked.txt")
        waitForPage()

        val began = now()
        val ears = "<script>window.told=[];onmessage=e=>told.push(e.data)</script>"
        fun attempt(who: String) = "try{cloudbankApp.postMessage('$wish')}catch(e){};top.postMessage('$who: '+typeof cloudbankApp,'*')"
        fun frame(who: String) = "<script>${attempt(who)}</script>".replace("\"", "&quot;")
        // In a page of ours: a frame that belongs to no address, and one that the app does not even let load.
        show("""$ears<iframe sandbox="allow-scripts" srcdoc="${frame("sandbox")}"></iframe><iframe src="data:text/html,${frame("data")}"></iframe>""")
        page("the foreign frame has tried", "window.told&&told.some(t=>t.startsWith('sandbox'))")
        Thread.sleep(3_000)
        assertEquals("a frame has the way to the app", emptyList<String>(), told().filter { !it.endsWith(": undefined") })
        // A page of another port, and a frame in it.
        show("""$ears<script>${attempt("page")}</script><iframe srcdoc="${frame("frame")}"></iframe>""", "http://127.0.0.1:1/")
        page("the foreign page has tried", "location.origin!='${running().url}'&&window.told&&told.length==2")
        assertEquals("a foreign page has the way to the app", listOf("frame: undefined", "page: undefined"), told().sorted())
        Thread.sleep(3_000)
        assertFalse("a foreign page was heard", askedForAPlace(began))
    }

    private fun told() = js("told.join('|')").toString().split('|')

    /** Shows a page of the test in the app, as if it came from [base], or from the app's own server. */
    private fun show(html: String, base: String? = null) =
        sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es html ${word(html)}" + base?.let { " --es base ${word(it)}" }.orEmpty())

    private fun askedForAPlace(since: String = began) = "android.intent.action.CREATE_DOCUMENT" in activityLog(since)

    /** Presses a button of the page by its words. */
    private fun click(label: String) = page("the button '$label'", "(b=>!!b&&(b.click(),true))" +
        "([...document.querySelectorAll('button,[role=menuitem]')].find(b=>(b.ariaLabel||b.textContent).trim()=='$label'&&!b.disabled&&!b.dataset.disabled))")

    private fun clickAttachment(name: String) = page("the attachment $name", "(a=>!!a&&(a.click(),true))" +
        "([...document.querySelectorAll('[role=dialog] a[target=_blank]')].find(a=>a.textContent.trim()=='$name'))")

    /** Opens the field for a file: a page may do that only when the screen was touched. */
    private fun chooseIn(field: String) {
        page("the field for a file", "!!document.querySelector('$field')")
        touch("a.onclick=()=>{document.querySelector('$field').click();return false}")
    }

    /** Touches the entry in the list, as a person does to change it, and shows all of its fields. */
    private fun openEntry(account: Account, memo: String) {
        goTo("/transactions?account=${account.id}")
        val entry = "[...document.querySelectorAll('main *')].filter(e=>e.textContent.includes('$memo')).pop()"
        page("the entry", "!!$entry")
        Thread.sleep(1_000) // the list settles
        val (x, y) = js("(r=>[r.left+r.width/2,r.top+r.height/2].map(x=>x*devicePixelRatio).join())($entry.getBoundingClientRect())")
            .toString().split(',').map { it.toDouble().toInt() }
        tap(x, y)
        page("all the fields", "var b=[...document.querySelectorAll('[role=dialog] button')]" +
            ".find(b=>b.textContent.startsWith('More details'));!!b&&(b.ariaExpanded=='true'||(b.click(),false))")
    }

    private fun attach(account: Account, server: Server, name: String, type: String, bytes: ByteArray) {
        val call = connect(server, "POST", "/api/v1/wallets/${account.wallet}/attachments", 60_000)
        call.setRequestProperty("Content-Type", "multipart/form-data; boundary=edge")
        call.doOutput = true
        call.outputStream.use {
            it.write("--edge\r\nContent-Disposition: form-data; name=\"transactionId\"\r\n\r\n1\r\n".toByteArray())
            it.write("--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$name\"\r\nContent-Type: $type\r\n\r\n".toByteArray())
            it.write(bytes)
            it.write("\r\n--edge--\r\n".toByteArray())
        }
        assertEquals(201, call.responseCode)
        call.disconnect()
    }

    /** Attachments that make the wallet's backup a little larger than 100 MB. */
    private fun fill(account: Account, server: Server) {
        account.save(server, "with files")
        repeat(PARTS) { attach(account, server, "part-$it.bin", "application/octet-stream", Random.nextBytes(9_000_000)) }
    }

    /** The phone's picker opens where this app was last: after this, in Download. */
    private fun goInDownloads() {
        js("""cloudbankApp.postMessage('{"do":"save","id":1,"name":"first.txt","data":"eA=="}')""")
        val name = saveAs("first.txt")
        untilTrue("the first file") { sum(name).isNotEmpty() }
        waitForPage()
    }

    /** Puts a file in Download, as a browser does. */
    private fun put(name: String, bytes: ByteArray) {
        val place = context.contentResolver.insert(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, name) },
        )
        context.contentResolver.openOutputStream(place!!)!!.use { it.write(bytes) }
        saved += name
    }

    /** The name in the phone's "Save as". */
    private fun saveField() = until("the phone's Save as") { find { it.viewIdResourceName == "android:id/title" && it.isEditable } }

    /** Saves under a name of its own, in Download. Returns it. */
    private fun saveAs(offered: String): String {
        val field = saveField()
        assertEquals("the name that is offered", offered, "${field.text}")
        val name = "${System.currentTimeMillis()}-$offered"
        saved += name
        field.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, name) },
        )
        untilTrue("the button Save") {
            find { it.viewIdResourceName == "android:id/button1" && it.isEnabled }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        }
        return name
    }

    /** With an open keyboard the first Back only closes that. */
    private fun leavePicker() {
        val picker = until("the picker is in use") { onTop().takeIf { it != APP } }
        untilTrue("the picker is left") {
            if (onTop() == picker) { // while it closes nothing is, and Back would go to the app
                back()
                Thread.sleep(2_000)
            }
            onTop() == APP
        }
    }

    /**
     * Ends the app while a screen of the phone covers it. Android does that only once it has the
     * state of the app's screen. Without that it removes the screen too, and nobody gets the answer.
     * The same when the picker closes before Android knows that the app has died.
     */
    private fun endBehindPicker() {
        untilTrue("Android has the state of the app's screen") { "mHaveState=true" in screen().orEmpty() }
        kill(sh("pidof $APP"))
        untilTrue("Android knows that the app is gone") { "app=null" in screen().orEmpty() }
    }

    private fun title(name: String) = find { it.viewIdResourceName == "android:id/title" && "${it.text}" == name }

    private fun pick(name: String) = press(until(name) { title(name) })

    private fun centre(node: AccessibilityNodeInfo) = Rect().apply(node::getBoundsInScreen).run { centerX() to centerY() }

    private fun press(node: AccessibilityNodeInfo) = centre(node).let { (x, y) -> sh("input tap $x $y") }

    private fun untilSaid(words: String) = try {
        untilTrue("'$words' is said") { synchronized(said) { said.any { words in it } } }
    } catch (e: AssertionError) {
        throw AssertionError("${e.message}. Said: $said", e)
    }

    private fun photos() = sh("su 0 ls /data/data/$APP/cache/files/photo")

    /** The most memory that a process has ever had, in MB. */
    private fun peak(pid: String) = Regex("VmHWM:\\s*(\\d+) kB").find(sh("su 0 cat /proc/$pid/status"))!!.groupValues[1].toInt() / 1024

    /** The processes that run pages, with the most memory of each. All of the phone's: the others stay as they are. */
    private fun renderers() = sh("su 0 ps -A -o PID,NAME").lines().filter { "sandboxed_process" in it }
        .associate { it.trim().substringBefore(' ').let { pid -> pid to peak(pid) } }

    private fun rows(server: Server, path: String) =
        JSONArray(answer(server, path).use { it.readBytes().decodeToString() })

    /** What a browser would get. */
    private fun answer(server: Server, path: String): InputStream {
        val call: HttpURLConnection = connect(server, "GET", path, 120_000)
        assertEquals(path, 200, call.responseCode)
        return call.inputStream
    }

    /** What a command writes, however much that is. */
    private fun raw(command: String): InputStream = ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))

    /** SHA-256 of a file in Download. Empty when it is not there. */
    private fun sum(name: String) = sh("su 0 sha256sum $DOWNLOADS/$name").substringBefore(' ')

    private fun sum(stream: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val part = ByteArray(1 shl 16)
        stream.use { while (true) digest.update(part, 0, it.read(part).also { size -> if (size < 0) return hex(digest) }) }
    }

    /** The same without the first few fields: a backup begins with the second in which it was made. */
    private fun sumOfBackup(stream: InputStream): String {
        val head = ByteArray(BACKUP_HEAD.length)
        try {
            DataInputStream(stream).readFully(head)
        } catch (_: EOFException) {
            stream.close()
            return "too short"
        }
        assertTrue(head.decodeToString(), head.decodeToString().matches(Regex("""\{"version":\d,"exportedAt":"[-0-9T:]{19}Z",""")))
        return sum(stream)
    }

    private fun hex(digest: MessageDigest) = digest.digest().joinToString("") { "%02x".format(it) }

    private companion object {
        const val DOWNLOADS = "/data/media/0/Download"
        const val COPY = "/data/data/$APP/no_backup/saving/copy"
        const val FILLER = "/data/local/tmp/filler"
        const val PARTS = 9

        /** In bytes, a little less than the backup of [fill]. */
        const val WHOLE = 100_000_000L
        const val ATTACH = "[role=dialog] input[type=file][multiple]"
        const val BACKUP_HEAD = """{"version":1,"exportedAt":"2026-01-01T00:00:00Z","""
    }
}

/** Makes this app the owner of the device for a moment, to name the camera app. */
class Owner : DeviceAdminReceiver()

/** Answers as a camera app does: into the place that the asking app has opened for it. */
class FakeCamera : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        asked = true
        photo?.let { bytes ->
            @Suppress("DEPRECATION")
            val place = intent.getParcelableExtra<Uri>(MediaStore.EXTRA_OUTPUT)!!
            contentResolver.openOutputStream(place)!!.use { it.write(bytes) }
            setResult(RESULT_OK)
        }
        finish()
    }

    companion object {
        /** Null when the person goes back without one. */
        @Volatile var photo: ByteArray? = null

        @Volatile var asked = false
    }
}

/** Shows files of [TYPE], and tries to change them. */
class FakeViewer : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(TextView(this).apply { text = "The viewer of the tests" })
        val file = intent.data!!
        changed = try {
            contentResolver.openOutputStream(file, "wa")!!.close()
            true
        } catch (_: SecurityException) {
            false
        }
        val bytes = contentResolver.openInputStream(file)!!.use { it.readBytes() }
        read = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }

    companion object {
        const val TYPE = "application/x-cloudbank-test"

        @Volatile var read: String? = null

        @Volatile var changed = false
    }
}
