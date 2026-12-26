package com.islandbridge.app

import com.islandbridge.app.model.CHUNK_SIZE_BYTES
import com.islandbridge.app.model.DEFAULT_HTTPS_PORT
import com.islandbridge.app.model.DISCOVERY_UDP_PORT
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.DiscoveredHost
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.model.MIN_FREE_SPACE_MARGIN_BYTES
import com.islandbridge.app.model.PROTOCOL_VERSION
import com.islandbridge.app.model.QrPayload
import com.islandbridge.app.model.TransferState
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EdgeMirrorTest {

    @Test
    fun tabletSendingEdgeMirrorsAllFourLaptopEdges() {
        assertEquals(DeviceEdge.RIGHT, EdgeMirror.tabletSendingEdgeFor(DeviceEdge.LEFT))
        assertEquals(DeviceEdge.LEFT, EdgeMirror.tabletSendingEdgeFor(DeviceEdge.RIGHT))
        assertEquals(DeviceEdge.BOTTOM, EdgeMirror.tabletSendingEdgeFor(DeviceEdge.TOP))
        assertEquals(DeviceEdge.TOP, EdgeMirror.tabletSendingEdgeFor(DeviceEdge.BOTTOM))
    }

    @Test
    fun laptopEdgeForIsExactInverseRoundTrip() {
        for (edge in DeviceEdge.entries) {
            val tabletEdge = EdgeMirror.tabletSendingEdgeFor(edge)
            assertEquals(edge, EdgeMirror.laptopEdgeFor(tabletEdge))
            assertEquals(edge, EdgeMirror.tabletSendingEdgeFor(EdgeMirror.laptopEdgeFor(edge)))
        }
    }

    @Test
    fun deviceEdgeFromWireIsCaseInsensitiveAndTrimsWhitespace() {
        assertEquals(DeviceEdge.LEFT, DeviceEdge.fromWire("left"))
        assertEquals(DeviceEdge.RIGHT, DeviceEdge.fromWire("RIGHT"))
        assertEquals(DeviceEdge.TOP, DeviceEdge.fromWire("  Top "))
        assertEquals(DeviceEdge.BOTTOM, DeviceEdge.fromWire("bOtToM"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun deviceEdgeFromWireRejectsUnknownValue() {
        DeviceEdge.fromWire("center")
    }

    @Test
    fun describeDirectionFormatsHumanReadableMirroredHint() {
        assertEquals("Laptop Left → Drag Right edge", EdgeMirror.describeDirection(DeviceEdge.LEFT))
        assertEquals("Laptop Right → Drag Left edge", EdgeMirror.describeDirection(DeviceEdge.RIGHT))
        assertEquals("Laptop Top → Drag Bottom edge", EdgeMirror.describeDirection(DeviceEdge.TOP))
        assertEquals("Laptop Bottom → Drag Top edge", EdgeMirror.describeDirection(DeviceEdge.BOTTOM))
    }

    @Test
    fun qrPayloadDeserializesExactLaptopJsonShape() {
        val rawJson = """
            {
              "hostCandidates": ["192.168.1.42", "192.168.137.1"],
              "port": 47821,
              "pairingPin": "482910",
              "certFingerprintSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
              "laptopName": "ASHUTOSH-LAPTOP"
            }
        """.trimIndent()

        val payload = Json.decodeFromString<QrPayload>(rawJson)
        assertEquals(listOf("192.168.1.42", "192.168.137.1"), payload.hostCandidates)
        assertEquals(DEFAULT_HTTPS_PORT, payload.port)
        assertEquals("482910", payload.pairingPin)
        assertEquals(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            payload.certFingerprintSha256,
        )
        assertEquals("ASHUTOSH-LAPTOP", payload.laptopName)
    }

    @Test
    fun discoveredHostDefaultsProtocolVersionToOne() {
        val host = DiscoveredHost(
            host = "192.168.1.42",
            port = DEFAULT_HTTPS_PORT,
            laptopName = "ASHUTOSH-LAPTOP",
            fingerprintSha256 = "abcd",
        )
        assertEquals(PROTOCOL_VERSION, host.protocolVersion)
    }

    @Test
    fun wireConstantsAndTransferStatesMatchContract() {
        assertEquals(47821, DEFAULT_HTTPS_PORT)
        assertEquals(47822, DISCOVERY_UDP_PORT)
        assertEquals(1, PROTOCOL_VERSION)
        assertEquals(4 * 1024 * 1024, CHUNK_SIZE_BYTES)
        assertEquals(64L * 1024L * 1024L, MIN_FREE_SPACE_MARGIN_BYTES)
        assertTrue(
            TransferState.entries.map { it.name }.containsAll(
                listOf("QUEUED", "WAITING_DEST", "TRANSFERRING", "PAUSED", "COMPLETED", "FAILED"),
            ),
        )
    }
}
