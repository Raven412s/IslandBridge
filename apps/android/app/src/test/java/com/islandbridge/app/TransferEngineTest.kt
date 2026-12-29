package com.islandbridge.app

import com.islandbridge.app.data.KeyValueStorage
import com.islandbridge.app.data.PairStore
import com.islandbridge.app.data.PairingRecord
import com.islandbridge.app.data.SecretCipher
import com.islandbridge.app.data.TransferEntity
import com.islandbridge.app.data.TransferFileEntity
import com.islandbridge.app.data.TransferWithFiles
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.DiscoveredHost
import com.islandbridge.app.model.MIN_FREE_SPACE_MARGIN_BYTES
import com.islandbridge.app.model.TransferState
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.net.TlsPinning
import com.islandbridge.app.transfer.FreeSpaceProvider
import com.islandbridge.app.transfer.InsufficientSpaceException
import com.islandbridge.app.transfer.QueueRepository
import com.islandbridge.app.transfer.StreamingHasher
import com.islandbridge.app.transfer.TransferCallbacks
import com.islandbridge.app.transfer.TransferEngine
import com.islandbridge.app.transfer.TransferHostConnector
import com.islandbridge.app.transfer.TransferRunOutcome
import com.islandbridge.app.transfer.UriSnapshotter
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.EOFException
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.random.Random

class TransferEngineTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var api: IslandApiClient
    private lateinit var host: DiscoveredHost
    private lateinit var queueRoot: File

    @Before
    fun setUp() {
        queueRoot = tempFolder.newFolder("queue")
        val heldCert = HeldCertificate.Builder()
            .commonName("islandbridge-engine-test")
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
        api = IslandApiClient(pinnedClient, "https://127.0.0.1:${server.port}") { "tok-test" }
        host = DiscoveredHost(
            host = "127.0.0.1",
            port = server.port,
            laptopName = "TEST-PC",
            fingerprintSha256 = fingerprint,
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun createSnapshotFile(transferId: String, fileId: String, data: ByteArray): File {
        val dir = File(queueRoot, transferId).apply { mkdirs() }
        return File(dir, fileId).apply { writeBytes(data) }
    }

    private fun buildTransfer(
        transferId: String,
        files: List<TransferFileEntity>,
        state: TransferState = TransferState.QUEUED,
    ): TransferWithFiles {
        val total = files.sumOf { it.sizeBytes }
        return TransferWithFiles(
            transfer = TransferEntity(
                transferId = transferId,
                createdAt = "2026-12-26T10:00:00Z",
                state = state,
                totalBytes = total,
                bytesSent = files.sumOf { it.bytesSent },
                fileCount = files.size,
            ),
            files = files,
        )
    }

    private fun onlineConnector(): TransferHostConnector = object : TransferHostConnector {
        override suspend fun connect(): Pair<IslandApiClient, DiscoveredHost> = api to host
    }

    private fun offlineConnector(): TransferHostConnector = object : TransferHostConnector {
        override suspend fun connect(): Pair<IslandApiClient, DiscoveredHost>? = null
    }

    private fun unlimitedSnapshotter(): UriSnapshotter = UriSnapshotter(
        queueRootDir = queueRoot,
        freeSpace = object : FreeSpaceProvider {
            override fun availableBytes(dir: File): Long = 10L * 1024L * 1024L * 1024L
        },
    )

    @Test
    fun offlineLaptopKeepsTransferQueuedAndPreservesSnapshots() = runTest {
        val payload = "offline-data".toByteArray(Charsets.UTF_8)
        val snap = createSnapshotFile("tx-off", "f1", payload)
        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-off",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-off",
                        fileId = "f1",
                        relativePath = "doc.txt",
                        mimeType = "text/plain",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = offlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
        )

        val outcome = engine.processNextPending()
        assertTrue(outcome is TransferRunOutcome.OFFLINE)
        assertEquals("tx-off", (outcome as TransferRunOutcome.OFFLINE).transferId)
        assertEquals(TransferState.QUEUED, repo.getById("tx-off")!!.transfer.state)
        assertTrue("Snapshot must be preserved while offline", snap.exists())
        assertEquals(snap.absolutePath, repo.getById("tx-off")!!.files.first().snapshotPath)
    }

    @Test
    fun waitingDestTransitionsViaWsToAcceptedUploads4MbChunksVerifiesShaAndDeletesSnapshots() = runBlocking {
        val chunkSize = 4 * 1024 * 1024
        val payload = ByteArray(chunkSize + 250_000)
        Random(101).nextBytes(payload)
        val expectedSha = sha256Hex(payload)
        val snap = createSnapshotFile("tx-ws", "f1", payload)

        val receivedBytes = ByteArray(payload.size)
        val contentRanges = CopyOnWriteArrayList<String>()
        val completeBody = AtomicReference<String?>(null)
        val activeWs = AtomicReference<WebSocket?>(null)
        val offerSeen = AtomicBoolean(false)
        val offerCount = AtomicInteger(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> {
                        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                            override fun onOpen(webSocket: WebSocket, response: Response) {
                                activeWs.set(webSocket)
                                webSocket.send("""{"type":"device:edge-updated","edge":"top"}""")
                                if (offerSeen.get()) {
                                    webSocket.send("""{"type":"accepted","transferId":"tx-ws"}""")
                                }
                            }

                            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                                webSocket.close(code, reason)
                            }
                        })
                    }

                    request.method == "POST" && request.path == "/api/transfers/offer" -> {
                        offerCount.incrementAndGet()
                        offerSeen.set(true)
                        activeWs.get()?.send("""{"type":"accepted","transferId":"tx-ws"}""")
                        MockResponse()
                            .setResponseCode(201)
                            .setBody("""{"transferId":"tx-ws","status":"WAITING_DEST"}""")
                    }

                    request.method == "HEAD" && request.path == "/api/transfers/tx-ws/files/f1" -> {
                        MockResponse()
                            .setResponseCode(200)
                            .setHeader("X-Bytes-Received", "0")
                            .setHeader("X-File-Size", payload.size.toString())
                    }

                    request.method == "PUT" && request.path == "/api/transfers/tx-ws/files/f1" -> {
                        val range = request.getHeader("Content-Range")!!
                        contentRanges.add(range)
                        val bounds = range.removePrefix("bytes ").substringBefore("/").split("-")
                        val start = bounds[0].toInt()
                        val chunk = request.body.readByteArray()
                        System.arraycopy(chunk, 0, receivedBytes, start, chunk.size)
                        MockResponse()
                            .setResponseCode(200)
                            .setBody("""{"bytesReceived":${start + chunk.size}}""")
                    }

                    request.method == "POST" && request.path == "/api/transfers/tx-ws/complete" -> {
                        completeBody.set(request.body.readUtf8())
                        MockResponse().setResponseCode(200).setBody("""{"id":"tx-ws","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-ws",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-ws",
                        fileId = "f1",
                        relativePath = "Movies/clip.mp4",
                        mimeType = "video/mp4",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val completedEvents = CopyOnWriteArrayList<String>()
        val edgeUpdates = CopyOnWriteArrayList<DeviceEdge>()
        val fakePairStore = PairStore(InMemoryStorage(), IdentityCipher()).apply {
            savePairing(
                PairingRecord(
                    deviceId = "dev-1",
                    token = "tok-test",
                    assignedEdge = DeviceEdge.LEFT,
                    laptopName = "TEST-PC",
                    port = server.port,
                    hostCandidates = listOf("127.0.0.1"),
                    certFingerprintSha256 = host.fingerprintSha256,
                ),
            )
        }
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            chunkSizeBytes = chunkSize,
            pollIntervalMs = 5_000L,
            callbacks = object : TransferCallbacks {
                override fun onCompleted(transferId: String, fileCount: Int, totalBytes: Long) {
                    completedEvents.add("$transferId:$fileCount:$totalBytes")
                }

                override fun onEdgeUpdated(edge: DeviceEdge) {
                    edgeUpdates.add(edge)
                }
            },
            pairStore = fakePairStore,
        )

        val outcome = engine.processNextPending()
        assertEquals(TransferRunOutcome.COMPLETED("tx-ws", 1, payload.size.toLong()), outcome)
        assertEquals(1, offerCount.get())
        assertEquals(DeviceEdge.TOP, fakePairStore.getPairing()?.assignedEdge)
        assertEquals(listOf(DeviceEdge.TOP), edgeUpdates)
        assertEquals(
            listOf(
                "bytes 0-${chunkSize - 1}/${payload.size}",
                "bytes $chunkSize-${payload.size - 1}/${payload.size}",
            ),
            contentRanges,
        )
        assertArrayEquals(payload, receivedBytes)

        val sentJson = Json.parseToJsonElement(completeBody.get()!!).jsonObject
        val filesArr = sentJson["files"]!!.jsonArray
        assertEquals(1, filesArr.size)
        assertEquals("f1", filesArr[0].jsonObject["fileId"]!!.jsonPrimitive.content)
        assertEquals(expectedSha, filesArr[0].jsonObject["sha256"]!!.jsonPrimitive.content)

        val saved = repo.getById("tx-ws")!!
        assertEquals(TransferState.COMPLETED, saved.transfer.state)
        assertNull(saved.files.first().snapshotPath)
        assertEquals(expectedSha, saved.files.first().sha256)
        assertFalse("Snapshot file must be deleted on COMPLETED", snap.exists())
        assertEquals(listOf("tx-ws:1:${payload.size}"), completedEvents)
    }

    @Test
    fun midTransferResumeUsesHeadOffsetHashesPrefixAndUploadsRemainderOnly() = runTest {
        val payload = ByteArray(20_000)
        Random(202).nextBytes(payload)
        val resumeOffset = 5000
        val expectedSha = sha256Hex(payload)
        val snap = createSnapshotFile("tx-res", "f1", payload)

        val uploadedRanges = CopyOnWriteArrayList<String>()
        val uploadedChunks = CopyOnWriteArrayList<ByteArray>()
        val completeBody = AtomicReference<String?>(null)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-res","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-res/files/f1" ->
                        MockResponse()
                            .setResponseCode(200)
                            .setHeader("X-Bytes-Received", resumeOffset.toString())
                            .setHeader("X-File-Size", payload.size.toString())

                    request.method == "PUT" && request.path == "/api/transfers/tx-res/files/f1" -> {
                        uploadedRanges.add(request.getHeader("Content-Range")!!)
                        val bytes = request.body.readByteArray()
                        uploadedChunks.add(bytes)
                        MockResponse()
                            .setResponseCode(200)
                            .setBody("""{"bytesReceived":${resumeOffset + bytes.size}}""")
                    }

                    request.method == "POST" && request.path == "/api/transfers/tx-res/complete" -> {
                        completeBody.set(request.body.readUtf8())
                        MockResponse().setResponseCode(200).setBody("""{"id":"tx-res","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-res",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-res",
                        fileId = "f1",
                        relativePath = "DCIM/photo.jpg",
                        mimeType = "image/jpeg",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            chunkSizeBytes = 10_000,
        )

        val outcome = engine.runTransfer("tx-res")
        assertEquals(TransferRunOutcome.COMPLETED("tx-res", 1, payload.size.toLong()), outcome)
        assertEquals(
            listOf(
                "bytes 5000-14999/20000",
                "bytes 15000-19999/20000",
            ),
            uploadedRanges,
        )
        val combinedUploaded = uploadedChunks.fold(ByteArray(0)) { acc, bytes -> acc + bytes }
        assertArrayEquals(payload.copyOfRange(resumeOffset, payload.size), combinedUploaded)

        val sentSha = Json.parseToJsonElement(completeBody.get()!!)
            .jsonObject["files"]!!.jsonArray[0].jsonObject["sha256"]!!.jsonPrimitive.content
        assertEquals(expectedSha, sentSha)
        assertFalse(snap.exists())
    }

    @Test
    fun transientChunkFailureRetriesWithoutCorruptingSha256() = runTest {
        val payload = ByteArray(12_000)
        Random(303).nextBytes(payload)
        val expectedSha = sha256Hex(payload)
        val snap = createSnapshotFile("tx-retry", "f1", payload)

        val putAttempts = AtomicInteger(0)
        val completeBody = AtomicReference<String?>(null)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-retry","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-retry/files/f1" ->
                        MockResponse()
                            .setResponseCode(200)
                            .setHeader("X-Bytes-Received", "0")
                            .setHeader("X-File-Size", payload.size.toString())

                    request.method == "PUT" && request.path == "/api/transfers/tx-retry/files/f1" -> {
                        val attempt = putAttempts.incrementAndGet()
                        if (attempt == 1) {
                            MockResponse().setResponseCode(503).setBody("""{"error":"Temporarily unavailable"}""")
                        } else {
                            val chunk = request.body.readByteArray()
                            MockResponse().setResponseCode(200).setBody("""{"bytesReceived":${chunk.size}}""")
                        }
                    }

                    request.method == "POST" && request.path == "/api/transfers/tx-retry/complete" -> {
                        completeBody.set(request.body.readUtf8())
                        MockResponse().setResponseCode(200).setBody("""{"id":"tx-retry","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-retry",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-retry",
                        fileId = "f1",
                        relativePath = "data.bin",
                        mimeType = "application/octet-stream",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            chunkSizeBytes = 16_384,
        )

        val outcome = engine.runTransfer("tx-retry")
        assertEquals(TransferRunOutcome.COMPLETED("tx-retry", 1, payload.size.toLong()), outcome)
        assertEquals(2, putAttempts.get())
        val sentSha = Json.parseToJsonElement(completeBody.get()!!)
            .jsonObject["files"]!!.jsonArray[0].jsonObject["sha256"]!!.jsonPrimitive.content
        assertEquals(expectedSha, sentSha)
    }

    @Test
    fun uriSnapshotterRejectsLowSpaceBeforeWritingAnyFiles() {
        val expectedSize = 1024L
        val available = expectedSize + MIN_FREE_SPACE_MARGIN_BYTES - 1L
        val snapshotter = UriSnapshotter(
            queueRootDir = queueRoot,
            freeSpace = object : FreeSpaceProvider {
                override fun availableBytes(dir: File): Long = available
            },
        )
        var streamOpened = false
        try {
            snapshotter.snapshot("tx-low", "f1", expectedSize) {
                streamOpened = true
                ByteArrayInputStream(ByteArray(expectedSize.toInt()))
            }
            fail("Expected InsufficientSpaceException")
        } catch (e: InsufficientSpaceException) {
            assertEquals(expectedSize + MIN_FREE_SPACE_MARGIN_BYTES, e.requiredBytes)
            assertEquals(available, e.availableBytes)
        }
        assertFalse("Stream must not be opened when space check fails", streamOpened)
        assertTrue("No partial files or dirs should remain in queueRoot", queueRoot.listFiles().isNullOrEmpty())
    }

    @Test
    fun zeroByteFileSendsEmptyContentRangeAndEmptySha256() = runTest {
        val snap = createSnapshotFile("tx-zero", "f0", ByteArray(0))
        val observedRange = AtomicReference<String?>(null)
        val observedLength = AtomicReference<String?>(null)
        val completeBody = AtomicReference<String?>(null)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-zero","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-zero/files/f0" ->
                        MockResponse().setResponseCode(404)

                    request.method == "PUT" && request.path == "/api/transfers/tx-zero/files/f0" -> {
                        observedRange.set(request.getHeader("Content-Range"))
                        observedLength.set(request.getHeader("Content-Length"))
                        MockResponse().setResponseCode(200).setBody("""{"bytesReceived":0}""")
                    }

                    request.method == "POST" && request.path == "/api/transfers/tx-zero/complete" -> {
                        completeBody.set(request.body.readUtf8())
                        MockResponse().setResponseCode(200).setBody("""{"id":"tx-zero","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-zero",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-zero",
                        fileId = "f0",
                        relativePath = "empty.txt",
                        mimeType = "text/plain",
                        sizeBytes = 0L,
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
        )

        val outcome = engine.runTransfer("tx-zero")
        assertEquals(TransferRunOutcome.COMPLETED("tx-zero", 1, 0L), outcome)
        assertEquals("bytes */0", observedRange.get())
        assertEquals("0", observedLength.get())
        val sentSha = Json.parseToJsonElement(completeBody.get()!!)
            .jsonObject["files"]!!.jsonArray[0].jsonObject["sha256"]!!.jsonPrimitive.content
        assertEquals(StreamingHasher.EMPTY_SHA256, sentSha)
        assertFalse(snap.exists())
    }

    @Test
    fun rejectedOfferMarksFailedAndDeletesSnapshots() = runTest {
        val snap = createSnapshotFile("tx-rej", "f1", "hello".toByteArray(Charsets.UTF_8))
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse()
                            .setResponseCode(201)
                            .setBody("""{"transferId":"tx-rej","status":"REJECTED","error":"Declined by user"}""")

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-rej",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-rej",
                        fileId = "f1",
                        relativePath = "secret.pdf",
                        mimeType = "application/pdf",
                        sizeBytes = 5L,
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val failedReasons = CopyOnWriteArrayList<String>()
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            callbacks = object : TransferCallbacks {
                override fun onFailed(transferId: String, reason: String) {
                    failedReasons.add("$transferId:$reason")
                }
            },
        )

        val outcome = engine.runTransfer("tx-rej")
        assertTrue(outcome is TransferRunOutcome.FAILED)
        assertEquals("Declined by user", (outcome as TransferRunOutcome.FAILED).reason)
        assertEquals(TransferState.FAILED, repo.getById("tx-rej")!!.transfer.state)
        assertNull(repo.getById("tx-rej")!!.files.first().snapshotPath)
        assertFalse("Snapshot must be deleted when offer is REJECTED", snap.exists())
        assertEquals(listOf("tx-rej:Declined by user"), failedReasons)
    }

    @Test
    fun waitingDestFallsBackToPollingWhenWebSocketUnavailable() = runTest {
        val payload = "poll-fallback-data".toByteArray(Charsets.UTF_8)
        val expectedSha = sha256Hex(payload)
        val snap = createSnapshotFile("tx-poll", "f1", payload)
        val offerCount = AtomicInteger(0)
        val completeBody = AtomicReference<String?>(null)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" -> {
                        if (offerCount.incrementAndGet() == 1) {
                            MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-poll","status":"WAITING_DEST"}""")
                        } else {
                            MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-poll","status":"ACCEPTED","resumeOffsets":{"f1":0}}""")
                        }
                    }

                    request.method == "HEAD" && request.path == "/api/transfers/tx-poll/files/f1" ->
                        MockResponse().setResponseCode(404)

                    request.method == "PUT" && request.path == "/api/transfers/tx-poll/files/f1" -> {
                        val bytes = request.body.readByteArray()
                        MockResponse().setResponseCode(200).setBody("""{"bytesReceived":${bytes.size}}""")
                    }

                    request.method == "POST" && request.path == "/api/transfers/tx-poll/complete" -> {
                        completeBody.set(request.body.readUtf8())
                        MockResponse().setResponseCode(200).setBody("""{"id":"tx-poll","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-poll",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-poll",
                        fileId = "f1",
                        relativePath = "note.txt",
                        mimeType = "text/plain",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            pollIntervalMs = 25L,
        )

        val outcome = engine.runTransfer("tx-poll")
        assertEquals(TransferRunOutcome.COMPLETED("tx-poll", 1, payload.size.toLong()), outcome)
        assertTrue("Expected polling fallback to call offer at least twice", offerCount.get() >= 2)
        val sentSha = Json.parseToJsonElement(completeBody.get()!!)
            .jsonObject["files"]!!.jsonArray[0].jsonObject["sha256"]!!.jsonPrimitive.content
        assertEquals(expectedSha, sentSha)
        assertFalse(snap.exists())
    }

    @Test
    fun nonRetryable401And507DoNotRetryAndPreserveSnapshots() = runTest {
        for (statusCode in listOf(401, 507)) {
            val tid = "tx-$statusCode"
            val payload = "keep-me".toByteArray(Charsets.UTF_8)
            val snap = createSnapshotFile(tid, "f1", payload)
            val putAttempts = AtomicInteger(0)

            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    return when {
                        request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                        request.method == "POST" && request.path == "/api/transfers/offer" ->
                            MockResponse().setResponseCode(201).setBody("""{"transferId":"$tid","status":"ACCEPTED"}""")

                        request.method == "HEAD" && request.path == "/api/transfers/$tid/files/f1" ->
                            MockResponse().setResponseCode(404)

                        request.method == "PUT" && request.path == "/api/transfers/$tid/files/f1" -> {
                            putAttempts.incrementAndGet()
                            MockResponse().setResponseCode(statusCode).setBody("""{"error":"HTTP $statusCode"}""")
                        }

                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }

            val repo = InMemoryQueueRepository(
                buildTransfer(
                    tid,
                    listOf(
                        TransferFileEntity(
                            transferId = tid,
                            fileId = "f1",
                            relativePath = "keep.bin",
                            mimeType = "application/octet-stream",
                            sizeBytes = payload.size.toLong(),
                            snapshotPath = snap.absolutePath,
                        ),
                    ),
                ),
            )
            val engine = TransferEngine(
                repo = repo,
                snapshotter = unlimitedSnapshotter(),
                connector = onlineConnector(),
                openInput = { File(it.snapshotPath!!).inputStream() },
            )

            val outcome = engine.runTransfer(tid)
            assertTrue("Expected FAILED for HTTP $statusCode", outcome is TransferRunOutcome.FAILED)
            assertEquals("HTTP $statusCode must not be retried", 1, putAttempts.get())
            assertEquals(TransferState.FAILED, repo.getById(tid)!!.transfer.state)
            assertTrue("Snapshot must be preserved on HTTP $statusCode", snap.exists())
        }
    }

    @Test
    fun pausePreservesSnapshotAndCancelPostsRemoteDeletesSnapshotAndRow() = runTest {
        val snapPause = createSnapshotFile("tx-pause", "f1", "abc".toByteArray(Charsets.UTF_8))
        val snapCancel = createSnapshotFile("tx-cancel", "f1", "xyz".toByteArray(Charsets.UTF_8))
        val cancelHit = AtomicBoolean(false)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return if (request.method == "POST" && request.path == "/api/transfers/tx-cancel/cancel") {
                    cancelHit.set(true)
                    MockResponse().setResponseCode(200).setBody("""{"ok":true}""")
                } else {
                    MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-pause",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-pause",
                        fileId = "f1",
                        relativePath = "a.txt",
                        mimeType = "text/plain",
                        sizeBytes = 3L,
                        snapshotPath = snapPause.absolutePath,
                    ),
                ),
            ),
            buildTransfer(
                "tx-cancel",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-cancel",
                        fileId = "f1",
                        relativePath = "b.txt",
                        mimeType = "text/plain",
                        sizeBytes = 3L,
                        snapshotPath = snapCancel.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
        )

        engine.pauseTransfer("tx-pause")
        assertEquals(TransferState.PAUSED, repo.getById("tx-pause")!!.transfer.state)
        assertTrue(snapPause.exists())

        engine.cancelTransfer("tx-cancel")
        assertTrue(cancelHit.get())
        assertNull(repo.getById("tx-cancel"))
        assertFalse(snapCancel.exists())
    }

    @Test
    fun uriSnapshotterCopiesWithSha256AndDeletesPartialFileOnStreamError() {
        val payload = ByteArray(100_000)
        Random(55).nextBytes(payload)
        val snapshotter = unlimitedSnapshotter()

        val result = snapshotter.snapshot("tx-snap", "f1", payload.size.toLong()) {
            ByteArrayInputStream(payload)
        }
        assertEquals(payload.size.toLong(), result.bytesCopied)
        assertEquals(sha256Hex(payload), result.sha256)
        assertEquals(payload.size.toLong(), snapshotter.computeTotalSnapshotBytes())
        snapshotter.deleteTransferSnapshots("tx-snap")
        assertEquals(0L, snapshotter.computeTotalSnapshotBytes())

        try {
            snapshotter.snapshot("tx-err", "f2", 5000L) {
                object : ByteArrayInputStream(ByteArray(100)) {
                    private var readOnce = false
                    override fun read(b: ByteArray, off: Int, len: Int): Int {
                        if (readOnce) throw IOException("boom")
                        readOnce = true
                        return super.read(b, off, 32)
                    }
                }
            }
            fail("Expected IOException")
        } catch (_: IOException) {
            // Expected
        }
        assertEquals(0L, snapshotter.computeTotalSnapshotBytes())
        assertFalse(File(queueRoot, "tx-err").exists())
    }

    @Test
    fun serverWsCancelledMarksFailedClearsSnapshotPathAndIsNotPickedUpAgain() = runBlocking {
        val snap = createSnapshotFile("tx-ws-cancel", "f1", "cancel-me".toByteArray(Charsets.UTF_8))
        val activeWs = AtomicReference<WebSocket?>(null)
        val offerSeen = AtomicBoolean(false)
        val stateChanges = CopyOnWriteArrayList<TransferState>()
        val failedReasons = CopyOnWriteArrayList<String>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> {
                        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                            override fun onOpen(webSocket: WebSocket, response: Response) {
                                activeWs.set(webSocket)
                                if (offerSeen.get()) {
                                    webSocket.send("""{"type":"status","transferId":"tx-ws-cancel","status":"CANCELLED"}""")
                                }
                            }

                            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                                webSocket.close(code, reason)
                            }
                        })
                    }

                    request.method == "POST" && request.path == "/api/transfers/offer" -> {
                        offerSeen.set(true)
                        activeWs.get()?.send("""{"type":"status","transferId":"tx-ws-cancel","status":"CANCELLED"}""")
                        MockResponse()
                            .setResponseCode(201)
                            .setBody("""{"transferId":"tx-ws-cancel","status":"WAITING_DEST"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-ws-cancel",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-ws-cancel",
                        fileId = "f1",
                        relativePath = "gone.txt",
                        mimeType = "text/plain",
                        sizeBytes = 9L,
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { File(it.snapshotPath!!).inputStream() },
            pollIntervalMs = 5_000L,
            callbacks = object : TransferCallbacks {
                override fun onStateChanged(transferId: String, state: TransferState) {
                    if (transferId == "tx-ws-cancel") stateChanges.add(state)
                }

                override fun onFailed(transferId: String, reason: String) {
                    failedReasons.add("$transferId:$reason")
                }
            },
        )

        val outcome = engine.processNextPending()
        assertEquals(TransferRunOutcome.FAILED("tx-ws-cancel", "Cancelled"), outcome)
        val saved = repo.getById("tx-ws-cancel")!!
        assertEquals(TransferState.FAILED, saved.transfer.state)
        assertEquals("Cancelled", saved.transfer.errorMessage)
        assertNull(saved.files.first().snapshotPath)
        assertFalse("Snapshot must be deleted on WS CANCELLED", snap.exists())
        assertTrue(stateChanges.contains(TransferState.FAILED))
        assertEquals(listOf("tx-ws-cancel:Cancelled"), failedReasons)
        assertEquals(TransferRunOutcome.IDLE, engine.processNextPending())
    }

    @Test
    fun putChunkEofExceptionStaysQueuedOfflineAndPreservesSnapshots() = runTest {
        val payload = "network-eof-data".toByteArray(Charsets.UTF_8)
        val snap = createSnapshotFile("tx-eof", "f1", payload)
        val putAttempts = AtomicInteger(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-eof","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-eof/files/f1" ->
                        MockResponse().setResponseCode(404)

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val eofClient = TlsPinning.buildPinnedClient(host.fingerprintSha256).newBuilder()
            .addInterceptor { chain ->
                val req = chain.request()
                if (req.method == "PUT" && req.url.encodedPath == "/api/transfers/tx-eof/files/f1") {
                    putAttempts.incrementAndGet()
                    throw EOFException("unexpected end of stream")
                }
                chain.proceed(req)
            }
            .build()
        val eofApi = IslandApiClient(eofClient, "https://127.0.0.1:${server.port}") { "tok-test" }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-eof",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-eof",
                        fileId = "f1",
                        relativePath = "video.mp4",
                        mimeType = "video/mp4",
                        sizeBytes = payload.size.toLong(),
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = object : TransferHostConnector {
                override suspend fun connect(): Pair<IslandApiClient, DiscoveredHost> = eofApi to host
            },
            openInput = { File(it.snapshotPath!!).inputStream() },
        )

        val outcome = engine.runTransfer("tx-eof")
        assertTrue("Expected OFFLINE on transport EOFException, got $outcome", outcome is TransferRunOutcome.OFFLINE)
        assertEquals(4, putAttempts.get())
        assertEquals(TransferState.QUEUED, repo.getById("tx-eof")!!.transfer.state)
        assertTrue("Snapshot must be preserved on transport EOFException", snap.exists())
        assertEquals(snap.absolutePath, repo.getById("tx-eof")!!.files.first().snapshotPath)
    }

    @Test
    fun openInputFileNotFoundTransitionsToFailedWithoutRetry() = runTest {
        val snap = createSnapshotFile("tx-fnf", "f1", "snap-data".toByteArray(Charsets.UTF_8))
        val putAttempts = AtomicInteger(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-fnf","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-fnf/files/f1" ->
                        MockResponse().setResponseCode(404)

                    request.method == "PUT" -> {
                        putAttempts.incrementAndGet()
                        MockResponse().setResponseCode(200).setBody("""{"bytesReceived":0}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-fnf",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-fnf",
                        fileId = "f1",
                        relativePath = "missing.jpg",
                        mimeType = "image/jpeg",
                        sizeBytes = 1024L,
                        uriString = "content://media/external/images/media/999",
                        snapshotPath = snap.absolutePath,
                    ),
                ),
            ),
        )
        val failedEvents = CopyOnWriteArrayList<String>()
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { throw FileNotFoundException("Missing source URI for ${it.relativePath}") },
            callbacks = object : TransferCallbacks {
                override fun onFailed(transferId: String, reason: String) {
                    failedEvents.add("$transferId:$reason")
                }
            },
        )

        val outcome = engine.processNextPending()
        assertTrue("Expected FAILED on FileNotFoundException, got $outcome", outcome is TransferRunOutcome.FAILED)
        val reason = (outcome as TransferRunOutcome.FAILED).reason
        assertTrue(reason.contains("Missing source URI"))
        assertEquals(0, putAttempts.get())

        val saved = repo.getById("tx-fnf")!!
        assertEquals(TransferState.FAILED, saved.transfer.state)
        assertEquals(reason, saved.transfer.errorMessage)
        assertEquals(TransferState.FAILED, saved.files.first().state)
        assertEquals(reason, saved.files.first().errorMessage)
        assertTrue("Snapshot must be preserved on source FileNotFoundException", snap.exists())
        assertEquals(listOf("tx-fnf:$reason"), failedEvents)
        assertEquals(TransferRunOutcome.IDLE, engine.processNextPending())
    }

    @Test
    fun openInputSecurityExceptionTransitionsToFailedWithoutEscaping() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-sec","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-sec/files/f1" ->
                        MockResponse().setResponseCode(404)

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-sec",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-sec",
                        fileId = "f1",
                        relativePath = "revoked.png",
                        mimeType = "image/png",
                        sizeBytes = 512L,
                        uriString = "content://com.android.providers.media.documents/document/image%3A1",
                    ),
                ),
            ),
        )
        val failedEvents = CopyOnWriteArrayList<String>()
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { throw SecurityException("Permission Denial: reading requires grant") },
            callbacks = object : TransferCallbacks {
                override fun onFailed(transferId: String, reason: String) {
                    failedEvents.add("$transferId:$reason")
                }
            },
        )

        val outcome = engine.processNextPending()
        assertTrue("Expected FAILED on SecurityException, got $outcome", outcome is TransferRunOutcome.FAILED)
        val reason = (outcome as TransferRunOutcome.FAILED).reason
        assertTrue(reason.contains("Permission Denial"))

        val saved = repo.getById("tx-sec")!!
        assertEquals(TransferState.FAILED, saved.transfer.state)
        assertEquals(reason, saved.transfer.errorMessage)
        assertEquals(TransferState.FAILED, saved.files.first().state)
        assertEquals(reason, saved.files.first().errorMessage)
        assertEquals(listOf("tx-sec:$reason"), failedEvents)
        assertEquals(TransferRunOutcome.IDLE, engine.processNextPending())
    }

    @Test
    fun sourceReadSecurityExceptionMidStreamTransitionsToFailed() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when {
                    request.path?.startsWith("/ws") == true -> MockResponse().setResponseCode(404)
                    request.method == "POST" && request.path == "/api/transfers/offer" ->
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"tx-read-sec","status":"ACCEPTED"}""")

                    request.method == "HEAD" && request.path == "/api/transfers/tx-read-sec/files/f1" ->
                        MockResponse().setResponseCode(404)

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-read-sec",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-read-sec",
                        fileId = "f1",
                        relativePath = "partial.mp4",
                        mimeType = "video/mp4",
                        sizeBytes = 256L,
                        uriString = "content://media/external/video/media/42",
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = {
                object : InputStream() {
                    override fun read(): Int = throw SecurityException("Grant revoked mid-read")
                    override fun read(b: ByteArray, off: Int, len: Int): Int =
                        throw SecurityException("Grant revoked mid-read")
                }
            },
        )

        val outcome = engine.runTransfer("tx-read-sec")
        assertTrue(outcome is TransferRunOutcome.FAILED)
        assertEquals("Grant revoked mid-read", (outcome as TransferRunOutcome.FAILED).reason)
        val saved = repo.getById("tx-read-sec")!!
        assertEquals(TransferState.FAILED, saved.transfer.state)
        assertEquals(TransferState.FAILED, saved.files.first().state)
    }

    @Test
    fun processNextPendingDrainsSubsequentQueuedAfterFailureAndPause() = runTest {
        val payload2 = "second-transfer".toByteArray(Charsets.UTF_8)
        val payload3 = "third-transfer".toByteArray(Charsets.UTF_8)
        val snap2 = createSnapshotFile("tx-2", "f2", payload2)
        val snap3 = createSnapshotFile("tx-3", "f3", payload3)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                return when {
                    path.startsWith("/ws") -> MockResponse().setResponseCode(404)
                    request.method == "POST" && path == "/api/transfers/offer" -> {
                        val body = request.body.readUtf8()
                        val tid = Json.parseToJsonElement(body).jsonObject["transferId"]!!.jsonPrimitive.content
                        MockResponse().setResponseCode(201).setBody("""{"transferId":"$tid","status":"ACCEPTED"}""")
                    }

                    request.method == "HEAD" -> MockResponse().setResponseCode(404)

                    request.method == "PUT" -> {
                        val len = request.body.readByteArray().size
                        MockResponse().setResponseCode(200).setBody("""{"bytesReceived":$len}""")
                    }

                    request.method == "POST" && path.endsWith("/complete") -> {
                        val tid = path.removePrefix("/api/transfers/").removeSuffix("/complete")
                        MockResponse().setResponseCode(200).setBody("""{"id":"$tid","status":"COMPLETED"}""")
                    }

                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val repo = InMemoryQueueRepository(
            buildTransfer(
                "tx-1-missing",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-1-missing",
                        fileId = "f1",
                        relativePath = "gone.jpg",
                        mimeType = "image/jpeg",
                        sizeBytes = 64L,
                        uriString = "content://media/external/images/media/404",
                    ),
                ),
            ),
            buildTransfer(
                "tx-2",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-2",
                        fileId = "f2",
                        relativePath = "ok2.txt",
                        mimeType = "text/plain",
                        sizeBytes = payload2.size.toLong(),
                        snapshotPath = snap2.absolutePath,
                    ),
                ),
            ),
            buildTransfer(
                "tx-3",
                listOf(
                    TransferFileEntity(
                        transferId = "tx-3",
                        fileId = "f3",
                        relativePath = "ok3.txt",
                        mimeType = "text/plain",
                        sizeBytes = payload3.size.toLong(),
                        snapshotPath = snap3.absolutePath,
                    ),
                ),
            ),
        )
        val engine = TransferEngine(
            repo = repo,
            snapshotter = unlimitedSnapshotter(),
            connector = onlineConnector(),
            openInput = { file ->
                val path = file.snapshotPath
                    ?: throw FileNotFoundException("No snapshot for ${file.relativePath}")
                File(path).inputStream()
            },
        )

        val first = engine.processNextPending()
        assertTrue(first is TransferRunOutcome.FAILED)
        assertEquals(TransferState.FAILED, repo.getById("tx-1-missing")!!.transfer.state)

        // Pause tx-2 before it starts, then verify tx-3 still drains.
        engine.pauseTransfer("tx-2")
        assertEquals(TransferState.PAUSED, repo.getById("tx-2")!!.transfer.state)

        val next = engine.processNextPending()
        assertEquals(TransferRunOutcome.COMPLETED("tx-3", 1, payload3.size.toLong()), next)
        assertEquals(TransferState.COMPLETED, repo.getById("tx-3")!!.transfer.state)
        assertEquals(TransferRunOutcome.IDLE, engine.processNextPending())
    }

    private class InMemoryStorage : KeyValueStorage {
        private val strings = mutableMapOf<String, String>()
        private val floats = mutableMapOf<String, Float>()
        private val ints = mutableMapOf<String, Int>()
        private val booleans = mutableMapOf<String, Boolean>()

        override fun getString(key: String): String? = strings[key]
        override fun putString(key: String, value: String?) {
            if (value == null) strings.remove(key) else strings[key] = value
        }

        override fun getFloat(key: String, default: Float): Float = floats[key] ?: default
        override fun putFloat(key: String, value: Float) {
            floats[key] = value
        }

        override fun getInt(key: String, default: Int): Int = ints[key] ?: default
        override fun putInt(key: String, value: Int) {
            ints[key] = value
        }

        override fun getBoolean(key: String, default: Boolean): Boolean = booleans[key] ?: default
        override fun putBoolean(key: String, value: Boolean) {
            booleans[key] = value
        }

        override fun remove(key: String) {
            strings.remove(key)
            floats.remove(key)
            ints.remove(key)
            booleans.remove(key)
        }
    }

    private class IdentityCipher : SecretCipher {
        override fun encrypt(plaintext: String): String = "enc:$plaintext"
        override fun decrypt(encoded: String): String = encoded.removePrefix("enc:")
    }

    private class InMemoryQueueRepository(vararg initial: TransferWithFiles) : QueueRepository {
        private val store = LinkedHashMap<String, TransferWithFiles>()

        init {
            for (item in initial) {
                store[item.transfer.transferId] = item
            }
        }

        override suspend fun getPending(): List<TransferWithFiles> =
            store.values.filter {
                it.transfer.state == TransferState.QUEUED ||
                    it.transfer.state == TransferState.WAITING_DEST ||
                    it.transfer.state == TransferState.TRANSFERRING
            }

        override suspend fun getById(transferId: String): TransferWithFiles? = store[transferId]

        override suspend fun updateTransferState(
            transferId: String,
            state: TransferState,
            errorMessage: String?,
            updatedAtMs: Long,
        ) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                transfer = cur.transfer.copy(state = state, errorMessage = errorMessage, updatedAtMs = updatedAtMs),
            )
        }

        override suspend fun updateTransferProgress(transferId: String, bytesSent: Long, updatedAtMs: Long) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                transfer = cur.transfer.copy(bytesSent = bytesSent, updatedAtMs = updatedAtMs),
            )
        }

        override suspend fun updateTransferRetry(
            transferId: String,
            retryCount: Int,
            nextRetryAtMs: Long,
            updatedAtMs: Long,
        ) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                transfer = cur.transfer.copy(
                    retryCount = retryCount,
                    nextRetryAtMs = nextRetryAtMs,
                    updatedAtMs = updatedAtMs,
                ),
            )
        }

        override suspend fun updateFileProgress(
            transferId: String,
            fileId: String,
            bytesSent: Long,
            state: TransferState,
        ) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                files = cur.files.map {
                    if (it.fileId == fileId) it.copy(bytesSent = bytesSent, state = state) else it
                },
            )
        }

        override suspend fun updateFileSha256(transferId: String, fileId: String, sha256: String) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                files = cur.files.map { if (it.fileId == fileId) it.copy(sha256 = sha256) else it },
            )
        }

        override suspend fun updateFileCompleted(transferId: String, fileId: String, sha256: String) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                files = cur.files.map {
                    if (it.fileId == fileId) {
                        it.copy(bytesSent = it.sizeBytes, sha256 = sha256, state = TransferState.COMPLETED, errorMessage = null)
                    } else {
                        it
                    }
                },
            )
        }

        override suspend fun updateFileState(
            transferId: String,
            fileId: String,
            state: TransferState,
            errorMessage: String?,
        ) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(
                files = cur.files.map {
                    if (it.fileId == fileId) it.copy(state = state, errorMessage = errorMessage) else it
                },
            )
        }

        override suspend fun clearSnapshotPaths(transferId: String) {
            val cur = store[transferId] ?: return
            store[transferId] = cur.copy(files = cur.files.map { it.copy(snapshotPath = null) })
        }

        override suspend fun deleteTransfer(transferId: String) {
            store.remove(transferId)
        }
    }
}
