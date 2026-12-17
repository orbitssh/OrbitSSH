package com.orbitssh.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Desktop Midnight roles adapted to Android. */
object OrbitMidnight {
    val Stage = Color(0xFF121721)
    val Panel = Color(0xFF181C25)
    val Control = Color(0xFF22272F)
    val Ink = Color(0xFFEDF2F7)
    val Text = Ink
    val Secondary = Color(0xFFABB0BA)
    val Leader = Color(0xFF242B38)
    val Blue = Color(0xFF38BDFF)
    val OnBlue = Color(0xFF07141E)
    val Page = 16.dp
    val Touch = 48.dp
    val Title = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Bold, fontSize = 25.sp, lineHeight = 31.sp)
    val Body = TextStyle(fontFamily = FontFamily.SansSerif, fontSize = 14.sp, lineHeight = 20.sp)
    val Datum = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp)
}

private val PanelShape = RoundedCornerShape(12.dp)
private val ControlShape = RoundedCornerShape(8.dp)
private val NavSelected = Color(0xFF30353F)

@Composable
fun OrbitMidnightTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = darkColorScheme(
        primary = OrbitMidnight.Blue, onPrimary = OrbitMidnight.OnBlue,
        primaryContainer = OrbitMidnight.Control, onPrimaryContainer = OrbitMidnight.Ink,
        secondary = OrbitMidnight.Secondary, onSecondary = OrbitMidnight.Stage,
        secondaryContainer = OrbitMidnight.Control, onSecondaryContainer = OrbitMidnight.Ink,
        background = OrbitMidnight.Stage, onBackground = OrbitMidnight.Text,
        surface = OrbitMidnight.Panel, onSurface = OrbitMidnight.Text,
        surfaceVariant = OrbitMidnight.Control, onSurfaceVariant = OrbitMidnight.Secondary,
        outline = OrbitMidnight.Leader, outlineVariant = OrbitMidnight.Leader,
        error = Color(0xFFFFB4AB), onError = OrbitMidnight.Stage,
    ), shapes = Shapes(small = ControlShape, medium = PanelShape, large = RoundedCornerShape(16.dp))) {
        // The palette alone does not set a default text color for plain layouts.
        Surface(Modifier.fillMaxSize(), color = OrbitMidnight.Stage, contentColor = OrbitMidnight.Text, content = content)
    }
}

