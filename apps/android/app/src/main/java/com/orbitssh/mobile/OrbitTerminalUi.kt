package com.orbitssh.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import android.os.SystemClock
import android.widget.Toast
import android.net.Uri
import android.util.Base64
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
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
    private var copySerial = 0
    private var copyDeadline = 0L
    fun copySelection() {
        val target = proxy ?: return
        val ticket = ++copySerial
        copyDeadline = SystemClock.elapsedRealtime() + 3_000
        target.postMessage("copy:$ticket")
    }
    fun forgetCopy() { copyDeadline = 0 }
    fun acceptsCopy(ticket: Int): Boolean {
        if (copyDeadline == 0L || ticket != copySerial || SystemClock.elapsedRealtime() > copyDeadline) return false
        forgetCopy()
        return true
    }
    fun paste(text: String) {
        proxy?.postMessage("paste:${Base64.encodeToString(text.encodeToByteArray(), Base64.NO_WRAP)}")
    }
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
private fun decodeClipboardText(encoded: String): String? = runCatching {
    val bytes = Base64.decode(encoded, Base64.NO_WRAP)
    require(bytes.size <= CHUNK)
    bytes.decodeToString(throwOnInvalidSequence = true)
}.getOrNull()

internal fun canPaste(text: String) = text.length <= CHUNK && text.encodeToByteArray().size <= CHUNK &&
    text.none { it.isISOControl() && it != '\n' && it != '\r' && it != '\t' }

internal fun requiresPasteConfirmation(text: String) =
    text.any { it == '\n' || it == '\r' || it == '\u2028' || it == '\u2029' }

