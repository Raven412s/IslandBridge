package com.islandbridge.app.transfer

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.bg.TransferForegroundService
import com.islandbridge.app.data.TransferEntity
import com.islandbridge.app.data.TransferFileEntity
import com.islandbridge.app.model.MIN_FREE_SPACE_MARGIN_BYTES
import com.islandbridge.app.model.TransferState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.time.Instant
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID

data class PendingUriItem(
    val uri: Uri,
    val relativePath: String,
    val sizeBytes: Long,
    val mimeType: String,
    val requiresSnapshot: Boolean,
)

data class SafEntry(
    val documentId: String,
    val uri: Uri,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val isDirectory: Boolean,
)

sealed class SafListResult {
    data class Success(val entries: List<SafEntry>) : SafListResult()
    data class Error(val message: String) : SafListResult()
}

sealed class EnqueueResult {
    data class Queued(
        val transferId: String,
        val fileCount: Int,
        val totalBytes: Long,
        val snapshotted: Boolean,
    ) : EnqueueResult()

    data class InsufficientSpace(
        val requiredBytes: Long,
        val availableBytes: Long,
    ) : EnqueueResult()

    data object Empty : EnqueueResult()

    data class Error(val message: String) : EnqueueResult()
}

object TransferEnqueueHelper {
    private val drivePrefixRegex = Regex("^[A-Za-z]:/+")
    private val windowsReservedCharsRegex = Regex("[:*?\"<>|]")
    private const val DEFAULT_MIME = "application/octet-stream"
    private const val DEFAULT_FILE_NAME = "file"
    private const val CONTENT_SCHEME = "content"

    fun isAllowedShareScheme(scheme: String?): Boolean =
        scheme != null && scheme.equals(CONTENT_SCHEME, ignoreCase = true)

    fun sanitizeRelativePath(raw: String): String {
        val segments = sanitizeSegments(raw)
        return if (segments.isEmpty()) DEFAULT_FILE_NAME else segments.joinToString("/")
    }

    fun joinRelativePath(folder: String?, name: String): String {
        val folderSegments = if (folder.isNullOrBlank()) emptyList() else sanitizeSegments(folder)
        val nameSegments = sanitizeSegments(name).ifEmpty { listOf(DEFAULT_FILE_NAME) }
        return (folderSegments + nameSegments).joinToString("/")
    }

    fun deduplicateRelativePaths(paths: List<String>): List<String> {
        val usedLower = HashSet<String>(paths.size)
        val result = ArrayList<String>(paths.size)
        for (raw in paths) {
            val normalized = sanitizeRelativePath(raw)
            if (usedLower.add(normalized.lowercase(Locale.ROOT))) {
                result.add(normalized)
                continue
            }
            val slashIdx = normalized.lastIndexOf('/')
            val dirPrefix = if (slashIdx >= 0) normalized.substring(0, slashIdx + 1) else ""
            val fileName = if (slashIdx >= 0) normalized.substring(slashIdx + 1) else normalized
            val dotIdx = fileName.lastIndexOf('.')
            val hasExtension = dotIdx > 0
            val baseName = if (hasExtension) fileName.substring(0, dotIdx) else fileName
            val extension = if (hasExtension) fileName.substring(dotIdx) else ""

            var counter = 1
            while (true) {
                val candidate = "$dirPrefix$baseName ($counter)$extension"
                if (usedLower.add(candidate.lowercase(Locale.ROOT))) {
                    result.add(candidate)
                    break
                }
                counter++
            }
        }
        return result
    }

    suspend fun resolveShareUris(
        context: Context,
        uris: List<Uri>,
        requiresSnapshot: Boolean,
    ): List<PendingUriItem> = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val uniqueUris = uris.distinct()
        val rawItems = ArrayList<PendingUriItem>(uniqueUris.size)

