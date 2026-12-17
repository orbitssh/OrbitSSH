package com.orbitssh.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Android dark roles derived from the project-root design.tokens.json. */
object OrbitLedger {
    val Stage = Color.Black
    val Ink = Color.White
    val Text = Color(0xFFE4E4E4)
    val Secondary = Color(0xFF8C8C8C)
    val Leader = Color(0xFF3A3A3A)
    val Dotted = Color(0xFF4A4A4A)
    val Page = 28.dp
    val Inner = 14.dp
    val Touch = 48.dp
    val Gap = 32.dp
    val Title = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.W800, fontSize = 32.sp, lineHeight = 35.2.sp, letterSpacing = (-0.8).sp)
    val Body = TextStyle(fontFamily = FontFamily.SansSerif, fontSize = 16.sp, lineHeight = 23.2.sp)
    val Capsule = TextStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium, fontSize = 16.sp, lineHeight = 19.2.sp, letterSpacing = 1.2.sp)
    val Datum = TextStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium, fontSize = 15.5.sp, lineHeight = 18.6.sp)
    val Caps = TextStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium, fontSize = 11.5.sp, lineHeight = 13.8.sp, letterSpacing = 2.4.sp)
}
@Composable
fun OrbitLedgerTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = darkColorScheme(
        primary = OrbitLedger.Ink, onPrimary = OrbitLedger.Stage, background = OrbitLedger.Stage,
        onBackground = OrbitLedger.Text, surface = OrbitLedger.Stage, onSurface = OrbitLedger.Text,
        onSurfaceVariant = OrbitLedger.Secondary, outline = OrbitLedger.Leader,
        error = OrbitLedger.Ink, onError = OrbitLedger.Stage,
    ), content = content)
}
@Composable
internal fun LedgerRule() = Spacer(Modifier.fillMaxWidth().height(1.dp).background(OrbitLedger.Leader))

@Composable
internal fun LedgerAction(label: String, onClick: () -> Unit, enabled: Boolean = true) {
    var focused by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth().heightIn(min = OrbitLedger.Touch)
        .onFocusChanged { focused = it.isFocused }
        .then(if (focused) Modifier.border(1.dp, OrbitLedger.Ink) else Modifier)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        Box(Modifier.fillMaxWidth().heightIn(min = 36.dp).clip(CircleShape)
            .background(if (enabled) OrbitLedger.Ink else OrbitLedger.Leader)
            .padding(horizontal = OrbitLedger.Inner, vertical = 6.dp)) {
            Text(label, color = if (enabled) OrbitLedger.Stage else OrbitLedger.Text, style = OrbitLedger.Capsule)
        }
    }
}
@Composable
internal fun LedgerEntry(label: String, value: String, onClick: (() -> Unit)? = null) {
    var focused by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = if (onClick == null) 38.dp else OrbitLedger.Touch)
        .then(if (onClick != null) Modifier.onFocusChanged { focused = it.isFocused }
            .then(if (focused) Modifier.border(1.dp, OrbitLedger.Ink) else Modifier)
            .clickable(role = Role.Button, onClick = onClick) else Modifier)
        .padding(horizontal = OrbitLedger.Inner, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, Modifier.weight(1f), color = OrbitLedger.Text, style = OrbitLedger.Datum)
        Canvas(Modifier.width(20.dp).height(1.dp)) {
            drawLine(OrbitLedger.Dotted, Offset(0f, center.y), Offset(size.width, center.y),
                strokeWidth = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(1.dp.toPx(), 4.dp.toPx())))
        }
        Text(value, Modifier.weight(1f), color = OrbitLedger.Text, style = OrbitLedger.Datum, textAlign = TextAlign.End)
    }
}
@Composable
internal fun LedgerHeader(title: String, logo: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(top = 24.dp, bottom = OrbitLedger.Gap),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (logo) Image(painterResource(R.drawable.orbitssh_logo), null, Modifier.size(32.dp))
        Text(title, color = OrbitLedger.Ink, style = OrbitLedger.Title)
    }
}

data class OrbitHostUi(
    val id: String, val name: String, val hostname: String, val port: Int = 22, val username: String = "",
    val favorite: Boolean = false, val lastConnectedAt: Long? = null,
) {
    internal fun sameEndpoint(other: OrbitHostUi): Boolean =
        hostname.equals(other.hostname, ignoreCase = true) && port == other.port && username == other.username
}

internal enum class SavedHostFilter(val label: String) { ALL("全部"), FAVORITES("收藏"), RECENT("最近") }

internal fun filteredSavedHosts(hosts: List<OrbitHostUi>, search: String, filter: SavedHostFilter): List<OrbitHostUi> {
    val query = search.trim()
    val matching = hosts.filter { host ->
        (query.isEmpty() || host.name.contains(query, true) || host.hostname.contains(query, true) ||
            host.username.contains(query, true)) && when (filter) {
                SavedHostFilter.ALL -> true
                SavedHostFilter.FAVORITES -> host.favorite
                SavedHostFilter.RECENT -> host.lastConnectedAt != null
            }
    }
    return if (filter == SavedHostFilter.RECENT) matching.sortedByDescending { it.lastConnectedAt } else matching
}
data class OrbitSessionUi(val id: String, val label: String, val status: String)
private enum class Tab(val title: String, val nav: String) {
    HOSTS("主机", "主机"), SESSIONS("会话", "会话"), SETTINGS("设置", "设置")
}