@Suppress("DEPRECATION")
private fun makeWebView(context: Context, bridge: Bridge, input: (ByteArray) -> Unit,
    rawInput: (ByteArray) -> Unit, clipboardPaste: (String?) -> Unit, resize: (Int, Int) -> Unit, failed: () -> Unit) = WebView(context).apply {
    bridge.view = this
    setBackgroundColor(android.graphics.Color.rgb(20, 24, 34))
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
            data.startsWith("c:") -> {
                val separator = data.indexOf(':', 2)
                if (separator < 0) return@addWebMessageListener
                val ticket = data.substring(2, separator).toIntOrNull() ?: return@addWebMessageListener
                if (!bridge.acceptsCopy(ticket)) return@addWebMessageListener
                val text = decodeClipboardText(data.substring(separator + 1))
                if (text.isNullOrEmpty()) {
                    Toast.makeText(context, if (text == null) "选区太长，无法复制" else "请先选择要复制的终端文字", Toast.LENGTH_SHORT).show()
                } else {
                    val clip = ClipData.newPlainText("OrbitSSH", text)
                    clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
                    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
                    if (android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(context, "已复制终端选区", Toast.LENGTH_SHORT).show()
                }
            }
            data.startsWith("v:") -> clipboardPaste(decodeClipboardText(data.substring(2)))
            data.startsWith("p:") -> runCatching { Base64.decode(data.substring(2), Base64.NO_WRAP) }
                .getOrNull()?.takeIf { it.isNotEmpty() && it.size <= CHUNK }?.let(rawInput)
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
private fun TerminalKey(label: String, onPress: () -> Unit, checked: Boolean? = null, accessibleLabel: String? = null) {
    val shape = RoundedCornerShape(8.dp)
    val behavior = if (checked == null) Modifier.clickable(role = Role.Button, onClick = onPress)
        else Modifier.toggleable(value = checked, role = Role.Checkbox, onValueChange = { onPress() })
    Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clip(shape).then(behavior)
        .then(if (accessibleLabel == null) Modifier else Modifier.semantics { contentDescription = accessibleLabel })
        .padding(horizontal = 2.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.heightIn(min = 38.dp).widthIn(min = 44.dp)
            .background(if (checked == true) Color(0xFF264F78) else OrbitMidnight.Control, shape)
            .border(1.dp, if (checked == true) Color(0xFF58A6FF) else OrbitMidnight.Leader, shape)
            .padding(horizontal = 7.dp, vertical = 2.dp), contentAlignment = Alignment.Center) {
            Text(label, color = if (checked == true) OrbitMidnight.Ink else Color(0xFFC9D1D9), fontSize = 13.sp, maxLines = 1)
        }
    }
}

@Composable
fun OrbitTerminalUi(output: Flow<ByteArray>, onInput: (ByteArray) -> Unit, onResize: (Int, Int) -> Unit,
    modifier: Modifier = Modifier) = key(output) {
    val context = LocalContext.current
    val support = remember { WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) }
    val bridge = remember { Bridge() }
    val input by rememberUpdatedState(onInput)
    val resize by rememberUpdatedState(onResize)
    var failed by remember { mutableStateOf(false) }
    var ctrl by remember { mutableStateOf(false) }
    var alt by remember { mutableStateOf(false) }
    var pendingPaste by remember { mutableStateOf<String?>(null) }
    var symbols by remember { mutableStateOf(false) }
    var foreground by remember { mutableStateOf(true) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, bridge) {
        foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> foreground = true
                Lifecycle.Event.ON_STOP -> { foreground = false; pendingPaste = null; bridge.forgetCopy() }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            foreground = false; pendingPaste = null; bridge.forgetCopy()
        }
    }
    fun requestPaste(text: String?) {
        if (!foreground) return
        when {
            text == null || !canPaste(text) -> Toast.makeText(context, "仅支持 8 KiB 以内且不含控制字符的纯文本", Toast.LENGTH_SHORT).show()
            text.isEmpty() -> Toast.makeText(context, "剪贴板没有可用文字", Toast.LENGTH_SHORT).show()
            requiresPasteConfirmation(text) -> pendingPaste = text
            else -> { ctrl = false; alt = false; bridge.paste(text) }
        }
    }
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
                val canvas = RoundedCornerShape(9.dp)
                Box(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp)
                    .clip(canvas).background(Color(0xFF141822)).border(1.dp, OrbitMidnight.Leader, canvas).padding(1.dp)) {
                    AndroidView(modifier = Modifier.fillMaxSize(),
                        factory = { makeWebView(it, bridge, ::send, { payload -> input(payload) }, ::requestPaste, { c, r -> resize(c, r) }, { pendingPaste = null; failed = true }) },
                        onRelease = { view ->
                            bridge.view = null; bridge.proxy = null; bridge.forgetCopy()
                            view.stopLoading()
                            WebViewCompat.removeWebMessageListener(view, NAME)
                            view.destroy()
                        }, update = {})
                }
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
                    TerminalKey("键盘", bridge::keyboard)
                    TerminalKey("Ctrl", { ctrl = !ctrl }, checked = ctrl)
                    TerminalKey("Alt", { alt = !alt }, checked = alt)
                    TerminalKey("Esc", { send(byteArrayOf(27)) })
                    TerminalKey("Tab", { send(byteArrayOf(9)) })
                    TerminalKey("↑", { arrow('A') }, accessibleLabel = "上方向键")
                    TerminalKey("复制", bridge::copySelection)
                    TerminalKey("粘贴", {
                        val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip
                        val item = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
                        requestPaste(item?.text?.toString() ?: "")
                    })
                    TerminalKey("符号", { symbols = !symbols }, checked = symbols)
                    TerminalKey("选屏", { bridge.proxy?.postMessage("select-screen") })
                    TerminalKey("←", { arrow('D') }, accessibleLabel = "左方向键")
                    TerminalKey("↓", { arrow('B') }, accessibleLabel = "下方向键")
                    TerminalKey("→", { arrow('C') }, accessibleLabel = "右方向键")
                }
                if (symbols) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
                    listOf("/", "~", "-", "_", "|", "&", "\$", "*", "<", ">", "=", ":", "@").forEach { symbol ->
                        TerminalKey(symbol, { send(symbol.encodeToByteArray()) })
                    }
                }
                pendingPaste?.let { text ->
                    AlertDialog(onDismissRequest = { pendingPaste = null },
                        title = { Text("粘贴多行文字？") },
                        text = { Text("含换行的文字可能在服务器上立即执行。确认剪贴板内容后再粘贴。") },
                        confirmButton = { TextButton(onClick = { pendingPaste = null; if (foreground) { ctrl = false; alt = false; bridge.paste(text) } }) { Text("仍要粘贴") } },
                        dismissButton = { TextButton(onClick = { pendingPaste = null }) { Text("取消") } },
                    )
                }
            }
        }
    }
}
