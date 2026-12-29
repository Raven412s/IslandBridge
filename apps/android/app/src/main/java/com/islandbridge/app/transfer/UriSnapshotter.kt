package com.islandbridge.app.transfer

import android.os.StatFs
import com.islandbridge.app.model.MIN_FREE_SPACE_MARGIN_BYTES
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CancellationException

class InsufficientSpaceException(
    val requiredBytes: Long,
    val availableBytes: Long,
    message: String,
) : IOException(message)

interface FreeSpaceProvider {
    fun availableBytes(dir: File): Long
}

class StatFsFreeSpaceProvider : FreeSpaceProvider {
    override fun availableBytes(dir: File): Long {
        var existing: File? = dir
        while (existing != null && !existing.exists()) {
            existing = existing.parentFile
        }
        if (existing == null) return 0L
        return StatFs(existing.absolutePath).availableBytes
    }
}

data class SnapshotResult(
    val file: File,
    val bytesCopied: Long,
    val sha256: String,
)

class UriSnapshotter(
    private val queueRootDir: File,
    private val freeSpace: FreeSpaceProvider = StatFsFreeSpaceProvider(),
    private val marginBytes: Long = MIN_FREE_SPACE_MARGIN_BYTES,
) {
    init {
        require(marginBytes >= 0L) { "marginBytes must be >= 0 (got $marginBytes)" }
    }

    fun snapshot(
        transferId: String,
        fileId: String,
        expectedSizeBytes: Long,
        isCancelled: () -> Boolean = { false },
        openStream: () -> InputStream,
    ): SnapshotResult {
        require(expectedSizeBytes >= 0L) { "expectedSizeBytes must be >= 0 (got $expectedSizeBytes)" }
        if (isCancelled()) {
            throw CancellationException("Snapshot cancelled before start")
        }
        val safeTransferId = validateSegment("transferId", transferId)
        val safeFileId = validateSegment("fileId", fileId)

        val requiredBytes = if (expectedSizeBytes > Long.MAX_VALUE - marginBytes) {
            Long.MAX_VALUE
        } else {
            expectedSizeBytes + marginBytes
        }
        val available = freeSpace.availableBytes(queueRootDir)
        if (available < requiredBytes) {
            throw InsufficientSpaceException(
                requiredBytes = requiredBytes,
                availableBytes = available,
                message = "Insufficient storage to queue file: need $requiredBytes bytes, available $available bytes",
            )
        }

        val transferDir = File(queueRootDir, safeTransferId)
        val createdDir = !transferDir.exists()
        if (!transferDir.exists() && !transferDir.mkdirs()) {
            throw IOException("Failed to create snapshot directory: ${transferDir.absolutePath}")
        }
        val targetFile = File(transferDir, safeFileId)
        val digest = StreamingHasher.newDigest()
        val buffer = ByteArray(COPY_BUFFER_SIZE)
        var totalCopied = 0L

        try {
            openStream().use { input ->
                FileOutputStream(targetFile).use { output ->
                    while (true) {
                        if (isCancelled()) {
                            throw CancellationException("Snapshot cancelled during copy")
                        }
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        totalCopied += read.toLong()
                    }
                    output.flush()
                }
            }
            return SnapshotResult(
                file = targetFile,
                bytesCopied = totalCopied,
                sha256 = StreamingHasher.hex(digest),
            )
        } catch (t: Throwable) {
            if (targetFile.exists()) {
                targetFile.delete()
            }
            if (createdDir && transferDir.exists() && transferDir.list().isNullOrEmpty()) {
                transferDir.delete()
            }
            throw t
        }
    }

    fun deleteTransferSnapshots(transferId: String) {
        val safeTransferId = validateSegment("transferId", transferId)
        val transferDir = File(queueRootDir, safeTransferId)
        if (transferDir.exists()) {
            transferDir.deleteRecursively()
        }
    }

    fun computeTotalSnapshotBytes(): Long {
        if (!queueRootDir.exists()) return 0L
        return queueRootDir.walkTopDown()
            .filter { it.isFile }
            .sumOf { it.length() }
    }

    private fun validateSegment(name: String, value: String): String {
        require(value.isNotBlank()) { "$name must not be blank" }
        require(
            value != "." &&
                value != ".." &&
                '/' !in value &&
                '\\' !in value &&
                '\u0000' !in value,
        ) { "Invalid path segment for $name: '$value'" }
        return value
    }

    companion object {
        private const val COPY_BUFFER_SIZE = 64 * 1024
    }
}
