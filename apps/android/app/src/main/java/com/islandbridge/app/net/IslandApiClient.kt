package com.islandbridge.app.net

import com.islandbridge.app.model.DeviceEdge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

@Serializable
data class PairRequest(
    val pin: String,
    val deviceName: String,
    val deviceType: String = "tablet",
)

@Serializable
data class PairResponse(
    val deviceId: String,
    val token: String,
    val assignedEdge: DeviceEdge,
    val laptopName: String,
    val protocolVersion: Int,
)

@Serializable
data class StatusResponse(
    val laptopName: String,
    val assignedEdge: DeviceEdge,
    val protocolVersion: Int,
    val serverPort: Int,
)

@Serializable
data class TransferOfferFileDto(
    val fileId: String,
    val relativePath: String,
    val sizeBytes: Long,
    val mimeType: String,
    val sha256: String? = null,
)

@Serializable
data class TransferOfferRequestDto(
    val transferId: String,
    val clientCreatedAt: String,
    val files: List<TransferOfferFileDto>,
    val totalBytes: Long,
)

@Serializable
data class TransferOfferResponseDto(
    val transferId: String,
    val status: String,
    val destFreeBytes: Long? = null,
    val resumeOffsets: Map<String, Long>? = null,
    val error: String? = null,
)

data class HeadFileResult(
    val bytesReceived: Long,
    val fileSize: Long,
)

@Serializable
data class PutChunkResult(
    val bytesReceived: Long,
)

@Serializable
data class CompleteFileDto(
    val fileId: String,
    val sha256: String,
)

@Serializable
data class TransferCompleteRequestDto(
    val files: List<CompleteFileDto>,
)

@Serializable
private data class CancelResponseDto(
    val ok: Boolean = false,
)

sealed class LanWsEvent {
    data class Accepted(val transferId: String) : LanWsEvent()
    data class Completed(val transferId: String) : LanWsEvent()
    data class StatusChanged(
        val transferId: String,
        val status: String,
        val error: String? = null,
    ) : LanWsEvent()

    data class Failed(val transferId: String, val error: String) : LanWsEvent()
    data class Progress(
        val transferId: String,
        val fileId: String,
        val fileBytesReceived: Long,
        val totalBytesReceived: Long,
        val totalBytes: Long,
    ) : LanWsEvent()

    data class EdgeUpdated(val edge: DeviceEdge) : LanWsEvent()
    data class Unknown(val type: String?) : LanWsEvent()
}

class ApiException(
    val statusCode: Int,
    message: String,
    val retryAfterSeconds: Long? = null,
) : IOException(message)

