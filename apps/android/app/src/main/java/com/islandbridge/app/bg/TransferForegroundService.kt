package com.islandbridge.app.bg

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.transfer.TransferRunOutcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

class TransferForegroundService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val stateLock = Any()
    private val rerunRequested = AtomicBoolean(false)
    private val pendingRetryIds = LinkedHashSet<String>()
    private var pendingClearGates = false

    @Volatile
    private var activeJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        TransferNotifications.ensureChannels(this)
        val app = applicationContext as IslandBridgeApp
        val action = intent?.action ?: ACTION_START_NOW
        val transferId = intent?.getStringExtra(EXTRA_TRANSFER_ID)

        when (action) {
            ACTION_PAUSE -> {
                val targetId = transferId ?: app.activeTransferId
                serviceScope.launch {
                    try {
                        if (targetId != null) {
                            app.transferEngine.pauseTransfer(targetId)
                        }
                    } finally {
                        val idle = synchronized(stateLock) {
                            activeJob?.isActive != true && !rerunRequested.get()
                        }
                        if (idle) {
                            stopForegroundAndSelf(app)
                        }
                    }
                }
                return START_NOT_STICKY
            }

            ACTION_CANCEL -> {
                val targetId = transferId ?: app.activeTransferId
                serviceScope.launch {
                    try {
                        if (targetId != null) {
                            app.transferEngine.cancelTransfer(targetId)
                        }
                    } finally {
                        val idle = synchronized(stateLock) {
                            activeJob?.isActive != true && !rerunRequested.get()
                        }
                        if (idle) {
                            stopForegroundAndSelf(app)
                        }
                    }
                }
                return START_NOT_STICKY
            }

            else -> {
                if (!enterForeground(transferId, app)) {
                    scheduleFallback(app, transferId)
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                app.isForegroundServiceRunning = true
                TransferNotifications.cancelWaiting(this)

                synchronized(stateLock) {
                    if (transferId != null) {
                        pendingRetryIds.add(transferId)
                    } else {
                        pendingClearGates = true
                    }
                    rerunRequested.set(true)
                    if (activeJob?.isActive != true) {
                        activeJob = launchDrainLoop(app)
                    }
                }
                return START_NOT_STICKY
            }
        }
    }

    private fun launchDrainLoop(app: IslandBridgeApp): Job = serviceScope.launch {
        val selfJob = coroutineContext[Job]
        try {
            while (isActive) {
                val (retryIds, shouldClearGates) = synchronized(stateLock) {
                    rerunRequested.set(false)
                    val ids = pendingRetryIds.toList()
                    pendingRetryIds.clear()
                    val clear = pendingClearGates
                    pendingClearGates = false
                    ids to clear
                }

                TransferScheduler.cancelAll(app)
                app.withTransferMutex {
                    for (id in retryIds) {
                        app.prepareTransferForRetry(id)
                    }
                    if (shouldClearGates) {
                        app.clearPendingRetryGates(resetRetryCount = false)
                    }
                }

                var stopAfterPass = false
                while (isActive && !stopAfterPass) {
                    val outcome = app.withTransferMutex {
                        app.transferEngine.processNextPending()
                    }
                    when (outcome) {
                        is TransferRunOutcome.COMPLETED -> {
                            TransferNotifications.showCompleted(
                                app,
                                outcome.fileCount,
                                outcome.totalBytes,
                            )
                        }

                        is TransferRunOutcome.OFFLINE -> {
                            app.withTransferMutex {
                                app.handleOfflineOutcome(
                                    transferId = outcome.transferId,
                                    reason = outcome.reason,
                                    fromRetryWorker = false,
                                )
                            }
                        }

                        is TransferRunOutcome.FAILED -> {
                            app.withTransferMutex {
                                app.handleFailedOutcome(outcome.transferId, outcome.reason)
                            }
                        }

                        is TransferRunOutcome.IDLE,
                        is TransferRunOutcome.PAUSED,
                        is TransferRunOutcome.WAITING,
                        -> Unit
                    }
                    stopAfterPass = shouldStopDrainLoop(outcome)
                }

                val keepGoing = synchronized(stateLock) {
                    if (rerunRequested.get()) {
                        true
                    } else {
                        if (activeJob === selfJob) {
                            activeJob = null
                        }
                        false
                    }
                }
                if (!keepGoing) break
            }
        } catch (e: CancellationException) {
            synchronized(stateLock) {
                if (activeJob === selfJob) {
                    clearDrainStateLocked()
                }
            }
            throw e
        } catch (_: Exception) {
            val droppedRetryIds = synchronized(stateLock) {
                if (activeJob === selfJob) {
                    val ids = pendingRetryIds.toList()
                    clearDrainStateLocked()
                    ids
                } else {
                    emptyList()
                }
            }
            if (droppedRetryIds.isNotEmpty()) {
                app.appScope.launch {
                    for (id in droppedRetryIds) {
                        app.prepareTransferForRetry(id)
                    }
                    TransferScheduler.enqueueImmediate(app)
                }
            } else {
                TransferScheduler.enqueueImmediate(app)
            }
        } finally {
            val shouldStop = synchronized(stateLock) {
                activeJob == null && !rerunRequested.get()
            }
            if (shouldStop) {
                stopForegroundAndSelf(app)
            }
        }
    }

    private fun clearDrainStateLocked() {
        activeJob = null
        rerunRequested.set(false)
        pendingRetryIds.clear()
        pendingClearGates = false
    }

    override fun onDestroy() {
        val app = applicationContext as? IslandBridgeApp
        app?.isForegroundServiceRunning = false
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun enterForeground(transferId: String?, app: IslandBridgeApp): Boolean {
        val laptopName = app.pairStore.getPairing()?.laptopName ?: "laptop"
        val notificationTransferId = resolveForegroundNotificationTransferId(
            activeTransferId = app.activeTransferId,
            requestedTransferId = transferId,
        )
        val notification = TransferNotifications.buildProgressNotification(
            context = this,
            transferId = notificationTransferId,
            title = "Transferring to $laptopName",
            detail = "Preparing transfer...",
            indeterminate = true,
        )
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    TransferNotifications.NOTIFICATION_ID_PROGRESS,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
                )
            } else {
                startForeground(
                    TransferNotifications.NOTIFICATION_ID_PROGRESS,
                    notification,
                )
            }
            true
        } catch (_: SecurityException) {
            false
        } catch (e: IllegalStateException) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                Api31Helper.isForegroundServiceStartNotAllowed(e)
            ) {
                false
            } else {
                throw e
            }
        }
    }

    private fun stopForegroundAndSelf(app: IslandBridgeApp) {
        app.isForegroundServiceRunning = false
        stopForeground(STOP_FOREGROUND_REMOVE)
        TransferNotifications.cancelProgress(this)
        stopSelf()
    }

    private fun scheduleFallback(app: IslandBridgeApp, transferId: String?) {
        if (transferId != null) {
            app.appScope.launch {
                app.prepareTransferForRetry(transferId)
                TransferScheduler.enqueueImmediate(app)
            }
        } else {
            TransferScheduler.enqueueImmediate(app)
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private object Api31Helper {
        fun isForegroundServiceStartNotAllowed(error: Throwable): Boolean =
            error is ForegroundServiceStartNotAllowedException
    }

    companion object {
        const val ACTION_START_NOW = "com.islandbridge.app.action.START_NOW"
        const val ACTION_PAUSE = "com.islandbridge.app.action.PAUSE"
        const val ACTION_CANCEL = "com.islandbridge.app.action.CANCEL"
        const val EXTRA_TRANSFER_ID = "transfer_id"

        internal fun resolveForegroundNotificationTransferId(
            activeTransferId: String?,
            requestedTransferId: String?,
        ): String? = activeTransferId ?: requestedTransferId

        internal fun shouldStopDrainLoop(outcome: TransferRunOutcome): Boolean = when (outcome) {
            is TransferRunOutcome.IDLE,
            is TransferRunOutcome.OFFLINE,
            is TransferRunOutcome.WAITING,
            -> true

            is TransferRunOutcome.COMPLETED,
            is TransferRunOutcome.FAILED,
            is TransferRunOutcome.PAUSED,
            -> false
        }

        fun start(context: Context, transferId: String? = null) {
            val intent = Intent(context, TransferForegroundService::class.java).apply {
                action = ACTION_START_NOW
                if (transferId != null) {
                    putExtra(EXTRA_TRANSFER_ID, transferId)
                }
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: SecurityException) {
                fallbackToWorker(context, transferId)
            } catch (e: IllegalStateException) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    Api31Helper.isForegroundServiceStartNotAllowed(e)
                ) {
                    fallbackToWorker(context, transferId)
                } else {
                    throw e
                }
            }
        }

        private fun fallbackToWorker(context: Context, transferId: String?) {
            val app = context.applicationContext as? IslandBridgeApp
            if (app != null && transferId != null) {
                app.appScope.launch {
                    app.prepareTransferForRetry(transferId)
                    TransferScheduler.enqueueImmediate(app)
                }
            } else {
                TransferScheduler.enqueueImmediate(context.applicationContext)
            }
        }
    }
}