@Composable
internal fun MidnightBrandHeader(title: String, logo: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 17.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        if (logo) Image(painterResource(R.drawable.orbitssh_logo), null, Modifier.size(28.dp))
        Text(title, color = OrbitMidnight.Ink, style = OrbitMidnight.Title)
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
private enum class Mark { Host, Terminal, Settings, Search, Plus, Star, Clock, Next, Lock }
private enum class Tab(val title: String, val icon: Mark) {
    HOSTS("主机", Mark.Host), SESSIONS("会话", Mark.Terminal), SETTINGS("设置", Mark.Settings)
}

@Composable
fun OrbitApp(hosts: List<OrbitHostUi>, sessions: List<OrbitSessionUi>, onAddHost: () -> Unit,
    onHost: (OrbitHostUi) -> Unit, onToggleFavorite: (String) -> Unit,
    onOpenSession: (String) -> Unit, onLockNow: () -> Unit, onCloud: (() -> Unit)? = null) {
    var selected by remember { mutableStateOf(Tab.HOSTS) }
    var search by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf(SavedHostFilter.ALL) }
    val visible = remember(hosts, search, filter) { filteredSavedHosts(hosts, search, filter) }
    val hostsById = remember(hosts) { hosts.associateBy(OrbitHostUi::id) }
    Column(Modifier.fillMaxSize().background(OrbitMidnight.Stage)) {
        if (selected != Tab.HOSTS) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).background(OrbitMidnight.Panel).padding(horizontal = OrbitMidnight.Page),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Image(painterResource(R.drawable.orbitssh_logo), null, Modifier.size(28.dp))
                Text("OrbitSSH", color = OrbitMidnight.Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            }
            HorizontalDivider(color = OrbitMidnight.Leader)
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(OrbitMidnight.Page),
            verticalArrangement = Arrangement.spacedBy(0.dp)) {
            when (selected) {
                Tab.HOSTS -> {
                    item {
                        PageHeader("主机", "本机保存的 SSH 连接") {
                            Button(onClick = onAddHost, shape = ControlShape, contentPadding = PaddingValues(horizontal = 11.dp)) {
                                Glyph(Mark.Plus, OrbitMidnight.OnBlue, 15)
                                Spacer(Modifier.width(5.dp))
                                Text("添加主机", fontWeight = FontWeight.SemiBold)
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        if (hosts.isNotEmpty()) {
                            HostSearch(search) { search = it }
                            SavedHostFilters(filter) { filter = it }
                            HorizontalDivider(color = OrbitMidnight.Leader)
                            Spacer(Modifier.height(9.dp))
                        }
                    }
                    if (visible.isEmpty()) item {
                        EmptyLine(when {
                            hosts.isEmpty() -> "还没有主机。添加主机后即可连接。"
                            search.isNotBlank() -> "没有符合条件的主机。"
                            filter == SavedHostFilter.FAVORITES -> "还没有收藏的主机。"
                            filter == SavedHostFilter.RECENT -> "成功连接的主机会显示在这里。"
                            else -> "没有符合条件的主机。"
                        })
                    }
                    itemsIndexed(visible, key = { _, h -> h.id }) { index, host ->
                        val label = host.name.ifBlank { host.hostname }
                        GroupRow(index, visible.size) {
                            Row(Modifier.fillMaxWidth().padding(end = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                                OpenRow(label, host.displayEndpoint(), Mark.Host, Modifier.weight(1f),
                                    onClick = { onHost(host) })
                                FavoriteHostButton(label, host.favorite) { onToggleFavorite(host.id) }
                            }
                        }
                    }
                }
                Tab.SESSIONS -> {
                    item { PageHeader("会话", "当前 SSH 连接"); Spacer(Modifier.height(12.dp)) }
                    if (sessions.isEmpty()) item { EmptyLine("没有活动会话。") }
                    itemsIndexed(sessions, key = { _, session -> session.id }) { index, session ->
                        GroupRow(index, sessions.size) {
                            OpenRow(session.label, hostsById[session.id]?.displayEndpoint(), Mark.Terminal,
                                status = session.status, onClick = { onOpenSession(session.id) })
                        }
                    }
                }
                Tab.SETTINGS -> item {
                    PageHeader("设置")
                    SectionLabel("本机安全")
                    GroupRow(0, 2) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 11.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                            RowMark(Mark.Lock)
                            RowText("应用锁", "保护此设备上的工作区", Modifier.weight(1f), mono = false)
                            Text("已设定", style = MaterialTheme.typography.labelSmall, color = OrbitMidnight.Secondary)
                        }
                    }
                    GroupRow(1, 2) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 11.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                            RowText("立即锁定", "返回解锁界面", Modifier.weight(1f), mono = false)
                            OutlinedButton(onClick = onLockNow, shape = ControlShape, contentPadding = PaddingValues(horizontal = 10.dp),
                                border = BorderStroke(1.dp, OrbitMidnight.Leader),
                                colors = ButtonDefaults.outlinedButtonColors(containerColor = OrbitMidnight.Control, contentColor = OrbitMidnight.Ink)) { Text("锁定") }
                        }
                    }
                    if (onCloud != null) {
                        SectionLabel("云端")
                        GroupRow(0, 1) {
                            OpenRow("Orbit Cloud", "只读同步应急主机", Mark.Host, onClick = onCloud)
                        }
                    }
                    SectionLabel("关于")
                    GroupRow(0, 1) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 11.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                            Image(painterResource(R.drawable.orbitssh_logo), null, Modifier.size(32.dp))
                            RowText("OrbitSSH", "Android", Modifier.weight(1f), mono = false)
                        }
                    }
                }
            }
        }
        HorizontalDivider(color = OrbitMidnight.Leader)
        Row(Modifier.fillMaxWidth().background(OrbitMidnight.Control).selectableGroup()) {
            Tab.entries.forEach { tab ->
                val active = selected == tab
                var focused by remember(tab) { mutableStateOf(false) }
                Box(Modifier.weight(1f).heightIn(min = 60.dp).background(if (active) NavSelected else OrbitMidnight.Control)
                    .onFocusChanged { focused = it.isFocused }
                    .then(if (focused) Modifier.border(1.dp, OrbitMidnight.Blue) else Modifier)
                    .selectable(active, role = Role.Tab, onClick = { selected = tab }), contentAlignment = Alignment.Center) {
                    if (active) Spacer(Modifier.align(Alignment.TopCenter).fillMaxWidth(.72f).height(2.dp).background(OrbitMidnight.Blue))
                    val tint = if (active) OrbitMidnight.Ink else OrbitMidnight.Secondary
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Glyph(tab.icon, tint, 19)
                        Text(tab.title, color = tint, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }
    }
}

private fun OrbitHostUi.displayEndpoint(): String {
    val displayHost = if (':' in hostname && !hostname.startsWith("[")) "[$hostname]" else hostname
    return if (username.isEmpty()) "$displayHost:$port" else "$username@$displayHost:$port"
}

@Composable
private fun PageHeader(title: String, subtitle: String? = null, action: (@Composable () -> Unit)? = null) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title, color = OrbitMidnight.Ink, style = OrbitMidnight.Title)
            if (subtitle != null) Text(subtitle, color = OrbitMidnight.Secondary, style = MaterialTheme.typography.bodySmall)
        }
        action?.invoke()
    }
}

