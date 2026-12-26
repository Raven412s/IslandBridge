package com.islandbridge.app.ui

import com.islandbridge.app.model.QrPayload
import com.islandbridge.app.net.TlsPinning
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

sealed class QrParseResult {
    data class Valid(
        val payload: QrPayload,
        val normalizedFingerprint: String,
    ) : QrParseResult()

    data class Invalid(val message: String) : QrParseResult()
}

object Formatters {
    private val qrJson = Json { ignoreUnknownKeys = true }
    private val pinRegex = Regex("^\\d{6}$")
    private val timestampFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm", Locale.US)

    fun formatBytes(bytes: Long): String {
        val safe = bytes.coerceAtLeast(0L)
        if (safe < 1024L) return "$safe B"
        val units = arrayOf("KB", "MB", "GB", "TB")
        var value = safe.toDouble() / 1024.0
        var idx = 0
        while (value >= 1024.0 && idx < units.lastIndex) {
            value /= 1024.0
            idx++
        }
        return String.format(Locale.US, "%.1f %s", value, units[idx])
    }

    fun formatProgressBytes(sent: Long, total: Long): String =
        if (total > 0L) {
            "${formatBytes(sent)} / ${formatBytes(total)}"
        } else {
            formatBytes(sent)
        }

    fun formatTimestamp(
        epochMs: Long,
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): String {
        if (epochMs <= 0L) return ""
        return timestampFormatter.withZone(zoneId).format(Instant.ofEpochMilli(epochMs))
    }

    fun formatDurationSeconds(seconds: Long): String {
        val safe = seconds.coerceAtLeast(0L)
        if (safe < 60L) return "${safe}s"
        val minutes = safe / 60L
        val remainder = safe % 60L
        return if (remainder == 0L) "${minutes}m" else "${minutes}m ${remainder}s"
    }

    fun formatFingerprintGrouped(hex: String): String {
        val normalized = TlsPinning.normalizeFingerprint(hex).uppercase(Locale.US)
        return normalized.chunked(4).joinToString(" ")
    }

    fun formatFingerprintGroupedOrNull(hex: String): String? =
        try {
            formatFingerprintGrouped(hex)
        } catch (_: IllegalArgumentException) {
            null
        }

    fun formatFingerprintMultiline(hex: String): String {
        val groups = formatFingerprintGrouped(hex).split(' ')
        return groups.chunked(8).joinToString("\n") { it.joinToString(" ") }
    }

    fun formatFingerprintShort(hex: String): String {
        val normalized = TlsPinning.normalizeFingerprint(hex).uppercase(Locale.US)
        val prefix = normalized.take(8).chunked(4).joinToString(" ")
        val suffix = normalized.takeLast(8).chunked(4).joinToString(" ")
        return "$prefix … $suffix"
    }

    fun parseHostCandidatesInput(raw: String): List<String> =
        raw.split(',', ';', '\n', '\r', ' ', '\t')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()

    fun normalizePortInput(raw: String): Int? =
        raw.trim().toIntOrNull()?.takeIf { it in 1..65535 }

    fun parseAndValidateQrPayload(raw: String): QrParseResult {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) {
            return QrParseResult.Invalid("QR code is empty.")
        }
        val parsed = try {
            qrJson.decodeFromString<QrPayload>(trimmed)
        } catch (_: SerializationException) {
            return QrParseResult.Invalid("This QR code is not a valid IslandBridge pairing code.")
        } catch (_: IllegalArgumentException) {
            return QrParseResult.Invalid("This QR code is not a valid IslandBridge pairing code.")
        }
        return validatePairingInput(
            hostCandidates = parsed.hostCandidates,
            port = parsed.port,
            pin = parsed.pairingPin,
            fingerprintRaw = parsed.certFingerprintSha256,
            laptopName = parsed.laptopName,
            requireLaptopName = true,
        )
    }

    fun validatePairingInput(
        hostCandidates: List<String>,
        port: Int,
        pin: String,
        fingerprintRaw: String,
        laptopName: String,
        requireLaptopName: Boolean = true,
    ): QrParseResult {
        val cleanHosts = hostCandidates
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
        if (cleanHosts.isEmpty()) {
            return QrParseResult.Invalid("Enter at least one laptop IP address or hostname.")
        }
        if (port !in 1..65535) {
            return QrParseResult.Invalid("Port must be between 1 and 65535.")
        }
        val cleanPin = pin.trim()
        if (!pinRegex.matches(cleanPin)) {
            return QrParseResult.Invalid("Pairing PIN must be exactly 6 digits.")
        }
        val normalizedFp = try {
            TlsPinning.normalizeFingerprint(fingerprintRaw)
        } catch (e: IllegalArgumentException) {
            return QrParseResult.Invalid(
                e.message ?: "Enter a valid 64-character SHA-256 certificate fingerprint.",
            )
        }
        val cleanName = laptopName.trim()
        if (requireLaptopName && cleanName.isEmpty()) {
            return QrParseResult.Invalid("Pairing payload is missing the laptop name.")
        }
        val resolvedName = cleanName.ifEmpty { cleanHosts.first() }
        return QrParseResult.Valid(
            payload = QrPayload(
                hostCandidates = cleanHosts,
                port = port,
                pairingPin = cleanPin,
                certFingerprintSha256 = normalizedFp,
                laptopName = resolvedName,
            ),
            normalizedFingerprint = normalizedFp,
        )
    }
}
