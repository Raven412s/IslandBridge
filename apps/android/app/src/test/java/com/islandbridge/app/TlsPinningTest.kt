package com.islandbridge.app

import com.islandbridge.app.net.TlsPinning
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.security.cert.CertificateException
import javax.net.ssl.SSLHandshakeException

class TlsPinningTest {

    private fun createSelfSignedCert(commonName: String): HeldCertificate {
        return HeldCertificate.Builder()
            .commonName(commonName)
            .addSubjectAlternativeName("127.0.0.1")
            .addSubjectAlternativeName("localhost")
            .build()
    }

    @Test
    fun normalizeFingerprintStripsColonsWhitespaceAndLowercases() {
        val expected = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        val formatted = "01:23:45:67:89:AB:CD:EF 01:23:45:67:89:ab:cd:ef\n0123456789ABCDEF0123456789abcdef"
        assertEquals(expected, TlsPinning.normalizeFingerprint(formatted))
    }

    @Test
    fun normalizeFingerprintRejectsMalformedInputs() {
        assertThrows(IllegalArgumentException::class.java) {
            TlsPinning.normalizeFingerprint("")
        }
        assertThrows(IllegalArgumentException::class.java) {
            TlsPinning.normalizeFingerprint("abcd")
        }
        assertThrows(IllegalArgumentException::class.java) {
            TlsPinning.normalizeFingerprint("z".repeat(64))
        }
        assertThrows(IllegalArgumentException::class.java) {
            TlsPinning.normalizeFingerprint("a".repeat(66))
        }
    }

    @Test
    fun trustManagerRejectsEmptyChainAndMismatchedLeaf() {
        val certA = createSelfSignedCert("laptop-a")
        val certB = createSelfSignedCert("laptop-b")
        val fpA = TlsPinning.computeLeafFingerprintSha256(certA.certificate)
        val tm = TlsPinning.buildPinnedTrustManager(fpA)

        // Matches with uppercase + colons
        val formattedFpA = fpA.chunked(2).joinToString(":").uppercase()
        val tmFormatted = TlsPinning.buildPinnedTrustManager(formattedFpA)
        tmFormatted.checkServerTrusted(arrayOf(certA.certificate), "ECDHE_RSA")

        assertThrows(CertificateException::class.java) {
            tm.checkServerTrusted(emptyArray(), "ECDHE_RSA")
        }
        assertThrows(CertificateException::class.java) {
            tm.checkServerTrusted(null, "ECDHE_RSA")
        }
        assertThrows(CertificateException::class.java) {
            tm.checkServerTrusted(arrayOf(certB.certificate), "ECDHE_RSA")
        }
    }

    @Test
    fun pinnedClientSucceedsOnMatchingCertAndFailsClosedOnMismatch() {
        val certA = createSelfSignedCert("laptop-a")
        val certB = createSelfSignedCert("laptop-b")
        val fpA = TlsPinning.computeLeafFingerprintSha256(certA.certificate)
        val fpB = TlsPinning.computeLeafFingerprintSha256(certB.certificate)

        val serverCerts = HandshakeCertificates.Builder()
            .heldCertificate(certA)
            .build()

        val server = MockWebServer()
        server.useHttps(serverCerts.sslSocketFactory(), false)
        server.start()
        try {
            server.enqueue(MockResponse().setResponseCode(200).setBody("ok"))

            val matchingClient = TlsPinning.buildPinnedClient(fpA)
            val request = Request.Builder()
                .url(server.url("/ping"))
                .build()
            matchingClient.newCall(request).execute().use { response ->
                assertEquals(200, response.code)
                assertEquals("ok", response.body?.string())
            }

            server.enqueue(MockResponse().setResponseCode(200).setBody("should-not-trust"))
            val wrongClient = TlsPinning.buildPinnedClient(fpB)
            assertThrows(SSLHandshakeException::class.java) {
                wrongClient.newCall(request).execute().close()
            }
        } finally {
            server.shutdown()
        }
    }
}
