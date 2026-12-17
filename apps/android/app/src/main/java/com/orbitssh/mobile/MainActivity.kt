package com.orbitssh.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orbitssh.mobile.emergency.PersonalEmergencySession
import com.orbitssh.mobile.emergency.TeamEmergencySession
import com.orbitssh.mobile.security.WorkspaceKind
import com.orbitssh.mobile.security.LocalWorkspaceVault
import com.orbitssh.mobile.ssh.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

private class HostStore(private val session: LocalWorkspaceVault.VaultSession) : KnownHostPins {
    private val monitor = Any()
    private fun readJson(record: String) = session.read(record)?.let { bytes ->
        try { bytes.decodeToString() } finally { bytes.fill(0) }
    }
    fun list(): List<OrbitHostUi> = synchronized(monitor) {
        val array = JSONArray(readJson("hosts") ?: "[]")
        (0 until array.length()).map { i ->
            val obj = array.getJSONObject(i)
            OrbitHostUi(obj.getString("id"), obj.getString("name"), obj.getString("host"),
                obj.getInt("port"), obj.getString("user"), obj.optBoolean("favorite", false),
                obj.optLong("lastConnectedAt", 0L).takeIf { it > 0L })
        }
    }
    fun update(change: (List<OrbitHostUi>) -> List<OrbitHostUi>): List<OrbitHostUi> = synchronized(monitor) {
        val before = list()
        val hosts = change(before)
        if (before == hosts) return@synchronized before
        val data = JSONArray()
        hosts.forEach { h -> data.put(JSONObject().put("id", h.id).put("name", h.name)
            .put("host", h.hostname).put("port", h.port).put("user", h.username)
            .put("favorite", h.favorite).apply {
                h.lastConnectedAt?.let { put("lastConnectedAt", it) }
            }) }
        val encoded = data.toString().encodeToByteArray()
        try { session.write("hosts", encoded) } finally { encoded.fill(0) }
        hosts
    }
    override suspend fun read(trustKey: String): String? = synchronized(monitor) {
        JSONObject(readJson("known-hosts") ?: "{}").optString(trustKey).takeIf { it.isNotEmpty() }
    }
    override suspend fun insertIfAbsent(trustKey: String, fingerprint: String): String = synchronized(monitor) {
        val pins = JSONObject(readJson("known-hosts") ?: "{}")
        if (pins.has(trustKey)) pins.getString(trustKey)
        else {
            pins.put(trustKey, fingerprint)
            session.write("known-hosts", pins.toString().encodeToByteArray())
            fingerprint
        }
    }
}