@Composable
private fun SectionLabel(title: String) {
    Text(title, Modifier.padding(top = 16.dp, bottom = 7.dp), style = MaterialTheme.typography.labelMedium, color = OrbitMidnight.Secondary)
}

@Composable
private fun EmptyLine(label: String) {
    Text(label, Modifier.padding(vertical = 12.dp), color = OrbitMidnight.Secondary, style = OrbitMidnight.Body)
}

@Composable
private fun HostSearch(value: String, update: (String) -> Unit) {
    var focused by remember { mutableStateOf(false) }
    BasicTextField(value, update, Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused }
        .semantics { contentDescription = "搜索主机" },
        singleLine = true, textStyle = OrbitMidnight.Body.copy(color = OrbitMidnight.Text),
        cursorBrush = SolidColor(OrbitMidnight.Blue), decorationBox = { field ->
            Row(Modifier.fillMaxWidth().heightIn(min = OrbitMidnight.Touch).clip(ControlShape).background(OrbitMidnight.Panel)
                .border(1.dp, if (focused) OrbitMidnight.Blue else OrbitMidnight.Leader, ControlShape).padding(horizontal = 11.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Glyph(Mark.Search, OrbitMidnight.Secondary, 16)
                Box(Modifier.weight(1f)) {
                    if (value.isEmpty()) Text("搜索主机", Modifier.clearAndSetSemantics {}, color = OrbitMidnight.Secondary, style = OrbitMidnight.Body)
                    field()
                }
            }
        })
}

@Composable
private fun SavedHostFilters(selected: SavedHostFilter, onSelect: (SavedHostFilter) -> Unit) {
    Row(Modifier.fillMaxWidth().selectableGroup(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        SavedHostFilter.entries.forEach { item ->
            val active = selected == item
            var focused by remember(item) { mutableStateOf(false) }
            Box(Modifier.heightIn(min = OrbitMidnight.Touch).widthIn(min = OrbitMidnight.Touch)
                .onFocusChanged { focused = it.isFocused }
                .then(if (focused) Modifier.border(1.dp, OrbitMidnight.Blue, ControlShape) else Modifier)
                .selectable(active, role = Role.Tab, onClick = { onSelect(item) }),
                contentAlignment = Alignment.Center) {
                Row(Modifier.padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    val c = if (active) OrbitMidnight.Ink else OrbitMidnight.Secondary
                    if (item == SavedHostFilter.FAVORITES) Glyph(Mark.Star, c, 14)
                    if (item == SavedHostFilter.RECENT) Glyph(Mark.Clock, c, 14)
                    Text(item.label, color = c, style = MaterialTheme.typography.labelMedium)
                }
                if (active) Spacer(Modifier.align(Alignment.BottomCenter).width(30.dp).height(2.dp).background(OrbitMidnight.Blue))
            }
        }
    }
}

@Composable
private fun GroupRow(index: Int, count: Int, body: @Composable () -> Unit) {
    val top = if (index == 0) 12.dp else 0.dp
    val bottom = if (index == count - 1) 12.dp else 0.dp
    val shape = RoundedCornerShape(topStart = top, topEnd = top, bottomEnd = bottom, bottomStart = bottom)
    Surface(Modifier.fillMaxWidth(), color = OrbitMidnight.Panel, shape = shape,
        border = BorderStroke(1.dp, OrbitMidnight.Leader), content = body)
}

@Composable
private fun OpenRow(name: String, endpoint: String?, mark: Mark, modifier: Modifier = Modifier,
    status: String? = null, onClick: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    Row(modifier.fillMaxWidth().heightIn(min = 63.dp).onFocusChanged { focused = it.isFocused }
        .then(if (focused) Modifier.border(1.dp, OrbitMidnight.Blue, ControlShape) else Modifier)
        .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        RowMark(mark)
        RowText(name, endpoint, Modifier.weight(1f))
        if (status != null) {
            Box(Modifier.size(6.dp).background(OrbitMidnight.Blue, CircleShape))
            Text(status, color = OrbitMidnight.Secondary, style = MaterialTheme.typography.labelSmall)
        }
        Glyph(Mark.Next, OrbitMidnight.Secondary, 14)
    }
}

@Composable
private fun RowMark(mark: Mark) {
    Box(Modifier.size(33.dp).background(OrbitMidnight.Control, ControlShape)
        .border(1.dp, OrbitMidnight.Leader, ControlShape), contentAlignment = Alignment.Center) {
        Glyph(mark, if (mark == Mark.Terminal) OrbitMidnight.Blue else OrbitMidnight.Secondary, 18)
    }
}

@Composable
private fun RowText(label: String, subtitle: String?, modifier: Modifier, mono: Boolean = true) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(label, color = OrbitMidnight.Ink, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        subtitle?.let { Text(it, style = if (mono) OrbitMidnight.Datum else MaterialTheme.typography.bodySmall,
            color = OrbitMidnight.Secondary, maxLines = 2, overflow = TextOverflow.Ellipsis) }
    }
}

