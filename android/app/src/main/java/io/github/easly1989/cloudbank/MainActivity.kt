package io.github.easly1989.cloudbank

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/** Prototype: choose between the server inside the phone and one on the network. */
class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("app", MODE_PRIVATE) }
    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private var pick: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = FrameLayout(this)
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(i.left, i.top, i.right, i.bottom)
            }
            insets
        }
        setContentView(root)
        open(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == "cloudbank.CHANGE_MODE") open(intent)
    }

    private fun open(intent: Intent) {
        val server = prefs.getString("server", null)
        when {
            intent.action == "cloudbank.CHANGE_MODE" || server == null -> choose()
            server.isEmpty() -> local()
            else -> browse(server)
        }
    }

    private fun choose() {
        web = null
        val pad = (24 * resources.displayMetrics.density).toInt()
        val address = EditText(this).apply {
            hint = "https://cloudbank.example.com"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(prefs.getString("server", ""))
        }
        put(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply { text = "CloudBank, prototipo"; textSize = 22f })
            addView(Button(context).apply {
                text = "Usa su questo telefono"
                setOnClickListener { prefs.edit().putString("server", "").apply(); local() }
            })
            addView(address)
            addView(Button(context).apply {
                text = "Collega al server"
                setOnClickListener {
                    val url = address.text.toString().trim().trimEnd('/')
                    if (!url.startsWith("https://")) {
                        Toast.makeText(context, "Serve un indirizzo https://", Toast.LENGTH_LONG).show()
                    } else {
                        prefs.edit().putString("server", url).apply()
                        browse(url)
                    }
                }
            })
        })
    }

    private fun local() {
        put(TextView(this).apply { text = "Avvio…"; gravity = Gravity.CENTER; textSize = 18f })
        Thread {
            val result = runCatching { LocalServer.start(applicationContext) }
            runOnUiThread {
                result.onSuccess { show(it) }.onFailure {
                    put(TextView(this).apply { text = "Non parte: ${it.message}"; gravity = Gravity.CENTER })
                }
            }
        }.start()
    }

    /**
     * A server opens in the phone's browser, inside the app (a Custom Tab):
     * passkeys work there for any address, and a sign-in proxy stays signed in.
     * Closing it comes back to the choice.
     */
    private fun browse(url: String) {
        choose()
        val tab = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        // An empty session is what makes a VIEW a Custom Tab.
        tab.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        tab.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", 0xFF242424.toInt())
        runCatching { startActivity(tab) }.onFailure {
            Toast.makeText(this, "Nessun browser trovato", Toast.LENGTH_LONG).show()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun show(url: String) {
        val view = WebView(this)
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
        }
        view.webViewClient = WebViewClient()
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                pick?.onReceiveValue(null)
                pick = cb
                startActivityForResult(params.createIntent(), 1)
                return true
            }
        }
        web = view
        put(view)
        view.loadUrl(url)
    }

    private fun put(view: View) {
        root.removeAllViews()
        root.addView(view, FrameLayout.LayoutParams(-1, -1))
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        pick?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        pick = null
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val view = web
        if (view != null && view.canGoBack()) view.goBack() else moveTaskToBack(true)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }
}