class MainActivity : ComponentActivity() {
    private lateinit var vault: LocalWorkspaceVault
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var epoch = 0L
    private var configured by mutableStateOf(false)
    private var workspace by mutableStateOf<LocalWorkspaceVault.VaultSession?>(null)
    private var hostStore: HostStore? = null
    private val hostUpdates = Mutex()
    private var hosts by mutableStateOf(emptyList<OrbitHostUi>())
    private var selected by mutableStateOf<OrbitHostUi?>(null)
    private var editor by mutableStateOf(false)
    private var auth by mutableStateOf(false)
    private var busy by mutableStateOf(false)
    private var error by mutableStateOf<String?>(null)
    private var fingerprint by mutableStateOf<Pair<HostIdentity, CompletableDeferred<Boolean>>?>(null)
    private var active by mutableStateOf<Live?>(null)
    private var showTerminal by mutableStateOf(false)
    private var showSftp by mutableStateOf(false)
    private var showCloud by mutableStateOf(false)
    private var foreground by mutableStateOf(false)
    private val personalCloud by lazy { PersonalEmergencySession(BuildConfig.EMERGENCY_CLOUD_ENABLED) }
    private val teamCloud by lazy { TeamEmergencySession(BuildConfig.EMERGENCY_TEAM_ISSUER_SPKI.takeIf { BuildConfig.EMERGENCY_CLOUD_ENABLED }) }
    private var request: Job? = null
    private var cleanup: Job? = null
    private var idleLock: Job? = null
    private var rejectUntil = 0L
    private var wrongEntries = 0
    private data class Live(val host: OrbitHostUi, val connection: OrbitSshConnection, val terminal: OrbitTerminal,
        val input: Channel<ByteArray>, val writer: Job, val sftp: OrbitSftp)
    private val screenOff = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { if (intent.action == Intent.ACTION_SCREEN_OFF) lock() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        // Midnight stays dark even when Android's system theme is light.
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(OrbitMidnight.Stage.toArgb()),
        )
        vault = LocalWorkspaceVault(this)
        configured = vault.isConfigured()
        val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOff, filter, Context.RECEIVER_NOT_EXPORTED)
        else @Suppress("DEPRECATION") registerReceiver(screenOff, filter)
        setContent {
            OrbitMidnightTheme {
                Box(Modifier.fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing).imePadding()) {
                    if (workspace == null) {
                        LockPage(configured, busy, error, ::unlock)
                    } else {
                        val live = active
                        val current = workspace
                        val canOpenCloud = BuildConfig.EMERGENCY_CLOUD_ENABLED && foreground &&
                            current?.isOpen == true && current.slot == WorkspaceKind.PRIMARY.ordinal
                        when {
                            showCloud && canOpenCloud -> {
                                BackHandler { hideCloud() }
                                EmergencyCloudPage(current, personalCloud, teamCloud, ::hideCloud) { host ->
                                    if (foreground && workspace === current && current.isOpen) {
                                        hideCloud()
                                        selected = host; error = null; auth = true
                                    }
                                }
                            }
                            live != null && showSftp -> SftpBrowser(live.sftp, { showSftp = false }, hostLabel = live.host.name)
                            live != null && showTerminal -> TerminalPage(live)
                            else -> OrbitApp(hosts, listOfNotNull(live?.let { OrbitSessionUi(it.host.id, it.host.name, "已连接") }),
                                onAddHost = { selected = null; error = null; editor = true },
                                onHost = { selected = it; error = null; editor = true },
                                onToggleFavorite = { id -> updateHosts { rows ->
                                    rows.map { if (it.id == id) it.copy(favorite = !it.favorite) else it }
                                } },
                                onOpenSession = { showTerminal = active?.host?.id == it }, onLockNow = ::lock,
                                onCloud = if (canOpenCloud) ({ showCloud = true }) else null)
                        }
                        if (editor) HostEditor(selected, { editor = false }, ::saveHost,
                            onDelete = { host ->
                                editor = false
                                updateHosts { rows -> rows.filterNot { it.id == host.id } }
                            },
                            onConnect = { selected = it; editor = false; error = null; auth = true })
                        if (auth && selected != null) AuthDialog(checkNotNull(selected).name, busy, error,
                            onDismiss = { if (!busy) { auth = false; error = null } }, onConnect = ::connect)
                        fingerprint?.let { (identity, decision) ->
                            AlertDialog(onDismissRequest = { decision.complete(false) }, title = { Text("验证服务器指纹") },
                                text = { Text("${identity.algorithm}\n${identity.fingerprint}\n请和服务器提供的指纹核对。", style = OrbitMidnight.Datum) },
                                confirmButton = { TextButton({ decision.complete(true) }) { Text("指纹一致，继续") } },
                                dismissButton = { TextButton({ decision.complete(false) }) { Text("不连接") } })
                        }
                        if (!auth && !editor && error != null) {
                            AlertDialog(onDismissRequest = { error = null }, title = { Text("操作未完成") },
                                text = { Text(error.orEmpty()) }, confirmButton = { TextButton({ error = null }) { Text("关闭") } })
                        }
                    }
                }
            }
        }
    }

    private fun hideCloud() {
        showCloud = false
        if (BuildConfig.EMERGENCY_CLOUD_ENABLED) { personalCloud.lock(); teamCloud.lock() }
    }
    override fun onStart() { super.onStart(); foreground = true; idleLock?.cancel() }
    override fun onStop() {
        foreground = false; hideCloud()
        super.onStop()
        // Brief grace for Android's document picker. Screenshots are already protected.
        idleLock?.cancel()
        idleLock = scope.launch { delay(25_000); lock() }
    }
    override fun onDestroy() {
        unregisterReceiver(screenOff)
        lock()
        scope.cancel()
        super.onDestroy()
    }
    private fun closeActive(): Job? {
        val live = active ?: return cleanup
        active = null; showTerminal = false; showSftp = false
        live.input.cancel()
        live.writer.cancel()
        val previous = cleanup
        return cleanupScope.launch {
            previous?.join()
            live.terminal.close()
            live.connection.disconnect()
        }.also { cleanup = it }
    }
    private fun lock() {
        hideCloud()
        ++epoch
        fingerprint?.second?.complete(false); fingerprint = null
        val oldRequest = request
        oldRequest?.cancel(); request = null
        val close = closeActive()
        vault.lock()
        workspace = null; hostStore = null; hosts = emptyList(); selected = null
        auth = false; editor = false; showTerminal = false; showSftp = false
        busy = false; error = null; configured = vault.isConfigured()
        if (oldRequest != null) cleanup = cleanupScope.launch { close?.join(); oldRequest.join() }
    }
    private fun unlock(main: CharArray, secondary: CharArray?) {
        if (busy || android.os.SystemClock.elapsedRealtime() < rejectUntil) {
            main.fill(' '); secondary?.fill(' ')
            if (!busy) error = "尝试次数较多，请稍后再试。"
            return
        }
        val generation = epoch
        busy = true; error = null
        request = scope.launch {
            var session: LocalWorkspaceVault.VaultSession? = null
            try {
                cleanup?.join()
                val existing = configured
                session = withContext(Dispatchers.IO) { if (existing) vault.unlock(main) else vault.setup(main, secondary) }
                if (generation != epoch) return@launch
                if (session == null) {
                    wrongEntries++
                    rejectUntil = android.os.SystemClock.elapsedRealtime() + minOf(15_000L, wrongEntries * 700L)
                    error = "无法解锁，请检查密码。"
                } else {
                    val storage = HostStore(session)
                    val data = withContext(Dispatchers.IO) { storage.list() }
                    if (generation != epoch) return@launch
                    hosts = data; hostStore = storage; workspace = session; configured = true
                    wrongEntries = 0; rejectUntil = 0
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { if (epoch == generation) error = "无法打开本机工作区，现有数据未重置。" }
            finally {
                main.fill(' '); secondary?.fill(' ')
                if (workspace !== session) session?.close()
                if (epoch == generation) busy = false
            }
        }
    }
    private fun saveHost(host: OrbitHostUi) {
        val editingExisting = selected?.id == host.id
        editor = false
        updateHosts { rows ->
            val previous = rows.firstOrNull { it.id == host.id }
            when {
                previous != null -> rows.map { row ->
                    if (row.id != host.id) row else host.copy(favorite = row.favorite,
                        lastConnectedAt = row.lastConnectedAt.takeIf { row.sameEndpoint(host) })
                }
                editingExisting -> rows
                else -> rows + host
            }
        }
    }

    private fun updateHosts(reportFailure: Boolean = true, change: (List<OrbitHostUi>) -> List<OrbitHostUi>) {
        val storage = hostStore ?: return
        val generation = epoch
        scope.launch {
            try {
                hostUpdates.withLock {
                    if (epoch != generation || hostStore !== storage) return@withLock
                    val next = withContext(Dispatchers.IO) { storage.update(change) }
                    if (epoch == generation && hostStore === storage) hosts = next
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                if (reportFailure && epoch == generation && hostStore === storage) error = "主机配置没有保存。"
            }
        }
    }
    private fun connect(credentials: SshAuthentication, erase: () -> Unit) {
        val host = selected
        val storage = hostStore
        val session = workspace
        if (host == null || storage == null || session == null || busy) { erase(); return }
        // The alternate workspace itself works offline, and does not open network sessions.
        if (session.slot != 0) { erase(); error = "当前无法连接此主机。"; return }
        val generation = epoch
        val close = closeActive()
        busy = true; error = null
        request = scope.launch {
            var connection: OrbitSshConnection? = null
            var terminal: OrbitTerminal? = null
            try {
                close?.join()
                val policy = HostIdentityPolicy(storage) { _, identity ->
                    withContext(Dispatchers.Main.immediate) {
                        if (generation != epoch) return@withContext false
                        val answer = CompletableDeferred<Boolean>()
                        fingerprint = identity to answer
                        try { answer.await() } finally { if (fingerprint?.second === answer) fingerprint = null }
                    }
                }
                val link = OrbitSshClient().connect(SshEndpoint(host.hostname, host.port, host.username), credentials, policy)
                connection = link
                val pt = link.openTerminal(80, 24)
                terminal = pt
                if (generation != epoch || !session.isOpen) return@launch
                val input = Channel<ByteArray>(64)
                val writer = scope.launch {
                    try { for (data in input) withContext(Dispatchers.IO) { pt.write(data) } }
                    catch (e: CancellationException) { throw e }
                    catch (_: Exception) { if (epoch == generation) { closeActive(); error = "连接已断开，请重新连接。" } }
                }
                active = Live(host, link, pt, input, writer, link.openSftp())
                showTerminal = true; auth = false
                connection = null; terminal = null
                val connectedAt = System.currentTimeMillis()
                updateHosts(reportFailure = false) { rows ->
                    rows.map { row ->
                        if (row.id == host.id && row.sameEndpoint(host))
                            row.copy(lastConnectedAt = maxOf(row.lastConnectedAt ?: 0L, connectedAt))
                        else row
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (e: SshFailure) {
                if (epoch == generation) error = when(e.problem) {
                    SshProblem.HOST_KEY_CHANGED -> "服务器指纹已变化，连接被拒绝。"
                    SshProblem.HOST_KEY_DECLINED -> "未确认服务器指纹。"
                    SshProblem.AUTHENTICATION -> "登录失败，请检查密码或私钥。"
                    else -> "无法建立连接，请检查主机、端口和网络。"
                }
            } catch (_: Exception) { if (epoch == generation) error = "无法建立连接。" }
            finally {
                terminal?.close()
                connection?.disconnect()
                erase()
                if (epoch == generation) busy = false
            }
        }
    }
    @Composable private fun TerminalPage(live: Live) {
        BackHandler { closeActive() }
        Column(Modifier.fillMaxSize()) {
            Surface(color = OrbitMidnight.Panel) {
                Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    IconButton({ closeActive() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "关闭当前终端")
                    }
                    Column(Modifier.weight(1f).padding(end = 4.dp)) {
                        Text(live.host.name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Box(Modifier.size(6.dp).background(OrbitMidnight.Blue, RoundedCornerShape(50)))
                            Text("已连接", color = OrbitMidnight.Secondary, fontSize = 11.sp, maxLines = 1)
                        }
                    }
                    OutlinedButton(onClick = { showSftp = true }, shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, OrbitMidnight.Leader),
                        colors = ButtonDefaults.outlinedButtonColors(containerColor = OrbitMidnight.Control, contentColor = OrbitMidnight.Text),
                        contentPadding = PaddingValues(horizontal = 12.dp)) { Text("文件") }
                    TextButton(onClick = { closeActive() }, shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.textButtonColors(contentColor = OrbitMidnight.Text),
                        contentPadding = PaddingValues(horizontal = 8.dp)) { Text("断开") }
                }
            }
            HorizontalDivider(color = OrbitMidnight.Leader)
            OrbitTerminalUi(live.terminal.output, onInput = { bytes ->
                if (!live.input.trySend(bytes).isSuccess && active === live) { closeActive(); error = "终端输入队列已关闭，请重新连接。" }
            }, onResize = { c, r ->
                scope.launch {
                    try { if (active === live) live.terminal.resize(c, r) }
                    catch (x: CancellationException) { throw x }
                    catch (_: Exception) { if (active === live) { closeActive(); error = "终端连接已中断。" } }
                }
            }, modifier = Modifier.weight(1f).fillMaxWidth())
        }
    }
}

@Composable
private fun SecretField(value: String, change: (String) -> Unit, label: String) {
    OutlinedTextField(value, change, Modifier.fillMaxWidth(), label = { Text(label) }, singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false))
}
@Composable
private fun LockPage(configured: Boolean, busy: Boolean, error: String?, onSubmit: (CharArray, CharArray?) -> Unit) {
    var pass by remember { mutableStateOf("") }
    var alternate by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var altConfirm by remember { mutableStateOf("") }
    val valid = pass.length in 8..128 && (configured ||
        pass == confirm && (alternate.isEmpty() || alternate.length in 8..128 && alternate != pass && alternate == altConfirm))
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = OrbitMidnight.Page)) {
        MidnightBrandHeader(BuildConfig.ORBIT_APPLICATION_LABEL, logo = true)
        Text(if (configured) "解锁 ${BuildConfig.ORBIT_APPLICATION_LABEL}" else "设置应用锁",
            fontSize = 24.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(bottom = 14.dp))
        Surface(color = OrbitMidnight.Panel, shape = RoundedCornerShape(12.dp),
            border = BorderStroke(1.dp, OrbitMidnight.Leader), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!configured) Text("先设置本机应用锁。胁迫密码可选，使用独立的本机工作区，不会删除原数据。",
                    style = OrbitMidnight.Body, color = OrbitMidnight.Secondary)
                SecretField(pass, { pass = it.take(128) }, "应用密码")
                if (!configured) {
                    SecretField(confirm, { confirm = it.take(128) }, "确认应用密码")
                    SecretField(alternate, { alternate = it.take(128) }, "胁迫密码（可选，至少八位）")
                    if (alternate.isNotEmpty()) SecretField(altConfirm, { altConfirm = it.take(128) }, "确认胁迫密码")
                }
                error?.let { Text(it, color = OrbitMidnight.Secondary) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    MidnightFormButton(if (busy) "处理中…" else if (configured) "解锁" else "创建本机工作区",
                        enabled = valid && !busy) {
                        val p = pass.toCharArray()
                        val alt = alternate.takeIf { !configured && it.isNotEmpty() }?.toCharArray()
                        pass = ""; confirm = ""; alternate = ""; altConfirm = ""
                        onSubmit(p, alt)
                    }
                }
            }
        }
    }
}

