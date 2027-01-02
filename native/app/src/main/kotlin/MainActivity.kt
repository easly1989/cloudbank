package io.github.easly1989.cloudbank.proof

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import io.github.easly1989.cloudbank.App as CloudBank
import io.github.easly1989.cloudbank.ui.App
import io.github.easly1989.cloudbank.ui.Outside

class MainActivity : ComponentActivity() {
    private val here by lazy { Here.of(this) }
    private val pick = registerForActivityResult(OpenDocument()) { if (it != null) here.restore(it) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (intent.getStringExtra("sync") == "FULL") CloudBank.of(this).more = mapOf("CB_SYNCHRONOUS" to "FULL") // to measure it
        here.enter() // before the first frame, which does not wait for it
        val outside = Outside(here::tryAgain, { pick.launch(arrayOf("application/zip", "application/octet-stream")) }) {
            Here.mark(it)
            if (it == "rows") reportFullyDrawn()
        }
        setContent { App(here.register, here.entry, here.texts, outside, here.restoring, here.badBackup) }
    }

    override fun onRestart() {
        super.onRestart()
        here.enter()
    }

    /** Behind another app the server goes on. A closed screen lets it go. */
    override fun onDestroy() {
        super.onDestroy()
        if (isFinishing) here.leave()
    }
}