        for ((index, uri) in uniqueUris.withIndex()) {
            if (requiresSnapshot && !isAllowedShareScheme(uri.scheme)) {
                rawItems.add(
                    PendingUriItem(
                        uri = uri,
                        relativePath = buildFallbackName(uri, DEFAULT_MIME, index + 1),
                        sizeBytes = -1L,
                        mimeType = DEFAULT_MIME,
                        requiresSnapshot = true,
                    ),
                )
                continue
            }

            val mimeType = try {
                resolver.getType(uri)?.takeIf { it.isNotBlank() } ?: DEFAULT_MIME
            } catch (_: Exception) {
                DEFAULT_MIME
            }

            var displayName: String? = null
            var sizeBytes = -1L
            try {
                resolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                    null,
                    null,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                            displayName = cursor.getString(nameIdx)
                        }
                        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                            val queried = cursor.getLong(sizeIdx)
                            if (queried >= 0L) {
                                sizeBytes = queried
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Provider may refuse metadata query; fall back safely below.
            }

            if (sizeBytes < 0L) {
                sizeBytes = queryAssetLengthOrNegative(context, uri)
            }

            val fallbackName = buildFallbackName(uri, mimeType, index + 1)
            val safeName = sanitizeRelativePath(displayName?.takeIf { it.isNotBlank() } ?: fallbackName)
            rawItems.add(
                PendingUriItem(
                    uri = uri,
                    relativePath = safeName,
                    sizeBytes = sizeBytes,
                    mimeType = mimeType,
                    requiresSnapshot = requiresSnapshot,
                ),
            )
        }

