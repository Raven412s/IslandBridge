package com.islandbridge.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.PauseCircleOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.bg.TransferForegroundService
import com.islandbridge.app.data.TransferFileEntity
import com.islandbridge.app.data.TransferWithFiles
import com.islandbridge.app.model.TransferState
import kotlinx.coroutines.launch

@Composable
fun QueueScreen(
    app: IslandBridgeApp,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current

    val transfers by app.queueDao.observeAll().collectAsState(initial = emptyList())
    val totalSnapshotBytes by app.queueDao.totalSnapshotBytes().collectAsState(initial = 0L)
    val completedCount = transfers.count { it.transfer.state == TransferState.COMPLETED }
    val activeCount = transfers.count {
        it.transfer.state == TransferState.QUEUED ||
            it.transfer.state == TransferState.WAITING_DEST ||
            it.transfer.state == TransferState.TRANSFERRING ||
            it.transfer.state == TransferState.PAUSED
    }

    Box(
        modifier = modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 960.dp),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item(key = "header") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.queue_title),
                            style = MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Bold,
                            color = IslandColors.TextPrimary,
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = if (transfers.isEmpty()) {
                                stringResource(R.string.queue_ready_subtitle)
                            } else {
                                stringResource(R.string.queue_counts_subtitle, activeCount, completedCount)
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = IslandColors.TextSecondary,
                        )
                    }
                    OutlinedButton(
                        onClick = {
                            app.appScope.launch {
                                app.queueDao.deleteCompleted()
                            }
                        },
                        enabled = completedCount > 0,
                        border = BorderStroke(
                            1.dp,
                            if (completedCount > 0) IslandColors.Border else IslandColors.Border.copy(alpha = 0.4f),
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.DeleteSweep,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.queue_clear_completed))
                    }
                }
            }

            item(key = "snapshot_banner") {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = IslandColors.SurfaceCard,
                    border = BorderStroke(1.dp, IslandColors.Border),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.CloudUpload,
                                contentDescription = null,
                                tint = IslandColors.Accent,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = stringResource(
                                    R.string.queue_offline_snapshots,
                                    Formatters.formatBytes(totalSnapshotBytes),
                                ),
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                                color = IslandColors.TextPrimary,
                            )
                        }
                        if (totalSnapshotBytes > 0L) {
                            StatusPill(
                                label = stringResource(R.string.queue_cached_locally),
                                accentColor = IslandColors.AccentSoft,
                                containerColor = IslandColors.AccentContainer,
                            )
                        }
                    }
                }
            }

            if (transfers.isEmpty()) {
                item(key = "empty") {
                    QueueEmptyState()
                }
            } else {
                items(
                    items = transfers,
                    key = { it.transfer.transferId },
                ) { item ->
                    TransferQueueCard(
                        item = item,
                        onRetry = {
                            TransferForegroundService.start(context, item.transfer.transferId)
                        },
                        onCancel = {
                            app.appScope.launch {
                                app.transferEngine.cancelTransfer(item.transfer.transferId)
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun QueueEmptyState() {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 12.dp),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
        border = BorderStroke(1.dp, IslandColors.Border),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(IslandColors.AccentContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Share,
                    contentDescription = null,
                    tint = IslandColors.Accent,
                    modifier = Modifier.size(28.dp),
                )
            }
            Text(
                text = stringResource(R.string.queue_empty_title),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = IslandColors.TextPrimary,
            )
            Text(
                text = stringResource(R.string.queue_empty_body),
                style = MaterialTheme.typography.bodyMedium,
                color = IslandColors.TextSecondary,
            )
        }
    }
}

@Composable
private fun TransferQueueCard(
    item: TransferWithFiles,
    onRetry: () -> Unit,
    onCancel: () -> Unit,
) {
    val transfer = item.transfer
    val sortedFiles = remember(item.files) { item.files.sortedBy { it.relativePath } }
    var expanded by remember(transfer.transferId) { mutableStateOf(sortedFiles.size <= 3) }
    val style = transferStateStyle(transfer.state)

    val titleText = when {
        sortedFiles.size == 1 -> sortedFiles.first().relativePath
        transfer.fileCount > 1 -> stringResource(R.string.queue_multi_file_title, transfer.fileCount)
        else -> stringResource(R.string.queue_fallback_transfer_title, transfer.transferId.take(8))
    }
    val progressFraction = if (transfer.totalBytes > 0L) {
        (transfer.bytesSent.toFloat() / transfer.totalBytes.toFloat()).coerceIn(0f, 1f)
    } else if (transfer.state == TransferState.COMPLETED) {
        1f
    } else {
        0f
    }
    val timestamp = Formatters.formatTimestamp(transfer.updatedAtMs)

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
        border = BorderStroke(1.dp, IslandColors.Border),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = style.icon,
                    contentDescription = null,
                    tint = style.accent,
                    modifier = Modifier.size(20.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = titleText,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = IslandColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (timestamp.isNotEmpty()) {
                        Text(
                            text = timestamp,
                            style = MaterialTheme.typography.labelSmall,
                            color = IslandColors.TextMuted,
                        )
                    }
                }
                StatusPill(
                    label = stringResource(style.labelRes),
                    accentColor = style.accent,
                    containerColor = style.container,
                )
            }

            if (transfer.state == TransferState.TRANSFERRING && transfer.totalBytes <= 0L) {
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(RoundedCornerShape(999.dp)),
                    color = style.accent,
                    trackColor = IslandColors.SurfaceElevated,
                )
            } else {
                LinearProgressIndicator(
                    progress = { progressFraction },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(6.dp)
                        .clip(RoundedCornerShape(999.dp)),
                    color = style.accent,
                    trackColor = IslandColors.SurfaceElevated,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = Formatters.formatProgressBytes(transfer.bytesSent, transfer.totalBytes),
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                    color = IslandColors.TextSecondary,
                )
                if (transfer.totalBytes > 0L) {
                    val percent = (progressFraction * 100f).toInt()
                    Text(
                        text = stringResource(R.string.queue_percent_label, percent),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = IslandColors.TextSecondary,
                    )
                }
            }

            transfer.errorMessage?.takeIf { it.isNotBlank() }?.let { err ->
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = IslandColors.ErrorContainer,
                    border = BorderStroke(1.dp, IslandColors.Error.copy(alpha = 0.35f)),
                ) {
                    Text(
                        text = err,
                        style = MaterialTheme.typography.bodySmall,
                        color = Color(0xFFFCA5A5),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(10.dp),
                    )
                }
            }

            if (sortedFiles.isNotEmpty()) {
                if (sortedFiles.size > 3) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { expanded = !expanded }
                            .padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = if (expanded) {
                                stringResource(R.string.queue_hide_files, sortedFiles.size)
                            } else {
                                stringResource(R.string.queue_show_files, sortedFiles.size)
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = IslandColors.AccentSoft,
                        )
                        Icon(
                            imageVector = if (expanded) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown,
                            contentDescription = null,
                            tint = IslandColors.AccentSoft,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }

                if (expanded) {
                    HorizontalDivider(color = IslandColors.Border.copy(alpha = 0.7f))
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        sortedFiles.forEach { file ->
                            TransferFileRow(file)
                        }
                    }
                }
            }

            if (transfer.state != TransferState.COMPLETED) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                ) {
                    TextButton(
                        onClick = onCancel,
                        colors = ButtonDefaults.textButtonColors(
                            contentColor = IslandColors.Error,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(stringResource(R.string.action_cancel))
                    }

                    if (transfer.state != TransferState.TRANSFERRING) {
                        Button(
                            onClick = onRetry,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = IslandColors.Accent,
                                contentColor = IslandColors.OnAccent,
                            ),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(stringResource(R.string.action_retry))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TransferFileRow(file: TransferFileEntity) {
    val fileStyle = transferStateStyle(file.state)
    val progress = if (file.sizeBytes > 0L) {
        (file.bytesSent.toFloat() / file.sizeBytes.toFloat()).coerceIn(0f, 1f)
    } else if (file.state == TransferState.COMPLETED) {
        1f
    } else {
        0f
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(IslandColors.SurfaceInset)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = file.relativePath,
                style = MaterialTheme.typography.bodySmall,
                color = IslandColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = Formatters.formatProgressBytes(file.bytesSent, file.sizeBytes),
                style = MaterialTheme.typography.labelSmall,
                fontFamily = FontFamily.Monospace,
                color = IslandColors.TextSecondary,
            )
        }
        LinearProgressIndicator(
            progress = { progress },
            modifier = Modifier
                .fillMaxWidth()
                .height(4.dp)
                .clip(RoundedCornerShape(999.dp)),
            color = fileStyle.accent,
            trackColor = IslandColors.SurfaceElevated,
        )
        file.errorMessage?.takeIf { it.isNotBlank() }?.let { err ->
            Text(
                text = err,
                style = MaterialTheme.typography.labelSmall,
                color = Color(0xFFFCA5A5),
            )
        }
    }
}

private data class TransferStateStyle(
    val labelRes: Int,
    val accent: Color,
    val container: Color,
    val icon: androidx.compose.ui.graphics.vector.ImageVector,
)

private fun transferStateStyle(state: TransferState): TransferStateStyle = when (state) {
    TransferState.QUEUED -> TransferStateStyle(
        labelRes = R.string.queue_state_queued,
        accent = IslandColors.AccentSoft,
        container = IslandColors.AccentContainer,
        icon = Icons.Rounded.Schedule,
    )

    TransferState.WAITING_DEST -> TransferStateStyle(
        labelRes = R.string.queue_state_waiting_dest,
        accent = IslandColors.Warning,
        container = IslandColors.WarningContainer,
        icon = Icons.Rounded.Schedule,
    )

    TransferState.TRANSFERRING -> TransferStateStyle(
        labelRes = R.string.queue_state_transferring,
        accent = IslandColors.Accent,
        container = IslandColors.AccentContainer,
        icon = Icons.Rounded.CloudUpload,
    )

    TransferState.PAUSED -> TransferStateStyle(
        labelRes = R.string.queue_state_paused,
        accent = IslandColors.Warning,
        container = IslandColors.WarningContainer,
        icon = Icons.Rounded.PauseCircleOutline,
    )

    TransferState.COMPLETED -> TransferStateStyle(
        labelRes = R.string.queue_state_completed,
        accent = IslandColors.Success,
        container = IslandColors.SuccessContainer,
        icon = Icons.Rounded.CheckCircle,
    )

    TransferState.FAILED -> TransferStateStyle(
        labelRes = R.string.queue_state_failed,
        accent = IslandColors.Error,
        container = IslandColors.ErrorContainer,
        icon = Icons.Rounded.ErrorOutline,
    )
}
