package com.islandbridge.app

import com.islandbridge.app.model.DEFAULT_HTTPS_PORT
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.ui.Formatters
import com.islandbridge.app.ui.QrParseResult
import com.islandbridge.app.ui.doesEdgeBandOverlapSafetyZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset

class FormattersTest {

    private val validFingerprint =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

    @Test
    fun formatBytesCoversBytesKilobytesMegabytesGigabytesAndTerabytes() {
        assertEquals("0 B", Formatters.formatBytes(-50L))
        assertEquals("0 B", Formatters.formatBytes(0L))
        assertEquals("512 B", Formatters.formatBytes(512L))
        assertEquals("1023 B", Formatters.formatBytes(1023L))
        assertEquals("1.0 KB", Formatters.formatBytes(1024L))
        assertEquals("1.5 KB", Formatters.formatBytes(1536L))
        assertEquals("1.0 MB", Formatters.formatBytes(1024L * 1024L))
        assertEquals("44.7 MB", Formatters.formatBytes(46_871_347L))
        assertEquals("2.5 GB", Formatters.formatBytes((2.5 * 1024 * 1024 * 1024).toLong()))
        assertEquals("1.2 TB", Formatters.formatBytes((1.2 * 1024 * 1024 * 1024 * 1024).toLong()))
    }

    @Test
    fun formatProgressBytesShowsRatioWhenTotalKnown() {
        assertEquals(
            "1.0 MB / 4.0 MB",
            Formatters.formatProgressBytes(1024L * 1024L, 4L * 1024L * 1024L),
        )
        assertEquals("2.0 MB", Formatters.formatProgressBytes(2L * 1024L * 1024L, 0L))
    }

    @Test
    fun formatTimestampUsesProvidedZoneAndHandlesZero() {
        assertEquals("", Formatters.formatTimestamp(0L, ZoneOffset.UTC))
        val sampleMs = Instant.parse("2026-04-15T14:07:00Z").toEpochMilli()
        assertEquals("Apr 15, 14:07", Formatters.formatTimestamp(sampleMs, ZoneOffset.UTC))
    }

    @Test
    fun formatDurationSecondsFormatsSecondsAndMinutes() {
        assertEquals("0s", Formatters.formatDurationSeconds(-3L))
        assertEquals("0s", Formatters.formatDurationSeconds(0L))
        assertEquals("45s", Formatters.formatDurationSeconds(45L))
        assertEquals("2m", Formatters.formatDurationSeconds(120L))
        assertEquals("2m 5s", Formatters.formatDurationSeconds(125L))
    }

