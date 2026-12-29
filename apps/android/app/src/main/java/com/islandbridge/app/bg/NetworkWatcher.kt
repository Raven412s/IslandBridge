package com.islandbridge.app.bg

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

internal class ReconnectTracker<T> {
    private val known = HashSet<T>()

    @Synchronized
    fun seed(initialNetworks: Iterable<T>) {
        known.clear()
        for (network in initialNetworks) {
            known.add(network)
        }
    }

    /** Returns true only when [network] transitions from absent/lost to available. */
    @Synchronized
    fun onAvailable(network: T): Boolean = known.add(network)

    @Synchronized
    fun onLost(network: T) {
        known.remove(network)
    }

    @Synchronized
    fun clear() {
        known.clear()
    }
}

class NetworkWatcher(
    context: Context,
    private val isPaired: () -> Boolean,
    private val hasPending: suspend () -> Boolean,
    private val onReconnect: suspend () -> Unit,
    private val debounceMs: Long = DEFAULT_DEBOUNCE_MS,
) {
    private val appContext = context.applicationContext
    private val connectivityManager =
        appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val registered = AtomicBoolean(false)
    private val tracker = ReconnectTracker<Long>()
    private val debounceLock = Any()
    private var pendingJob: Job? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (tracker.onAvailable(network.networkHandle)) {
                scheduleCheck()
            }
        }

        override fun onLost(network: Network) {
            tracker.onLost(network.networkHandle)
        }
    }

    fun start() {
        val cm = connectivityManager ?: return
        if (!registered.compareAndSet(false, true)) return
        // Seed already-connected networks before registering so Android's initial
        // onAvailable burst does not trigger reconnect and bypass active backoff.
        tracker.seed(collectMatchingNetworkHandles(cm))
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .build()
        try {
            cm.registerNetworkCallback(request, callback)
        } catch (_: SecurityException) {
            tracker.clear()
            registered.set(false)
        } catch (_: RuntimeException) {
            tracker.clear()
            registered.set(false)
        }
    }

    fun stop() {
        synchronized(debounceLock) {
            pendingJob?.cancel()
            pendingJob = null
        }
        val cm = connectivityManager ?: return
        if (!registered.compareAndSet(true, false)) return
        tracker.clear()
        try {
            cm.unregisterNetworkCallback(callback)
        } catch (_: IllegalArgumentException) {
            // Already unregistered.
        }
    }

    private fun collectMatchingNetworkHandles(cm: ConnectivityManager): Set<Long> {
        val handles = HashSet<Long>()
        try {
            cm.activeNetwork?.let { network ->
                if (matchesTrackedTransport(cm, network)) {
                    handles.add(network.networkHandle)
                }
            }
            @Suppress("DEPRECATION")
            for (network in cm.allNetworks) {
                if (matchesTrackedTransport(cm, network)) {
                    handles.add(network.networkHandle)
                }
            }
        } catch (_: SecurityException) {
            // Fall back to whatever could be inspected.
        } catch (_: RuntimeException) {
            // Best-effort seeding.
        }
        return handles
    }

    private fun matchesTrackedTransport(cm: ConnectivityManager, network: Network): Boolean {
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    }

    private fun scheduleCheck() {
        synchronized(debounceLock) {
            pendingJob?.cancel()
            pendingJob = scope.launch {
                delay(debounceMs)
                if (!isPaired()) return@launch
                if (!hasPending()) return@launch
                onReconnect()
            }
        }
    }

    companion object {
        const val DEFAULT_DEBOUNCE_MS = 1500L
    }
}
