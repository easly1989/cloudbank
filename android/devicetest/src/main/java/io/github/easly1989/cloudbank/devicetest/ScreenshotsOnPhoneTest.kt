package io.github.easly1989.cloudbank.devicetest

import android.graphics.Rect
import android.graphics.RectF
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_LENGTH
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_START_INDEX
import android.view.accessibility.AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Takes the pictures of a pull request, for a person to look at. Only
 * `emulator-tests.sh apk screenshots` runs it. It needs Android 13 or later for the app's language.
 */
class ScreenshotsOnPhoneTest : PageTest() {
    override val seconds = 420L // one of them waits until the app gives up, and then goes on

    private enum class Look(val language: String, val night: String) { IT_DARK("it-IT", "yes"), IT_LIGHT("it-IT", "no"), EN_LIGHT("en-US", "no") }

    @Before fun folder() {
        sh("mkdir -p $SHOTS")
    }

    @After fun usual() {
        sh("settings put system font_scale 1.0")
        dress(Look.EN_LIGHT)
    }

    private fun dress(look: Look) {
        untilTrue("the phone is dressed as $look") {
            sh("cmd uimode night ${look.night}")
            "Night mode: ${look.night}" in sh("cmd uimode night")
        }
        sh("cmd locale set-app-locales $APP --user 0 --locales ${look.language}")
    }

    private fun picture(name: String) {
        Thread.sleep(700) // the change is drawn
        sh("screencap -p $SHOTS/$name.png")
        assertTrue("no picture of $name", size("$SHOTS/$name.png") > 0)
    }

    /** One picture for each look of what is on the screen, which the words name. */
    private fun shoot(name: String, italian: String, english: String, before: () -> Unit = {}, after: () -> Unit = {}) {
        for (look in Look.entries) {
            dress(look)
            before()
            untilTrue("$name, $look") { says(if (look == Look.EN_LIGHT) english else italian) }
            picture("$name-$look".lowercase())
            after()
        }
    }

    private fun pressId(id: String) = untilTrue("the button $id") {
        find { it.viewIdResourceName == id }?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
    }

    @Test fun startAndCopy() {
        openHung()
        shoot("start", "Apro i tuoi conti", "Opening your accounts")
        untilTrue("the failure screen", 130_000) { says("did not open") }
        shoot("slow", "Ci sta mettendo", "This is taking longer")
        dress(Look.IT_DARK)
        pressId("$APP:id/copy") // for 20 seconds the app waits for the server that hangs to end
        try {
            shoot("copying", "Preparo la copia", "Preparing the copy")
        } catch (_: AssertionError) {
            answer("Not all pictures of the copy: it was ready before them")
        }
        saveField()
    }

    @Test fun failureAndReport() {
        open()
        killAllServers()
        shoot("failure", "Di solito basta riprovare", "Trying again is usually enough")
        shoot("report", "Ecco che cosa parte", "This is what leaves", { pressId("$APP:id/report") }) {
            pressId("android:id/button2")
            untilTrue("the message is gone") { find { it.viewIdResourceName == "android:id/button2" } == null }
        }
        dress(Look.IT_LIGHT)
        sh("settings put system font_scale 2.0")
        Thread.sleep(3_000)
        picture("failure-200-top-it_light")
        assertAllCanBeRead()
        picture("failure-200-bottom-it_light")
    }

    /** Scrolls to each text of the app's screen, and looks where each of its letters is. */
    private fun assertAllCanBeRead() {
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        val nodes = texts(until("the app's screen") { find { it.packageName == APP } })
        assertEquals("buttons", listOf("Riprova", "Salva una copia dei dati", "Segnala il problema"), nodes.filter { it.isClickable }.map { "${it.text}" })
        for (node in nodes) {
            node.performAction(ACTION_SHOW_ON_SCREEN.id)
            Thread.sleep(700)
            val letters = Bundle().apply {
                putInt(EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_START_INDEX, 0)
                putInt(EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_LENGTH, node.text.length)
            }
            assertTrue("${node.text} is gone", node.refreshWithExtraData(EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY, letters))
            @Suppress("DEPRECATION") // the other one needs Android 13
            val places = node.extras.getParcelableArray(EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY).orEmpty()
            // Only the part of it that is on the screen.
            val seen = Rect().also(node::getBoundsInScreen)
            val room = RectF(seen).apply { inset(-2f, -2f) }
            val cut = node.text.filterIndexed { i, letter -> !letter.isWhitespace() && (places.getOrNull(i) as? RectF)?.let(room::contains) != true }
            assertEquals("cut from '${node.text}' in $seen", "", "$cut")
            if (node.isClickable) assertTrue("${node.text} is too low for a finger: $seen", seen.height() >= (48 * density).toInt())
        }
    }

