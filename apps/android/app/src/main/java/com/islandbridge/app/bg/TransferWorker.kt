package com.islandbridge.app.bg

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.transfer.TransferRunOutcome
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class TransferWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val app = applicationContext as IslandBridgeApp
        TransferNotifications.ensureChannels(app)
        if (app.pairStore.getPairing() == null) {
            return@withContext Result.success()
        }

        val fromRetry = inputData.getBoolean(KEY_FROM_RETRY, false)
        try {
            val outcome = app.withTransferMutex {
                app.transferEngine.processNextPending()
            }
            when (outcome) {
                is TransferRunOutcome.IDLE -> Result.success()

                is TransferRunOutcome.COMPLETED -> {
                    TransferNotifications.showCompleted(app, outcome.fileCount, outcome.totalBytes)
                    if (app.hasReadyPendingTransfer()) {
                        TransferScheduler.enqueueFollowUp(app)
                    }
                    Result.success()
                }

                is TransferRunOutcome.OFFLINE -> {
                    app.handleOfflineOutcome(
                        transferId = outcome.transferId,
                        reason = outcome.reason,
                        fromRetryWorker = fromRetry,
                    )
                    Result.success()
                }

                is TransferRunOutcome.FAILED -> {
                    app.handleFailedOutcome(outcome.transferId, outcome.reason)
                    if (shouldEnqueueFollowUp(outcome) && app.hasReadyPendingTransfer()) {
                        TransferScheduler.enqueueFollowUp(app)
                    }
                    Result.success()
                }

                is TransferRunOutcome.PAUSED -> {
                    TransferNotifications.cancelProgress(app)
                    if (shouldEnqueueFollowUp(outcome) && app.hasReadyPendingTransfer()) {
                        TransferScheduler.enqueueFollowUp(app)
                    }
                    Result.success()
                }

                is TransferRunOutcome.WAITING -> Result.success()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.retry()
        }
    }

    companion object {
        const val KEY_FROM_RETRY = "from_retry"

        internal fun shouldEnqueueFollowUp(outcome: TransferRunOutcome): Boolean = when (outcome) {
            is TransferRunOutcome.COMPLETED,
            is TransferRunOutcome.FAILED,
            is TransferRunOutcome.PAUSED,
            -> true

            is TransferRunOutcome.IDLE,
            is TransferRunOutcome.OFFLINE,
            is TransferRunOutcome.WAITING,
            -> false
        }
    }
}
