package com.orbitssh.mobile

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withTimeout

private const val ORIGIN = "https://orbit-terminal.invalid"
private const val NAME = "OrbitTerminalBridge"
private const val CHUNK = 8192
private val assets = mapOf("index.html" to "text/html", "xterm.css" to "text/css", "terminal.css" to "text/css",
    "xterm.js" to "application/javascript", "addon-fit.js" to "application/javascript", "terminal.js" to "application/javascript")
private fun Uri.isTerminalOrigin() = scheme == "https" && host == "orbit-terminal.invalid" &&
    (port == -1 || port == 443) && encodedUserInfo == null
private fun forbidden() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))

private class Bridge {
    val ready = CompletableDeferred<JavaScriptReplyProxy>()
    var proxy: JavaScriptReplyProxy? = null
    var pending: Pair<Int, CompletableDeferred<Unit>>? = null
    var id = 0
    var view: WebView? = null
    suspend fun render(bytes: ByteArray) {
        val p = withTimeout(15_000) { ready.await() }
        for (start in bytes.indices step CHUNK) {
            val token = ++id
            val ack = CompletableDeferred<Unit>()
            pending = token to ack
            try {
                val chunk = bytes.copyOfRange(start, minOf(start + CHUNK, bytes.size))
                p.postMessage("o:$token:${Base64.encodeToString(chunk, Base64.NO_WRAP)}")
                withTimeout(15_000) { ack.await() }
            } finally { pending = null }
        }
    }
    fun keyboard() {
        val v = view ?: return
        v.requestFocus()
        proxy?.postMessage("focus")
        v.post { (v.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
            .showSoftInput(v, InputMethodManager.SHOW_IMPLICIT) }
    }
}
@Suppress("DEPRECATION")
private fun makeWebView(context: Context, bridge: Bridge, input: (ByteArray) -> Unit,
    rawInput: (ByteArray) -> Unit, resize: (Int, Int) -> Unit, failed: () -> Unit) = WebView(context).apply {
    bridge.view = this
    setBackgroundColor(android.graphics.Color.BLACK)
    isFocusableInTouchMode = true
    importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = false
        allowFileAccess = false
        allowContentAccess = false
        allowFileAccessFromFileURLs = false
        allowUniversalAccessFromFileURLs = false
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
    }
    webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val u = request.url
            val path = u.encodedPath ?: return forbidden()
            if (!u.isTerminalOrigin() || !path.startsWith("/terminal/") || u.encodedQuery != null || request.method != "GET") return forbidden()
            val mime = assets[path.removePrefix("/terminal/")] ?: return forbidden()
            return try { WebResourceResponse(mime, "UTF-8", 200, "OK", mapOf(
                "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"), context.assets.open(path.removePrefix("/"))) }
            catch (_: java.io.IOException) { forbidden() }
        }
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            bridge.view = null
            failed()
            return true
        }
    }
    WebViewCompat.addWebMessageListener(this, NAME, setOf(ORIGIN)) { _, message, source, main, proxy ->
        if (!main || !source.isTerminalOrigin() || message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
        val data = message.data ?: return@addWebMessageListener
        if (data.length > 12_000) return@addWebMessageListener
        when {
            data == "ready" -> if (bridge.ready.complete(proxy)) bridge.proxy = proxy
            data.startsWith("a:") -> bridge.pending?.takeIf { it.first == data.substring(2).toIntOrNull() }?.second?.complete(Unit)
            data.startsWith("i:") -> runCatching { Base64.decode(data.substring(2), Base64.NO_WRAP) }
                .getOrNull()?.takeIf { it.isNotEmpty() && it.size <= CHUNK }?.let(input)
            data.startsWith("k:") -> runCatching { Base64.decode(data.substring(2), Base64.NO_WRAP) }
                .getOrNull()?.takeIf { it.size in 3..12 && it.first() == 27.toByte() }?.let(rawInput)
            data.startsWith("s:") -> {
                val (c, r) = data.substring(2).split(':').takeIf { it.size == 2 } ?: return@addWebMessageListener
                val cols = c.toIntOrNull() ?: return@addWebMessageListener
                val rows = r.toIntOrNull() ?: return@addWebMessageListener
                if (cols in 2..500 && rows in 1..300) resize(cols, rows)
            }
        }
    }
    loadUrl("$ORIGIN/terminal/index.html")
}
@Composable
fun OrbitTerminalUi(output: Flow<ByteArray>, onInput: (ByteArray) -> Unit, onResize: (Int, Int) -> Unit,
    modifier: Modifier = Modifier) = key(output) {
    val support = remember { WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) }
    val bridge = remember { Bridge() }
    val input by rememberUpdatedState(onInput)
    val resize by rememberUpdatedState(onResize)
    var failed by remember { mutableStateOf(false) }
    var ctrl by remember { mutableStateOf(false) }
    var alt by remember { mutableStateOf(false) }
    fun send(bytes: ByteArray) {
        val control = if (ctrl && bytes.size == 1) when (val ascii = bytes[0].toInt() and 255) {
            32 -> byteArrayOf(0)
            63 -> byteArrayOf(127)
            in 64..95, in 97..122 -> byteArrayOf((ascii and 31).toByte())
            else -> bytes
        } else bytes
        input(if (alt) byteArrayOf(27) + control else control)
        ctrl = false; alt = false
    }
    fun arrow(suffix: Char) {
        bridge.proxy?.postMessage("arrow:$suffix:${1 + (if (alt) 2 else 0) + (if (ctrl) 4 else 0)}")
        ctrl = false; alt = false
    }
    Column(modifier) {
        when {
            !support -> Text("请更新 Android System WebView 后再使用终端。")
            failed -> Text("终端显示已停止，请返回后重新连接。")
            else -> {
                LaunchedEffect(output) {
                    try { withTimeout(15_000) { bridge.ready.await() }; output.collect { bridge.render(it) } }
                    catch (_: TimeoutCancellationException) { failed = true }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { failed = true }
                }
                AndroidView(modifier = Modifier.weight(1f).fillMaxWidth(),
                    factory = { makeWebView(it, bridge, ::send, { payload -> input(payload) }, { c, r -> resize(c, r) }, { failed = true }) },
                    onRelease = { view ->
                        bridge.view = null; bridge.proxy = null
                        view.stopLoading()
                        WebViewCompat.removeWebMessageListener(view, NAME)
                        view.destroy()
                    }, update = {})
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    TextButton(onClick = bridge::keyboard) { Text("键盘") }
                    FilterChip(ctrl, { ctrl = !ctrl }, { Text("Ctrl") })
                    FilterChip(alt, { alt = !alt }, { Text("Alt") })
                    TextButton({ send(byteArrayOf(27)) }) { Text("Esc") }
                    TextButton({ send(byteArrayOf(9)) }) { Text("Tab") }
                    TextButton({ arrow('D') }) { Text("←") }
                    TextButton({ arrow('A') }) { Text("↑") }
                    TextButton({ arrow('B') }) { Text("↓") }
                    TextButton({ arrow('C') }) { Text("→") }
                }
            }
        }
    }
}