    private fun texts(node: AccessibilityNodeInfo): List<AccessibilityNodeInfo> =
        listOf(node).filter { !it.text.isNullOrEmpty() } + (0 until node.childCount).mapNotNull(node::getChild).flatMap(::texts)

    @Test fun damaged() {
        open()
        running()
        sh("am force-stop $APP")
        untilTrue("no server") { servers().isEmpty() }
        val database = "$FILES/cloudbank/cloudbank.db"
        sh("su 0 rm -f $database-wal $database-shm")
        sh("su 0 dd if=/dev/urandom of=$database bs=4096 count=1 conv=notrunc")
        open()
        shoot("damaged", "sembrano danneggiati", "looks damaged")
    }

    /** With its WebView turned off the app shows the same as with one that is too old. */
    @Test fun webView() {
        open()
        running()
        dress(Look.IT_DARK)
        withoutWebView("Android System WebView manca") {
            shoot("webview", "Android System WebView manca", "Android System WebView is missing")
        }
    }

    @Test fun noSpace() {
        open()
        killServers(4)
        // Android itself does badly on a full phone, so only while the app gives up. Its screen stays.
        val fillers = mutableListOf<String>()
        try {
            untilTrue("the reason", 150_000) {
                // Android makes space by itself, and the app looks at it when the last server dies: fill it just before.
                while (free() > 900_000 && fillers.size < 30) {
                    fillers += "/data/local/tmp/filler${fillers.size}"
                    sh("su 0 fallocate -l ${free() - 400_000} ${fillers.last()}")
                }
                servers().forEach(::kill)
                if (says("Trying again is usually enough")) pressId("$APP:id/again")
                says("no space left")
            }
        } finally {
            for (filler in fillers) sh("su 0 rm -f $filler")
        }
        untilTrue("the space is back") { free() > 50_000_000 }
        shoot("full", "non c’è più spazio", "There is no space left")
    }

    @Test fun settings() {
        openPages()
        val server = running()
        for (look in Look.entries) {
            dress(look)
            call(server, "PATCH", "/api/v1/auth/me", JSONObject().put("locale", look.language.take(2)))
            goTo("/settings/app")
            val (words, scheme) = (if (look == Look.EN_LIGHT) "On this phone" else "Su questo telefono") to (if (look == Look.IT_DARK) "dark" else "light")
            page("Settings, $look", "document.body.innerText.includes('$words')&&document.documentElement.dataset.mantineColorScheme=='$scheme'")
            picture("settings-$look".lowercase())
        }
    }

    @Test fun backups() {
        val pin = 1234 // without a screen lock the phone has nothing for Google
        sh("locksettings set-pin $pin")
        try {
            backups(pin)
        } finally {
            sh("locksettings clear --old $pin")
        }
    }

