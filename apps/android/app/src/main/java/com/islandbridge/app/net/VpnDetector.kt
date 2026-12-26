package com.islandbridge.app.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

object VpnDetector {

    fun isVpnActive(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        return try {
            val activeHasVpn = cm.activeNetwork
                ?.let { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) } == true
            if (activeHasVpn) {
                return true
            }
            @Suppress("DEPRECATION")
            cm.allNetworks.any { network ->
                cm.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
            }
        } catch (_: SecurityException) {
            false
        }
    }
}