    @Test
    fun formatFingerprintGroupedAndShortNormalizeAndGroupInFours() {
        val colonUppercase = validFingerprint.uppercase().chunked(2).joinToString(":")
        val grouped = Formatters.formatFingerprintGrouped(colonUppercase)
        assertEquals(
            "0123 4567 89AB CDEF 0123 4567 89AB CDEF 0123 4567 89AB CDEF 0123 4567 89AB CDEF",
            grouped,
        )
        assertEquals(
            "0123 4567 … 89AB CDEF",
            Formatters.formatFingerprintShort(colonUppercase),
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun formatFingerprintGroupedRejectsShortInput() {
        Formatters.formatFingerprintGrouped("deadbeef")
    }

    @Test
    fun formatFingerprintSafeReturnsNullWhenInvalid() {
        assertNull(Formatters.formatFingerprintGroupedOrNull("not-hex"))
        assertEquals(
            "0123 4567 89AB CDEF 0123 4567 89AB CDEF 0123 4567 89AB CDEF 0123 4567 89AB CDEF",
            Formatters.formatFingerprintGroupedOrNull(validFingerprint),
        )
    }

    @Test
    fun parseAndValidateQrPayloadAcceptsValidJsonWithUnknownFieldsAndColonFingerprint() {
        val colonFp = validFingerprint.uppercase().chunked(2).joinToString(":")
        val raw = """
            {
              "hostCandidates": [" 192.168.1.42 ", "192.168.1.42", "192.168.137.1", ""],
              "port": 47821,
              "pairingPin": "482910",
              "certFingerprintSha256": "$colonFp",
              "laptopName": "  ASHUTOSH-LAPTOP  ",
              "extraField": "ignored"
            }
        """.trimIndent()

        val result = Formatters.parseAndValidateQrPayload(raw)
        assertTrue(result is QrParseResult.Valid)
        val valid = result as QrParseResult.Valid
        assertEquals(listOf("192.168.1.42", "192.168.137.1"), valid.payload.hostCandidates)
        assertEquals(DEFAULT_HTTPS_PORT, valid.payload.port)
        assertEquals("482910", valid.payload.pairingPin)
        assertEquals(validFingerprint, valid.normalizedFingerprint)
        assertEquals(validFingerprint, valid.payload.certFingerprintSha256)
        assertEquals("ASHUTOSH-LAPTOP", valid.payload.laptopName)
    }

    @Test
    fun parseAndValidateQrPayloadRejectsMalformedOrIncompletePayloads() {
        assertTrue(Formatters.parseAndValidateQrPayload("") is QrParseResult.Invalid)
        assertTrue(Formatters.parseAndValidateQrPayload("{not json") is QrParseResult.Invalid)

        val missingHosts = """
            {"hostCandidates": ["  "], "port": 47821, "pairingPin": "482910",
             "certFingerprintSha256": "$validFingerprint", "laptopName": "PC"}
        """.trimIndent()
        assertTrue(Formatters.parseAndValidateQrPayload(missingHosts) is QrParseResult.Invalid)

        val badPort = """
            {"hostCandidates": ["192.168.1.2"], "port": 70000, "pairingPin": "482910",
             "certFingerprintSha256": "$validFingerprint", "laptopName": "PC"}
        """.trimIndent()
        assertTrue(Formatters.parseAndValidateQrPayload(badPort) is QrParseResult.Invalid)

        val badPin = """
            {"hostCandidates": ["192.168.1.2"], "port": 47821, "pairingPin": "12AB56",
             "certFingerprintSha256": "$validFingerprint", "laptopName": "PC"}
        """.trimIndent()
        assertTrue(Formatters.parseAndValidateQrPayload(badPin) is QrParseResult.Invalid)

        val missingFp = """
            {"hostCandidates": ["192.168.1.2"], "port": 47821, "pairingPin": "482910",
             "certFingerprintSha256": "", "laptopName": "PC"}
        """.trimIndent()
        assertTrue(Formatters.parseAndValidateQrPayload(missingFp) is QrParseResult.Invalid)

        val blankName = """
            {"hostCandidates": ["192.168.1.2"], "port": 47821, "pairingPin": "482910",
             "certFingerprintSha256": "$validFingerprint", "laptopName": "   "}
        """.trimIndent()
        assertTrue(Formatters.parseAndValidateQrPayload(blankName) is QrParseResult.Invalid)
    }

    @Test
    fun validatePairingInputSupportsManualEntryWithRequiredFingerprint() {
        val hosts = Formatters.parseHostCandidatesInput("192.168.1.42, 192.168.137.1; 192.168.1.42")
        assertEquals(listOf("192.168.1.42", "192.168.137.1"), hosts)

        val missingFp = Formatters.validatePairingInput(
            hostCandidates = hosts,
            port = 47821,
            pin = "123456",
            fingerprintRaw = "",
            laptopName = "",
            requireLaptopName = false,
        )
        assertTrue(missingFp is QrParseResult.Invalid)

        val valid = Formatters.validatePairingInput(
            hostCandidates = hosts,
            port = 47821,
            pin = "123456",
            fingerprintRaw = validFingerprint,
            laptopName = "",
            requireLaptopName = false,
        )
        assertTrue(valid is QrParseResult.Valid)
        assertEquals("192.168.1.42", (valid as QrParseResult.Valid).payload.laptopName)
    }

    @Test
    fun edgeBandOverlapDetectsBackSwipeSafetyZoneAccurately() {
        assertFalse(doesEdgeBandOverlapSafetyZone(DeviceEdge.RIGHT, centerFraction = 0.30f, heightDp = 160))
        assertTrue(doesEdgeBandOverlapSafetyZone(DeviceEdge.RIGHT, centerFraction = 0.60f, heightDp = 200))
        assertTrue(doesEdgeBandOverlapSafetyZone(DeviceEdge.LEFT, centerFraction = 0.60f, heightDp = 160))
        assertFalse(doesEdgeBandOverlapSafetyZone(DeviceEdge.RIGHT, centerFraction = 0.60f, heightDp = 48))
        assertFalse(doesEdgeBandOverlapSafetyZone(DeviceEdge.TOP, centerFraction = 0.60f, heightDp = 200))
        assertFalse(doesEdgeBandOverlapSafetyZone(DeviceEdge.BOTTOM, centerFraction = 0.60f, heightDp = 200))
    }
}
