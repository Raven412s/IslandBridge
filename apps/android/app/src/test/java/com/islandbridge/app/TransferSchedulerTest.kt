package com.islandbridge.app

import com.islandbridge.app.bg.TransferScheduler
import org.junit.Assert.assertEquals
import org.junit.Test

class TransferSchedulerTest {

    @Test
    fun computeBackoffDelayMs_matchesExpectedScheduleAndCap() {
        assertEquals(30_000L, TransferScheduler.computeBackoffDelayMs(0))
        assertEquals(120_000L, TransferScheduler.computeBackoffDelayMs(1))
        assertEquals(600_000L, TransferScheduler.computeBackoffDelayMs(2))
        assertEquals(1_800_000L, TransferScheduler.computeBackoffDelayMs(3))
        assertEquals(1_800_000L, TransferScheduler.computeBackoffDelayMs(4))
        assertEquals(1_800_000L, TransferScheduler.computeBackoffDelayMs(10))
    }

    @Test
    fun computeBackoffDelayMs_clampsNegativeAttemptsToZero() {
        assertEquals(30_000L, TransferScheduler.computeBackoffDelayMs(-1))
        assertEquals(30_000L, TransferScheduler.computeBackoffDelayMs(-100))
        assertEquals(30_000L, TransferScheduler.computeBackoffDelayMs(Int.MIN_VALUE))
    }

    @Test
    fun computeBackoffDelayMs_capsVeryLargeAttempts() {
        assertEquals(1_800_000L, TransferScheduler.computeBackoffDelayMs(Int.MAX_VALUE))
    }
}
