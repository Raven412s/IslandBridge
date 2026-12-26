package com.islandbridge.app.transfer

import com.islandbridge.app.data.PairStore
import com.islandbridge.app.data.QueueDao
import com.islandbridge.app.data.TransferFileEntity
import com.islandbridge.app.data.TransferWithFiles
import com.islandbridge.app.model.CHUNK_SIZE_BYTES
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.DiscoveredHost
import com.islandbridge.app.model.TransferState
import com.islandbridge.app.net.ApiException
import com.islandbridge.app.net.CompleteFileDto
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.net.LanWsEvent
import com.islandbridge.app.net.PutChunkResult
import com.islandbridge.app.net.TransferOfferFileDto
import com.islandbridge.app.net.TransferOfferRequestDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.WebSocket
import java.io.EOFException
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap

interface QueueRepository {
    suspend fun getPending(): List<TransferWithFiles>
    suspend fun getById(transferId: String): TransferWithFiles?
    suspend fun updateTransferState(
        transferId: String,
        state: TransferState,
        errorMessage: String? = null,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    suspend fun updateTransferProgress(
        transferId: String,
        bytesSent: Long,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    suspend fun updateTransferRetry(
        transferId: String,
        retryCount: Int,
        nextRetryAtMs: Long,
        updatedAtMs: Long = System.currentTimeMillis(),
    )

    suspend fun updateFileProgress(
        transferId: String,
        fileId: String,
        bytesSent: Long,
        state: TransferState = TransferState.TRANSFERRING,
    )

    suspend fun updateFileSha256(transferId: String, fileId: String, sha256: String)
    suspend fun updateFileCompleted(transferId: String, fileId: String, sha256: String)
    suspend fun updateFileState(
        transferId: String,
        fileId: String,
        state: TransferState,
        errorMessage: String? = null,
    )

    suspend fun clearSnapshotPaths(transferId: String)
    suspend fun deleteTransfer(transferId: String)
}

class RoomQueueRepository(private val dao: QueueDao) : QueueRepository {
    override suspend fun getPending(): List<TransferWithFiles> = dao.getPending()

    override suspend fun getById(transferId: String): TransferWithFiles? = dao.getById(transferId)

    override suspend fun updateTransferState(
        transferId: String,
        state: TransferState,
        errorMessage: String?,
        updatedAtMs: Long,
    ) = dao.updateTransferState(transferId, state, errorMessage, updatedAtMs)

    override suspend fun updateTransferProgress(
        transferId: String,
        bytesSent: Long,
        updatedAtMs: Long,
    ) = dao.updateTransferProgress(transferId, bytesSent, updatedAtMs)

    override suspend fun updateTransferRetry(
        transferId: String,
        retryCount: Int,
        nextRetryAtMs: Long,
        updatedAtMs: Long,
    ) = dao.updateTransferRetry(transferId, retryCount, nextRetryAtMs, updatedAtMs)

    override suspend fun updateFileProgress(
        transferId: String,
        fileId: String,
        bytesSent: Long,
        state: TransferState,
    ) = dao.updateFileProgress(transferId, fileId, bytesSent, state)

    override suspend fun updateFileSha256(transferId: String, fileId: String, sha256: String) =
        dao.updateFileSha256(transferId, fileId, sha256)

    override suspend fun updateFileCompleted(transferId: String, fileId: String, sha256: String) =
        dao.updateFileCompleted(transferId, fileId, sha256)

    override suspend fun updateFileState(
        transferId: String,
        fileId: String,
        state: TransferState,
        errorMessage: String?,
    ) = dao.updateFileState(transferId, fileId, state, errorMessage)

    override suspend fun clearSnapshotPaths(transferId: String) = dao.clearSnapshotPaths(transferId)

    override suspend fun deleteTransfer(transferId: String) = dao.deleteTransfer(transferId)
}

interface TransferHostConnector {
    suspend fun connect(): Pair<IslandApiClient, DiscoveredHost>?
}

interface TransferCallbacks {
    fun onStateChanged(transferId: String, state: TransferState) {}
    fun onProgress(
        transferId: String,
        fileId: String,
        fileBytesSent: Long,
        totalBytesSent: Long,
        totalBytes: Long,
    ) {
    }

    fun onCompleted(transferId: String, fileCount: Int, totalBytes: Long) {}
    fun onFailed(transferId: String, reason: String) {}
    fun onEdgeUpdated(edge: DeviceEdge) {}
}

sealed class TransferRunOutcome {
    data object IDLE : TransferRunOutcome()
    data class COMPLETED(val transferId: String, val fileCount: Int, val totalBytes: Long) : TransferRunOutcome()
    data class WAITING(val transferId: String) : TransferRunOutcome()
    data class OFFLINE(val transferId: String, val reason: String) : TransferRunOutcome()
    data class PAUSED(val transferId: String) : TransferRunOutcome()
    data class FAILED(val transferId: String, val reason: String) : TransferRunOutcome()
}

/**
 * Streams queued transfers to the paired laptop in constant O(chunkSizeBytes) RAM (4 MB default).
 *
 * A single reusable chunk buffer allows up to 3 deterministic per-chunk retries (250ms, 750ms,
 * 1500ms backoff) on transient IO/5xx failures without re-seeking content:// streams or
 * double-feeding the incremental SHA-256 digest.
 */
class TransferEngine(
    private val repo: QueueRepository,
    private val snapshotter: UriSnapshotter,
    private val connector: TransferHostConnector,
    private val openInput: (TransferFileEntity) -> InputStream,
    private val chunkSizeBytes: Int = CHUNK_SIZE_BYTES,
    private val pollIntervalMs: Long = 2500L,
    private val callbacks: TransferCallbacks? = null,
    private val pairStore: PairStore? = null,
    private val retryBackoffsMs: List<Long> = DEFAULT_RETRY_BACKOFFS_MS,
    private val clockMs: () -> Long = System::currentTimeMillis,
) {
    private val pausedIds = ConcurrentHashMap.newKeySet<String>()
    private val cancelledIds = ConcurrentHashMap.newKeySet<String>()
    private val activeSignals = ConcurrentHashMap<String, TransferSignalBox>()

    init {
        require(chunkSizeBytes > 0) { "chunkSizeBytes must be > 0 (got $chunkSizeBytes)" }
        require(pollIntervalMs > 0L) { "pollIntervalMs must be > 0 (got $pollIntervalMs)" }
    }

    suspend fun processNextPending(): TransferRunOutcome {
        val now = clockMs()
        val next = repo.getPending().firstOrNull { item ->
            val state = item.transfer.state
            item.transfer.transferId !in cancelledIds &&
                (state == TransferState.QUEUED ||
                    state == TransferState.WAITING_DEST ||
                    state == TransferState.TRANSFERRING) &&
                item.transfer.nextRetryAtMs <= now
        } ?: return TransferRunOutcome.IDLE
        return runTransfer(next.transfer.transferId)
    }

    suspend fun pauseTransfer(transferId: String) {
        pausedIds.add(transferId)
        activeSignals[transferId]?.emit(WaitSignal.Paused)
        repo.updateTransferState(
            transferId = transferId,
            state = TransferState.PAUSED,
            errorMessage = null,
            updatedAtMs = clockMs(),
        )
        callbacks?.onStateChanged(transferId, TransferState.PAUSED)
    }

    suspend fun cancelTransfer(transferId: String) {
        val wasActive = activeSignals[transferId] != null
        cancelledIds.add(transferId)
        pausedIds.remove(transferId)
        activeSignals[transferId]?.emit(WaitSignal.Cancelled)
        snapshotter.deleteTransferSnapshots(transferId)
        repo.clearSnapshotPaths(transferId)
        repo.deleteTransfer(transferId)
        try {
            connector.connect()?.first?.cancel(transferId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Best-effort remote cancellation; local cleanup always proceeds.
        }
        if (!wasActive && activeSignals[transferId] == null) {
            cancelledIds.remove(transferId)
        }
    }

    suspend fun runTransfer(transferId: String): TransferRunOutcome {
        val record = repo.getById(transferId) ?: return TransferRunOutcome.IDLE
        if (record.transfer.state == TransferState.COMPLETED) {
            return TransferRunOutcome.IDLE
        }

        // Explicit runTransfer clears any prior pause flag so resumed transfers can proceed.
        pausedIds.remove(transferId)

        val connected = try {
            connector.connect()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return markOffline(transferId, e.message ?: "Host unreachable")
        } ?: return markOffline(transferId, "Laptop offline")

        val api = connected.first
        val signalBox = TransferSignalBox()
        activeSignals[transferId] = signalBox
        var webSocket: WebSocket? = null

        try {
            webSocket = openEventSocket(api, transferId, signalBox)

            val offerReq = TransferOfferRequestDto(
                transferId = record.transfer.transferId,
                clientCreatedAt = record.transfer.createdAt,
                files = record.files.map { file ->
                    TransferOfferFileDto(
                        fileId = file.fileId,
                        relativePath = file.relativePath,
                        sizeBytes = file.sizeBytes,
                        mimeType = file.mimeType,
                        sha256 = file.sha256,
                    )
                },
                totalBytes = record.transfer.totalBytes,
            )

            val offerRes = try {
                api.offer(offerReq)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                return handleTransportOrApiError(transferId, e)
            }

            var resumeOffsets: Map<String, Long> = offerRes.resumeOffsets.orEmpty()

            when (offerRes.status.uppercase()) {
                "REJECTED" -> {
                    return failTransfer(
                        transferId = transferId,
                        reason = offerRes.error ?: "Transfer rejected",
                        deleteSnapshots = true,
                    )
                }

                "PAUSED" -> {
                    return pauseOutcome(transferId)
                }

                "WAITING_DEST" -> {
                    val waitOutcome = awaitAcceptance(transferId, api, offerReq, signalBox)
                    when (waitOutcome) {
                        is WaitOutcome.Accepted -> {
                            if (waitOutcome.resumeOffsets.isNotEmpty()) {
                                resumeOffsets = waitOutcome.resumeOffsets
                            }
                        }

                        is WaitOutcome.Finished -> return waitOutcome.outcome
                    }
                }

                "ACCEPTED" -> Unit

                else -> {
                    return failTransfer(
                        transferId = transferId,
                        reason = offerRes.error ?: "Unexpected offer status: ${offerRes.status}",
                        deleteSnapshots = false,
                    )
                }
            }

            when (checkControlState(transferId, signalBox)) {
                ControlState.CANCELLED -> return handleCancelled(transferId)
                ControlState.PAUSED -> return pauseOutcome(transferId)
                ControlState.REJECTED -> return failTransfer(
                    transferId,
                    signalBox.terminalError ?: "Transfer rejected",
                    deleteSnapshots = true,
                )

                ControlState.FAILED -> return failTransfer(
                    transferId,
                    signalBox.terminalError ?: "Transfer failed",
                    deleteSnapshots = false,
                )

                ControlState.CONTINUE -> Unit
            }

            repo.updateTransferState(transferId, TransferState.TRANSFERRING, null, clockMs())
            callbacks?.onStateChanged(transferId, TransferState.TRANSFERRING)

            val fileBytesSent = record.files.associateTo(mutableMapOf()) { it.fileId to it.bytesSent }
            val completedFiles = ArrayList<CompleteFileDto>(record.files.size)
            var reusableBuffer: ByteArray? = null

            for (file in record.files) {
                when (val control = checkControlState(transferId, signalBox)) {
                    ControlState.CONTINUE -> Unit
                    else -> return outcomeForControl(transferId, control, signalBox)
                }

                val existingSha = file.sha256?.takeIf { it.isNotBlank() }?.lowercase()
                if (file.state == TransferState.COMPLETED && existingSha != null) {
                    fileBytesSent[file.fileId] = file.sizeBytes
                    completedFiles.add(CompleteFileDto(file.fileId, existingSha))
                    continue
                }

                val head = try {
                    api.headFile(transferId, file.fileId)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    return handleTransportOrApiError(transferId, e)
                }

                val rawOffset = head?.bytesReceived ?: resumeOffsets[file.fileId] ?: 0L
                val startOffset = rawOffset.coerceIn(0L, file.sizeBytes)
                fileBytesSent[file.fileId] = startOffset
                repo.updateFileProgress(transferId, file.fileId, startOffset, TransferState.TRANSFERRING)
                val initialTotalSent = fileBytesSent.values.sum()
                repo.updateTransferProgress(transferId, initialTotalSent, clockMs())

                val fileSha256 = if (file.sizeBytes == 0L) {
                    val putResult = try {
                        putChunkWithRetry(
                            transferId = transferId,
                            signalBox = signalBox,
                        ) {
                            api.putChunk(
                                transferId = transferId,
                                fileId = file.fileId,
                                offset = 0L,
                                totalSize = 0L,
                                contentLength = 0L,
                            ) { _ -> }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: ControlInterruptedException) {
                        return outcomeForControl(transferId, e.state, signalBox)
                    } catch (e: Exception) {
                        return handleTransportOrApiError(transferId, e)
                    }
                    if (putResult.bytesReceived < 0L) {
                        return failTransfer(transferId, "Invalid bytesReceived for empty file", deleteSnapshots = false)
                    }
                    StreamingHasher.EMPTY_SHA256
                } else {
                    val buffer = reusableBuffer ?: ByteArray(chunkSizeBytes).also { reusableBuffer = it }
                    val digest = StreamingHasher.newDigest()
                    var offset = startOffset

                    val uploadError = try {
                        guardSourceAccess(file) { openInput(file) }.use { input ->
                            if (startOffset > 0L) {
                                try {
                                    guardSourceAccess(file) {
                                        StreamingHasher.updateRange(digest, input, startOffset)
                                    }
                                } catch (e: EOFException) {
                                    throw SourceEofException(
                                        e.message ?: "Unexpected EOF for ${file.relativePath} before offset $startOffset",
                                        e,
                                    )
                                }
                            }
                            while (offset < file.sizeBytes) {
                                val control = checkControlState(transferId, signalBox)
                                if (control != ControlState.CONTINUE) {
                                    return outcomeForControl(transferId, control, signalBox)
                                }
                                val targetBytes = minOf(buffer.size.toLong(), file.sizeBytes - offset).toInt()
                                val filled = guardSourceAccess(file) {
                                    readFullyUpTo(input, buffer, targetBytes)
                                }
                                if (filled == 0) {
                                    throw SourceEofException(
                                        "Unexpected EOF for ${file.relativePath} at offset $offset of ${file.sizeBytes}",
                                    )
                                }
                                val chunkOffset = offset
                                putChunkWithRetry(
                                    transferId = transferId,
                                    signalBox = signalBox,
                                ) {
                                    api.putChunk(
                                        transferId = transferId,
                                        fileId = file.fileId,
                                        offset = chunkOffset,
                                        totalSize = file.sizeBytes,
                                        contentLength = filled.toLong(),
                                    ) { sink ->
                                        sink.write(buffer, 0, filled)
                                    }
                                }
                                // Only advance digest and persisted progress after HTTP PUT succeeds.
                                digest.update(buffer, 0, filled)
                                offset += filled.toLong()
                                fileBytesSent[file.fileId] = offset
                                val totalSent = fileBytesSent.values.sum()
                                repo.updateFileProgress(transferId, file.fileId, offset, TransferState.TRANSFERRING)
                                repo.updateTransferProgress(transferId, totalSent, clockMs())
                                callbacks?.onProgress(
                                    transferId = transferId,
                                    fileId = file.fileId,
                                    fileBytesSent = offset,
                                    totalBytesSent = totalSent,
                                    totalBytes = record.transfer.totalBytes,
                                )
                            }
                        }
                        null
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: ControlInterruptedException) {
                        return outcomeForControl(transferId, e.state, signalBox)
                    } catch (e: SourceUnavailableException) {
                        e
                    } catch (e: SourceEofException) {
                        e
                    } catch (e: ApiException) {
                        e
                    } catch (e: IOException) {
                        e
                    }

                    if (uploadError != null) {
                        return when (uploadError) {
                            is SourceUnavailableException -> {
                                val reason = uploadError.message ?: "Source file unavailable"
                                repo.updateFileState(transferId, file.fileId, TransferState.FAILED, reason)
                                failTransfer(transferId, reason, deleteSnapshots = false)
                            }

                            is SourceEofException -> {
                                val reason = uploadError.message ?: "Unexpected EOF"
                                repo.updateFileState(transferId, file.fileId, TransferState.FAILED, reason)
                                failTransfer(transferId, reason, deleteSnapshots = false)
                            }

                            else -> handleTransportOrApiError(transferId, uploadError)
                        }
                    }

                    StreamingHasher.hex(digest)
                }

                repo.updateFileSha256(transferId, file.fileId, fileSha256)
                repo.updateFileCompleted(transferId, file.fileId, fileSha256)
                fileBytesSent[file.fileId] = file.sizeBytes
                val totalSent = fileBytesSent.values.sum()
                repo.updateTransferProgress(transferId, totalSent, clockMs())
                completedFiles.add(CompleteFileDto(file.fileId, fileSha256))
            }

            when (val control = checkControlState(transferId, signalBox)) {
                ControlState.CONTINUE -> Unit
                else -> return outcomeForControl(transferId, control, signalBox)
            }

            try {
                api.complete(transferId, completedFiles)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                return handleTransportOrApiError(transferId, e)
            }

            repo.updateTransferState(transferId, TransferState.COMPLETED, null, clockMs())
            snapshotter.deleteTransferSnapshots(transferId)
            repo.clearSnapshotPaths(transferId)
            callbacks?.onStateChanged(transferId, TransferState.COMPLETED)
            callbacks?.onCompleted(transferId, record.files.size, record.transfer.totalBytes)
            return TransferRunOutcome.COMPLETED(
                transferId = transferId,
                fileCount = record.files.size,
                totalBytes = record.transfer.totalBytes,
            )
        } finally {
            activeSignals.remove(transferId, signalBox)
            cancelledIds.remove(transferId)
            try {
                webSocket?.close(1000, "done")
            } catch (_: Exception) {
                // Ignore close failures on teardown.
            }
        }
    }

    private fun openEventSocket(
        api: IslandApiClient,
        transferId: String,
        signalBox: TransferSignalBox,
    ): WebSocket? = try {
        api.openWebSocket(
            listener = { event ->
                when (event) {
                    is LanWsEvent.Accepted -> {
                        if (event.transferId == transferId) {
                            signalBox.emit(WaitSignal.Accepted)
                        }
                    }

                    is LanWsEvent.Failed -> {
                        if (event.transferId == transferId) {
                            signalBox.emit(WaitSignal.Failed(event.error.ifBlank { "Transfer failed" }))
                        }
                    }

                    is LanWsEvent.StatusChanged -> {
                        if (event.transferId == transferId) {
                            when (event.status.uppercase()) {
                                "ACCEPTED" -> signalBox.emit(WaitSignal.Accepted)
                                "REJECTED" -> signalBox.emit(
                                    WaitSignal.Rejected(event.error ?: "Transfer rejected"),
                                )

                                "CANCELLED" -> signalBox.emit(WaitSignal.Cancelled)
                                "PAUSED" -> signalBox.emit(WaitSignal.Paused)
                                "FAILED" -> signalBox.emit(
                                    WaitSignal.Failed(event.error ?: "Transfer failed"),
                                )

                                else -> Unit
                            }
                        }
                    }

                    is LanWsEvent.EdgeUpdated -> {
                        pairStore?.updateAssignedEdge(event.edge)
                        callbacks?.onEdgeUpdated(event.edge)
                    }

                    else -> Unit
                }
            },
            onFailure = {
                signalBox.emit(WaitSignal.PollNeeded)
            },
        )
    } catch (_: Exception) {
        null
    }

    private suspend fun awaitAcceptance(
        transferId: String,
        api: IslandApiClient,
        offerReq: TransferOfferRequestDto,
        signalBox: TransferSignalBox,
    ): WaitOutcome {
        repo.updateTransferState(transferId, TransferState.WAITING_DEST, null, clockMs())
        callbacks?.onStateChanged(transferId, TransferState.WAITING_DEST)

        while (true) {
            when (val control = checkControlState(transferId, signalBox)) {
                ControlState.CONTINUE -> Unit
                else -> return WaitOutcome.Finished(outcomeForControl(transferId, control, signalBox))
            }

            val signal = signalBox.takePendingOrAwait(pollIntervalMs)
            when (signal) {
                is WaitSignal.Accepted -> return WaitOutcome.Accepted(emptyMap())
                is WaitSignal.Rejected -> {
                    return WaitOutcome.Finished(
                        failTransfer(transferId, signal.error, deleteSnapshots = true),
                    )
                }

                is WaitSignal.Failed -> {
                    return WaitOutcome.Finished(
                        failTransfer(transferId, signal.error, deleteSnapshots = false),
                    )
                }

                is WaitSignal.Paused -> return WaitOutcome.Finished(pauseOutcome(transferId))
                is WaitSignal.Cancelled -> return WaitOutcome.Finished(handleCancelled(transferId))
                is WaitSignal.PollNeeded, null -> {
                    val pollRes = try {
                        api.offer(offerReq)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        return WaitOutcome.Finished(handleTransportOrApiError(transferId, e))
                    }
                    when (pollRes.status.uppercase()) {
                        "ACCEPTED" -> return WaitOutcome.Accepted(pollRes.resumeOffsets.orEmpty())
                        "REJECTED" -> {
                            return WaitOutcome.Finished(
                                failTransfer(
                                    transferId,
                                    pollRes.error ?: "Transfer rejected",
                                    deleteSnapshots = true,
                                ),
                            )
                        }

                        "PAUSED" -> return WaitOutcome.Finished(pauseOutcome(transferId))
                        "WAITING_DEST" -> Unit
                        else -> {
                            return WaitOutcome.Finished(
                                failTransfer(
                                    transferId,
                                    pollRes.error ?: "Unexpected offer status: ${pollRes.status}",
                                    deleteSnapshots = false,
                                ),
                            )
                        }
                    }
                }
            }
        }
    }

    private suspend fun putChunkWithRetry(
        transferId: String,
        signalBox: TransferSignalBox,
        action: suspend () -> PutChunkResult,
    ): PutChunkResult {
        var attempt = 0
        while (true) {
            try {
                return action()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isRetryableError(e) || attempt >= retryBackoffsMs.size) {
                    throw e
                }
                val control = checkControlState(transferId, signalBox)
                if (control != ControlState.CONTINUE) {
                    throw ControlInterruptedException(control)
                }
                delay(retryBackoffsMs[attempt])
                attempt++
            }
        }
    }

    private inline fun <T> guardSourceAccess(file: TransferFileEntity, block: () -> T): T = try {
        block()
    } catch (e: FileNotFoundException) {
        throw SourceUnavailableException(
            e.message?.takeIf { it.isNotBlank() } ?: "Source file not found: ${file.relativePath}",
            e,
        )
    } catch (e: SecurityException) {
        throw SourceUnavailableException(
            e.message?.takeIf { it.isNotBlank() } ?: "Permission denied for ${file.relativePath}",
            e,
        )
    }

    private fun readFullyUpTo(input: InputStream, buffer: ByteArray, targetBytes: Int): Int {
        var filled = 0
        while (filled < targetBytes) {
            val read = input.read(buffer, filled, targetBytes - filled)
            if (read == -1) break
            filled += read
        }
        return filled
    }

    private suspend fun checkControlState(
        transferId: String,
        signalBox: TransferSignalBox,
    ): ControlState {
        if (transferId in cancelledIds) return ControlState.CANCELLED
        if (transferId in pausedIds) return ControlState.PAUSED
        when (signalBox.terminalControl()) {
            ControlState.CONTINUE -> Unit
            else -> return signalBox.terminalControl()
        }
        val current = repo.getById(transferId) ?: return ControlState.CANCELLED
        return if (current.transfer.state == TransferState.PAUSED) {
            ControlState.PAUSED
        } else {
            ControlState.CONTINUE
        }
    }

    private suspend fun outcomeForControl(
        transferId: String,
        control: ControlState,
        signalBox: TransferSignalBox,
    ): TransferRunOutcome = when (control) {
        ControlState.CANCELLED -> handleCancelled(transferId)
        ControlState.PAUSED -> pauseOutcome(transferId)
        ControlState.REJECTED -> failTransfer(
            transferId,
            signalBox.terminalError ?: "Transfer rejected",
            deleteSnapshots = true,
        )

        ControlState.FAILED -> failTransfer(
            transferId,
            signalBox.terminalError ?: "Transfer failed",
            deleteSnapshots = false,
        )

        ControlState.CONTINUE -> TransferRunOutcome.IDLE
    }

    private suspend fun handleCancelled(transferId: String): TransferRunOutcome {
        if (transferId !in cancelledIds && repo.getById(transferId) != null) {
            return failTransfer(transferId, "Cancelled", deleteSnapshots = true)
        }
        snapshotter.deleteTransferSnapshots(transferId)
        return TransferRunOutcome.FAILED(transferId, "Cancelled")
    }

    private suspend fun pauseOutcome(transferId: String): TransferRunOutcome {
        repo.updateTransferState(transferId, TransferState.PAUSED, null, clockMs())
        callbacks?.onStateChanged(transferId, TransferState.PAUSED)
        return TransferRunOutcome.PAUSED(transferId)
    }

    private suspend fun markOffline(transferId: String, reason: String): TransferRunOutcome {
        repo.updateTransferState(transferId, TransferState.QUEUED, reason, clockMs())
        callbacks?.onStateChanged(transferId, TransferState.QUEUED)
        return TransferRunOutcome.OFFLINE(transferId, reason)
    }

    private suspend fun failTransfer(
        transferId: String,
        reason: String,
        deleteSnapshots: Boolean,
    ): TransferRunOutcome {
        repo.updateTransferState(transferId, TransferState.FAILED, reason, clockMs())
        if (deleteSnapshots) {
            snapshotter.deleteTransferSnapshots(transferId)
            repo.clearSnapshotPaths(transferId)
        }
        callbacks?.onStateChanged(transferId, TransferState.FAILED)
        callbacks?.onFailed(transferId, reason)
        return TransferRunOutcome.FAILED(transferId, reason)
    }

    private suspend fun handleTransportOrApiError(
        transferId: String,
        error: Exception,
    ): TransferRunOutcome {
        val reason = error.message ?: error.javaClass.simpleName
        return if (isRetryableError(error)) {
            markOffline(transferId, reason)
        } else {
            // Preserve snapshots on non-retryable API errors (e.g. 401 re-pair needed, 507 disk full).
            failTransfer(transferId, reason, deleteSnapshots = false)
        }
    }

    private fun isRetryableError(error: Throwable): Boolean = when (error) {
        is CancellationException -> false
        is ApiException -> error.statusCode >= 500 && error.statusCode != 507
        is IOException -> true
        else -> false
    }

    private enum class ControlState {
        CONTINUE,
        PAUSED,
        CANCELLED,
        REJECTED,
        FAILED,
    }

    private class ControlInterruptedException(val state: ControlState) : RuntimeException()

    private class SourceEofException(message: String, cause: Throwable? = null) : IOException(message, cause)

    private class SourceUnavailableException(message: String, cause: Throwable) : RuntimeException(message, cause)

    private sealed class WaitSignal {
        data object Accepted : WaitSignal()
        data class Rejected(val error: String) : WaitSignal()
        data class Failed(val error: String) : WaitSignal()
        data object Paused : WaitSignal()
        data object Cancelled : WaitSignal()
        data object PollNeeded : WaitSignal()
    }

    private sealed class WaitOutcome {
        data class Accepted(val resumeOffsets: Map<String, Long>) : WaitOutcome()
        data class Finished(val outcome: TransferRunOutcome) : WaitOutcome()
    }

    private class TransferSignalBox {
        private val lock = Any()
        private var pendingSignal: WaitSignal? = null
        private var waiter: CompletableDeferred<WaitSignal>? = null

        @Volatile
        private var terminal: ControlState = ControlState.CONTINUE

        @Volatile
        var terminalError: String? = null
            private set

        fun emit(signal: WaitSignal) {
            val toComplete: CompletableDeferred<WaitSignal>?
            synchronized(lock) {
                when (signal) {
                    is WaitSignal.Rejected -> {
                        terminal = ControlState.REJECTED
                        terminalError = signal.error
                    }

                    is WaitSignal.Failed -> {
                        terminal = ControlState.FAILED
                        terminalError = signal.error
                    }

                    WaitSignal.Paused -> terminal = ControlState.PAUSED
                    WaitSignal.Cancelled -> terminal = ControlState.CANCELLED
                    WaitSignal.Accepted, WaitSignal.PollNeeded -> Unit
                }
                toComplete = waiter
                if (toComplete != null) {
                    waiter = null
                } else {
                    // Never overwrite a stronger accepted/terminal signal with PollNeeded.
                    if (pendingSignal == null || signal != WaitSignal.PollNeeded) {
                        pendingSignal = signal
                    }
                }
            }
            toComplete?.complete(signal)
        }

        fun terminalControl(): ControlState = terminal

        suspend fun takePendingOrAwait(timeoutMs: Long): WaitSignal? {
            val deferred: CompletableDeferred<WaitSignal>
            synchronized(lock) {
                val existing = pendingSignal
                if (existing != null) {
                    pendingSignal = null
                    return existing
                }
                deferred = CompletableDeferred()
                waiter = deferred
            }
            val result = withTimeoutOrNull(timeoutMs) {
                deferred.await()
            }
            if (result == null) {
                synchronized(lock) {
                    if (waiter === deferred) {
                        waiter = null
                    }
                }
            }
            return result
        }
    }

    companion object {
        val DEFAULT_RETRY_BACKOFFS_MS: List<Long> = listOf(250L, 750L, 1500L)
    }
}
