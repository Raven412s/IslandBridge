package com.islandbridge.app

import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.overlay.EdgeBandMath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.roundToInt

class EdgeBandMathTest {

    @Test
    fun heightDpClampsBetweenMinAndMax200Dp() {
        assertEquals(48, EdgeBandMath.MIN_BAND_HEIGHT_DP)
        assertEquals(200, EdgeBandMath.MAX_BAND_HEIGHT_DP)
        assertEquals(160, EdgeBandMath.DEFAULT_BAND_HEIGHT_DP)

        assertEquals(48, EdgeBandMath.clampHeightDp(0))
        assertEquals(48, EdgeBandMath.clampHeightDp(12))
        assertEquals(48, EdgeBandMath.clampHeightDp(48))
        assertEquals(160, EdgeBandMath.clampHeightDp(160))
        assertEquals(200, EdgeBandMath.clampHeightDp(200))
        assertEquals(200, EdgeBandMath.clampHeightDp(201))
        assertEquals(200, EdgeBandMath.clampHeightDp(500))
    }

    @Test
    fun centerFractionClampsOutOfRangeAndNaN() {
        assertEquals(0.30f, EdgeBandMath.DEFAULT_CENTER_FRACTION, 0.0001f)
        assertEquals(0.15f, EdgeBandMath.clampCenterFraction(-1.0f), 0.0001f)
        assertEquals(0.15f, EdgeBandMath.clampCenterFraction(0.0f), 0.0001f)
        assertEquals(0.15f, EdgeBandMath.clampCenterFraction(0.15f), 0.0001f)
        assertEquals(0.30f, EdgeBandMath.clampCenterFraction(0.30f), 0.0001f)
        assertEquals(0.60f, EdgeBandMath.clampCenterFraction(0.60f), 0.0001f)
        assertEquals(0.60f, EdgeBandMath.clampCenterFraction(0.95f), 0.0001f)
        assertEquals(0.30f, EdgeBandMath.clampCenterFraction(Float.NaN), 0.0001f)
    }

    @Test
    fun stripSpanNeverExceeds200DpAcrossDensities() {
        val densities = listOf(1.0f, 1.5f, 2.0f, 3.0f)
        for (density in densities) {
            val maxAllowedPx = (200 * density).roundToInt()
            for (edge in DeviceEdge.entries) {
                val layout = EdgeBandMath.computeLayout(
                    edge = edge,
                    screenWidthPx = 1340,
                    screenHeightPx = 1340,
                    density = density,
                    centerFraction = 0.30f,
                    heightDp = 400, // intentionally above 200 dp
                    isDragging = false,
                )
                val primarySpan = if (edge == DeviceEdge.LEFT || edge == DeviceEdge.RIGHT) {
                    layout.height
                } else {
                    layout.width
                }
                assertEquals("density=$density edge=$edge", maxAllowedPx, primarySpan)
                assertTrue("density=$density edge=$edge", primarySpan.toFloat() <= (200f * density))
            }
        }
    }