class IslandApiClient(
    private val client: OkHttpClient,
    private val baseUrl: String,
    private val tokenProvider: () -> String?,
) {
    private val parsedBaseUrl: HttpUrl = baseUrl.trimEnd('/').toHttpUrlOrNull()
        ?: throw IllegalArgumentException("Invalid baseUrl: $baseUrl")

    suspend fun pair(
        pin: String,
        deviceName: String,
        deviceType: String = "tablet",
    ): PairResponse {
        val url = parsedBaseUrl.newBuilder()
            .addPathSegment("api")
            .addPathSegment("pair")
            .build()
        val body = json.encodeToString(PairRequest(pin = pin, deviceName = deviceName, deviceType = deviceType))
            .toRequestBody(JSON_MEDIA_TYPE)
        val request = Request.Builder()
            .url(url)
            .post(body)
            .build()
        return executeAndParse<PairResponse>(request)
    }

    suspend fun status(): StatusResponse {
        val url = parsedBaseUrl.newBuilder()
            .addPathSegment("api")
            .addPathSegment("status")
            .build()
        val request = Request.Builder()
            .url(url)
            .get()
            .applyBearer()
            .build()
        return executeAndParse<StatusResponse>(request)
    }

    suspend fun offer(req: TransferOfferRequestDto): TransferOfferResponseDto {
        val url = parsedBaseUrl.newBuilder()
            .addPathSegment("api")
            .addPathSegment("transfers")
            .addPathSegment("offer")
            .build()
        val body = json.encodeToString(req).toRequestBody(JSON_MEDIA_TYPE)
        val request = Request.Builder()
            .url(url)
            .post(body)
            .applyBearer()
            .build()
        return executeAndParse<TransferOfferResponseDto>(request)
    }

    suspend fun headFile(transferId: String, fileId: String): HeadFileResult? =
        withContext(Dispatchers.IO) {
            val url = transferFileUrl(transferId, fileId)
            val request = Request.Builder()
                .url(url)
                .head()
                .applyBearer()
                .build()
            executeCancellable(request).use { response ->
                if (response.code == 404) {
                    return@use null
                }
                if (!response.isSuccessful) {
                    throw toApiException(response)
                }
                val bytesReceived = response.header("X-Bytes-Received")?.trim()?.toLongOrNull()
                    ?: throw ApiException(response.code, "Missing or invalid X-Bytes-Received header")
                val fileSize = response.header("X-File-Size")?.trim()?.toLongOrNull()
                    ?: throw ApiException(response.code, "Missing or invalid X-File-Size header")
                HeadFileResult(bytesReceived = bytesReceived, fileSize = fileSize)
            }
        }

    suspend fun putChunk(
        transferId: String,
        fileId: String,
        offset: Long,
        totalSize: Long,
        contentLength: Long,
        writeBody: (BufferedSink) -> Unit,
    ): PutChunkResult {
        require(offset >= 0L) { "offset must be >= 0 (got $offset)" }
        require(totalSize >= 0L) { "totalSize must be >= 0 (got $totalSize)" }
        require(contentLength >= 0L) { "contentLength must be >= 0 (got $contentLength)" }
        if (totalSize == 0L) {
            require(offset == 0L && contentLength == 0L) {
                "Zero-byte file requires offset=0 and contentLength=0 (got offset=$offset, length=$contentLength)"
            }
        } else {
            require(contentLength > 0L && offset <= totalSize - contentLength) {
                "Chunk range out of bounds (offset=$offset, contentLength=$contentLength, totalSize=$totalSize)"
            }
        }

        val contentRange = if (totalSize == 0L) {
            "bytes */0"
        } else {
            "bytes $offset-${offset + contentLength - 1}/$totalSize"
        }

        val streamingBody = object : RequestBody() {
            override fun contentType() = OCTET_STREAM_MEDIA_TYPE
            override fun contentLength(): Long = contentLength
            override fun isOneShot(): Boolean = true
            override fun writeTo(sink: BufferedSink) {
                writeBody(sink)
            }
        }

        val url = transferFileUrl(transferId, fileId)
        val request = Request.Builder()
            .url(url)
            .put(streamingBody)
            .header("Content-Range", contentRange)
            .applyBearer()
            .build()
        return executeAndParse<PutChunkResult>(request)
    }

    suspend fun complete(transferId: String, files: List<CompleteFileDto>): String =
        withContext(Dispatchers.IO) {
            val url = parsedBaseUrl.newBuilder()
                .addPathSegment("api")
                .addPathSegment("transfers")
                .addPathSegment(transferId)
                .addPathSegment("complete")
                .build()
            val body = json.encodeToString(TransferCompleteRequestDto(files))
                .toRequestBody(JSON_MEDIA_TYPE)
            val request = Request.Builder()
                .url(url)
                .post(body)
                .applyBearer()
                .build()
            executeCancellable(request).use { response ->
                if (!response.isSuccessful) {
                    throw toApiException(response)
                }
                response.body?.string().orEmpty()
            }
        }

    suspend fun cancel(transferId: String): Boolean =
        withContext(Dispatchers.IO) {
            val url = parsedBaseUrl.newBuilder()
                .addPathSegment("api")
                .addPathSegment("transfers")
                .addPathSegment(transferId)
                .addPathSegment("cancel")
                .build()
            val request = Request.Builder()
                .url(url)
                .post(ByteArray(0).toRequestBody(null))
                .applyBearer()
                .build()
            executeCancellable(request).use { response ->
                if (!response.isSuccessful) {
                    throw toApiException(response)
                }
                val raw = response.body?.string().orEmpty()
                if (raw.isBlank()) {
                    true
                } else {
                    json.decodeFromString<CancelResponseDto>(raw).ok
                }
            }
        }

    fun openWebSocket(
        listener: (LanWsEvent) -> Unit,
        onFailure: (Throwable) -> Unit = {},
        onOpen: () -> Unit = {},
        onClosed: () -> Unit = {},
    ): WebSocket {
        val token = tokenProvider()?.takeIf { it.isNotBlank() }
        val httpUrl = parsedBaseUrl.newBuilder()
            .addPathSegment("ws")
            .apply {
                if (token != null) {
                    addQueryParameter("token", token)
                }
            }
            .build()
        val wsUrl = when (httpUrl.scheme) {
            "https" -> "wss://" + httpUrl.toString().removePrefix("https://")
            "http" -> "ws://" + httpUrl.toString().removePrefix("http://")
            else -> httpUrl.toString()
        }
        val requestBuilder = Request.Builder().url(wsUrl)
        if (token != null) {
            requestBuilder.header("Authorization", "Bearer $token")
        }
        return client.newWebSocket(
            requestBuilder.build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    onOpen()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    listener(parseLanWsEvent(text))
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    onFailure(t)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    onClosed()
                }
            },
        )
    }

    private fun transferFileUrl(transferId: String, fileId: String): HttpUrl =
        parsedBaseUrl.newBuilder()
            .addPathSegment("api")
            .addPathSegment("transfers")
            .addPathSegment(transferId)
            .addPathSegment("files")
            .addPathSegment(fileId)
            .build()

    private fun Request.Builder.applyBearer(): Request.Builder {
        val token = tokenProvider()?.takeIf { it.isNotBlank() }
        if (token != null) {
            header("Authorization", "Bearer $token")
        }
        return this
    }

    private suspend inline fun <reified T> executeAndParse(request: Request): T =
        withContext(Dispatchers.IO) {
            executeCancellable(request).use { response ->
                if (!response.isSuccessful) {
                    throw toApiException(response)
                }
                val raw = response.body?.string().orEmpty()
                json.decodeFromString<T>(raw)
            }
        }

    private suspend fun executeCancellable(request: Request): Response =
        suspendCancellableCoroutine { cont ->
            val call = client.newCall(request)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (!cont.isCancelled) {
                        cont.resumeWithException(e)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    if (cont.isActive) {
                        cont.resume(response)
                    } else {
                        response.close()
                    }
                }
            })
        }

    private fun toApiException(response: Response): ApiException {
        val retryAfter = response.header("Retry-After")?.trim()?.toLongOrNull()?.takeIf { it >= 0L }
        val rawBody = try {
            response.body?.string().orEmpty().trim()
        } catch (_: IOException) {
            ""
        }
        val parsedError = if (rawBody.isNotEmpty()) {
            try {
                (json.parseToJsonElement(rawBody) as? JsonObject)
                    ?.get("error")
                    ?.takeIf { it !is JsonNull }
                    ?.jsonPrimitive
                    ?.contentOrNull
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }
        val message = parsedError ?: rawBody.ifEmpty { "HTTP ${response.code}" }
        return ApiException(
            statusCode = response.code,
            message = message,
            retryAfterSeconds = retryAfter,
        )
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val OCTET_STREAM_MEDIA_TYPE = "application/octet-stream".toMediaType()

        @OptIn(ExperimentalSerializationApi::class)
        internal val json = Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
            explicitNulls = false
        }

        fun formatHostForUrl(host: String): String {
            val trimmed = host.trim()
            return if (':' in trimmed && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
                "[$trimmed]"
            } else {
                trimmed
            }
        }

        fun forHost(
            host: String,
            port: Int,
            fingerprintHex: String,
            tokenProvider: () -> String?,
        ): IslandApiClient {
            val client = TlsPinning.buildPinnedClient(fingerprintHex)
            return IslandApiClient(
                client = client,
                baseUrl = "https://${formatHostForUrl(host)}:$port",
                tokenProvider = tokenProvider,
            )
        }

        fun parseLanWsEvent(rawJson: String): LanWsEvent {
            val obj = try {
                json.parseToJsonElement(rawJson) as? JsonObject ?: return LanWsEvent.Unknown(null)
            } catch (_: Exception) {
                return LanWsEvent.Unknown(null)
            }
            val type = obj.stringOrNull("type") ?: return LanWsEvent.Unknown(null)
            return when (type) {
                "accepted" -> {
                    val tid = obj.extractTransferId() ?: return LanWsEvent.Unknown(type)
                    LanWsEvent.Accepted(tid)
                }

                "completed" -> {
                    val tid = obj.extractTransferId() ?: return LanWsEvent.Unknown(type)
                    LanWsEvent.Completed(tid)
                }

                "status" -> {
                    val tid = obj.extractTransferId() ?: return LanWsEvent.Unknown(type)
                    val status = obj.stringOrNull("status") ?: return LanWsEvent.Unknown(type)
                    LanWsEvent.StatusChanged(
                        transferId = tid,
                        status = status,
                        error = obj.stringOrNull("error"),
                    )
                }

                "failed" -> {
                    val tid = obj.extractTransferId() ?: return LanWsEvent.Unknown(type)
                    LanWsEvent.Failed(
                        transferId = tid,
                        error = obj.stringOrNull("error").orEmpty(),
                    )
                }

                "progress" -> {
                    val tid = obj.stringOrNull("transferId") ?: return LanWsEvent.Unknown(type)
                    val fid = obj.stringOrNull("fileId") ?: return LanWsEvent.Unknown(type)
                    val fileBytes = obj.longOrNull("fileBytesReceived") ?: return LanWsEvent.Unknown(type)
                    val totalReceived = obj.longOrNull("totalBytesReceived") ?: return LanWsEvent.Unknown(type)
                    val totalBytes = obj.longOrNull("totalBytes") ?: return LanWsEvent.Unknown(type)
                    LanWsEvent.Progress(
                        transferId = tid,
                        fileId = fid,
                        fileBytesReceived = fileBytes,
                        totalBytesReceived = totalReceived,
                        totalBytes = totalBytes,
                    )
                }

                "device:edge-updated" -> {
                    val rawEdge = obj.stringOrNull("edge") ?: return LanWsEvent.Unknown(type)
                    try {
                        LanWsEvent.EdgeUpdated(DeviceEdge.fromWire(rawEdge))
                    } catch (_: IllegalArgumentException) {
                        LanWsEvent.Unknown(type)
                    }
                }

                else -> LanWsEvent.Unknown(type)
            }
        }

        private fun JsonObject.stringOrNull(key: String): String? {
            val el = this[key] ?: return null
            if (el is JsonNull) return null
            return try {
                el.jsonPrimitive.contentOrNull
            } catch (_: IllegalArgumentException) {
                null
            }
        }

        private fun JsonObject.longOrNull(key: String): Long? {
            val el = this[key] ?: return null
            if (el is JsonNull) return null
            return try {
                el.jsonPrimitive.longOrNull
            } catch (_: IllegalArgumentException) {
                null
            }
        }

        private fun JsonObject.extractTransferId(): String? {
            stringOrNull("transferId")?.let { return it }
            val transfer = this["transfer"] ?: return null
            if (transfer is JsonNull) return null
            return try {
                transfer.jsonObject.stringOrNull("id")
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}
