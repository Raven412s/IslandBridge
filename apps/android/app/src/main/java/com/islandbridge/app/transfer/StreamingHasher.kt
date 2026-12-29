package com.islandbridge.app.transfer

import java.io.EOFException
import java.io.InputStream
import java.security.MessageDigest

object StreamingHasher {
    const val EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    private const val DEFAULT_BUFFER_SIZE = 64 * 1024
    private val HEX_CHARS = charArrayOf(
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'a', 'b', 'c', 'd', 'e', 'f',
    )

    fun newDigest(): MessageDigest = MessageDigest.getInstance("SHA-256")

    fun sha256Stream(
        input: InputStream,
        maxBytes: Long = Long.MAX_VALUE,
        bufferSize: Int = DEFAULT_BUFFER_SIZE,
    ): String {
        require(maxBytes >= 0L) { "maxBytes must be >= 0 (got $maxBytes)" }
        require(bufferSize > 0) { "bufferSize must be > 0 (got $bufferSize)" }
        if (maxBytes == 0L) {
            return EMPTY_SHA256
        }
        val digest = newDigest()
        val buffer = ByteArray(bufferSize)
        var remaining = maxBytes
        while (remaining > 0L) {
            val toRead = minOf(buffer.size.toLong(), remaining).toInt()
            val read = input.read(buffer, 0, toRead)
            if (read == -1) break
            digest.update(buffer, 0, read)
            remaining -= read.toLong()
        }
        return hex(digest)
    }

    fun updateRange(
        digest: MessageDigest,
        input: InputStream,
        byteCount: Long,
        bufferSize: Int = DEFAULT_BUFFER_SIZE,
    ) {
        require(byteCount >= 0L) { "byteCount must be >= 0 (got $byteCount)" }
        require(bufferSize > 0) { "bufferSize must be > 0 (got $bufferSize)" }
        if (byteCount == 0L) return

        val buffer = ByteArray(bufferSize)
        var remaining = byteCount
        while (remaining > 0L) {
            val toRead = minOf(buffer.size.toLong(), remaining).toInt()
            val read = input.read(buffer, 0, toRead)
            if (read == -1) {
                throw EOFException(
                    "Stream ended after ${byteCount - remaining} bytes; expected $byteCount bytes",
                )
            }
            digest.update(buffer, 0, read)
            remaining -= read.toLong()
        }
    }

    fun hex(digest: MessageDigest): String {
        val bytes = digest.digest()
        val chars = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            chars[i * 2] = HEX_CHARS[v ushr 4]
            chars[i * 2 + 1] = HEX_CHARS[v and 0x0F]
        }
        return String(chars)
    }
}
