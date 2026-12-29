package com.islandbridge.app

import android.app.Application
import android.net.Uri
import android.os.Looper
import com.islandbridge.app.bg.NetworkWatcher
import com.islandbridge.app.bg.TransferForegroundService
import com.islandbridge.app.bg.TransferNotifications
import com.islandbridge.app.bg.TransferScheduler
import com.islandbridge.app.data.IslandDatabase
import com.islandbridge.app.data.PairStore
import com.islandbridge.app.data.QueueDao
import com.islandbridge.app.data.TransferFileEntity
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.DiscoveredHost
import com.islandbridge.app.model.TransferState
import com.islandbridge.app.net.DiscoveryClient
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.transfer.RoomQueueRepository
import com.islandbridge.app.transfer.TransferCallbacks
import com.islandbridge.app.transfer.TransferEngine
import com.islandbridge.app.transfer.TransferHostConnector
import com.islandbridge.app.transfer.UriSnapshotter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.concurrent.CopyOnWriteArraySet

class IslandBridgeApp : Application() {

    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val transferMutex = Mutex()
    private val edgeListeners = CopyOnWriteArraySet<(DeviceEdge) -> Unit>()
    private val edgeBandListeners = CopyOnWriteArraySet<() -> Unit>()
    private val pairingListeners = CopyOnWriteArraySet<() -> Unit>()

    @Volatile
    var activeTransferId: String? = null

    @Volatile
    var isForegroundServiceRunning: Boolean = false

    @Volatile
    private var lastProgressNotifyMs: Long = 0L

    val pairStore: PairStore by lazy { PairStore(this) }
    val database: IslandDatabase by lazy { IslandDatabase.getInstance(this) }
    val queueDao: QueueDao by lazy { database.queueDao() }
    val snapshotter: UriSnapshotter by lazy { UriSnapshotter(File(filesDir, "queue")) }
    val discoveryClient: DiscoveryClient by lazy { DiscoveryClient(this) }

    private val pairedHostConnector: TransferHostConnector by lazy {
        PairedHostConnector(pairStore, discoveryClient)
    }

    private val transferCallbacks = object : TransferCallbacks {
        override fun onStateChanged(transferId: String, state: TransferState) {
            when (state) {
                TransferState.TRANSFERRING,
                TransferState.WAITING_DEST,
                -> {
                    activeTransferId = transferId
                    lastProgressNotifyMs = 0L
                }

                TransferState.COMPLETED,
                TransferState.FAILED,
                TransferState.PAUSED,
                -> {
                    if (activeTransferId == transferId) {
                        activeTransferId = null
                    }
                }

                TransferState.QUEUED -> Unit
            }
        }

        override fun onProgress(
            transferId: String,
            fileId: String,
            fileBytesSent: Long,
            totalBytesSent: Long,
            totalBytes: Long,
        ) {
            val now = System.currentTimeMillis()
            val finished = totalBytes > 0L && totalBytesSent >= totalBytes
            if (!finished && now - lastProgressNotifyMs < PROGRESS_NOTIFY_INTERVAL_MS) {
                return
            }
            lastProgressNotifyMs = now
            val laptopName = pairStore.getPairing()?.laptopName ?: "laptop"
            val detail = if (totalBytes > 0L) {
                "${TransferNotifications.formatBytes(totalBytesSent)} / ${TransferNotifications.formatBytes(totalBytes)}"
            } else {
                TransferNotifications.formatBytes(totalBytesSent)
            }
            TransferNotifications.showProgress(
                context = this@IslandBridgeApp,
                transferId = transferId,
                title = "Transferring to $laptopName",
                detail = detail,
                bytesSent = totalBytesSent,
                totalBytes = totalBytes,
                indeterminate = totalBytes <= 0L,
            )
        }

        override fun onEdgeUpdated(edge: DeviceEdge) {
            notifyEdgeUpdated(edge)
        }
    }

    val transferEngine: TransferEngine by lazy {
        TransferEngine(
            repo = RoomQueueRepository(queueDao),
            snapshotter = snapshotter,
            connector = pairedHostConnector,
            openInput = ::openTransferInput,
            callbacks = transferCallbacks,
            pairStore = pairStore,
        )
    }

    val networkWatcher: NetworkWatcher by lazy {
        NetworkWatcher(
            context = this,
            isPaired = { pairStore.getPairing() != null },
            hasPending = { queueDao.getPending().isNotEmpty() },
            onReconnect = {
                clearPendingRetryGates(resetRetryCount = false)
                TransferScheduler.enqueueImmediate(this)
            },
        )
    }

    override fun onCreate() {
        super.onCreate()
        TransferNotifications.ensureChannels(this)
        networkWatcher.start()
    }

    suspend fun <T> withTransferMutex(block: suspend () -> T): T =
        transferMutex.withLock { block() }

    fun triggerTransfersNow(transferId: String? = null) {
        TransferForegroundService.start(this, transferId)
    }

    suspend fun openApiClientForPaired(): Pair<IslandApiClient, DiscoveredHost>? =
        pairedHostConnector.connect()

    fun addEdgeListener(listener: (DeviceEdge) -> Unit): () -> Unit {
        edgeListeners.add(listener)
        return { edgeListeners.remove(listener) }
    }

    fun removeEdgeListener(listener: (DeviceEdge) -> Unit) {
        edgeListeners.remove(listener)
    }

