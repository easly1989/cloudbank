package io.github.easly1989.cloudbank

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient

/** Whether [address] belongs to the server at [origin], which includes its port. */
internal fun inside(address: String, origin: String) = address == origin || address.startsWith("$origin/")

/** Whether a link to [address] opens in one of the phone's own apps. */
internal fun goesOut(address: String, origin: String) =
    !inside(address, origin) && scheme(address) in listOf("https", "http", "mailto")

/** Whether a page may not even ask for [address]. */
internal fun refused(address: String, origin: String) =
    !inside(address, origin) && scheme(address) in listOf("https", "http")

private fun scheme(address: String) = address.substringBefore(':').lowercase()

/**
 * Keeps a page on the server at [origin]. The cookie with the app's secret goes
 * to every port of 127.0.0.1, so no request may leave for another one. Android
 * asks [shouldOverrideUrlLoading] only about links and redirects of the whole
 * page, and [shouldInterceptRequest] about every request but not about where it
 * is redirected. What is left, a frame or a file that our own server redirects,
 * is stopped by the server's Content-Security-Policy.
 */
internal abstract class PageClient(protected val origin: String) : WebViewClient() {
    abstract fun openOutside(request: WebResourceRequest)

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val address = request.url.toString()
        if (request.isForMainFrame && goesOut(address, origin)) openOutside(request)
        return !inside(address, origin)
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (!refused(request.url.toString(), origin)) null
        else WebResourceResponse("text/plain", null, 403, "Refused", emptyMap(), "".byteInputStream())
}
