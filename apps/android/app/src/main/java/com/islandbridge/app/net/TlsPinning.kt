package com.islandbridge.app.net

import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Leaf X.509 SHA-256 certificate pinning helpers (TOFU) for IslandBridge LAN TLS connections.
 *
 * Hostname verification is intentionally skipped ONLY in clients constructed with
 * [buildPinnedTrustManager], because the trust manager binds the exact leaf certificate
 * SHA-256 digest in constant time independently of LAN/hotspot IPv4 changes.
 */
object TlsPinning {

    private const val SHA256_HEX_LENGTH = 64

    fun normalizeFingerprint(hex: String): String {
        val cleaned = buildString(hex.length) {
            for (ch in hex) {
                if (ch != ':' && !ch.isWhitespace()) {
                    append(ch.lowercaseChar())
                }
            }
        }
        require(cleaned.length == SHA256_HEX_LENGTH) {
            "SHA-256 fingerprint must be exactly 64 hex characters (got ${cleaned.length})"
        }
        for (ch in cleaned) {
            val isHex = ch in '0'..'9' || ch in 'a'..'f'
            require(isHex) {
                "SHA-256 fingerprint contains non-hex character: '$ch'"
            }
        }
        return cleaned
    }

    fun computeLeafFingerprintSha256(cert: X509Certificate): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(cert.encoded)
        return bytesToHex(digest)
    }

    fun buildPinnedTrustManager(expectedFingerprintHex: String): X509TrustManager {
        val normalizedExpected = normalizeFingerprint(expectedFingerprintHex)
        val expectedBytes = hexToBytes(normalizedExpected)

        return object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                throw CertificateException("Client certificates are not supported")
            }

            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull()
                    ?: throw CertificateException("Server certificate chain is empty")
                val actualBytes = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
                    throw CertificateException(
                        "Server certificate fingerprint mismatch: expected=$normalizedExpected actual=${bytesToHex(actualBytes)}",
                    )
                }
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
    }

    fun buildPinnedClient(
        expectedFingerprintHex: String,
        connectTimeoutMs: Long = 8000,
        readTimeoutMs: Long = 60000,
        writeTimeoutMs: Long = 60000,
    ): OkHttpClient {
        val trustManager = buildPinnedTrustManager(expectedFingerprintHex)
        val sslContext = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
        }
        return OkHttpClient.Builder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            // Safe ONLY because buildPinnedTrustManager pins the exact leaf X.509 SHA-256 digest
            // independently of which LAN or hotspot IPv4 address reaches the paired laptop.
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
            .writeTimeout(writeTimeoutMs, TimeUnit.MILLISECONDS)
            .build()
    }

    private fun hexToBytes(hex: String): ByteArray {
        val out = ByteArray(hex.length / 2)
        var i = 0
        while (i < hex.length) {
            val high = Character.digit(hex[i], 16)
            val low = Character.digit(hex[i + 1], 16)
            out[i / 2] = ((high shl 4) or low).toByte()
            i += 2
        }
        return out
    }

    private fun bytesToHex(bytes: ByteArray): String {
        val hexChars = "0123456789abcdef"
        val out = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            out[i * 2] = hexChars[v ushr 4]
            out[i * 2 + 1] = hexChars[v and 0x0F]
        }
        return String(out)
    }
}
