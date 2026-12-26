package com.islandbridge.app

import com.islandbridge.app.bg.TransferForegroundService
import com.islandbridge.app.bg.TransferWorker
import com.islandbridge.app.transfer.TransferRunOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TransferBackgroundPolicyTest {

    @Test
    fun foregroundDrainLoop_continuesAfterPausedFailedCompletedAndStopsOnIdleOfflineWaiting() {
        assertFalse(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.COMPLETED("tx-1", 1, 10L)))
        assertFalse(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.PAUSED("tx-1")))
        assertFalse(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.FAILED("tx-1", "boom")))

        assertTrue(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.IDLE))
        assertTrue(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.OFFLINE("tx-1", "offline")))
        assertTrue(TransferForegroundService.shouldStopDrainLoop(TransferRunOutcome.WAITING("tx-1")))
    }

    @Test
    fun workerFollowUp_enqueuesAfterCompletedFailedAndPausedOnly() {
        assertTrue(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.COMPLETED("tx-1", 1, 10L)))
        assertTrue(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.FAILED("tx-1", "boom")))
        assertTrue(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.PAUSED("tx-1")))

        assertFalse(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.IDLE))
        assertFalse(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.OFFLINE("tx-1", "offline")))
        assertFalse(TransferWorker.shouldEnqueueFollowUp(TransferRunOutcome.WAITING("tx-1")))
    }

    @Test
    fun resolveForegroundNotificationTransferId_preservesActiveTransferOverNewlyEnqueuedOne() {
        assertEquals(
            "tx-active",
            TransferForegroundService.resolveForegroundNotificationTransferId(
                activeTransferId = "tx-active",
                requestedTransferId = "tx-newly-queued",
            ),
        )
        assertEquals(
            "tx-newly-queued",
            TransferForegroundService.resolveForegroundNotificationTransferId(
                activeTransferId = null,
                requestedTransferId = "tx-newly-queued",
            ),
        )
        assertNull(
            TransferForegroundService.resolveForegroundNotificationTransferId(
                activeTransferId = null,
                requestedTransferId = null,
            ),
        )
    }
}
