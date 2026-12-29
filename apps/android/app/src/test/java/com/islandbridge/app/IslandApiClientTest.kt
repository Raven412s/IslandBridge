package com.islandbridge.app

import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.net.ApiException
import com.islandbridge.app.net.CompleteFileDto
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.net.LanWsEvent
import com.islandbridge.app.net.TlsPinning
import com.islandbridge.app.net.TransferOfferFileDto
import com.islandbridge.app.net.TransferOfferRequestDto
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

class IslandApiClientTest {

    private lateinit var server: MockWebServer
    private lateinit var api: IslandApiClient
    private var token: String? = "tok-123"

    @Before
    fun setUp() {
        val heldCert = HeldCertificate.Builder()
            .commonName("islandbridge-test")
            .addSubjectAlternativeName("127.0.0.1")
            .addSubjectAlternativeName("localhost")
            .build()
        val serverCerts = HandshakeCertificates.Builder()
            .heldCertificate(heldCert)
            .build()
        server = MockWebServer()
        server.useHttps(serverCerts.sslSocketFactory(), false)
        server.start()

        val fingerprint = TlsPinning.computeLeafFingerprintSha256(heldCert.certificate)
        val pinnedClient = TlsPinning.buildPinnedClient(fingerprint)
        val baseUrl = "https://127.0.0.1:${server.port}"
        api = IslandApiClient(pinnedClient, baseUrl) { token }
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun pairHandles200And401And429WithRetryAfter() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{"deviceId":"dev-1","token":"secret-tok","assignedEdge":"left","laptopName":"DEV-PC","protocolVersion":1}""",
                ),
        )
        val paired = api.pair("482910", "Galaxy Tab A9")
        assertEquals("dev-1", paired.deviceId)
        assertEquals("secret-tok", paired.token)
        assertEquals(DeviceEdge.LEFT, paired.assignedEdge)
        assertEquals("DEV-PC", paired.laptopName)
        assertEquals(1, paired.protocolVersion)

        val pairReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", pairReq.method)
        assertEquals("/api/pair", pairReq.path)
        assertTrue(pairReq.body.readUtf8().contains(""""deviceType":"tablet""""))

        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Invalid pairing PIN"}"""))
        try {
            api.pair("000000", "Galaxy Tab A9")
            fail("Expected ApiException for 401")
        } catch (e: ApiException) {
            assertEquals(401, e.statusCode)
            assertNull(e.retryAfterSeconds)
            assertTrue(e.message!!.contains("Invalid pairing PIN"))
        }
        server.takeRequest(5, TimeUnit.SECONDS)

        server.enqueue(
            MockResponse()
                .setResponseCode(429)
                .setHeader("Retry-After", "30")
                .setBody("""{"error":"Too many failed pairing attempts"}"""),
        )
        try {
            api.pair("000000", "Galaxy Tab A9")
            fail("Expected ApiException for 429")
        } catch (e: ApiException) {
            assertEquals(429, e.statusCode)
            assertEquals(30L, e.retryAfterSeconds)
        }
    }

    @Test
    fun statusSendsBearerTokenAndParsesResponse() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"laptopName":"WORK-PC","assignedEdge":"right","protocolVersion":1,"serverPort":47821}"""),
        )
        val status = api.status()
        assertEquals("WORK-PC", status.laptopName)
        assertEquals(DeviceEdge.RIGHT, status.assignedEdge)
        assertEquals(1, status.protocolVersion)
        assertEquals(47821, status.serverPort)

        val req = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("GET", req.method)
        assertEquals("/api/status", req.path)
        assertEquals("Bearer tok-123", req.getHeader("Authorization"))
    }

    @Test
    fun offerAccepts201OmitsNullSha256AndParsesResumeOffsets() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{"transferId":"tx-1","status":"ACCEPTED","destFreeBytes":999999999,"resumeOffsets":{"f1":4194304}}""",
                ),
        )
        val offerReq = TransferOfferRequestDto(
            transferId = "tx-1",
            clientCreatedAt = "2026-12-26T10:00:00Z",
            files = listOf(
                TransferOfferFileDto(
                    fileId = "f1",
                    relativePath = "DCIM/video.mp4",
                    sizeBytes = 10_000_000L,
                    mimeType = "video/mp4",
                    sha256 = null,
                ),
            ),
            totalBytes = 10_000_000L,
        )
        val res = api.offer(offerReq)
        assertEquals("tx-1", res.transferId)
        assertEquals("ACCEPTED", res.status)
        assertEquals(999999999L, res.destFreeBytes)
        assertEquals(mapOf("f1" to 4194304L), res.resumeOffsets)

        val recorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", recorded.method)
        assertEquals("/api/transfers/offer", recorded.path)
        assertEquals("Bearer tok-123", recorded.getHeader("Authorization"))
        val sentBody = recorded.body.readUtf8()
        assertFalse("sha256 should be omitted when null, sent: $sentBody", sentBody.contains("sha256"))
    }

    @Test
    fun headFileParsesHeadersAndReturnsNullOn404() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("X-Bytes-Received", "1048576")
                .setHeader("X-File-Size", "5242880"),
        )
        val head = api.headFile("tx 1/a", "file 2")
        assertEquals(1048576L, head?.bytesReceived)
        assertEquals(5242880L, head?.fileSize)

        val recorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("HEAD", recorded.method)
        assertEquals("/api/transfers/tx%201%2Fa/files/file%202", recorded.path)

        server.enqueue(MockResponse().setResponseCode(404))
        assertNull(api.headFile("tx-missing", "f-missing"))
    }

    @Test
    fun putChunkSendsExactContentRangeLengthAndUrlEncodedPath() = runTest {
        val chunkBytes = "hello-chunk-data".toByteArray(Charsets.UTF_8)
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"bytesReceived":26}"""))

        val result = api.putChunk(
            transferId = "tx/one",
            fileId = "f 1",
            offset = 10L,
            totalSize = 100L,
            contentLength = chunkBytes.size.toLong(),
        ) { sink ->
            sink.write(chunkBytes)
        }
        assertEquals(26L, result.bytesReceived)

        val recorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PUT", recorded.method)
        assertEquals("/api/transfers/tx%2Fone/files/f%201", recorded.path)
        assertEquals("bytes 10-25/100", recorded.getHeader("Content-Range"))
        assertEquals(chunkBytes.size.toString(), recorded.getHeader("Content-Length"))
        assertEquals("hello-chunk-data", recorded.body.readUtf8())
    }

    @Test
    fun putChunkSupportsZeroByteFileWithEmptyContentRange() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"bytesReceived":0}"""))

        val result = api.putChunk(
            transferId = "tx-zero",
            fileId = "empty",
            offset = 0L,
            totalSize = 0L,
            contentLength = 0L,
        ) { _ -> }
        assertEquals(0L, result.bytesReceived)

        val recorded = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("PUT", recorded.method)
        assertEquals("bytes */0", recorded.getHeader("Content-Range"))
        assertEquals("0", recorded.getHeader("Content-Length"))
        assertEquals(0L, recorded.bodySize)
    }

    @Test
    fun completeAndCancelHitExpectedEndpoints() = runTest {
        val sha = "a".repeat(64)
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"id":"tx-1","status":"COMPLETED"}"""))
        val completedJson = api.complete("tx-1", listOf(CompleteFileDto("f1", sha)))
        assertTrue(completedJson.contains("COMPLETED"))

        val completeReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", completeReq.method)
        assertEquals("/api/transfers/tx-1/complete", completeReq.path)
        assertTrue(completeReq.body.readUtf8().contains(sha))

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        assertTrue(api.cancel("tx-1"))

        val cancelReq = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("POST", cancelReq.method)
        assertEquals("/api/transfers/tx-1/cancel", cancelReq.path)
    }

    @Test
    fun parseLanWsEventHandlesAllDocumentedAndUnknownEvents() {
        val accepted = IslandApiClient.parseLanWsEvent("""{"type":"accepted","transfer":{"id":"tx-1","status":"ACCEPTED"}}""")
        assertEquals(LanWsEvent.Accepted("tx-1"), accepted)

        val completed = IslandApiClient.parseLanWsEvent("""{"type":"completed","transfer":{"id":"tx-2"}}""")
        assertEquals(LanWsEvent.Completed("tx-2"), completed)

        val status = IslandApiClient.parseLanWsEvent("""{"type":"status","transferId":"tx-3","status":"PAUSED","error":"Disk full"}""")
        assertEquals(LanWsEvent.StatusChanged("tx-3", "PAUSED", "Disk full"), status)

        val failed = IslandApiClient.parseLanWsEvent("""{"type":"failed","transferId":"tx-4","error":"Checksum mismatch"}""")
        assertEquals(LanWsEvent.Failed("tx-4", "Checksum mismatch"), failed)

        val progress = IslandApiClient.parseLanWsEvent(
            """{"type":"progress","transferId":"tx-5","fileId":"f1","fileBytesReceived":512,"totalBytesReceived":1024,"totalBytes":4096}""",
        )
        assertEquals(LanWsEvent.Progress("tx-5", "f1", 512L, 1024L, 4096L), progress)

        val edgeUpdated = IslandApiClient.parseLanWsEvent("""{"type":"device:edge-updated","edge":"top"}""")
        assertEquals(LanWsEvent.EdgeUpdated(DeviceEdge.TOP), edgeUpdated)

        val unknown = IslandApiClient.parseLanWsEvent("""{"type":"future:event","foo":"bar"}""")
        assertEquals(LanWsEvent.Unknown("future:event"), unknown)

        val malformed = IslandApiClient.parseLanWsEvent("""not-json""")
        assertEquals(LanWsEvent.Unknown(null), malformed)
    }
}