@Composable
private fun MidnightFormButton(label: String, enabled: Boolean = true, action: () -> Unit) {
    Button(onClick = action, enabled = enabled, shape = RoundedCornerShape(8.dp),
        contentPadding = PaddingValues(horizontal = 14.dp),
        colors = ButtonDefaults.buttonColors(containerColor = OrbitMidnight.Blue, contentColor = OrbitMidnight.OnBlue)) {
        Text(label, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun MidnightHostField(label: String, value: String, update: (String) -> Unit, modifier: Modifier = Modifier,
    mono: Boolean = false, keyboardType: KeyboardType = KeyboardType.Text) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = OrbitMidnight.Secondary)
        OutlinedTextField(value, update, Modifier.fillMaxWidth().semantics { contentDescription = label },
            singleLine = true, shape = RoundedCornerShape(8.dp),
            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = if (mono) FontFamily.Monospace else FontFamily.Default),
            keyboardOptions = KeyboardOptions(keyboardType = keyboardType, autoCorrectEnabled = false),
            colors = OutlinedTextFieldDefaults.colors(focusedContainerColor = OrbitMidnight.Stage,
                unfocusedContainerColor = OrbitMidnight.Stage, unfocusedBorderColor = OrbitMidnight.Leader))
    }
}

@Composable
private fun HostEditor(existing: OrbitHostUi?, onDismiss: () -> Unit, onSave: (OrbitHostUi) -> Unit,
    onDelete: (OrbitHostUi) -> Unit, onConnect: (OrbitHostUi) -> Unit) {
    var name by remember(existing?.id) { mutableStateOf(existing?.name.orEmpty()) }
    var host by remember(existing?.id) { mutableStateOf(existing?.hostname.orEmpty()) }
    var port by remember(existing?.id) { mutableStateOf(existing?.port?.toString() ?: "22") }
    var user by remember(existing?.id) { mutableStateOf(existing?.username.orEmpty()) }
    var delete by remember(existing?.id) { mutableStateOf(false) }
    val endpoint = runCatching { SshEndpoint(host.trim(), port.toIntOrNull() ?: 0, user.trim()) }.getOrNull()
    Dialog(onDismissRequest = { if (delete) delete = false else onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = OrbitMidnight.Stage) {
            Column(Modifier.fillMaxSize()) {
                Surface(color = OrbitMidnight.Panel) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 50.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onDismiss) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回主机列表")
                        }
                        Text("主机", fontWeight = FontWeight.SemiBold)
                    }
                }
                HorizontalDivider(color = OrbitMidnight.Leader)
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                    .padding(horizontal = OrbitMidnight.Page, vertical = 18.dp)) {
                    Text(if (existing == null) "添加主机" else "主机详情", fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
                    Text("填写 SSH 连接信息", color = OrbitMidnight.Secondary, fontSize = 12.sp, modifier = Modifier.padding(top = 3.dp, bottom = 15.dp))
                    Surface(color = OrbitMidnight.Panel, shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, OrbitMidnight.Leader), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(11.dp)) {
                            MidnightHostField("名称", name, { name = it.take(128) })
                            MidnightHostField("主机名或 IP", host, { host = it.take(253) }, mono = true)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                MidnightHostField("用户名", user, { user = it.take(64) }, Modifier.weight(2f), mono = true)
                                MidnightHostField("端口", port, { port = it.take(5) }, Modifier.weight(1f),
                                    mono = true, keyboardType = KeyboardType.Number)
                            }
                            HorizontalDivider(color = OrbitMidnight.Leader)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
                                verticalAlignment = Alignment.CenterVertically) {
                                TextButton(onClick = onDismiss) { Text("取消") }
                                MidnightFormButton("保存主机", enabled = endpoint != null) {
                                    endpoint?.let {
                                        onSave(OrbitHostUi(existing?.id ?: UUID.randomUUID().toString(),
                                            name.trim().ifBlank { it.host }, it.host, it.port, it.username))
                                    }
                                }
                            }
                        }
                    }
                    if (existing != null) {
                        Spacer(Modifier.height(12.dp))
                        OutlinedButton(onClick = { onConnect(existing) }, shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, OrbitMidnight.Leader)) { Text("连接已保存的主机") }
                        TextButton(onClick = { delete = true },
                            colors = ButtonDefaults.textButtonColors(contentColor = OrbitMidnight.Secondary)) { Text("移除主机…") }
                    }
                }
            }
        }
    }
    if (delete && existing != null) {
        AlertDialog(onDismissRequest = { delete = false }, title = { Text("移除主机？") },
            text = { Text("确认移除此主机配置？服务器上的文件不会被删除。") },
            confirmButton = { TextButton(onClick = { onDelete(existing) }) { Text("确认移除") } },
            dismissButton = { TextButton(onClick = { delete = false }) { Text("取消") } })
    }
}