        val uniquePaths = deduplicateRelativePaths(rawItems.map { it.relativePath })
        rawItems.mapIndexed { idx, item -> item.copy(relativePath = uniquePaths[idx]) }
    }

    suspend fun resolveDocumentTree(
        context: Context,
        treeUri: Uri,
        rootFolderName: String? = null,
    ): List<PendingUriItem> = withContext(Dispatchers.IO) {
        val rootDocId = try {
            DocumentsContract.getTreeDocumentId(treeUri)
        } catch (_: Exception) {
            return@withContext emptyList()
        }
        val resolvedRoot = rootFolderName?.takeIf { it.isNotBlank() }
            ?: queryDocumentDisplayName(context, treeUri, rootDocId)
            ?: "folder"
        resolveSubtree(
            context = context,
            treeUri = treeUri,
            startDocId = rootDocId,
            startFolderPath = sanitizeRelativePath(resolvedRoot),
        )
    }

    suspend fun resolveSubtree(
        context: Context,
        treeUri: Uri,
        startDocId: String,
        startFolderPath: String,
    ): List<PendingUriItem> = withContext(Dispatchers.IO) {
        val visitedDocIds = HashSet<String>()
        val queue = ArrayDeque<Pair<String, String>>()
        queue.add(startDocId to startFolderPath)
        visitedDocIds.add(startDocId)

        val collected = ArrayList<PendingUriItem>()
        while (queue.isNotEmpty()) {
            coroutineContext.ensureActive()
            val (dirDocId, folderPath) = queue.removeFirst()
            val children = when (val listed = listSafChildrenInternal(context, treeUri, dirDocId)) {
                is SafListResult.Success -> listed.entries
                is SafListResult.Error -> throw IOException(listed.message)
            }
            for (child in children) {
                coroutineContext.ensureActive()
                if (child.isDirectory) {
                    if (visitedDocIds.add(child.documentId)) {
                        queue.add(child.documentId to joinRelativePath(folderPath, child.name))
                    }
                } else {
                    val mime = child.mimeType.ifBlank { DEFAULT_MIME }
                    collected.add(
                        PendingUriItem(
                            uri = child.uri,
                            relativePath = joinRelativePath(folderPath, child.name),
                            sizeBytes = child.sizeBytes,
                            mimeType = mime,
                            requiresSnapshot = false,
                        ),
                    )
                }
            }
        }

        val uniquePaths = deduplicateRelativePaths(collected.map { it.relativePath })
        collected.mapIndexed { idx, item -> item.copy(relativePath = uniquePaths[idx]) }
    }

    suspend fun listSafChildren(
        context: Context,
        treeUri: Uri,
        parentDocId: String,
    ): SafListResult = withContext(Dispatchers.IO) {
        listSafChildrenInternal(context, treeUri, parentDocId)
    }

    fun queryDocumentDisplayName(
        context: Context,
        treeUri: Uri,
        documentId: String,
    ): String? {
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, documentId)
        return try {
            context.contentResolver.query(
                docUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    if (idx >= 0 && !cursor.isNull(idx)) cursor.getString(idx) else null
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    suspend fun enqueueItems(
        app: IslandBridgeApp,
        items: List<PendingUriItem>,
        triggerImmediate: Boolean = true,
    ): EnqueueResult = withContext(Dispatchers.IO) {
        if (items.isEmpty()) return@withContext EnqueueResult.Empty

        for (item in items) {
            if (item.requiresSnapshot && !isAllowedShareScheme(item.uri.scheme)) {
                return@withContext EnqueueResult.Error(
                    "Unsupported URI scheme for shared item: ${item.uri.scheme ?: "none"}",
                )
            }
        }

        val transferId = UUID.randomUUID().toString()
        val uniquePaths = deduplicateRelativePaths(items.map { it.relativePath })
        val needsSnapshot = items.any { it.requiresSnapshot }
        val queueDir = File(app.filesDir, "queue")
        val freeSpaceProvider = StatFsFreeSpaceProvider()

        if (needsSnapshot) {
            var totalKnownBytes = 0L
            for (item in items) {
                if (item.requiresSnapshot && item.sizeBytes > 0L) {
                    totalKnownBytes = saturatingAdd(totalKnownBytes, item.sizeBytes)
                }
            }
            val requiredUpfront = saturatingAdd(totalKnownBytes, MIN_FREE_SPACE_MARGIN_BYTES)
            val availableUpfront = freeSpaceProvider.availableBytes(queueDir)
            if (availableUpfront < requiredUpfront) {
                return@withContext EnqueueResult.InsufficientSpace(
                    requiredBytes = requiredUpfront,
                    availableBytes = availableUpfront,
                )
            }
        }

        val fileEntities = ArrayList<TransferFileEntity>(items.size)
        var remainingKnownSnapshotBytes = items.fold(0L) { acc, item ->
            if (item.requiresSnapshot && item.sizeBytes > 0L) saturatingAdd(acc, item.sizeBytes) else acc
        }
        var anySnapshotted = false

        try {
            for ((index, item) in items.withIndex()) {
                val fileId = UUID.randomUUID().toString()
                val relPath = uniquePaths[index]
                val mimeType = item.mimeType.ifBlank { DEFAULT_MIME }

                if (item.requiresSnapshot) {
                    val knownItemBytes = item.sizeBytes.coerceAtLeast(0L)
                    val requiredNow = saturatingAdd(remainingKnownSnapshotBytes, MIN_FREE_SPACE_MARGIN_BYTES)
                    val availableNow = freeSpaceProvider.availableBytes(queueDir)
                    if (availableNow < requiredNow) {
                        app.snapshotter.deleteTransferSnapshots(transferId)
                        return@withContext EnqueueResult.InsufficientSpace(
                            requiredBytes = requiredNow,
                            availableBytes = availableNow,
                        )
                    }

                    val snapshotResult = app.snapshotter.snapshot(
                        transferId = transferId,
                        fileId = fileId,
                        expectedSizeBytes = knownItemBytes,
                        openStream = {
                            app.contentResolver.openInputStream(item.uri)
                                ?: throw FileNotFoundException("Cannot open shared URI for $relPath")
                        },
                        isCancelled = { !coroutineContext.isActive },
                    )
                    anySnapshotted = true

                    if (item.sizeBytes > 0L) {
                        remainingKnownSnapshotBytes = (remainingKnownSnapshotBytes - item.sizeBytes).coerceAtLeast(0L)
                    } else {
                        val availableAfter = freeSpaceProvider.availableBytes(queueDir)
                        if (availableAfter < MIN_FREE_SPACE_MARGIN_BYTES) {
                            app.snapshotter.deleteTransferSnapshots(transferId)
                            return@withContext EnqueueResult.InsufficientSpace(
                                requiredBytes = saturatingAdd(snapshotResult.bytesCopied, MIN_FREE_SPACE_MARGIN_BYTES),
                                availableBytes = availableAfter,
                            )
                        }
                    }

                    fileEntities.add(
                        TransferFileEntity(
                            transferId = transferId,
                            fileId = fileId,
                            relativePath = relPath,
                            mimeType = mimeType,
                            sizeBytes = snapshotResult.bytesCopied,
                            bytesSent = 0L,
                            sha256 = snapshotResult.sha256,
                            uriString = null,
                            snapshotPath = snapshotResult.file.absolutePath,
                            state = TransferState.QUEUED,
                        ),
                    )
                } else {
                    val resolvedSize = if (item.sizeBytes >= 0L) {
                        item.sizeBytes
                    } else {
                        queryAssetLengthOrNegative(app, item.uri)
                    }
                    if (resolvedSize < 0L) {
                        app.snapshotter.deleteTransferSnapshots(transferId)
                        return@withContext EnqueueResult.Error(
                            "Unable to determine file size for $relPath",
                        )
                    }
                    fileEntities.add(
                        TransferFileEntity(
                            transferId = transferId,
                            fileId = fileId,
                            relativePath = relPath,
                            mimeType = mimeType,
                            sizeBytes = resolvedSize,
                            bytesSent = 0L,
                            sha256 = null,
                            uriString = item.uri.toString(),
                            snapshotPath = null,
                            state = TransferState.QUEUED,
                        ),
                    )
                }
            }

            val totalBytes = fileEntities.fold(0L) { acc, f -> saturatingAdd(acc, f.sizeBytes) }
            val nowMs = System.currentTimeMillis()
            val transfer = TransferEntity(
                transferId = transferId,
                createdAt = Instant.now().toString(),
                state = TransferState.QUEUED,
                totalBytes = totalBytes,
                bytesSent = 0L,
                fileCount = fileEntities.size,
                errorMessage = null,
                retryCount = 0,
                nextRetryAtMs = 0L,
                updatedAtMs = nowMs,
            )
            app.queueDao.insertTransferWithFiles(transfer, fileEntities)

            if (triggerImmediate) {
                TransferForegroundService.start(app, transferId)
            }

            EnqueueResult.Queued(
                transferId = transferId,
                fileCount = fileEntities.size,
                totalBytes = totalBytes,
                snapshotted = anySnapshotted,
            )
        } catch (e: CancellationException) {
            app.snapshotter.deleteTransferSnapshots(transferId)
            throw e
        } catch (e: InsufficientSpaceException) {
            app.snapshotter.deleteTransferSnapshots(transferId)
            EnqueueResult.InsufficientSpace(
                requiredBytes = e.requiredBytes,
                availableBytes = e.availableBytes,
            )
        } catch (e: IOException) {
            app.snapshotter.deleteTransferSnapshots(transferId)
            val msg = e.message.orEmpty()
            if (msg.contains("ENOSPC", ignoreCase = true) ||
                msg.contains("No space left", ignoreCase = true)
            ) {
                val needed = items.fold(0L) { acc, item ->
                    if (item.sizeBytes > 0L) saturatingAdd(acc, item.sizeBytes) else acc
                }
                EnqueueResult.InsufficientSpace(
                    requiredBytes = saturatingAdd(needed, MIN_FREE_SPACE_MARGIN_BYTES),
                    availableBytes = freeSpaceProvider.availableBytes(queueDir),
                )
            } else {
                EnqueueResult.Error(msg.ifBlank { "I/O error while queueing files" })
            }
        } catch (e: Exception) {
            app.snapshotter.deleteTransferSnapshots(transferId)
            EnqueueResult.Error(e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName)
        }
    }

    private fun listSafChildrenInternal(
        context: Context,
        treeUri: Uri,
        parentDocId: String,
    ): SafListResult {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
        )
        val entries = ArrayList<SafEntry>()
        try {
            val cursor = context.contentResolver.query(childrenUri, projection, null, null, null)
                ?: return SafListResult.Error("Unable to read folder contents.")
            cursor.use { c ->
                val idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                val sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)

                while (c.moveToNext()) {
                    if (idIdx < 0 || c.isNull(idIdx)) continue
                    val docId = c.getString(idIdx) ?: continue
                    val rawName = if (nameIdx >= 0 && !c.isNull(nameIdx)) c.getString(nameIdx) else null
                    val name = rawName?.takeIf { it.isNotBlank() } ?: docId
                    val mime = if (mimeIdx >= 0 && !c.isNull(mimeIdx)) {
                        c.getString(mimeIdx) ?: DEFAULT_MIME
                    } else {
                        DEFAULT_MIME
                    }
                    val size = if (sizeIdx >= 0 && !c.isNull(sizeIdx)) {
                        c.getLong(sizeIdx).takeIf { it >= 0L } ?: -1L
                    } else {
                        -1L
                    }
                    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                    val isDir = mime == DocumentsContract.Document.MIME_TYPE_DIR
                    entries.add(
                        SafEntry(
                            documentId = docId,
                            uri = docUri,
                            name = name,
                            mimeType = mime,
                            sizeBytes = if (isDir) 0L else size,
                            isDirectory = isDir,
                        ),
                    )
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: SecurityException) {
            return SafListResult.Error(
                e.message?.takeIf { it.isNotBlank() } ?: "Folder access permission was revoked.",
            )
        } catch (e: Exception) {
            return SafListResult.Error(
                e.message?.takeIf { it.isNotBlank() } ?: "Could not read folder contents.",
            )
        }
        val sorted = entries.sortedWith(
            compareByDescending<SafEntry> { it.isDirectory }
                .thenBy { it.name.lowercase(Locale.ROOT) },
        )
        return SafListResult.Success(sorted)
    }

    private fun sanitizeSegments(raw: String): List<String> {
        val withoutControls = buildString(raw.length) {
            for (ch in raw) {
                if (ch.code >= 0x20 && ch.code != 0x7F) {
                    append(ch)
                }
            }
        }
        val slashed = withoutControls.replace('\\', '/')
        val withoutDrive = drivePrefixRegex.replace(slashed, "")
        val parts = withoutDrive.split('/')
        val out = ArrayList<String>(parts.size)
        for (part in parts) {
            val trimmed = part.trim()
            if (trimmed.isEmpty() || trimmed == "." || trimmed == "..") continue
            val safe = windowsReservedCharsRegex.replace(trimmed, "_")
                .trimEnd('.', ' ')
                .trimStart()
            if (safe.isEmpty() || safe == "." || safe == "..") continue
            out.add(safe)
        }
        return out
    }

    private fun queryAssetLengthOrNegative(context: Context, uri: Uri): Long =
        try {
            context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                if (afd.length >= 0L) afd.length else -1L
            } ?: -1L
        } catch (_: Exception) {
            -1L
        }

    private fun buildFallbackName(uri: Uri, mimeType: String, index: Int): String {
        val segment = uri.lastPathSegment
            ?.substringAfterLast('/')
            ?.substringAfterLast(':')
            ?.takeIf { it.isNotBlank() && it != "." && it != ".." }
        if (segment != null) {
            if (segment.contains('.')) return segment
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
            return if (!ext.isNullOrBlank()) "$segment.$ext" else segment
        }
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
        return if (!ext.isNullOrBlank()) "shared_$index.$ext" else "shared_$index"
    }

    private fun saturatingAdd(a: Long, b: Long): Long {
        if (a <= 0L) return b.coerceAtLeast(0L)
        if (b <= 0L) return a
        return if (a > Long.MAX_VALUE - b) Long.MAX_VALUE else a + b
    }
}
