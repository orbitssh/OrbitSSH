package com.orbitssh.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.orbitssh.mobile.emergency.*
import com.orbitssh.mobile.security.LocalWorkspaceVault
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

@Composable
internal fun EmergencyCloudPage(vault: LocalWorkspaceVault.VaultSession, personal: PersonalEmergencySession,
    team: TeamEmergencySession, onBack: () -> Unit, onConnectPersonal: (OrbitHostUi) -> Unit) {
    var showTeam by remember(vault) { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = OrbitMidnight.Page), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onBack) { Text("返回") }
            TextButton(onClick = { showTeam = false }, enabled = showTeam) { Text("个人") }
            TextButton(onClick = { showTeam = true }, enabled = !showTeam) { Text("团队") }
        }
        Box(Modifier.weight(1f)) {
            if (showTeam) TeamEmergencyPanel(vault, team) else PersonalEmergencyPane(vault, personal, onConnectPersonal)
        }
    }
}
@Composable
private fun PersonalEmergencyPane(vault: LocalWorkspaceVault.VaultSession, service: PersonalEmergencySession,
    onConnect: (OrbitHostUi) -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var paired by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }
    var challenge by remember { mutableStateOf<String?>(null) }
    var askFor by remember { mutableStateOf<String?>(null) }
    var remote by remember { mutableStateOf(emptyList<PersonalEmergencyHost>()) }
    var feed by remember { mutableStateOf<OrbitCloudFeed>(OrbitCloudFeed.NotSynced) }
    DisposableEffect(vault, service) {
        service.enterPrimary(vault)
        onDispose { service.lock() }
    }
    LaunchedEffect(vault, service) { paired = service.hasGrant() }
    Column(Modifier.fillMaxSize().padding(horizontal = OrbitMidnight.Page)) {
        if (status != null) Text(status.orEmpty(), color = OrbitMidnight.Secondary, modifier = Modifier.padding(bottom = 8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (service.capabilityAvailable && !paired) Button(enabled = !busy, onClick = {
                status = null
                challenge = service.beginPairing()?.challenge
                if (challenge != null) askFor = "pair"
            }) { Text("配对设备") }
            if (paired) OutlinedButton(enabled = !busy, onClick = { askFor = "forget" }) { Text("移除本机配对") }
        }
        OrbitCloudScreen(OrbitCloudUiState(
            if (paired) OrbitCloudAvailability.Available else if (service.capabilityAvailable) OrbitCloudAvailability.SignInRequired
            else OrbitCloudAvailability.Unsupported, personal = feed, isSyncing = busy),
            onSync = { if (paired && !busy) askFor = "sync" }, modifier = Modifier.weight(1f), showTeam = false,
            onPersonalHost = { id -> remote.firstOrNull { it.id == id }?.let {
                onConnect(OrbitHostUi("cloud:personal:" + it.id, it.label, it.hostname, it.port, it.username))
            } })
    }
    val mode = askFor
    if (mode == "pair" || mode == "sync") {
        var input by remember(mode) { mutableStateOf("") }
        val pairing = mode == "pair"
        AlertDialog(onDismissRequest = { input = ""; askFor = null; challenge = null },
            title = { Text(if (pairing) "配对 Orbit Cloud" else "解密个人云端主机") },
            text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(if (pairing) "将下面的公开挑战码填入桌面 OrbitSSH，再输入桌面生成的一次性配对码。" else "请输入桌面发布时的应急恢复口令。它不是 SSH 密码，也不会保存在手机上。")
                if (pairing) SelectionContainer { Text(challenge.orEmpty(), style = OrbitMidnight.Datum) }
                OutlinedTextField(input, { if (it.length <= 4096) input = it }, label = {
                    Text(if (pairing) "一次性配对码" else "应急恢复口令")
                }, singleLine = true, visualTransformation = PasswordVisualTransformation())
            } },
            confirmButton = { TextButton(enabled = input.isNotBlank() && !busy, onClick = {
                val chars = input.toCharArray()
                input = ""; askFor = null; challenge = null; status = null; busy = true
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    try {
                        if (pairing) {
                            val result = service.exchange(String(chars))
                            paired = service.hasGrant()
                            status = when (result) {
                                PersonalPairResult.Paired -> "设备已配对。"
                                PersonalPairResult.Unavailable -> "云端暂未启用应急同步。"
                                else -> "配对没有完成，请重新生成挑战码后再试。"
                            }
                        } else {
                            remote = emptyList()
                            feed = OrbitCloudFeed.NotSynced
                            when (val result = service.sync(chars)) {
                                is PersonalSyncResult.Ready -> {
                                    remote = result.hosts
                                    feed = OrbitCloudFeed.Ready(result.hosts.map {
                                        val address = if (':' in it.hostname) "[${it.hostname}]" else it.hostname
                                        OrbitCloudHostUi(it.id, it.label, "${it.username}@$address:${it.port}")
                                    })
                                }
                                PersonalSyncResult.AccessDenied -> { paired = service.hasGrant(); status = "本机授权已过期或被撤销。" }
                                PersonalSyncResult.InvalidOrLocked -> { feed = OrbitCloudFeed.Failed; status = "未能解密，请确认应急口令。" }
                                else -> feed = OrbitCloudFeed.Failed
                            }
                        }
                    } finally { chars.fill('\u0000'); busy = false }
                }
            }) { Text(if (pairing) "确认配对" else "同步") } },
            dismissButton = { TextButton(onClick = { input = ""; askFor = null; challenge = null }) { Text("取消") } })
    } else if (mode == "forget") {
        AlertDialog(onDismissRequest = { askFor = null }, title = { Text("移除本机配对？") },
            text = { Text("只清除本机授权和显示结果。要撤销服务器上的设备授权，请在桌面端操作。") },
            confirmButton = { TextButton(onClick = {
                askFor = null; remote = emptyList(); feed = OrbitCloudFeed.NotSynced; busy = true
                scope.launch { try {
                    status = if (service.forget()) "已移除本机配对。" else "无法移除本机配对。"
                    paired = service.hasGrant()
                } finally { busy = false } }
            }) { Text("移除") } },
            dismissButton = { TextButton(onClick = { askFor = null }) { Text("取消") } })
    }
}
