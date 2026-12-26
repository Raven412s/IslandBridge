package com.islandbridge.app.bg

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.islandbridge.app.ui.MainActivity
import java.util.Locale

object TransferNotifications {
    const val CHANNEL_PROGRESS = "transfer_progress"
    const val CHANNEL_COMPLETED = "transfer_completed"
    const val CHANNEL_FAILED = "transfer_failed"

    const val NOTIFICATION_ID_PROGRESS = 1001
    const val NOTIFICATION_ID_COMPLETED = 1002
    const val NOTIFICATION_ID_FAILED = 1003
    const val NOTIFICATION_ID_WAITING = 1004
    const val NOTIFICATION_ID_ENQUEUE_ERROR = 1005

    const val EXTRA_OPEN_TAB = "open_tab"
    const val TAB_QUEUE = "queue"

    private const val PROGRESS_MAX = 1000
    private const val REQ_OPEN_QUEUE_PROGRESS = 2001
    private const val REQ_OPEN_QUEUE_COMPLETED = 2002
    private const val REQ_OPEN_QUEUE_FAILED = 2003
    private const val REQ_OPEN_QUEUE_WAITING = 2004
    private const val REQ_OPEN_QUEUE_ENQUEUE_ERROR = 2005
    private const val REQ_ACTION_PAUSE = 2010
    private const val REQ_ACTION_CANCEL = 2011
    private const val REQ_ACTION_RETRY_FAILED = 2012
    private const val REQ_ACTION_RETRY_WAITING = 2013

    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        val progressChannel = NotificationChannel(
            CHANNEL_PROGRESS,
            "Active transfers",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Ongoing file transfer progress"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        val completedChannel = NotificationChannel(
            CHANNEL_COMPLETED,
            "Completed transfers",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Summaries when transfers complete"
        }
        val failedChannel = NotificationChannel(
            CHANNEL_FAILED,
            "Transfer alerts",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Failed transfers and connectivity alerts"
        }
        manager.createNotificationChannels(
            listOf(progressChannel, completedChannel, failedChannel),
        )
    }

    fun canPostNotifications(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun buildProgressNotification(
        context: Context,
        transferId: String?,
        title: String,
        detail: String,
        bytesSent: Long = 0L,
        totalBytes: Long = 0L,
        indeterminate: Boolean = totalBytes <= 0L,
    ): Notification {
        ensureChannels(context)
        val scaledProgress = if (totalBytes > 0L) {
            ((bytesSent.coerceIn(0L, totalBytes) * PROGRESS_MAX.toLong()) / totalBytes).toInt()
        } else {
            0
        }
        val pauseIntent = broadcastActionPendingIntent(
            context = context,
            action = TransferForegroundService.ACTION_PAUSE,
            transferId = transferId,
            requestCode = REQ_ACTION_PAUSE,
        )
        val cancelIntent = broadcastActionPendingIntent(
            context = context,
            action = TransferForegroundService.ACTION_CANCEL,
            transferId = transferId,
            requestCode = REQ_ACTION_CANCEL,
        )
        return NotificationCompat.Builder(context, CHANNEL_PROGRESS)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentText(detail)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setProgress(PROGRESS_MAX, scaledProgress, indeterminate)
            .setContentIntent(openQueuePendingIntent(context, REQ_OPEN_QUEUE_PROGRESS))
            .addAction(android.R.drawable.ic_media_pause, "Pause", pauseIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel", cancelIntent)
            .build()
    }

    fun showProgress(
        context: Context,
        transferId: String?,
        title: String,
        detail: String,
        bytesSent: Long,
        totalBytes: Long,
        indeterminate: Boolean = totalBytes <= 0L,
    ) {
        val notification = buildProgressNotification(
            context = context,
            transferId = transferId,
            title = title,
            detail = detail,
            bytesSent = bytesSent,
            totalBytes = totalBytes,
            indeterminate = indeterminate,
        )
        safeNotify(context, NOTIFICATION_ID_PROGRESS, notification)
    }

    fun cancelProgress(context: Context) {
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID_PROGRESS)
    }

    fun showCompleted(context: Context, fileCount: Int, totalBytes: Long) {
        cancelProgress(context)
        cancelWaiting(context)
        val label = if (fileCount == 1) "file" else "files"
        val notification = NotificationCompat.Builder(context, CHANNEL_COMPLETED)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle("Transfer complete")
            .setContentText("Sent $fileCount $label (${formatBytes(totalBytes)})")
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(openQueuePendingIntent(context, REQ_OPEN_QUEUE_COMPLETED))
            .build()
        safeNotify(context, NOTIFICATION_ID_COMPLETED, notification)
    }

    fun showWaiting(
        context: Context,
        transferId: String?,
        reason: String,
        nextRetryDelayMs: Long,
    ) {
        cancelProgress(context)
        val text = "$reason • retrying in ${formatDuration(nextRetryDelayMs)}"
        val retryIntent = serviceActionPendingIntent(
            context = context,
            action = TransferForegroundService.ACTION_START_NOW,
            transferId = transferId,
            requestCode = REQ_ACTION_RETRY_WAITING,
            foreground = true,
        )
        val openQueueIntent = openQueuePendingIntent(context, REQ_OPEN_QUEUE_WAITING)
        val notification = NotificationCompat.Builder(context, CHANNEL_FAILED)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle("Transfer waiting")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openQueueIntent)
            .addAction(android.R.drawable.ic_popup_sync, "Retry", retryIntent)
            .addAction(android.R.drawable.ic_menu_view, "Open Queue", openQueueIntent)
            .build()
        safeNotify(context, NOTIFICATION_ID_WAITING, notification)
    }

    fun cancelWaiting(context: Context) {
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID_WAITING)
    }

    fun showFailed(context: Context, transferId: String?, reason: String) {
        cancelProgress(context)
        cancelWaiting(context)
        val cleanReason = reason.ifBlank { "Transfer failed" }
        val retryIntent = serviceActionPendingIntent(
            context = context,
            action = TransferForegroundService.ACTION_START_NOW,
            transferId = transferId,
            requestCode = REQ_ACTION_RETRY_FAILED,
            foreground = true,
        )
        val openQueueIntent = openQueuePendingIntent(context, REQ_OPEN_QUEUE_FAILED)
        val notification = NotificationCompat.Builder(context, CHANNEL_FAILED)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle("Transfer failed")
            .setContentText(cleanReason)
            .setStyle(NotificationCompat.BigTextStyle().bigText(cleanReason))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openQueueIntent)
            .addAction(android.R.drawable.ic_popup_sync, "Retry", retryIntent)
            .addAction(android.R.drawable.ic_menu_view, "Open Queue", openQueueIntent)
            .build()
        safeNotify(context, NOTIFICATION_ID_FAILED, notification)
    }

    fun showEnqueueError(context: Context, message: String) {
        val cleanReason = message.ifBlank { "Unable to queue files" }
        val openQueueIntent = openQueuePendingIntent(context, REQ_OPEN_QUEUE_ENQUEUE_ERROR)
        val notification = NotificationCompat.Builder(context, CHANNEL_FAILED)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle("Could not queue files")
            .setContentText(cleanReason)
            .setStyle(NotificationCompat.BigTextStyle().bigText(cleanReason))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openQueueIntent)
            .build()
        safeNotify(context, NOTIFICATION_ID_ENQUEUE_ERROR, notification)
    }

    fun formatBytes(bytes: Long): String {
        val safe = bytes.coerceAtLeast(0L)
        if (safe < 1024L) return "$safe B"
        val units = arrayOf("KB", "MB", "GB", "TB")
        var value = safe.toDouble() / 1024.0
        var idx = 0
        while (value >= 1024.0 && idx < units.lastIndex) {
            value /= 1024.0
            idx++
        }
        return String.format(Locale.US, "%.1f %s", value, units[idx])
    }

    fun formatDuration(delayMs: Long): String {
        val totalSeconds = (delayMs.coerceAtLeast(0L) + 999L) / 1000L
        return if (totalSeconds < 60L) {
            "${totalSeconds}s"
        } else {
            val minutes = (totalSeconds + 59L) / 60L
            "${minutes}m"
        }
    }

    private fun openQueuePendingIntent(context: Context, requestCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_OPEN_TAB, TAB_QUEUE)
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun broadcastActionPendingIntent(
        context: Context,
        action: String,
        transferId: String?,
        requestCode: Int,
    ): PendingIntent {
        val intent = Intent(context, TransferActionReceiver::class.java).apply {
            this.action = action
            if (transferId != null) {
                putExtra(TransferForegroundService.EXTRA_TRANSFER_ID, transferId)
            }
        }
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun serviceActionPendingIntent(
        context: Context,
        action: String,
        transferId: String?,
        requestCode: Int,
        foreground: Boolean,
    ): PendingIntent {
        val intent = Intent(context, TransferForegroundService::class.java).apply {
            this.action = action
            if (transferId != null) {
                putExtra(TransferForegroundService.EXTRA_TRANSFER_ID, transferId)
            }
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (foreground) {
            PendingIntent.getForegroundService(context, requestCode, intent, flags)
        } else {
            PendingIntent.getService(context, requestCode, intent, flags)
        }
    }

    private fun safeNotify(context: Context, id: Int, notification: Notification) {
        ensureChannels(context)
        if (!canPostNotifications(context)) return
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
        } catch (_: SecurityException) {
            // Permission revoked between check and notify call.
        }
    }
}
