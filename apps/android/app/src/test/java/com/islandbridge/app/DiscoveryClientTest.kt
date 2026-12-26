package com.islandbridge.app

import com.islandbridge.app.model.DEFAULT_HTTPS_PORT
import com.islandbridge.app.net.DiscoveryClient
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.net.TlsPinning
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class DiscoveryClientTest {

    private val validFp = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

    @Test
    fun parseUdpBeaconAcceptsValidPayloadAndNormalizesFingerprint() {
        val raw = """
            {
              "type": "ISLANDBRIDGE_BEACON_V1",
              "laptopName": "  ASHUTOSH-LAPTOP  ",
              "port": 47821,
              "fingerprintSha256": "${validFp.chunked(2).joinToString(":").uppercase()}",
              "protocolVersion": 1
            }
        """.trimIndent()

        val host = DiscoveryClient.parseUdpBeacon(raw, "192.168.1.42")
        assertNotNull(host)
        assertEquals("192.168.1.42", host!!.host)
        assertEquals(DEFAULT_HTTPS_PORT, host.port)
        assertEquals("ASHUTOSH-LAPTOP", host.laptopName)
        assertEquals(validFp, host.fingerprintSha256)
        assertEquals(1, host.protocolVersion)
    }

    @Test
    fun parseUdpBeaconRejectsWrongTypeBadFingerprintBadPortAndMalformedJson() {
        assertNull(
            DiscoveryClient.parseUdpBeacon(
                """{"type":"OTHER","laptopName":"PC","port":47821,"fingerprintSha256":"$validFp"}""",
                "192.168.1.42",
            ),
        )
        assertNull(
            DiscoveryClient.parseUdpBeacon(
                """{"type":"ISLANDBRIDGE_BEACON_V1","laptopName":"PC","port":47821,"fingerprintSha256":"short"}""",
                "192.168.1.42",
            ),
        )
        assertNull(
            DiscoveryClient.parseUdpBeacon(
                """{"type":"ISLANDBRIDGE_BEACON_V1","laptopName":"PC","port":70000,"fingerprintSha256":"$validFp"}""",
                "192.168.1.42",
            ),
        )
        assertNull(
            DiscoveryClient.parseUdpBeacon(
                """{"type":"ISLANDBRIDGE_BEACON_V1","laptopName":"PC","port":0,"fingerprintSha256":"$validFp"}""",
                "192.168.1.42",
            ),
        )
        assertNull(DiscoveryClient.parseUdpBeacon("not-json", "192.168.1.42"))
        assertNull(
            DiscoveryClient.parseUdpBeacon(
                """{"type":"ISLANDBRIDGE_BEACON_V1","laptopName":"PC","port":47821,"fingerprintSha256":"$validFp"}""",
                "   ",
            ),
        )
    }

    @Test
    fun probeHostCandidatesFallsBackToWorkingHostAndRejectsWrongCert() = runTest {
        val goodCert = HeldCertificate.Builder()
            .commonName("good-laptop")
            .addSubjectAlternativeName("127.0.0.1")
            .build()
        val badCert = HeldCertificate.Builder()
            .commonName("evil-laptop")
            .addSubjectAlternativeName("127.0.0.1")
            .build()
        val goodFp = TlsPinning.computeLeafFingerprintSha256(goodCert.certificate)

        val goodServer = MockWebServer()
        val goodServerCerts = HandshakeCertificates.Builder().heldCertificate(goodCert).build()
        goodServer.useHttps(goodServerCerts.sslSocketFactory(), false)
        goodServer.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"laptopName":"REAL-PC","assignedEdge":"right","protocolVersion":1,"serverPort":47821}"""),
        )
        goodServer.start()

        val evilServer = MockWebServer()
        val evilServerCerts = HandshakeCertificates.Builder().heldCertificate(badCert).build()
        evilServer.useHttps(evilServerCerts.sslSocketFactory(), false)
        evilServer.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"laptopName":"EVIL-PC","assignedEdge":"right","protocolVersion":1,"serverPort":47821}"""),
        )
        evilServer.start()

        val deadServer = MockWebServer()
        deadServer.start()
        val deadPort = deadServer.port
        deadServer.shutdown()

        try {
            val portMap = mapOf(
                "dead.local" to deadPort,
                "evil.local" to evilServer.port,
                "good.local" to goodServer.port,
            )

            val found = DiscoveryClient.probeHostCandidates(
                hosts = listOf("dead.local", "evil.local", "good.local"),
                port = DEFAULT_HTTPS_PORT,
                fingerprintHex = goodFp,
                token = "tok-123",
                clientFactory = { host, _, fp ->
                    val client = TlsPinning.buildPinnedClient(fp, connectTimeoutMs = 1500, readTimeoutMs = 1500)
                    IslandApiClient(client, "https://127.0.0.1:${portMap.getValue(host)}") { "tok-123" }
                },
            )
            assertNotNull(found)
            assertEquals("good.local", found!!.host)
            assertEquals("REAL-PC", found.laptopName)
            assertEquals(goodFp, found.fingerprintSha256)

            val noneFound = DiscoveryClient.probeHostCandidates(
                hosts = listOf("dead.local", "evil.local"),
                port = DEFAULT_HTTPS_PORT,
                fingerprintHex = goodFp,
                token = "tok-123",
                clientFactory = { host, _, fp ->
                    val client = TlsPinning.buildPinnedClient(fp, connectTimeoutMs = 1500, readTimeoutMs = 1500)
                    IslandApiClient(client, "https://127.0.0.1:${portMap.getValue(host)}") { "tok-123" }
                },
            )
            assertNull(noneFound)
        } finally {
            goodServer.shutdown()
            evilServer.shutdown()
        }
    }
}
