package io.github.easly1989.cloudbank

import android.app.Activity
import android.os.Bundle
import android.view.Gravity
import android.widget.TextView
import java.io.IOException
import java.util.UUID
import kotlin.concurrent.thread

/** A placeholder: it only says whether the server runs. */
class MainActivity : Activity() {
    private lateinit var status: TextView

    /** One name for this screen, kept when the phone turns. */
    private lateinit var user: String

    @Volatile private var gone = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        user = savedInstanceState?.getString("user") ?: "screen ${UUID.randomUUID()}"
        status = TextView(this).apply { gravity = Gravity.CENTER }
        setContentView(status)
    }

    /** Also on every return to the app: the system may have stopped the server. */
    override fun onStart() {
        super.onStart()
        status.setText(R.string.starting)
        val server = (application as App).server
        thread {
            var text: Int? = null
            while (text == null && !gone) {
                text = try {
                    server.start(user)
                    R.string.running
                } catch (_: StillStarting) {
                    null
                } catch (_: IOException) {
                    R.string.failed
                }
            }
            if (gone && isFinishing) server.stop(user)
            runOnUiThread { text?.let(status::setText) }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("user", user)
    }

    /** Behind another app the server goes on. A closed screen lets it go. */
    override fun onDestroy() {
        gone = true
        super.onDestroy()
        if (!isFinishing) return
        thread { (application as App).server.stop(user) }
    }
}
