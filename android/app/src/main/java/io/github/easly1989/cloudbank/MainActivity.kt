package io.github.easly1989.cloudbank

import android.app.Activity
import android.os.Bundle
import android.view.Gravity
import android.widget.TextView
import java.io.IOException
import kotlin.concurrent.thread

/** A placeholder: it only says whether the server runs. */
class MainActivity : Activity() {
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        status = TextView(this).apply { gravity = Gravity.CENTER }
        setContentView(status)
    }

    /** Also on every return to the app: the system may have stopped the server. */
    override fun onStart() {
        super.onStart()
        status.setText(R.string.starting)
        thread {
            val text = try {
                (application as App).server.start("screen")
                R.string.running
            } catch (_: IOException) {
                R.string.failed
            }
            runOnUiThread { status.setText(text) }
        }
    }
}
