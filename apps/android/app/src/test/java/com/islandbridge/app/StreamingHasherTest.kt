package com.islandbridge.app

import com.islandbridge.app.transfer.StreamingHasher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.EOFException
import java.security.MessageDigest
import kotlin.random.Random

class StreamingHasherTest {

    private fun expectedSha256(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    @Test
    fun emptyStreamMatchesEmptySha256Constant() {
        val hash = StreamingHasher.sha256Stream(ByteArrayInputStream(ByteArray(0)))
        assertEquals(StreamingHasher.EMPTY_SHA256, hash)
        assertEquals(64, hash.length)
        assertTrue(hash.all { it in '0'..'9' || it in 'a'..'f' })
    }

    @Test
    fun multiChunkStreamAcross64KbBoundaryMatchesMessageDigest() {
        val payload = ByteArray(64 * 1024 * 3 + 137)
        Random(42).nextBytes(payload)

        val actual = StreamingHasher.sha256Stream(ByteArrayInputStream(payload), bufferSize = 64 * 1024)
        assertEquals(expectedSha256(payload), actual)
    }

    @Test
    fun updateRangeHashesExactPrefixAndMatchesFullHashWithRemainder() {
        val payload = ByteArray(200_000)
        Random(7).nextBytes(payload)
        val offset = 70_123L

        val digest = StreamingHasher.newDigest()
        val stream = ByteArrayInputStream(payload)
        StreamingHasher.updateRange(digest, stream, offset, bufferSize = 16 * 1024)

        val remaining = stream.readBytes()
        assertEquals(payload.size - offset.toInt(), remaining.size)
        digest.update(remaining)

        assertEquals(expectedSha256(payload), StreamingHasher.hex(digest))
    }

    @Test
    fun updateRangeZeroBytesDoesNotConsumeStream() {
        val payload = "abcdef".toByteArray(Charsets.UTF_8)
        val stream = ByteArrayInputStream(payload)
        val digest = StreamingHasher.newDigest()

        StreamingHasher.updateRange(digest, stream, 0L)
        assertEquals("abcdef", String(stream.readBytes(), Charsets.UTF_8))
        assertEquals(StreamingHasher.EMPTY_SHA256, StreamingHasher.hex(digest))
    }

    @Test
    fun updateRangeThrowsEofExceptionWhenStreamEndsEarly() {
        val payload = ByteArray(512)
        val digest = StreamingHasher.newDigest()
        try {
            StreamingHasher.updateRange(digest, ByteArrayInputStream(payload), 1024L)
            fail("Expected EOFException when stream ends before byteCount")
        } catch (_: EOFException) {
            // Expected
        }
    }
}