    private fun backups(pin: Int) {
        openPages()
        val server = running()
        val hour = 3_600_000L
        val now = System.currentTimeMillis()
        val good = mapOf("last" to now, "sent" to now - 72 * hour)
        val old = good + ("last" to now - 150 * hour)
        val states = mapOf(
            "never" to mapOf(), "good" to good, "late" to good + ("sent" to now - 34 * 24 * hour),
            "full" to old + ("trouble" to "full"), "busy" to old + ("trouble" to "busy"), "failed" to mapOf("trouble" to "failed"),
            "missing" to good + ("missing" to 2), "off" to good + ("on" to false), "nobody" to good + ("nobody" to true),
        ) + listOf("gone", "access", "card", "folderFull").associateWith { old + mapOf("trouble" to it, "folder" to "Backup") }
        fun show(name: String, look: Look, state: Map<String, Any>) {
            sh("am broadcast --receiver-foreground -n $APP/$CODE.PageProbe --es backup ${word("${JSONObject(state)}")}")
            goTo("/settings/app")
            val words = if (look == Look.EN_LIGHT) "Automatic backup" else "Backup automatico"
            page("$name, $look", "document.body.innerText.includes('$words')")
            picture("backup-$name-$look".lowercase())
        }
        for (look in Look.entries) {
            dress(look)
            call(server, "PATCH", "/api/v1/auth/me", JSONObject().put("locale", look.language.take(2)))
            for ((name, state) in states) show(name, look, state)
            // Two that Android has put back and that did not go to Download/CloudBank.
            sh("run-as $APP mkdir -p files/brought")
            for ((name, date) in listOf("1" to "2026-12-22", "2" to "2026-12-20")) {
                sh("run-as $APP truncate -s 8000000 files/brought/$name.zip")
                sh("run-as $APP touch -d ${date}T21:40:00 files/brought/$name.zip")
            }
            show("stuck-off", look, good + mapOf("on" to false, "stuck" to """{"1.zip":true}"""))
            show("stuck-full", look, old + mapOf("trouble" to "full", "stuck" to """{"1.zip":true}"""))
            show("stuck-failed", look, good + ("stuck" to """{"1.zip":false}"""))
            show("stuck-two", look, good + ("stuck" to """{"1.zip":true,"2.zip":true}"""))
            sh("run-as $APP rm -r files/brought")
            // Too large for Google, and then a phone without a screen lock.
            sh("run-as $APP mkdir -p files/cloudbank/backup")
            sh("run-as $APP truncate -s 31000000 files/cloudbank/backup/cloudbank.zip")
            show("google-large", look, good)
            sh("run-as $APP rm files/cloudbank/backup/cloudbank.zip")
            sh("locksettings clear --old $pin")
            show("google-nolock", look, good)
            sh("locksettings set-pin $pin")
        }
    }

    @Test fun reminders() {
        watchNotices()
        val account = openPages()
        fun settings(name: String, look: Look) {
            goTo("/settings/app")
            page("$name, $look", "document.body.innerText.includes('${if (look == Look.EN_LIGHT) "Morning reminder" else "Promemoria del mattino"}')")
            picture("reminders-$name-$look".lowercase())
        }
        for ((i, look) in Look.entries.withIndex()) {
            sh("pm revoke $APP $NOTIFY") // this closes the app
            sh("pm clear-permission-flags $APP $NOTIFY user-set user-fixed") // or Android asks only twice
            remindersStand("on" to false)
            openAgain()
            dress(look)
            call(running(), "PATCH", "/api/v1/auth/me", JSONObject().put("locale", look.language.take(2)))
            settings("off", look)
            page("the switch", "(s=>!!s&&(s.click(),true))(document.querySelector('#reminders [role=switch]'))")
            val no = until("Android's question") { find { it.viewIdResourceName.orEmpty().endsWith(":id/permission_deny_button") } }
            picture("reminders-asking-$look".lowercase())
            press(no)
            page("blocked, $look", "!!document.querySelector('#reminders [data-tone=warn]')")
            picture("reminders-blocked-$look".lowercase())
            allowNotices()
            reminders("--es clock 2031-03-0${i + 1}T06:30")
            remindersStand("on" to true, "done" to "2031-03-0${i + 1}")
            settings("on", look)
            remindersStand("on" to true)
            settings("today", look)
            // The notification itself: one entry, then two, then one about money, whose title says nothing of it.
            val shown = listOf("one" to listOf("Rent"), "several" to listOf("Water", "Power"), "money" to emptyList())
            for ((month, notice) in shown.withIndex()) {
                val (name, payees) = notice
                for (payee in payees) {
                    bill(running(), account, "$payee $look")
                    call(running(), "POST", "/api/v1/app/catch-up") // each an entry of its own
                }
                if (payees.isEmpty()) lowBalance(running(), account, 100 + i)
                goHome()
                morning("2031-0${4 + month}-0${i + 1}")
                sh("cmd statusbar expand-notifications")
                until("the reminder in the shade") { Notices.here().singleOrNull() }
                picture("reminder-$name-$look".lowercase())
                sh("cmd statusbar collapse")
                Notices.wipe()
                openAgain()
            }
        }
    }