@Composable
private fun AuthDialog(name: String, busy: Boolean, error: String?, onDismiss: () -> Unit,
    onConnect: (SshAuthentication, () -> Unit) -> Unit) {
    val resolver = androidx.compose.ui.platform.LocalContext.current.contentResolver
    val scope = rememberCoroutineScope()
    var pass by remember { mutableStateOf("") }
    var keyFile by remember { mutableStateOf<ByteArray?>(null) }
    var importError by remember { mutableStateOf<String?>(null) }
    DisposableEffect(Unit) { onDispose { keyFile?.fill(0) } }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            importError = null
            try {
                val data = withContext(Dispatchers.IO) {
                    resolver.openInputStream(uri)?.use { input ->
                        val limit = 256 * 1024
                        val buffer = ByteArray(limit + 1)
                        var size = 0
                        while (size < buffer.size) {
                            val n = input.read(buffer, size, buffer.size - size)
                            if (n < 0) break
                            if (n == 0) throw java.io.IOException("Invalid key file")
                            size += n
                        }
                        try { require(size in 1..limit); buffer.copyOf(size) } finally { buffer.fill(0) }
                    } ?: throw java.io.IOException("No key file")
                }
                keyFile?.fill(0); keyFile = data
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { importError = "无法读取私钥文件。"; keyFile?.fill(0); keyFile = null }
        }
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(name) },
        text = { Column {
            SecretField(pass, { pass = it.take(1024) }, if (keyFile == null) "SSH 密码" else "私钥口令（可选）")
            TextButton({ runCatching { picker.launch(arrayOf("*/*")) }.onFailure { importError = "无法打开文件选择器。" } }, enabled = !busy) {
                Text(if (keyFile == null) "选用私钥…" else "更换私钥…")
            }
            if (keyFile != null) TextButton({ keyFile?.fill(0); keyFile = null }, enabled = !busy) { Text("改用密码") }
            (error ?: importError)?.let { Text(it) }
        } },
        confirmButton = { TextButton(enabled = !busy && (pass.isNotEmpty() || keyFile != null), onClick = {
            val copy = keyFile?.copyOf()
            val credential = if (copy == null) SshAuthentication.Password(pass) else SshAuthentication.PrivateKey(copy, pass.ifBlank { null })
            pass = ""
            onConnect(credential) { copy?.fill(0) }
        }) { Text(if (busy) "连接中…" else "连接") } },
        dismissButton = { TextButton(onDismiss, enabled = !busy) { Text("取消") } })
}
