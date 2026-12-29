package com.islandbridge.app.net

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import com.islandbridge.app.model.DISCOVERY_UDP_PORT
import com.islandbridge.app.model.DiscoveredHost
import com.islandbridge.app.model.PROTOCOL_VERSION
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.Closeable
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean

@Serializable
private data class UdpBeaconDto(
    val type: String,
    val laptopName: String,
    val port: Int,
    val fingerprintSha256: String,
    val protocolVersion: Int = PROTOCOL_VERSION,
)

class DiscoveryClient(private val context: Context? = null) {

    suspend fun sendUdpDiscover(
        timeoutMs: Long = 1500,
        port: Int = DISCOVERY_UDP_PORT,
    ): List<DiscoveredHost> = withContext(Dispatchers.IO) {
        if (timeoutMs <= 0L || port !in 1..65535) {
            return@withContext emptyList()
        }
        val queryBytes = DISCOVER_QUERY.toByteArray(Charsets.UTF_8)
        val targets = collectBroadcastAddresses()
        val foundByKey = LinkedHashMap<String, DiscoveredHost>()
        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 200
            }
            for (target in targets) {
                try {
                    val packet = DatagramPacket(queryBytes, queryBytes.size, target, port)
                    socket.send(packet)
                } catch (_: IOException) {
                    // Best-effort per interface broadcast; continue trying other addresses.
                }
            }

