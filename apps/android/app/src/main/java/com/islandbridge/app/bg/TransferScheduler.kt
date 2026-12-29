package com.islandbridge.app.bg

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

object TransferScheduler {
    const val UNIQUE_WORK_IMMEDIATE = "islandbridge_transfer_immediate"
    const val UNIQUE_WORK_RETRY = "islandbridge_transfer_retry"
    const val TAG_TRANSFER_WORK = "islandbridge_transfer"

    const val BACKOFF_CAP_MS = 1_800_000L

    private val BACKOFF_SCHEDULE_MS = longArrayOf(
        30_000L,    // attempt 0: 30s
        120_000L,   // attempt 1: 2m
        600_000L,   // attempt 2: 10m
        BACKOFF_CAP_MS, // attempt 3+: 30m cap
    )

    fun computeBackoffDelayMs(attempt: Int): Long {
        val index = attempt.coerceAtLeast(0).coerceAtMost(BACKOFF_SCHEDULE_MS.lastIndex)
        return BACKOFF_SCHEDULE_MS[index]
    }

    fun enqueueImmediate(context: Context) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        workManager.cancelUniqueWork(UNIQUE_WORK_RETRY)
        val request = OneTimeWorkRequestBuilder<TransferWorker>()
            .setConstraints(connectedConstraints())
            .addTag(TAG_TRANSFER_WORK)
            .setInputData(workDataOf(TransferWorker.KEY_FROM_RETRY to false))
            .build()
        workManager.enqueueUniqueWork(
            UNIQUE_WORK_IMMEDIATE,
            ExistingWorkPolicy.KEEP,
            request,
        )
    }

    internal fun enqueueFollowUp(context: Context) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        val request = OneTimeWorkRequestBuilder<TransferWorker>()
            .setConstraints(connectedConstraints())
            .addTag(TAG_TRANSFER_WORK)
            .setInputData(workDataOf(TransferWorker.KEY_FROM_RETRY to false))
            .build()
        workManager.enqueueUniqueWork(
            UNIQUE_WORK_IMMEDIATE,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            request,
        )
    }

    fun scheduleRetry(
        context: Context,
        attempt: Int,
        fromRetryWorker: Boolean = false,
    ) {
        val delayMs = computeBackoffDelayMs(attempt)
        val workManager = WorkManager.getInstance(context.applicationContext)
        val request = OneTimeWorkRequestBuilder<TransferWorker>()
            .setConstraints(connectedConstraints())
            .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
            .addTag(TAG_TRANSFER_WORK)
            .setInputData(workDataOf(TransferWorker.KEY_FROM_RETRY to true))
            .build()
        val policy = if (fromRetryWorker) {
            ExistingWorkPolicy.APPEND_OR_REPLACE
        } else {
            ExistingWorkPolicy.REPLACE
        }
        workManager.enqueueUniqueWork(
            UNIQUE_WORK_RETRY,
            policy,
            request,
        )
    }

    fun cancelAll(context: Context) {
        val workManager = WorkManager.getInstance(context.applicationContext)
        workManager.cancelUniqueWork(UNIQUE_WORK_IMMEDIATE)
        workManager.cancelUniqueWork(UNIQUE_WORK_RETRY)
        workManager.cancelAllWorkByTag(TAG_TRANSFER_WORK)
    }

    private fun connectedConstraints(): Constraints =
        Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
}
