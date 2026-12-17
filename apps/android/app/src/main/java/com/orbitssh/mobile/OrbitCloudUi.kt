package com.orbitssh.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal enum class OrbitCloudAvailability { Available, SignInRequired, Unsupported }
internal data class OrbitCloudHostUi(val id: String, val label: String, val endpoint: String, val teamName: String? = null)

internal sealed interface OrbitCloudFeed {
    data object NotSynced : OrbitCloudFeed
    data object Failed : OrbitCloudFeed
    data class Ready(val hosts: List<OrbitCloudHostUi>) : OrbitCloudFeed
}

internal data class OrbitCloudUiState(
    val availability: OrbitCloudAvailability,
    val personal: OrbitCloudFeed = OrbitCloudFeed.NotSynced,
    val team: OrbitCloudFeed = OrbitCloudFeed.NotSynced,
    val isSyncing: Boolean = false,
)

/** The owner must clear the session on lock, backgrounding, revocation and account changes. */
@Composable
internal fun OrbitCloudPane(session: OrbitCloudSyncSession, modifier: Modifier = Modifier) {
    val state by session.state.collectAsState()
    OrbitCloudScreen(state, onSync = session::refresh, modifier = modifier)
}

/** Mount only in the primary unlocked workspace. No network, storage or mutations here. */
@Composable
internal fun OrbitCloudScreen(
    state: OrbitCloudUiState,
    onSync: () -> Unit,
    modifier: Modifier = Modifier,
    showTeam: Boolean = true,
    onPersonalHost: ((String) -> Unit)? = null,
) {
    LazyColumn(modifier.fillMaxSize().background(OrbitMidnight.Stage),
        contentPadding = PaddingValues(horizontal = OrbitMidnight.Page, vertical = 12.dp)) {
        item {
            MidnightBrandHeader("Orbit Cloud")
            Text("只读同步，不会修改此设备保存的主机。", style = OrbitMidnight.Body, color = OrbitMidnight.Secondary)
            Spacer(Modifier.height(12.dp))
            when (state.availability) {
                OrbitCloudAvailability.Available -> {
                    if (state.isSyncing) CloudStatus("正在同步…")
                    Button(onClick = onSync, enabled = !state.isSyncing,
                        modifier = Modifier.heightIn(min = OrbitMidnight.Touch)) { Text("手动同步") }
                }
                OrbitCloudAvailability.SignInRequired -> CloudStatus("尚未绑定此设备，请从桌面完成配对。")
                OrbitCloudAvailability.Unsupported -> CloudStatus("当前服务暂不提供安卓只读同步。")
            }
        }
        if (state.availability == OrbitCloudAvailability.Available) {
            cloudFeed("个人云端主机", "没有个人云端主机。", state.personal, state.isSyncing, onPersonalHost)
            if (showTeam) cloudFeed("团队共享主机", "没有可用的团队共享主机。", state.team, state.isSyncing)
        }
    }
}

private fun LazyListScope.cloudFeed(title: String, empty: String, feed: OrbitCloudFeed, syncing: Boolean,
    onHost: ((String) -> Unit)? = null) {
    item {
        Column(Modifier.padding(top = 20.dp, bottom = 4.dp)) {
            Text(title, Modifier.semantics { heading() }, fontWeight = FontWeight.SemiBold, color = OrbitMidnight.Ink)
            Spacer(Modifier.height(7.dp))
            HorizontalDivider(color = OrbitMidnight.Leader)
        }
    }
    when (feed) {
        OrbitCloudFeed.NotSynced -> if (!syncing) item { CloudStatus("尚未同步。") } else Unit
        OrbitCloudFeed.Failed -> if (!syncing) item { CloudStatus("同步失败，请稍后手动重试。") } else Unit
        is OrbitCloudFeed.Ready -> if (feed.hosts.isEmpty()) item { CloudStatus(empty) } else {
            items(feed.hosts) { host ->
                Column(Modifier.fillMaxWidth().heightIn(min = OrbitMidnight.Touch).padding(vertical = 8.dp),
                    verticalArrangement = Arrangement.Center) {
                    Text(host.label, style = OrbitMidnight.Body, color = OrbitMidnight.Ink)
                    Text(host.endpoint, style = OrbitMidnight.Datum, color = OrbitMidnight.Secondary)
                    if (onHost != null) TextButton(onClick = { onHost(host.id) }) { Text("连接") }
                    host.teamName?.takeIf(String::isNotBlank)?.let {
                        Text(it, style = OrbitMidnight.Body, color = OrbitMidnight.Secondary)
                    }
                }
                HorizontalDivider(color = OrbitMidnight.Leader)
            }
        }
    }
}

@Composable
private fun CloudStatus(message: String) {
    Text(message, Modifier.padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
        style = OrbitMidnight.Body, color = OrbitMidnight.Secondary)
}