@Composable
private fun FavoriteHostButton(label: String, favorite: Boolean, onToggle: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    Box(Modifier.size(OrbitMidnight.Touch).clip(ControlShape).onFocusChanged { focused = it.isFocused }
        .then(if (focused) Modifier.border(1.dp, OrbitMidnight.Blue, ControlShape) else Modifier)
        .toggleable(value = favorite, role = Role.Checkbox, onValueChange = { onToggle() })
        .semantics { contentDescription = if (favorite) "取消收藏 $label" else "收藏 $label" }, contentAlignment = Alignment.Center) {
        Glyph(Mark.Star, if (favorite) OrbitMidnight.Blue else OrbitMidnight.Secondary, 18, favorite)
    }
}

@Composable
private fun Glyph(mark: Mark, tint: Color, dimension: Int, filled: Boolean = false) {
    Canvas(Modifier.size(dimension.dp)) {
        val u = size.width / 24f
        val stroke = Stroke(1.65.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun path(vararg pts: Int, fill: Boolean = false) {
            val p = Path()
            p.moveTo(pts[0] * u, pts[1] * u)
            for (j in 2 until pts.size step 2) p.lineTo(pts[j] * u, pts[j+1] * u)
            if (fill) { p.close(); drawPath(p, tint) }
            else drawPath(p, tint, style = stroke)
        }
        fun circle(r: Int, x: Int, y: Int) = drawCircle(tint, r*u, Offset(x*u,y*u), style = stroke)
        when (mark) {
            Mark.Host -> { path(3,4,21,4,21,16,3,16,3,4); path(12,16,12,20); path(8,20,16,20) }
            Mark.Terminal -> { path(5,6,11,12,5,18); path(13,18,20,18) }
            Mark.Settings -> { circle(3,12,12); path(9,3,15,3,16,6,19,7,21,10,19,12,21,14,19,17,16,18,15,21,9,21,8,18,5,17,3,14,5,12,3,10,5,7,8,6,9,3) }
            Mark.Search -> { circle(6,10,10); path(15,15,21,21) }
            Mark.Plus -> { path(5,12,19,12); path(12,5,12,19) }
            Mark.Star -> path(12,3,15,9,21,10,17,14,18,21,12,18,6,21,7,14,3,10,9,9,12,3,fill=filled)
            Mark.Clock -> { circle(8,12,12); path(12,7,12,12,16,14) }
            Mark.Next -> path(9,6,15,12,9,18)
            Mark.Lock -> { path(5,10,19,10,19,21,5,21,5,10); path(8,10,8,6,10,4,14,4,16,6,16,10); path(12,14,12,17) }
        }
    }
}
