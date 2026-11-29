package com.buleng.luxuryvideo.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.buleng.luxuryvideo.data.formatBytes
import com.buleng.luxuryvideo.platform.AppUpdateController
import com.buleng.luxuryvideo.platform.AppUpdateState

@Composable
fun AppUpdateDialog(state: AppUpdateState, controller: AppUpdateController) {
    if (state.release?.pushDisabled == true) return
    if (!state.visible && !state.forced) return
    val context = LocalContext.current
    val release = state.release
    val busy = state.downloading || state.installing
    val browserOnly = release?.browserDownload == true || state.browserRequired
    val maxHeight = (LocalConfiguration.current.screenHeightDp.dp - 64.dp).coerceAtLeast(200.dp)
    val changelog = remember(release?.changelog) {
        release?.changelog.orEmpty().lineSequence().map { it.trim() }.filter { it.isNotBlank() }.toList()
    }
    Dialog(
        onDismissRequest = controller::dismiss,
        properties = DialogProperties(
            dismissOnBackPress = !state.forced,
            dismissOnClickOutside = !state.forced,
            usePlatformDefaultWidth = false,
        ),
    ) {
        Surface(
            modifier = Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(horizontal = 20.dp).arcoDialogMotion(),
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surface,
            contentColor = MaterialTheme.colorScheme.onSurface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            tonalElevation = 0.dp,
        ) {
            Column(
                Modifier.heightIn(max = maxHeight).verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        if (release != null) "发现新版本 ${release.versionName}" else "检查更新",
                        style = MaterialTheme.typography.titleLarge,
                    )
                    if (release != null) {
                        Text("${state.currentVersion.name} → ${release.versionName}",
                            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
                        Text(
                            "安装包 ${formatBytes(release.size)}" + if (state.forced) " · 请更新后继续使用" else "",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (release != null) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("更新日志", style = MaterialTheme.typography.titleSmall)
                        Surface(
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = .65f)),
                            tonalElevation = 0.dp,
                        ) {
                            LazyColumn(
                                modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp, max = 160.dp),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (changelog.isEmpty()) item {
                                    Text("暂无更新说明", style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                                items(changelog) { line ->
                                    Text(line, style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                    }
                }
                if (state.checking) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text("正在检查更新…", style = MaterialTheme.typography.bodySmall)
                }
                if (state.downloading && release != null) {
                    LinearProgressIndicator(progress = { (state.downloadedBytes.toFloat() / release.size).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth())
                    Text("正在下载 " + formatBytes(state.downloadedBytes) + " / " + formatBytes(release.size),
                        style = MaterialTheme.typography.bodySmall)
                }
                if (state.installing) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text("正在校验安装包…", style = MaterialTheme.typography.bodySmall)
                }
                state.message?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                state.error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
                if (state.browserRequired && state.message == null && state.error == null) {
                    Text("当前应用无法直接覆盖更新，请先通过浏览器下载安装包，再卸载旧应用并安装新版；卸载会清除本机数据。",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                if (release != null) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (!browserOnly) ArcoButton(
                            text = if (state.apkReady) "安装更新" else "下载更新",
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy && !state.checking && !state.awaitingInstallPermission,
                            onClick = { if (state.apkReady) controller.install(context) else controller.download() },
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (!state.forced) ArcoButton(
                                text = "取消",
                                modifier = Modifier.weight(1f),
                                kind = ArcoButtonKind.Secondary,
                                onClick = controller::dismiss,
                            )
                            ArcoButton(
                                text = "浏览器更新",
                                modifier = Modifier.weight(1f),
                                kind = if (browserOnly) ArcoButtonKind.Primary else ArcoButtonKind.Secondary,
                                enabled = !state.checking && !state.installing,
                                onClick = { controller.openBrowser(context) },
                            )
                        }
                    }
                } else ArcoButton("取消", Modifier.fillMaxWidth(), kind = ArcoButtonKind.Secondary, onClick = controller::dismiss)
            }
        }
    }
}
