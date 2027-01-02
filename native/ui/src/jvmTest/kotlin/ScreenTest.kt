package io.github.easly1989.cloudbank.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.LocalSystemTheme
import androidx.compose.ui.SystemTheme
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteractionsProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.v2.runSkikoComposeUiTest
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.height
import java.io.File
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

private const val WAIT = 30_000L // the standard second is too short on a busy computer

/** The screens themselves, drawn on the computer. The pictures are in build/shots. */
@OptIn(ExperimentalTestApi::class, InternalComposeUiApi::class)
class ScreenTest {
    private val server = Pretend(1_000)
    private val files = Files()
    private val scope = CoroutineScope(Dispatchers.Main)
    private val drawn = mutableListOf<String>()
    private val register = RegisterModel(Api(server), files, scope) { "2026-06-15" }
    private val entry = EntryModel(Api(server), files, scope, { "one" }, register::saved)

    private fun SemanticsNodeInteractionsProvider.shoot(name: String, root: Int = 0) =
        ImageIO.write(onAllNodes(isRoot())[root].captureToImage().toAwtImage(), "png", File("build/shots/$name.png").apply { parentFile.mkdirs() })

    @Test fun `a transaction is entered while the server starts, and saved once`() = runSkikoComposeUiTest(Size(780f, 1688f), Density(2f)) {
        server.rows[4] = server.rows[4].copy(payeeName = "", categoryName = "", status = 1, tags = listOf("home", "gift"), memo = "A long memo that goes on and on, so that it needs more than the two lines that it can have on a phone")
        server.rows[1] = server.rows[1].copy(amount = 250_000, status = 2, attachmentCount = 1)
        setContent {
            CompositionLocalProvider(LocalSystemTheme provides SystemTheme.Light) { App(register, entry, textsFor("en"), Outside({}, {}, { drawn += it })) }
        }
        scope.launch { register.connect() }
        waitUntil(timeoutMillis = WAIT) { register.live }
        waitUntil(timeoutMillis = WAIT) { "rows" in drawn }
        shoot("register")
        // The numbers of the web pages (RegisterPhone.module.css, entrySheetTheme.ts).
        fun box(text: String) = onNodeWithText(text, useUnmergedTree = text in listOf("Reconciled", "Payee", "Amount", "Category")).getUnclippedBoundsInRoot()
        assertEquals(60f, box("Payee 1000").height.value, 0.5f, "a row")
        assertEquals(52f + 1 + 8, box("Reconciled").top.value, 0.5f, "under the bar, its line and the padding")

        onNodeWithContentDescription("Add transaction").performClick()
        onNodeWithContentDescription("Amount").performTextInput("+12,5")
        waitUntil(timeoutMillis = WAIT) { entry.payees.isNotEmpty() }
        waitForIdle()
        shoot("entry", 1)
        assertEquals(14f + 6 + 44 + 14, (box("Amount").top - box("Payee").top).value, 0.5f, "label, gap, field, gap")
        assertEquals(14f + 6 + 58 + 14, (box("Category").top - box("Amount").top).value, 0.5f, "the same with the amount's field")
        val answer = CompletableDeferred<Unit>()
        server.wait = { answer.await() }
        onNodeWithText("Save").performClick()
        onNodeWithText("Save").assertIsNotEnabled()
        answer.complete(Unit)
        waitUntil(timeoutMillis = WAIT) { "saved row" in drawn }
        waitForIdle()
        assertEquals(1, server.changes.size)
        assertEquals(1_250, server.rows.first().amount)
        onAllNodesWithText("12,50 €", substring = true).assertCountEquals(1)
        shoot("saved")
    }

    @Test fun `while the server starts the last rows are there, and Save waits`() = runSkikoComposeUiTest(Size(780f, 1688f), Density(2f)) {
        scope.launch { register.connect() }
        waitUntil(timeoutMillis = WAIT) { "register" in files.texts }
        val next = RegisterModel(Api(server), files, scope) { "2026-06-15" }
        setContent {
            CompositionLocalProvider(LocalSystemTheme provides SystemTheme.Dark) { App(next, entry, textsFor("it"), Outside({}, {})) }
        }
        scope.launch { next.showLast(); entry.open(1, euro, "2026-06-15"); entry.change { copy(amount = "5") } }
        waitUntil(timeoutMillis = WAIT) { next.total > 0 && entry.open }
        waitForIdle()
        shoot("starting")
        onNodeWithText("Salva").assertIsNotEnabled()
        scope.launch { next.connect() }
        waitUntil(timeoutMillis = WAIT) { next.live }
        server.loseAnswer = true
        onNodeWithText("Salva").performClick()
        waitUntil(timeoutMillis = WAIT) { entry.unanswered }
        waitForIdle()
        shoot("unanswered", 1)
        onNodeWithText("CloudBank non ha risposto", substring = true).assertExists()
    }
}
