package com.islandbridge.app

import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.transfer.FreeSpaceProvider
import com.islandbridge.app.transfer.TransferEnqueueHelper
import com.islandbridge.app.transfer.UriSnapshotter
import com.islandbridge.app.ui.EdgeReleaseMath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.InputStream
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

class HoldToDragMathTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val width = 1200f
    private val height = 800f
    private val threshold = 64f

    @Test
    fun edgeReleaseDetectsLeftEdgeAndBoundary() {
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(0f, 400f, width, height, DeviceEdge.LEFT, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(64f, 400f, width, height, DeviceEdge.LEFT, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(-10f, 400f, width, height, DeviceEdge.LEFT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(64.5f, 400f, width, height, DeviceEdge.LEFT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 400f, width, height, DeviceEdge.LEFT, threshold))
    }

    @Test
    fun edgeReleaseDetectsRightEdgeAndBoundary() {
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(1200f, 400f, width, height, DeviceEdge.RIGHT, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(1136f, 400f, width, height, DeviceEdge.RIGHT, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(1225f, 400f, width, height, DeviceEdge.RIGHT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(1135.5f, 400f, width, height, DeviceEdge.RIGHT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(10f, 400f, width, height, DeviceEdge.RIGHT, threshold))
    }

    @Test
    fun edgeReleaseDetectsTopEdgeAndBoundary() {
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 0f, width, height, DeviceEdge.TOP, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 64f, width, height, DeviceEdge.TOP, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, -5f, width, height, DeviceEdge.TOP, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 64.1f, width, height, DeviceEdge.TOP, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 790f, width, height, DeviceEdge.TOP, threshold))
    }

    @Test
    fun edgeReleaseDetectsBottomEdgeAndBoundary() {
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 800f, width, height, DeviceEdge.BOTTOM, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 736f, width, height, DeviceEdge.BOTTOM, threshold))
        assertTrue(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 840f, width, height, DeviceEdge.BOTTOM, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 735.9f, width, height, DeviceEdge.BOTTOM, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(600f, 20f, width, height, DeviceEdge.BOTTOM, threshold))
    }

    @Test
    fun edgeReleaseRespectsMirroredEdgeForLaptopPosition() {
        // Laptop on LEFT => tablet sending edge is RIGHT
        val sendingForLeftLaptop = EdgeMirror.tabletSendingEdgeFor(DeviceEdge.LEFT)
        assertTrue(
            EdgeReleaseMath.isReleasedOnSendingEdge(1180f, 400f, width, height, sendingForLeftLaptop, threshold),
        )
        assertFalse(
            EdgeReleaseMath.isReleasedOnSendingEdge(20f, 400f, width, height, sendingForLeftLaptop, threshold),
        )

        // Laptop on TOP => tablet sending edge is BOTTOM
        val sendingForTopLaptop = EdgeMirror.tabletSendingEdgeFor(DeviceEdge.TOP)
        assertTrue(
            EdgeReleaseMath.isReleasedOnSendingEdge(600f, 780f, width, height, sendingForTopLaptop, threshold),
        )
        assertFalse(
            EdgeReleaseMath.isReleasedOnSendingEdge(600f, 20f, width, height, sendingForTopLaptop, threshold),
        )
    }

    @Test
    fun edgeReleaseRejectsInvalidDimensionsOrNaNCoordinates() {
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(0f, 0f, 0f, height, DeviceEdge.LEFT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(0f, 0f, width, 0f, DeviceEdge.TOP, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(0f, 0f, width, height, DeviceEdge.LEFT, -1f))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(Float.NaN, 100f, width, height, DeviceEdge.LEFT, threshold))
        assertFalse(EdgeReleaseMath.isReleasedOnSendingEdge(100f, Float.POSITIVE_INFINITY, width, height, DeviceEdge.BOTTOM, threshold))
    }

    @Test
    fun holdProgressClampsToUnitRange() {
        assertEquals(2000L, EdgeReleaseMath.HOLD_DURATION_MS)
        assertEquals(0f, EdgeReleaseMath.holdProgress(-100L), 0.0001f)
        assertEquals(0f, EdgeReleaseMath.holdProgress(0L), 0.0001f)
        assertEquals(0.5f, EdgeReleaseMath.holdProgress(1000L), 0.0001f)
        assertEquals(1f, EdgeReleaseMath.holdProgress(2000L), 0.0001f)
        assertEquals(1f, EdgeReleaseMath.holdProgress(3500L), 0.0001f)
    }

    @Test
    fun sanitizeRelativePathStripsTraversalLeadingSlashesBackslashesDriveAndControls() {
        assertEquals("folder/sub/photo.jpg", TransferEnqueueHelper.sanitizeRelativePath("/folder\\sub\\photo.jpg"))
        assertEquals("sub/sub/file.txt", TransferEnqueueHelper.sanitizeRelativePath("../../sub/../sub/./file.txt"))
        assertEquals("Users/demo/clip.mp4", TransferEnqueueHelper.sanitizeRelativePath("C:\\Users\\demo\\clip.mp4"))
        assertEquals("clip.mp4", TransferEnqueueHelper.sanitizeRelativePath("d:/clip.mp4"))
        assertEquals("bad_name.jpg", TransferEnqueueHelper.sanitizeRelativePath("bad\u0000\n\r\t*name.jpg"))
        assertEquals("photo.jpg", TransferEnqueueHelper.sanitizeRelativePath("///photo.jpg///"))
        assertEquals("file", TransferEnqueueHelper.sanitizeRelativePath("../../..///"))
        assertEquals("file", TransferEnqueueHelper.sanitizeRelativePath("   \u0000   "))
        assertEquals("dir/notes.txt", TransferEnqueueHelper.sanitizeRelativePath("dir/notes.txt."))
        assertEquals("a_b_c.txt", TransferEnqueueHelper.sanitizeRelativePath("a:b?c.txt"))
    }

    @Test
    fun joinRelativePathCombinesFolderAndNameSafely() {
        assertEquals("Trip/Day 1/photo.jpg", TransferEnqueueHelper.joinRelativePath("Trip/Day 1", "photo.jpg"))
        assertEquals("photo.jpg", TransferEnqueueHelper.joinRelativePath(null, "photo.jpg"))
        assertEquals("photo.jpg", TransferEnqueueHelper.joinRelativePath("", "photo.jpg"))
        assertEquals("photo.jpg", TransferEnqueueHelper.joinRelativePath("../../", "photo.jpg"))
        assertEquals("Trip/photo.jpg", TransferEnqueueHelper.joinRelativePath("C:\\Trip\\", "/../photo.jpg"))
        assertEquals("Trip/file", TransferEnqueueHelper.joinRelativePath("Trip", ".."))
    }

    @Test
    fun deduplicateRelativePathsDisambiguatesCollisionsCaseInsensitively() {
        val result = TransferEnqueueHelper.deduplicateRelativePaths(
            listOf(
                "photo.jpg",
                "photo.jpg",
                "Photo.JPG",
                "photo (1).jpg",
                "photo.jpg",
                "Trip/clip.mp4",
                "Trip/clip.mp4",
                "README",
                "README",
                ".gitignore",
                ".gitignore",
            ),
        )
        assertEquals(
            listOf(
                "photo.jpg",
                "photo (1).jpg",
                "Photo (2).JPG",
                "photo (1) (1).jpg",
                "photo (3).jpg",
                "Trip/clip.mp4",
                "Trip/clip (1).mp4",
                "README",
                "README (1)",
                ".gitignore",
                ".gitignore (1)",
            ),
            result,
        )
    }

    @Test
    fun allowedShareSchemeOnlyPermitsContentScheme() {
        assertTrue(TransferEnqueueHelper.isAllowedShareScheme("content"))
        assertTrue(TransferEnqueueHelper.isAllowedShareScheme("CONTENT"))
        assertTrue(TransferEnqueueHelper.isAllowedShareScheme("Content"))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme("file"))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme("http"))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme("https"))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme("android.resource"))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme(""))
        assertFalse(TransferEnqueueHelper.isAllowedShareScheme(null))
    }

    @Test
    fun uriSnapshotterAbortsAndDeletesPartialFileWhenCancelled() {
        val queueRoot = tempFolder.newFolder("queue")
        val alwaysEnoughSpace = object : FreeSpaceProvider {
            override fun availableBytes(dir: File): Long = 1024L * 1024L * 1024L
        }
        val snapshotter = UriSnapshotter(queueRootDir = queueRoot, freeSpace = alwaysEnoughSpace)
        val cancelled = AtomicBoolean(false)
        var reads = 0
        val stream = object : InputStream() {
            override fun read(): Int = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                reads++
                if (reads >= 2) {
                    cancelled.set(true)
                }
                b.fill(0x2A, off, off + len)
                return len
            }
        }

        try {
            snapshotter.snapshot(
                transferId = "tx-cancel",
                fileId = "file-1",
                expectedSizeBytes = 256L * 1024L,
                openStream = { stream },
                isCancelled = { cancelled.get() },
            )
            fail("Expected CancellationException when isCancelled flips true")
        } catch (_: CancellationException) {
            // Expected cooperative cancellation.
        }

        assertFalse(File(queueRoot, "tx-cancel/file-1").exists())
        assertFalse(File(queueRoot, "tx-cancel").exists())
    }
}
