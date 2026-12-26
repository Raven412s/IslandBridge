package com.islandbridge.app.ui

import android.graphics.ImageFormat
import android.os.SystemClock
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer

/**
 * CameraX [ImageAnalysis.Analyzer] that decodes QR codes on-device using pure open-source ZXing
 * over the Y luminance plane (no ML Kit / Play Services dependency).
 */
class QrCodeAnalyzer(
    private val onQrDetected: (String) -> Unit,
    private val minIntervalMs: Long = 300L,
    private val duplicateCooldownMs: Long = 2_000L,
    private val paused: () -> Boolean = { false },
) : ImageAnalysis.Analyzer {

    private val reader = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
                DecodeHintType.CHARACTER_SET to "UTF-8",
            ),
        )
    }

    private val lock = Any()
    private var luminanceBuffer = ByteArray(0)
    private var lastAttemptElapsedMs = 0L
    private var lastDeliveredText: String? = null
    private var lastDeliveredElapsedMs = 0L

    fun resetLastResult() {
        synchronized(lock) {
            lastDeliveredText = null
            lastDeliveredElapsedMs = 0L
        }
    }

    override fun analyze(imageProxy: ImageProxy) {
        try {
            if (paused()) return

            val format = imageProxy.format
            if (format != ImageFormat.YUV_420_888 &&
                format != ImageFormat.YUV_422_888 &&
                format != ImageFormat.YUV_444_888
            ) {
                return
            }

            val width = imageProxy.width
            val height = imageProxy.height
            if (width <= 0 || height <= 0 || imageProxy.planes.isEmpty()) return

            val nowMs = SystemClock.elapsedRealtime()
            val textToEmit = synchronized(lock) {
                if (nowMs - lastAttemptElapsedMs < minIntervalMs) {
                    return
                }
                lastAttemptElapsedMs = nowMs

                val plane = imageProxy.planes[0]
                val data = extractLuminancePlane(plane, width, height)
                val source = PlanarYUVLuminanceSource(
                    data,
                    width,
                    height,
                    0,
                    0,
                    width,
                    height,
                    false,
                )
                val bitmap = BinaryBitmap(HybridBinarizer(source))
                val decoded = try {
                    reader.decodeWithState(bitmap)?.text?.takeIf { it.isNotBlank() }
                } catch (_: ReaderException) {
                    null
                } finally {
                    reader.reset()
                }

                if (decoded == null) {
                    null
                } else if (decoded == lastDeliveredText &&
                    nowMs - lastDeliveredElapsedMs < duplicateCooldownMs
                ) {
                    null
                } else {
                    lastDeliveredText = decoded
                    lastDeliveredElapsedMs = nowMs
                    decoded
                }
            }

            if (textToEmit != null) {
                onQrDetected(textToEmit)
            }
        } finally {
            imageProxy.close()
        }
    }

    private fun extractLuminancePlane(
        plane: ImageProxy.PlaneProxy,
        width: Int,
        height: Int,
    ): ByteArray {
        val requiredSize = width * height
        if (luminanceBuffer.size != requiredSize) {
            luminanceBuffer = ByteArray(requiredSize)
        }

        val buffer = plane.buffer.duplicate()
        val limit = buffer.limit()
        val rowStride = plane.rowStride
        val pixelStride = plane.pixelStride

        if (pixelStride == 1 && rowStride == width && limit >= requiredSize) {
            buffer.position(0)
            buffer.get(luminanceBuffer, 0, requiredSize)
            return luminanceBuffer
        }

        var dstOffset = 0
        if (pixelStride == 1) {
            for (row in 0 until height) {
                val srcRowStart = row * rowStride
                if (srcRowStart >= limit) break
                val copyLength = minOf(width, limit - srcRowStart)
                buffer.position(srcRowStart)
                buffer.get(luminanceBuffer, dstOffset, copyLength)
                if (copyLength < width) {
                    luminanceBuffer.fill(0, dstOffset + copyLength, dstOffset + width)
                }
                dstOffset += width
            }
        } else {
            for (row in 0 until height) {
                val srcRowStart = row * rowStride
                for (col in 0 until width) {
                    val srcIndex = srcRowStart + col * pixelStride
                    luminanceBuffer[dstOffset++] = if (srcIndex in 0 until limit) {
                        buffer.get(srcIndex)
                    } else {
                        0
                    }
                }
            }
        }
        return luminanceBuffer
    }
}