    fun notifyEdgeUpdated(edge: DeviceEdge) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            appScope.launch {
                pairStore.updateAssignedEdge(edge)
            }
        } else {
            pairStore.updateAssignedEdge(edge)
        }
        for (listener in edgeListeners) {
            listener(edge)
        }
    }

    fun addEdgeBandListener(listener: () -> Unit): () -> Unit {
        edgeBandListeners.add(listener)
        return { edgeBandListeners.remove(listener) }
    }

    fun removeEdgeBandListener(listener: () -> Unit) {
        edgeBandListeners.remove(listener)
    }

    fun notifyEdgeBandChanged() {
        for (listener in edgeBandListeners) {
            listener()
        }
    }

    fun addPairingListener(listener: () -> Unit): () -> Unit {
        pairingListeners.add(listener)
        return { pairingListeners.remove(listener) }
    }

    fun removePairingListener(listener: () -> Unit) {
        pairingListeners.remove(listener)
    }

    fun notifyPairingChanged() {
        for (listener in pairingListeners) {
            listener()
        }
    }

    internal suspend fun clearPendingRetryGates(resetRetryCount: Boolean) {
        val now = System.currentTimeMillis()
        for (item in queueDao.getPending()) {
            val transfer = item.transfer
            val nextRetryCount = if (resetRetryCount) 0 else transfer.retryCount
            if (transfer.nextRetryAtMs != 0L || transfer.retryCount != nextRetryCount) {
                queueDao.updateTransferRetry(
                    transferId = transfer.transferId,
                    retryCount = nextRetryCount,
                    nextRetryAtMs = 0L,
                    updatedAtMs = now,
                )
            }
        }
    }

    internal suspend fun prepareTransferForRetry(transferId: String) {
        val record = queueDao.getById(transferId) ?: return
        if (record.transfer.state == TransferState.COMPLETED) return
        val now = System.currentTimeMillis()
        if (record.transfer.state == TransferState.FAILED ||
            record.transfer.state == TransferState.PAUSED
        ) {
            queueDao.updateTransferState(
                transferId = transferId,
                state = TransferState.QUEUED,
                errorMessage = null,
                updatedAtMs = now,
            )
        }
        queueDao.updateTransferRetry(
            transferId = transferId,
            retryCount = 0,
            nextRetryAtMs = 0L,
            updatedAtMs = now,
        )
    }

    internal suspend fun hasReadyPendingTransfer(): Boolean {
        val now = System.currentTimeMillis()
        return queueDao.getPending().any { item ->
            val state = item.transfer.state
            (state == TransferState.QUEUED ||
                state == TransferState.WAITING_DEST ||
                state == TransferState.TRANSFERRING) &&
                item.transfer.nextRetryAtMs <= now
        }
    }

    internal suspend fun handleOfflineOutcome(
        transferId: String,
        reason: String,
        fromRetryWorker: Boolean,
    ) {
        val record = queueDao.getById(transferId) ?: return
        val previousRetryCount = record.transfer.retryCount
        val delayMs = TransferScheduler.computeBackoffDelayMs(previousRetryCount)
        val now = System.currentTimeMillis()
        queueDao.updateTransferRetry(
            transferId = transferId,
            retryCount = previousRetryCount + 1,
            nextRetryAtMs = now + delayMs,
            updatedAtMs = now,
        )
        TransferScheduler.scheduleRetry(
            context = this,
            attempt = previousRetryCount,
            fromRetryWorker = fromRetryWorker,
        )
        if (previousRetryCount == 0) {
            TransferNotifications.showWaiting(
                context = this,
                transferId = transferId,
                reason = reason,
                nextRetryDelayMs = delayMs,
            )
        } else {
            TransferNotifications.cancelProgress(this)
        }
    }

    internal suspend fun handleFailedOutcome(transferId: String, reason: String) {
        TransferNotifications.cancelProgress(this)
        val record = queueDao.getById(transferId)
        if (record != null && record.transfer.state == TransferState.FAILED) {
            TransferNotifications.showFailed(this, transferId, reason)
        }
    }

    private fun openTransferInput(file: TransferFileEntity): InputStream {
        val snapshotPath = file.snapshotPath
        if (snapshotPath != null) {
            val snapshotFile = File(snapshotPath)
            if (snapshotFile.exists()) {
                return snapshotFile.inputStream()
            }
        }
        val uriString = file.uriString
            ?: throw FileNotFoundException("No readable source for ${file.relativePath}")
        return contentResolver.openInputStream(Uri.parse(uriString))
            ?: throw FileNotFoundException("Unable to open URI for ${file.relativePath}: $uriString")
    }

    private class PairedHostConnector(
        private val pairStore: PairStore,
        private val discoveryClient: DiscoveryClient,
    ) : TransferHostConnector {

        override suspend fun connect(): Pair<IslandApiClient, DiscoveredHost>? {
            val pairing = pairStore.getPairing() ?: return null
            val probed = DiscoveryClient.probeHostCandidates(
                hosts = pairing.hostCandidates,
                port = pairing.port,
                fingerprintHex = pairing.certFingerprintSha256,
                token = pairing.token,
            )
            val matched = probed ?: discoveryClient.sendUdpDiscover().firstOrNull { candidate ->
                candidate.fingerprintSha256.equals(pairing.certFingerprintSha256, ignoreCase = true)
            } ?: return null

            pairStore.recordSuccessfulHost(matched.host)
            val api = IslandApiClient.forHost(
                host = matched.host,
                port = matched.port,
                fingerprintHex = pairing.certFingerprintSha256,
            ) { pairStore.getPairing()?.token }
            return api to matched
        }
    }

    companion object {
        private const val PROGRESS_NOTIFY_INTERVAL_MS = 250L
    }
}