            val deadlineNs = System.nanoTime() + timeoutMs * 1_000_000L
            val recvBuffer = ByteArray(4096)
            while (currentCoroutineContext().isActive && System.nanoTime() < deadlineNs) {
                val packet = DatagramPacket(recvBuffer, recvBuffer.size)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                } catch (_: IOException) {
                    break
                }
                val senderHost = packet.address?.hostAddress.orEmpty()
                val rawJson = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                val parsed = parseUdpBeacon(rawJson, senderHost) ?: continue
                val key = "${parsed.fingerprintSha256}:${parsed.host}:${parsed.port}"
                foundByKey[key] = parsed
            }
        } catch (_: IOException) {
            // Network/socket unavailable; return whatever was discovered.
        } finally {
            socket?.close()
        }
        foundByKey.values.toList()
    }

    fun startNsdDiscovery(onFound: (DiscoveredHost) -> Unit): Closeable {
        val ctx = context ?: return Closeable {}
        val nsdManager = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager
            ?: return Closeable {}
        val wifiManager = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val multicastLock = try {
            wifiManager?.createMulticastLock("islandbridge-nsd")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
            null
        }

        val closed = AtomicBoolean(false)
        val resolveLock = Any()
        val pendingResolves = ArrayDeque<NsdServiceInfo>()
        var resolving = false

        lateinit var startNextResolve: () -> Unit

        fun finishCurrentResolve() {
            synchronized(resolveLock) {
                resolving = false
            }
            if (!closed.get()) {
                startNextResolve()
            }
        }

        startNextResolve = {
            val next = synchronized(resolveLock) {
                if (closed.get() || resolving) {
                    null
                } else {
                    val item = pendingResolves.pollFirst()
                    if (item != null) {
                        resolving = true
                    }
                    item
                }
            }
            if (next != null) {
                try {
                    @Suppress("DEPRECATION")
                    nsdManager.resolveService(
                        next,
                        object : NsdManager.ResolveListener {
                            override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                                finishCurrentResolve()
                            }

                            override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                                try {
                                    if (!closed.get()) {
                                        @Suppress("DEPRECATION")
                                        val resolvedHost = serviceInfo.host?.hostAddress
                                        val host = parseNsdAttributes(
                                            attributes = serviceInfo.attributes,
                                            fallbackHost = resolvedHost,
                                            fallbackPort = serviceInfo.port,
                                            fallbackName = serviceInfo.serviceName,
                                        )
                                        if (host != null) {
                                            onFound(host)
                                        }
                                    }
                                } finally {
                                    finishCurrentResolve()
                                }
                            }
                        },
                    )
                } catch (_: Exception) {
                    finishCurrentResolve()
                }
            }
        }

        val discoveryListener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            override fun onDiscoveryStarted(serviceType: String) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onServiceLost(serviceInfo: NsdServiceInfo) = Unit

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (closed.get()) return
                synchronized(resolveLock) {
                    pendingResolves.addLast(serviceInfo)
                }
                startNextResolve()
            }
        }

        val registered = try {
            nsdManager.discoverServices(NSD_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discoveryListener)
            true
        } catch (_: Exception) {
            false
        }

        return Closeable {
            if (!closed.compareAndSet(false, true)) return@Closeable
            synchronized(resolveLock) {
                pendingResolves.clear()
            }
            if (registered) {
                try {
                    nsdManager.stopServiceDiscovery(discoveryListener)
                } catch (_: IllegalArgumentException) {
                    // Already stopped or failed to register.
                }
            }
            try {
                if (multicastLock?.isHeld == true) {
                    multicastLock.release()
                }
            } catch (_: Exception) {
                // Ignore lock release failure.
            }
        }
    }

    private fun collectBroadcastAddresses(): List<InetAddress> {
        val result = LinkedHashSet<InetAddress>()
        try {
            result.add(InetAddress.getByName("255.255.255.255"))
        } catch (_: IOException) {
            // Ignore.
        }
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return result.toList()
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (addr in iface.interfaceAddresses) {
                    if (addr.address is Inet4Address && addr.broadcast != null) {
                        result.add(addr.broadcast)
                    }
                }
            }
        } catch (_: IOException) {
            // Fall back to global broadcast.
        }
        return result.toList()
    }

    companion object {
        const val DISCOVER_QUERY = "ISLANDBRIDGE_DISCOVER_V1"
        const val BEACON_TYPE = "ISLANDBRIDGE_BEACON_V1"
        const val NSD_SERVICE_TYPE = "_islandbridge._tcp."

        private val json = Json { ignoreUnknownKeys = true }

        fun parseUdpBeacon(rawJson: String, senderHost: String): DiscoveredHost? {
            val cleanHost = senderHost.trim()
            if (cleanHost.isEmpty()) return null
            val dto = try {
                json.decodeFromString<UdpBeaconDto>(rawJson)
            } catch (_: Exception) {
                return null
            }
            if (dto.type != BEACON_TYPE) return null
            if (dto.port !in 1..65535) return null
            val cleanName = dto.laptopName.trim()
            if (cleanName.isEmpty()) return null
            val normalizedFp = try {
                TlsPinning.normalizeFingerprint(dto.fingerprintSha256)
            } catch (_: IllegalArgumentException) {
                return null
            }
            return DiscoveredHost(
                host = cleanHost,
                port = dto.port,
                laptopName = cleanName,
                fingerprintSha256 = normalizedFp,
                protocolVersion = dto.protocolVersion,
            )
        }

        internal fun parseNsdAttributes(
            attributes: Map<String, ByteArray?>?,
            fallbackHost: String?,
            fallbackPort: Int,
            fallbackName: String?,
        ): DiscoveredHost? {
            val cleanHost = fallbackHost?.trim().orEmpty()
            if (cleanHost.isEmpty()) return null
            val rawFp = attributes?.get("fp")?.toString(Charsets.UTF_8) ?: return null
            val normalizedFp = try {
                TlsPinning.normalizeFingerprint(rawFp)
            } catch (_: IllegalArgumentException) {
                return null
            }
            val port = attributes["port"]?.toString(Charsets.UTF_8)?.trim()?.toIntOrNull()
                ?: fallbackPort
            if (port !in 1..65535) return null
            val name = attributes["name"]?.toString(Charsets.UTF_8)?.trim()?.takeIf { it.isNotEmpty() }
                ?: fallbackName?.trim()?.takeIf { it.isNotEmpty() }
                ?: return null
            val version = attributes["v"]?.toString(Charsets.UTF_8)?.trim()?.toIntOrNull()
                ?: PROTOCOL_VERSION
            return DiscoveredHost(
                host = cleanHost,
                port = port,
                laptopName = name,
                fingerprintSha256 = normalizedFp,
                protocolVersion = version,
            )
        }

        suspend fun probeHostCandidates(
            hosts: List<String>,
            port: Int,
            fingerprintHex: String,
            token: String?,
            clientFactory: (String, Int, String) -> IslandApiClient = { host, p, fp ->
                IslandApiClient.forHost(host, p, fp) { token }
            },
        ): DiscoveredHost? {
            if (port !in 1..65535) return null
            val normalizedFp = try {
                TlsPinning.normalizeFingerprint(fingerprintHex)
            } catch (_: IllegalArgumentException) {
                return null
            }
            val candidates = hosts.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            if (candidates.isEmpty()) return null

            return coroutineScope {
                val results = Channel<DiscoveredHost?>(Channel.UNLIMITED)
                val jobs = candidates.map { candidateHost ->
                    launch(Dispatchers.IO) {
                        val matched = try {
                            val api = clientFactory(candidateHost, port, normalizedFp)
                            val status = api.status()
                            DiscoveredHost(
                                host = candidateHost,
                                port = port,
                                laptopName = status.laptopName,
                                fingerprintSha256 = normalizedFp,
                                protocolVersion = status.protocolVersion,
                            )
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: ApiException) {
                            // Before pairing (no token), a 401 from /api/status still proves the
                            // pinned TLS endpoint responded as IslandBridge.
                            if (e.statusCode == 401 && token.isNullOrBlank()) {
                                DiscoveredHost(
                                    host = candidateHost,
                                    port = port,
                                    laptopName = "",
                                    fingerprintSha256 = normalizedFp,
                                    protocolVersion = PROTOCOL_VERSION,
                                )
                            } else {
                                null
                            }
                        } catch (_: Exception) {
                            null
                        }
                        results.trySend(matched)
                    }
                }

                var winner: DiscoveredHost? = null
                repeat(candidates.size) {
                    val item = results.receive()
                    if (item != null) {
                        winner = item
                        jobs.forEach { it.cancel() }
                        return@coroutineScope winner
                    }
                }
                winner
            }
        }
    }
}