@Composable
fun OrbitApp(hosts: List<OrbitHostUi>, sessions: List<OrbitSessionUi>, onAddHost: () -> Unit,
    onHost: (OrbitHostUi) -> Unit, onToggleFavorite: (String) -> Unit,
    onOpenSession: (String) -> Unit, onLockNow: () -> Unit) {
    var selected by remember { mutableStateOf(Tab.HOSTS) }
    var search by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf(SavedHostFilter.ALL) }
    val visible = remember(hosts, search, filter) { filteredSavedHosts(hosts, search, filter) }
    Column(Modifier.fillMaxSize().background(OrbitLedger.Stage)) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(horizontal = OrbitLedger.Page)) {
            item { LedgerHeader(selected.title, logo = selected == Tab.HOSTS) }
            when (selected) {
                Tab.HOSTS -> {
                    item {
                        LedgerAction("添加主机", onAddHost)
                        if (hosts.isNotEmpty()) {
                            OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(),
                                label = { Text("搜索主机") }, singleLine = true)
                            Spacer(Modifier.height(4.dp))
                            SavedHostFilters(filter) { filter = it }
                        }
                        Spacer(Modifier.height(20.dp))
                        Text("已保存主机", color = OrbitLedger.Secondary, style = OrbitLedger.Caps)
                        LedgerRule()
                    }
                    if (visible.isEmpty()) item {
                        Text(when {
                            hosts.isEmpty() -> "还没有主机。添加主机后即可连接。"
                            search.isNotBlank() -> "没有符合条件的主机。"
                            filter == SavedHostFilter.FAVORITES -> "还没有收藏的主机。"
                            filter == SavedHostFilter.RECENT -> "成功连接的主机会显示在这里。"
                            else -> "没有符合条件的主机。"
                        },
                            Modifier.padding(vertical = 16.dp), color = OrbitLedger.Secondary, style = OrbitLedger.Body)
                    }
                    items(visible, key = { it.id }) { host ->
                        val displayHost = if (':' in host.hostname && !host.hostname.startsWith("[")) "[${host.hostname}]" else host.hostname
                        val label = host.name.ifBlank { host.hostname }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) {
                                LedgerEntry(label, "${host.username}@$displayHost:${host.port}") { onHost(host) }
                            }
                            FavoriteHostButton(label, host.favorite) { onToggleFavorite(host.id) }
                        }
                    }
                }
                Tab.SESSIONS -> {
                    if (sessions.isEmpty()) item { Text("没有活动会话。", color = OrbitLedger.Secondary, style = OrbitLedger.Body) }
                    items(sessions, key = { it.id }) { s -> LedgerEntry(s.label, s.status) { onOpenSession(s.id) } }
                }
                Tab.SETTINGS -> item {
                    Text("本机安全", color = OrbitLedger.Secondary, style = OrbitLedger.Caps)
                    LedgerRule()
                    LedgerEntry("应用锁", "已设定")
                    LedgerAction("立即锁定", onLockNow)
                    Spacer(Modifier.height(OrbitLedger.Gap))
                    LedgerEntry("产品", "OrbitSSH")
                }
            }
        }
        LedgerRule()
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            Tab.entries.forEach { item ->
                val active = selected == item
                var focused by remember(item) { mutableStateOf(false) }
                Column(Modifier.weight(1f).heightIn(min = OrbitLedger.Touch).onFocusChanged { focused = it.isFocused }
                    .then(if (focused) Modifier.border(1.dp, OrbitLedger.Ink) else Modifier)
                    .selectable(active, role = Role.Tab, onClick = { selected = item }).padding(6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Box(Modifier.size(4.dp).background(if (active) OrbitLedger.Ink else OrbitLedger.Stage, CircleShape))
                    Spacer(Modifier.height(4.dp))
                    Text(item.nav, color = if (active) OrbitLedger.Ink else OrbitLedger.Secondary, style = OrbitLedger.Caps)
                }
            }
        }
    }
}

@Composable
private fun SavedHostFilters(selected: SavedHostFilter, onSelect: (SavedHostFilter) -> Unit) {
    Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        SavedHostFilter.entries.forEach { item ->
            val active = selected == item
            var focused by remember(item) { mutableStateOf(false) }
            Box(Modifier.weight(1f).heightIn(min = OrbitLedger.Touch)
                .onFocusChanged { focused = it.isFocused }
                .then(if (focused) Modifier.border(1.dp, OrbitLedger.Ink, CircleShape) else Modifier)
                .selectable(active, role = Role.Tab, onClick = { onSelect(item) }),
                contentAlignment = Alignment.Center) {
                Box(Modifier.fillMaxWidth().heightIn(min = 30.dp).clip(CircleShape)
                    .background(if (active) OrbitLedger.Ink else OrbitLedger.Stage)
                    .border(1.dp, if (active) OrbitLedger.Ink else OrbitLedger.Leader, CircleShape)
                    .padding(horizontal = 4.dp, vertical = 3.dp), contentAlignment = Alignment.Center) {
                    Text(item.label, color = if (active) OrbitLedger.Stage else OrbitLedger.Text,
                        style = OrbitLedger.Caps, textAlign = TextAlign.Center, maxLines = 1)
                }
            }
        }
    }
}

@Composable
private fun FavoriteHostButton(label: String, favorite: Boolean, onToggle: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    Box(Modifier.size(OrbitLedger.Touch).clip(CircleShape).onFocusChanged { focused = it.isFocused }
        .then(if (focused) Modifier.border(1.dp, OrbitLedger.Ink, CircleShape) else Modifier)
        .toggleable(value = favorite, role = Role.Checkbox, onValueChange = { onToggle() })
        .semantics { contentDescription = if (favorite) "取消收藏 $label" else "收藏 $label" },
        contentAlignment = Alignment.Center) {
        Text(if (favorite) "★" else "☆", Modifier.clearAndSetSemantics {},
            color = if (favorite) OrbitLedger.Ink else OrbitLedger.Secondary, fontSize = 19.sp)
    }
}
