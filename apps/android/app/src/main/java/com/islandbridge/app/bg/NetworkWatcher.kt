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
    private val debounceLock = Any()
    private var pendingJob: Job? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            scheduleCheck()
        }
    }

    fun start() {
        val cm = connectivityManager ?: return
        if (!registered.compareAndSet(false, true)) return
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .build()
        try {
            cm.registerNetworkCallback(request, callback)
        } catch (_: SecurityException) {
            registered.set(false)
        } catch (_: RuntimeException) {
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
        try {
            cm.unregisterNetworkCallback(callback)
        } catch (_: IllegalArgumentException) {
            // Already unregistered.
        }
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
