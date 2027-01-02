package io.github.easly1989.cloudbank.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** What only the app around these screens can do. */
class Outside(
    val tryAgain: () -> Unit,
    val openBackup: () -> Unit,
    /** Notes when something was there (README.md, "Times"). */
    val mark: (String) -> Unit = {},
)

@Composable
fun App(register: RegisterModel, entry: EntryModel, texts: Texts, outside: Outside, restoring: Boolean = false, badBackup: Boolean = false) = Theme {
    Drawn("frame", true, outside)
    Drawn("last rows", register.total > 0 && !register.live, outside)
    Drawn("rows", register.total > 0 && register.live, outside)
    Drawn("saved row", register.arrived, outside)
    Box(Modifier.fillMaxSize().background(colors.surface).safeDrawingPadding()) {
        val trouble = register.trouble
        when {
            restoring -> Message(texts.restoring)
            entry.savedBefore -> Message(texts.savedBefore) {
                Button({ entry.understood(); outside.tryAgain() }, colors = filled) { Text(texts.toRegister) }
            }
            trouble != null -> Message((if (badBackup) texts.badBackup + "\n\n" else "") + when (trouble) {
                Trouble.NO_ACCOUNT -> texts.noAccount
                Trouble.NO_SERVER -> texts.noServer
                Trouble.NOT_SHOWN -> texts.notShown
            }) {
                if (trouble == Trouble.NO_ACCOUNT) Button(outside.openBackup, colors = filled) { Text(texts.openBackup) }
                OutlinedButton(outside.tryAgain) { Text(texts.tryAgain) }
            }
            else -> RegisterScreen(register, texts) { register.account?.let { entry.open(register.wallet, it, register.today()) } }
        }
        EntrySheet(entry, texts, canSave = register.live, dates = register.dates) {
            outside.mark("save")
            entry.save()
        }
    }
}

/** Says so once the frame with it is on the screen. */
@Composable
private fun Drawn(what: String, now: Any?, outside: Outside) = LaunchedEffect(now) {
    if (now == null || now == false) return@LaunchedEffect
    withFrameNanos { }
    withFrameNanos { } // the next one begins when that one is done
    outside.mark(what)
}

@Composable
private fun Message(text: String, buttons: @Composable () -> Unit = {}) = Column(
    Modifier.fillMaxSize().background(colors.shell).padding(24.dp),
    Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
) {
    Text(text, Modifier.fillMaxWidth().padding(bottom = 8.dp), colors.text, fontSize = 15.sp, textAlign = TextAlign.Center)
    buttons()
}
