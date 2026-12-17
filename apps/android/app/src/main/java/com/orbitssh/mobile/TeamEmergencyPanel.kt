package com.orbitssh.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.orbitssh.mobile.emergency.TeamEmergencyResult
import com.orbitssh.mobile.emergency.TeamEmergencySession
import com.orbitssh.mobile.security.LocalWorkspaceVault
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun TeamEmergencyPanel(vault: LocalWorkspaceVault.VaultSession, team: TeamEmergencySession) {
    val scope = rememberCoroutineScope()
    var pairing by remember { mutableStateOf<String?>(null) }
    var grantEntry by remember { mutableStateOf(false) }
    var askForget by remember { mutableStateOf(false) }
    var paired by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var lease by remember { mutableStateOf<TeamEmergencyResult.Ready?>(null) }
    DisposableEffect(vault,team) {
        team.enterPrimary(vault)
        onDispose { team.lock() }
    }
    LaunchedEffect(vault,team) { paired = team.hasGrant() }
    fun refresh() {
        if (busy || !paired) return
        // Fail closed until another signed, request-bound lease is verified.
        lease = null
        notice = null
        busy = true
        scope.launch {
            try {
                when (val result = team.sync()) {
                    is TeamEmergencyResult.Ready -> lease = result
                    TeamEmergencyResult.NeedsPublication -> notice = "桌面的团队主机已变化，请管理员重新发布。"
                    TeamEmergencyResult.Rejected -> { notice = "团队授权已失效或无法验证。"; paired = team.hasGrant() }
                    TeamEmergencyResult.Unpaired -> { notice = "团队授权已过期。"; paired = false }
                    else -> notice = "无法验证团队授权，已隐藏团队主机。"
                }
            } finally { busy = false }
        }
    }
    LaunchedEffect(lease) {
        val active = lease ?: return@LaunchedEffect
        delay(minOf(active.validForMs, 60_000L).coerceAtLeast(1))
        if (lease === active) {
            lease = null
            if (paired) refresh()
        }
    }
    LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(OrbitMidnight.Page),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        item {
            MidnightBrandHeader("团队应急主机")
            Text("只读主机和指纹，不提供团队凭据、邀请或权限管理。",color=OrbitMidnight.Secondary)
            notice?.let { Text(it,color=OrbitMidnight.Secondary) }
            if (!team.capabilityAvailable) Text("团队同步尚未启用。",color=OrbitMidnight.Secondary)
            else Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                if (paired) {
                    Button(onClick=::refresh,enabled=!busy) { Text(if (busy) "校验中…" else "校验并同步") }
                    TextButton(onClick={askForget=true},enabled=!busy) { Text("移除本机授权") }
                } else {
                    Button(enabled=!busy,onClick={
                        busy=true
                        scope.launch { try {
                            pairing=team.createPairing()
                            if (pairing==null) notice="无法建立本机团队配对。"
                        } finally { busy=false } }
                    }) { Text("生成配对数据") }
                    TextButton(onClick={grantEntry=true},enabled=!busy) { Text("填写授权回执") }
                }
            }
        }
        val rows=lease?.hosts
        if (rows?.isEmpty()==true) item { Text("没有获准查看的团队主机。") }
        if (rows!=null) items(rows,key={it.id}) { host ->
            Surface(Modifier.fillMaxWidth(),color=OrbitMidnight.Panel) {
                Column(Modifier.padding(12.dp)) {
                    Text(host.label)
                    val address=if (':' in host.address) "[${host.address}]" else host.address
                    Text("$address:${host.port}",color=OrbitMidnight.Secondary,style=OrbitMidnight.Datum)
                    Text(host.sshFingerprintSha256,color=OrbitMidnight.Secondary,style=OrbitMidnight.Datum)
                }
            }
        }
    }
    pairing?.let { packageText ->
        AlertDialog(onDismissRequest={pairing=null},title={Text("团队设备配对")},text={
            Column {
                Text("配对数据含设备专用解密材料，只通过你信任的方式交给已核验的团队管理员。不要发到群聊。")
                SelectionContainer { Text(packageText,style=OrbitMidnight.Datum) }
            }
        },confirmButton={TextButton(onClick={pairing=null;grantEntry=true}){Text("填写回执")}},
            dismissButton={TextButton(onClick={pairing=null}){Text("关闭")}})
    }
    if (grantEntry) {
        var value by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest={value="";grantEntry=false},title={Text("填写团队授权回执")},text={
            OutlinedTextField(value,{ if(it.length<=1024) value=it },label={Text("桌面授权回执")},modifier=Modifier.fillMaxWidth())
        },confirmButton={TextButton(enabled=value.isNotBlank()&&!busy,onClick={
            val input=value;value="";grantEntry=false;busy=true
            scope.launch { try {
                paired=team.saveGrant(input)
                notice=if (paired) "授权已接受，可以校验并同步。" else "授权回执无效或不属于此设备。"
            } finally { busy=false } }
        }){Text("确认")}},dismissButton={TextButton(onClick={value="";grantEntry=false}){Text("取消")}})
    }
    if (askForget) AlertDialog(onDismissRequest={askForget=false},title={Text("移除本机团队授权？")},
        text={Text("这会清除本机的团队读权限和配对密钥。服务器授权由桌面管理员撤销。")},
        confirmButton={TextButton(onClick={
            askForget=false;lease=null;busy=true
            scope.launch { try {
                notice=if(team.forget()) "已移除本机授权。" else "无法移除本机授权。"
                paired=team.hasGrant()
            } finally { busy=false } }
        }){Text("移除")}},dismissButton={TextButton(onClick={askForget=false}){Text("取消")}})
}