    @Test
    fun computeLayoutHandlesAllFourEdgesAndExclusionRects() {
        val width = 1340
        val height = 800
        val density = 2.0f

        val left = EdgeBandMath.computeLayout(
            edge = DeviceEdge.LEFT,
            screenWidthPx = width,
            screenHeightPx = height,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        assertEquals(0, left.x)
        assertEquals(20, left.width)
        assertEquals(320, left.height)
        assertEquals(80, left.y) // 800 * 0.30 = 240; 240 - 160 = 80
        assertEquals(0, left.exclusionRect.left)
        assertEquals(0, left.exclusionRect.top)
        assertEquals(left.width, left.exclusionRect.right)
        assertEquals(left.height, left.exclusionRect.bottom)

        val right = EdgeBandMath.computeLayout(
            edge = DeviceEdge.RIGHT,
            screenWidthPx = width,
            screenHeightPx = height,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        assertEquals(width - 20, right.x)
        assertEquals(20, right.width)
        assertEquals(320, right.height)
        assertEquals(80, right.y)
        assertEquals(0, right.exclusionRect.left)
        assertEquals(0, right.exclusionRect.top)
        assertEquals(right.width, right.exclusionRect.right)
        assertEquals(right.height, right.exclusionRect.bottom)

        val top = EdgeBandMath.computeLayout(
            edge = DeviceEdge.TOP,
            screenWidthPx = width,
            screenHeightPx = height,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        assertEquals(0, top.y)
        assertEquals(320, top.width)
        assertEquals(20, top.height)
        assertEquals((width - 320) / 2, top.x)
        assertEquals(0, top.exclusionRect.left)
        assertEquals(0, top.exclusionRect.top)
        assertEquals(top.width, top.exclusionRect.right)
        assertEquals(top.height, top.exclusionRect.bottom)

        val bottom = EdgeBandMath.computeLayout(
            edge = DeviceEdge.BOTTOM,
            screenWidthPx = width,
            screenHeightPx = height,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        assertEquals(height - 20, bottom.y)
        assertEquals(320, bottom.width)
        assertEquals(20, bottom.height)
        assertEquals((width - 320) / 2, bottom.x)
        assertEquals(0, bottom.exclusionRect.left)
        assertEquals(0, bottom.exclusionRect.top)
        assertEquals(bottom.width, bottom.exclusionRect.right)
        assertEquals(bottom.height, bottom.exclusionRect.bottom)
    }

    @Test
    fun idleAndActiveDragThicknessMatch10DpAnd64Dp() {
        assertEquals(10, EdgeBandMath.IDLE_THICKNESS_DP)
        assertEquals(64, EdgeBandMath.ACTIVE_DRAG_THICKNESS_DP)

        val density = 1.5f
        val idleVertical = EdgeBandMath.computeLayout(
            edge = DeviceEdge.RIGHT,
            screenWidthPx = 1340,
            screenHeightPx = 800,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        val activeVertical = EdgeBandMath.computeLayout(
            edge = DeviceEdge.RIGHT,
            screenWidthPx = 1340,
            screenHeightPx = 800,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = true,
        )
        assertEquals(15, idleVertical.width)
        assertEquals(96, activeVertical.width)
        assertEquals(1340 - 96, activeVertical.x)

        val idleHorizontal = EdgeBandMath.computeLayout(
            edge = DeviceEdge.BOTTOM,
            screenWidthPx = 1340,
            screenHeightPx = 800,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = false,
        )
        val activeHorizontal = EdgeBandMath.computeLayout(
            edge = DeviceEdge.BOTTOM,
            screenWidthPx = 1340,
            screenHeightPx = 800,
            density = density,
            centerFraction = 0.30f,
            heightDp = 160,
            isDragging = true,
        )
        assertEquals(15, idleHorizontal.height)
        assertEquals(96, activeHorizontal.height)
        assertEquals(800 - 96, activeHorizontal.y)
    }

    @Test
    fun defaultBandStaysAboveLowerBackZoneOnSmX115LandscapeAndPortrait() {
        // SM-X115 landscape (1340x800) and portrait (800x1340)
        val resolutions = listOf(1340 to 800, 800 to 1340)
        val densities = listOf(1.0f, 1.5f)
        for ((w, h) in resolutions) {
            for (density in densities) {
                for (edge in listOf(DeviceEdge.LEFT, DeviceEdge.RIGHT)) {
                    val defaultLayout = EdgeBandMath.computeLayout(
                        edge = edge,
                        screenWidthPx = w,
                        screenHeightPx = h,
                        density = density,
                        centerFraction = EdgeBandMath.DEFAULT_CENTER_FRACTION,
                        heightDp = EdgeBandMath.DEFAULT_BAND_HEIGHT_DP,
                        isDragging = false,
                    )
                    assertTrue(
                        "Expected default band above lower Back zone for ${w}x$h @${density}x ($edge): $defaultLayout",
                        EdgeBandMath.isAboveLowerBackZone(defaultLayout, h, density),
                    )
                }
            }
        }

        // Verify lower placement triggers false
        val lowLayout = EdgeBandMath.computeLayout(
            edge = DeviceEdge.RIGHT,
            screenWidthPx = 1340,
            screenHeightPx = 800,
            density = 1.0f,
            centerFraction = 0.60f,
            heightDp = 200,
            isDragging = false,
        )
        assertFalse(EdgeBandMath.isAboveLowerBackZone(lowLayout, 800, 1.0f))
    }
}
