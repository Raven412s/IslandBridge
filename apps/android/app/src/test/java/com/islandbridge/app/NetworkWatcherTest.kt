package com.islandbridge.app

import com.islandbridge.app.bg.ReconnectTracker
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkWatcherTest {

    @Test
    fun alreadyConnectedNetworksOnColdStart_doNotTriggerReconnect() {
        val tracker = ReconnectTracker<Long>()
        tracker.seed(listOf(100L, 101L))

        assertFalse(tracker.onAvailable(100L))
        assertFalse(tracker.onAvailable(101L))
        // Repeated callback for the same active network stays suppressed.
        assertFalse(tracker.onAvailable(100L))
    }

    @Test
    fun lostThenAvailable_triggersReconnect() {
        val tracker = ReconnectTracker<Long>()
        tracker.seed(listOf(100L))

        assertFalse(tracker.onAvailable(100L))
        tracker.onLost(100L)
        assertTrue(tracker.onAvailable(100L))
        // Once re-added, duplicate callback without another loss does not re-trigger.
        assertFalse(tracker.onAvailable(100L))
    }

    @Test
    fun newNetworkAppearingAfterStart_triggersReconnect() {
        val tracker = ReconnectTracker<Long>()
        tracker.seed(listOf(100L))

        // Hotspot or secondary interface appearing after start is genuinely new.
        assertTrue(tracker.onAvailable(200L))
        assertFalse(tracker.onAvailable(200L))
    }

    @Test
    fun coldStartWithNoNetworks_firstAvailableTriggersReconnect() {
        val tracker = ReconnectTracker<Long>()
        tracker.seed(emptyList())

        assertTrue(tracker.onAvailable(300L))
        assertFalse(tracker.onAvailable(300L))
    }

    @Test
    fun clearAndReseed_ignoresNetworksConnectedAtRestart() {
        val tracker = ReconnectTracker<Long>()
        tracker.seed(listOf(100L))
        tracker.clear()
        tracker.seed(listOf(200L))

        assertFalse(tracker.onAvailable(200L))
        assertTrue(tracker.onAvailable(100L))
    }
}
