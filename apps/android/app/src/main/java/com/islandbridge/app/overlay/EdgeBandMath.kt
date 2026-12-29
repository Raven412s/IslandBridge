package com.islandbridge.app.overlay

import com.islandbridge.app.model.DeviceEdge
import kotlin.math.floor
import kotlin.math.roundToInt

data class PxRect(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
)

data class OverlayLayout(
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val exclusionRect: PxRect,
)

object EdgeBandMath {
    const val MAX_BAND_HEIGHT_DP = 200
    const val MIN_BAND_HEIGHT_DP = 48
    const val DEFAULT_BAND_HEIGHT_DP = 160
    const val DEFAULT_CENTER_FRACTION = 0.30f
    const val MIN_CENTER_FRACTION = 0.15f
    const val MAX_CENTER_FRACTION = 0.60f
    const val IDLE_THICKNESS_DP = 10
    const val ACTIVE_DRAG_THICKNESS_DP = 64
    const val LOWER_BACK_ZONE_TOP_FRACTION = 0.70f

    fun clampHeightDp(heightDp: Int): Int =
        heightDp.coerceIn(MIN_BAND_HEIGHT_DP, MAX_BAND_HEIGHT_DP)

    fun clampCenterFraction(fraction: Float): Float =
        if (fraction.isNaN()) {
            DEFAULT_CENTER_FRACTION
        } else {
            fraction.coerceIn(MIN_CENTER_FRACTION, MAX_CENTER_FRACTION)
        }

    fun computeLayout(
        edge: DeviceEdge,
        screenWidthPx: Int,
        screenHeightPx: Int,
        density: Float,
        centerFraction: Float,
        heightDp: Int,
        isDragging: Boolean,
    ): OverlayLayout {
        val safeDensity = if (density.isFinite() && density > 0f) density else 1f
        val safeWidth = screenWidthPx.coerceAtLeast(1)
        val safeHeight = screenHeightPx.coerceAtLeast(1)

        val clampedDp = clampHeightDp(heightDp)
        val maxSpanPx = floor(MAX_BAND_HEIGHT_DP * safeDensity).toInt().coerceAtLeast(1)
        val desiredSpanPx = (clampedDp * safeDensity).roundToInt().coerceIn(1, maxSpanPx)

        val thicknessDp = if (isDragging) ACTIVE_DRAG_THICKNESS_DP else IDLE_THICKNESS_DP
        val thicknessPx = (thicknessDp * safeDensity).roundToInt().coerceAtLeast(1)

        return when (edge) {
            DeviceEdge.LEFT,
            DeviceEdge.RIGHT,
            -> {
                val stripHeight = desiredSpanPx.coerceAtMost(safeHeight)
                val stripWidth = thicknessPx.coerceAtMost(safeWidth)
                val clampedFraction = clampCenterFraction(centerFraction)
                val desiredCenterY = safeHeight * clampedFraction
                val maxY = (safeHeight - stripHeight).coerceAtLeast(0)
                val y = (desiredCenterY - stripHeight / 2f).roundToInt().coerceIn(0, maxY)
                val x = if (edge == DeviceEdge.LEFT) 0 else (safeWidth - stripWidth).coerceAtLeast(0)
                OverlayLayout(
                    x = x,
                    y = y,
                    width = stripWidth,
                    height = stripHeight,
                    exclusionRect = PxRect(0, 0, stripWidth, stripHeight),
                )
            }

            DeviceEdge.TOP,
            DeviceEdge.BOTTOM,
            -> {
                val stripWidth = desiredSpanPx.coerceAtMost(safeWidth)
                val stripHeight = thicknessPx.coerceAtMost(safeHeight)
                val maxX = (safeWidth - stripWidth).coerceAtLeast(0)
                val x = ((safeWidth - stripWidth) / 2f).roundToInt().coerceIn(0, maxX)
                val y = if (edge == DeviceEdge.TOP) 0 else (safeHeight - stripHeight).coerceAtLeast(0)
                OverlayLayout(
                    x = x,
                    y = y,
                    width = stripWidth,
                    height = stripHeight,
                    exclusionRect = PxRect(0, 0, stripWidth, stripHeight),
                )
            }
        }
    }

    fun isAboveLowerBackZone(
        layout: OverlayLayout,
        screenHeightPx: Int,
        @Suppress("UNUSED_PARAMETER") density: Float,
    ): Boolean {
        if (screenHeightPx <= 0) return false
        return (layout.y + layout.height).toFloat() <= screenHeightPx.toFloat() * LOWER_BACK_ZONE_TOP_FRACTION
    }
}
