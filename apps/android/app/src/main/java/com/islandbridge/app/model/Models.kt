package com.islandbridge.app.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

const val DEFAULT_HTTPS_PORT = 47821
const val DISCOVERY_UDP_PORT = 47822
const val PROTOCOL_VERSION = 1
const val CHUNK_SIZE_BYTES = 4 * 1024 * 1024
const val MIN_FREE_SPACE_MARGIN_BYTES = 64L * 1024L * 1024L

@Serializable
enum class DeviceEdge(val wireName: String) {
    @SerialName("left")
    LEFT("left"),

    @SerialName("right")
    RIGHT("right"),

    @SerialName("top")
    TOP("top"),

    @SerialName("bottom")
    BOTTOM("bottom");

    companion object {
        fun fromWire(value: String): DeviceEdge {
            val normalized = value.trim().lowercase()
            return entries.firstOrNull { it.wireName == normalized }
                ?: throw IllegalArgumentException("Unknown DeviceEdge wire value: '$value'")
        }
    }
}

enum class TransferState {
    QUEUED,
    WAITING_DEST,
    TRANSFERRING,
    PAUSED,
    COMPLETED,
    FAILED,
}

@Serializable
data class QrPayload(
    val hostCandidates: List<String>,
    val port: Int,
    val pairingPin: String,
    val certFingerprintSha256: String,
    val laptopName: String,
)

@Serializable
data class DiscoveredHost(
    val host: String,
    val port: Int,
    val laptopName: String,
    val fingerprintSha256: String,
    val protocolVersion: Int = PROTOCOL_VERSION,
)