    /** The way from a file to its accounts. The server's answers are the test's own, up to the last page. */
    @Test fun restore() {
        open()
        waitForPage()
        val backup = """{createdAt:'2026-12-24T20:40:00Z',version:'3',size:3200000,attachments:14,missingAttachments:0,retype:[],
            wallets:[{title:'Casa',transactions:1240},{title:'Vacanze',transactions:86}],lastTransaction:{date:'2026-12-24',payee:'Panificio Rossi',memo:''}}"""
        fun no(status: Int, code: String) = "PUT:()=>say($status,{error:{code:'$code'}})"
        fun put(answer: String) = "PUT:()=>say(200,$answer)"
        val states = mapOf(
            "first" to null, "seen" to put(backup), "missing" to put("{...$backup,missingAttachments:2}"),
            "checking" to "PUT:()=>new Promise(()=>{})", "damaged" to no(422, "damaged"), "newer" to no(422, "newer"),
            "not-phone" to no(422, "not_phone"), "no-accounts" to no(422, "no_accounts"), "full" to no(507, "disk_full"), "stopped" to no(408, "too_slow"),
            "restoring" to "${put(backup)},GET:()=>say(200,{outcome:'waiting'})", "undone" to "${put(backup)},GET:()=>say(200,{outcome:'undone'})",
            "nothing-checked" to "${put(backup)},GET:()=>say(200,{outcome:'none'})", "in-use" to "${put(backup)},POST:()=>say(409,{error:{code:'in_use'}})",
        )
        for (look in Look.entries) {
            dress(look)
            for ((name, answers) in states) {
                js("localStorage.setItem('i18nextLng','${look.language.take(2)}')")
                goTo("/setup")
                page("the first page, $look", "document.querySelectorAll('button').length==2&&document.documentElement.lang=='${look.language.take(2)}'")
                if (answers != null) js("""var say=(status,body)=>Promise.resolve(new Response(JSON.stringify(body),{status})),real=fetch,
                    mine={POST:()=>Promise.resolve(new Response(null,{status:204})),$answers};
                    window.fetch=(url,o)=>`${'$'}{url}`.includes('/app/restore')?mine[o?.method??'GET']():real(url,o);
                    var files=new DataTransfer(),field=document.querySelector('input[type=file]');files.items.add(new File(['x'],'a.zip'));
                    field.files=files.files;field.dispatchEvent(new Event('change',{bubbles:true}));0""")
                if (answers != null && ("GET" in answers || "POST" in answers)) {
                    click(if (look == Look.EN_LIGHT) "Restore these accounts" else "Riprendi questi conti")
                    Thread.sleep(500)
                }
                picture("restore-$name-$look".lowercase())
            }
        }
        // A key that this phone cannot read: the next one has another.
        val account = Account(running()).apply { save(running(), "Pane") }
        val key = JSONObject().put("enabled", true).put("baseUrl", "http://127.0.0.1:1/v1").put("model", "m").put("apiKey", "typed-by-hand")
        call(running(), "PUT", "/api/v1/ai/settings", key)
        call(running(), "POST", "/api/v1/app/backup")
        val zip = raw("su 0 cat $FILES/cloudbank/backup/cloudbank.zip").use { it.readBytes() }
        // As when Google has brought it to a new phone.
        sh("su 0 cp $FILES/cloudbank/backup/cloudbank.zip /data/local/tmp/google.zip")
        sh("su 0 chmod 644 /data/local/tmp/google.zip")
        clearApp()
        sh("run-as $APP mkdir -p files/brought")
        sh("run-as $APP cp /data/local/tmp/google.zip files/brought/1.zip")
        sh("su 0 rm /data/local/tmp/google.zip")
        open()
        waitForPage()
        for (look in Look.entries) {
            dress(look)
            js("localStorage.setItem('i18nextLng','${look.language.take(2)}')")
            goTo("/setup")
            page("Google's copy, $look", "document.body.innerText.includes('${if (look == Look.EN_LIGHT) "We found your backup" else "Abbiamo trovato"}')")
            picture("restore-google-$look".lowercase())
        }
        val (server, _) = restore(running(), zip)
        assertEquals(listOf("Pane"), account.saved(server))
        for (look in Look.entries) {
            dress(look)
            call(server, "PATCH", "/api/v1/auth/me", JSONObject().put("locale", look.language.take(2)))
            goTo("/")
            page("the end, $look", "document.body.innerText.includes('${if (look == Look.EN_LIGHT) "are back" else "sono tornati"}')")
            picture("restore-done-$look".lowercase())
        }
    }

    private companion object {
        const val SHOTS = "/data/local/tmp/shots"
    }
}
