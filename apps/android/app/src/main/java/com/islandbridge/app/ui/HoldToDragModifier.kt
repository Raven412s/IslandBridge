package com.islandbridge.app.ui

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.islandbridge.app.R
import com.islandbridge.app.model.DeviceEdge
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

object EdgeReleaseMath {
    const val HOLD_DURATION_MS = 2000L
    const val EDGE_RELEASE_THRESHOLD_DP = 64

    fun isReleasedOnSendingEdge(
        x: Float,
        y: Float,
        widthPx: Float,
        heightPx: Float,
        edge: DeviceEdge,
        thresholdPx: Float,
    ): Boolean {
        if (!x.isFinite() || !y.isFinite() || !widthPx.isFinite() || !heightPx.isFinite() || !thresholdPx.isFinite()) {
            return false
        }
        if (widthPx <= 0f || heightPx <= 0f || thresholdPx < 0f) {
            return false
        }
        return when (edge) {
            DeviceEdge.LEFT -> x <= thresholdPx
            DeviceEdge.RIGHT -> x >= widthPx - thresholdPx
            DeviceEdge.TOP -> y <= thresholdPx
            DeviceEdge.BOTTOM -> y >= heightPx - thresholdPx
        }
    }

    fun holdProgress(
        elapsedMs: Long,
        holdDurationMs: Long = HOLD_DURATION_MS,
    ): Float {
        if (holdDurationMs <= 0L) return 1f
        return (elapsedMs.toFloat() / holdDurationMs.toFloat()).coerceIn(0f, 1f)
    }
}

enum class HoldToDragPhase {
    IDLE,
    HOLDING,
    ARMED,
}

@Stable
class HoldToDragState {
    var phase by mutableStateOf(HoldToDragPhase.IDLE)
        internal set
    var holdProgress by mutableFloatStateOf(0f)
        internal set
    var pointerInOverlay by mutableStateOf(Offset.Zero)
        internal set
    var itemCount by mutableIntStateOf(0)
        internal set
    var label by mutableStateOf("")
        internal set
    var isOverSendingEdge by mutableStateOf(false)
        internal set
    var containerSize by mutableStateOf(IntSize.Zero)
        internal set
    internal var overlayCoords: LayoutCoordinates? = null
    internal var activeOwner: Any? = null

    val isHolding: Boolean get() = phase == HoldToDragPhase.HOLDING
    val isArmed: Boolean get() = phase == HoldToDragPhase.ARMED

    internal fun resetIfOwner(owner: Any) {
        if (activeOwner === owner) {
            activeOwner = null
            phase = HoldToDragPhase.IDLE
            holdProgress = 0f
            isOverSendingEdge = false
            itemCount = 0
            label = ""
        }
    }
}

@Composable
fun rememberHoldToDragState(): HoldToDragState = remember { HoldToDragState() }

fun Modifier.holdToDragSource(
    state: HoldToDragState,
    sendingEdge: DeviceEdge,
    itemCount: () -> Int,
    label: () -> String,
    enabled: Boolean = true,
    onBeforeArm: () -> Unit = {},
    onDropToEdge: () -> Unit,
): Modifier = composed {
    val currentSendingEdge by rememberUpdatedState(sendingEdge)
    val currentItemCount by rememberUpdatedState(itemCount)
    val currentLabel by rememberUpdatedState(label)
    val currentOnBeforeArm by rememberUpdatedState(onBeforeArm)
    val currentOnDropToEdge by rememberUpdatedState(onDropToEdge)

    val haptic = LocalHapticFeedback.current
    val context = LocalContext.current
    val density = LocalDensity.current
    val thresholdPx = with(density) { EdgeReleaseMath.EDGE_RELEASE_THRESHOLD_DP.dp.toPx() }
    val gestureScope = rememberCoroutineScope()
    val ownerToken = remember { Any() }
    var itemCoords by remember { mutableStateOf<LayoutCoordinates?>(null) }

    this
        .onGloballyPositioned { itemCoords = it }
        .pointerInput(enabled, state, thresholdPx) {
            if (!enabled) return@pointerInput

            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val pointerId = down.id
                val startLocal = down.position
                val touchSlop = viewConfiguration.touchSlop

                fun toOverlayOffset(local: Offset): Offset {
                    val src = itemCoords
                    val dst = state.overlayCoords
                    if (src != null && src.isAttached && dst != null && dst.isAttached) {
                        return dst.windowToLocal(src.localToWindow(local))
                    }
                    return local
                }

                val progressAnim = Animatable(0f)
                var armed = false
                var cancelledBeforeArm = false
                state.activeOwner = ownerToken
                state.phase = HoldToDragPhase.HOLDING
                state.holdProgress = 0f
                state.isOverSendingEdge = false
                state.itemCount = currentItemCount().coerceAtLeast(1)
                state.label = currentLabel()
                state.pointerInOverlay = toOverlayOffset(startLocal)

                val holdJob: Job = gestureScope.launch {
                    try {
                        progressAnim.animateTo(
                            targetValue = 1f,
                            animationSpec = tween(
                                durationMillis = EdgeReleaseMath.HOLD_DURATION_MS.toInt(),
                                easing = LinearEasing,
                            ),
                        ) {
                            if (state.activeOwner === ownerToken && !cancelledBeforeArm && !armed) {
                                state.holdProgress = value
                            }
                        }
                        if (!cancelledBeforeArm && state.activeOwner === ownerToken) {
                            currentOnBeforeArm()
                            armed = true
                            state.phase = HoldToDragPhase.ARMED
                            state.holdProgress = 1f
                            state.itemCount = currentItemCount().coerceAtLeast(1)
                            state.label = currentLabel()
                            state.isOverSendingEdge = EdgeReleaseMath.isReleasedOnSendingEdge(
                                x = state.pointerInOverlay.x,
                                y = state.pointerInOverlay.y,
                                widthPx = state.containerSize.width.toFloat(),
                                heightPx = state.containerSize.height.toFloat(),
                                edge = currentSendingEdge,
                                thresholdPx = thresholdPx,
                            )
                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                            vibrateOneShot(context)
                        }
                    } catch (_: Exception) {
                        // Cancelled by movement or pointer lift.
                    }
                }

                try {
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == pointerId } ?: break

                        if (!change.pressed) {
                            if (armed) {
                                val releaseOffset = toOverlayOffset(change.position)
                                state.pointerInOverlay = releaseOffset
                                val hitEdge = EdgeReleaseMath.isReleasedOnSendingEdge(
                                    x = releaseOffset.x,
                                    y = releaseOffset.y,
                                    widthPx = state.containerSize.width.toFloat(),
                                    heightPx = state.containerSize.height.toFloat(),
                                    edge = currentSendingEdge,
                                    thresholdPx = thresholdPx,
                                )
                                change.consume()
                                if (hitEdge) {
                                    currentOnDropToEdge()
                                }
                            } else {
                                cancelledBeforeArm = true
                            }
                            break
                        }

                        if (!armed) {
                            val moved = (change.position - startLocal).getDistance()
                            if (moved > touchSlop || change.isConsumed) {
                                cancelledBeforeArm = true
                                break
                            }
                            state.pointerInOverlay = toOverlayOffset(change.position)
                        } else {
                            change.consume()
                            val overlayOffset = toOverlayOffset(change.position)
                            state.pointerInOverlay = overlayOffset
                            state.isOverSendingEdge = EdgeReleaseMath.isReleasedOnSendingEdge(
                                x = overlayOffset.x,
                                y = overlayOffset.y,
                                widthPx = state.containerSize.width.toFloat(),
                                heightPx = state.containerSize.height.toFloat(),
                                edge = currentSendingEdge,
                                thresholdPx = thresholdPx,
                            )
                        }
                    }
                } finally {
                    holdJob.cancel()
                    state.resetIfOwner(ownerToken)
                }
            }
        }
}

@Composable
fun HoldToDragOverlay(
    state: HoldToDragState,
    sendingEdge: DeviceEdge,
    showAmbientRail: Boolean,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current

    Box(
        modifier = modifier
            .fillMaxSize()
            .onGloballyPositioned { coords ->
                state.overlayCoords = coords
                state.containerSize = coords.size
            },
    ) {
        if (showAmbientRail || state.isArmed) {
            val pulseAlpha = if (state.isArmed) rememberEdgePulseAlpha() else 0f
            SendingEdgeRail(
                sendingEdge = sendingEdge,
                armed = state.isArmed,
                highlighted = state.isOverSendingEdge,
                pulseAlpha = pulseAlpha,
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (state.isHolding) {
            val ringRadiusPx = with(density) { 30.dp.toPx() }
            val strokePx = with(density) { 4.5.dp.toPx() }
            val pointer = state.pointerInOverlay
            Canvas(modifier = Modifier.fillMaxSize()) {
                val center = Offset(
                    x = pointer.x.coerceIn(ringRadiusPx, (size.width - ringRadiusPx).coerceAtLeast(ringRadiusPx)),
                    y = pointer.y.coerceIn(ringRadiusPx, (size.height - ringRadiusPx).coerceAtLeast(ringRadiusPx)),
                )
                drawCircle(
                    color = IslandColors.Background.copy(alpha = 0.65f),
                    radius = ringRadiusPx + strokePx,
                    center = center,
                )
                drawCircle(
                    color = IslandColors.AccentSoft.copy(alpha = 0.25f),
                    radius = ringRadiusPx,
                    center = center,
                    style = Stroke(width = strokePx),
                )
                drawArc(
                    color = IslandColors.Accent,
                    startAngle = -90f,
                    sweepAngle = 360f * state.holdProgress.coerceIn(0f, 1f),
                    useCenter = false,
                    topLeft = Offset(center.x - ringRadiusPx, center.y - ringRadiusPx),
                    size = Size(ringRadiusPx * 2f, ringRadiusPx * 2f),
                    style = Stroke(width = strokePx, cap = StrokeCap.Round),
                )
            }
        }

        if (state.isArmed) {
            val pointer = state.pointerInOverlay
            val cardOffsetX = (pointer.x - with(density) { 96.dp.toPx() })
                .roundToInt()
                .coerceIn(12, (state.containerSize.width - with(density) { 210.dp.toPx() }.roundToInt()).coerceAtLeast(12))
            val cardOffsetY = (pointer.y - with(density) { 74.dp.toPx() })
                .roundToInt()
                .coerceIn(12, (state.containerSize.height - with(density) { 64.dp.toPx() }.roundToInt()).coerceAtLeast(12))

            Surface(
                modifier = Modifier
                    .offset { IntOffset(cardOffsetX, cardOffsetY) }
                    .widthIn(max = 220.dp),
                shape = RoundedCornerShape(16.dp),
                color = if (state.isOverSendingEdge) IslandColors.AccentContainer else IslandColors.SurfaceElevated,
                border = BorderStroke(
                    width = if (state.isOverSendingEdge) 2.dp else 1.dp,
                    color = if (state.isOverSendingEdge) IslandColors.Success else IslandColors.Accent,
                ),
                shadowElevation = 10.dp,
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(
                                if (state.isOverSendingEdge) IslandColors.SuccessContainer else IslandColors.AccentContainer,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CloudUpload,
                            contentDescription = null,
                            tint = if (state.isOverSendingEdge) IslandColors.Success else IslandColors.Accent,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    Column {
                        Text(
                            text = if (state.isOverSendingEdge) {
                                stringResource(R.string.browser_drag_release_label)
                            } else {
                                stringResource(R.string.browser_drag_item_count, state.itemCount)
                            },
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.Bold,
                            color = if (state.isOverSendingEdge) IslandColors.Success else IslandColors.TextPrimary,
                            maxLines = 1,
                        )
                        Text(
                            text = state.label,
                            style = MaterialTheme.typography.labelSmall,
                            color = IslandColors.TextSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun rememberEdgePulseAlpha(): Float {
    val pulseTransition = rememberInfiniteTransition(label = "edgePulse")
    val pulseAlpha by pulseTransition.animateFloat(
        initialValue = 0.55f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 700),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "edgePulseAlpha",
    )
    return pulseAlpha
}

@Composable
private fun SendingEdgeRail(
    sendingEdge: DeviceEdge,
    armed: Boolean,
    highlighted: Boolean,
    pulseAlpha: Float,
    modifier: Modifier = Modifier,
) {
    val railColor = when {
        highlighted -> IslandColors.Success
        armed -> IslandColors.Accent
        else -> IslandColors.Accent.copy(alpha = 0.45f)
    }
    val glowAlpha = when {
        highlighted -> 0.45f * pulseAlpha
        armed -> 0.28f * pulseAlpha
        else -> 0.0f
    }

    Box(modifier = modifier) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val stripThickness = when {
                highlighted -> 10.dp.toPx()
                armed -> 7.dp.toPx()
                else -> 4.dp.toPx()
            }
            val glowThickness = 64.dp.toPx()
            val corner = CornerRadius(999f, 999f)

            when (sendingEdge) {
                DeviceEdge.RIGHT -> {
                    if (glowAlpha > 0f) {
                        drawRect(
                            brush = Brush.horizontalGradient(
                                colors = listOf(Color.Transparent, railColor.copy(alpha = glowAlpha)),
                                startX = size.width - glowThickness,
                                endX = size.width,
                            ),
                            topLeft = Offset(size.width - glowThickness, 0f),
                            size = Size(glowThickness, size.height),
                        )
                    }
                    val stripH = size.height * if (armed) 0.72f else 0.34f
                    val top = (size.height - stripH) / 2f
                    drawRoundRect(
                        color = railColor,
                        topLeft = Offset(size.width - stripThickness - 2.dp.toPx(), top),
                        size = Size(stripThickness, stripH),
                        cornerRadius = corner,
                    )
                }

                DeviceEdge.LEFT -> {
                    if (glowAlpha > 0f) {
                        drawRect(
                            brush = Brush.horizontalGradient(
                                colors = listOf(railColor.copy(alpha = glowAlpha), Color.Transparent),
                                startX = 0f,
                                endX = glowThickness,
                            ),
                            topLeft = Offset(0f, 0f),
                            size = Size(glowThickness, size.height),
                        )
                    }
                    val stripH = size.height * if (armed) 0.72f else 0.34f
                    val top = (size.height - stripH) / 2f
                    drawRoundRect(
                        color = railColor,
                        topLeft = Offset(2.dp.toPx(), top),
                        size = Size(stripThickness, stripH),
                        cornerRadius = corner,
                    )
                }

                DeviceEdge.TOP -> {
                    if (glowAlpha > 0f) {
                        drawRect(
                            brush = Brush.verticalGradient(
                                colors = listOf(railColor.copy(alpha = glowAlpha), Color.Transparent),
                                startY = 0f,
                                endY = glowThickness,
                            ),
                            topLeft = Offset(0f, 0f),
                            size = Size(size.width, glowThickness),
                        )
                    }
                    val stripW = size.width * if (armed) 0.72f else 0.34f
                    val left = (size.width - stripW) / 2f
                    drawRoundRect(
                        color = railColor,
                        topLeft = Offset(left, 2.dp.toPx()),
                        size = Size(stripW, stripThickness),
                        cornerRadius = corner,
                    )
                }

                DeviceEdge.BOTTOM -> {
                    if (glowAlpha > 0f) {
                        drawRect(
                            brush = Brush.verticalGradient(
                                colors = listOf(Color.Transparent, railColor.copy(alpha = glowAlpha)),
                                startY = size.height - glowThickness,
                                endY = size.height,
                            ),
                            topLeft = Offset(0f, size.height - glowThickness),
                            size = Size(size.width, glowThickness),
                        )
                    }
                    val stripW = size.width * if (armed) 0.72f else 0.34f
                    val left = (size.width - stripW) / 2f
                    drawRoundRect(
                        color = railColor,
                        topLeft = Offset(left, size.height - stripThickness - 2.dp.toPx()),
                        size = Size(stripW, stripThickness),
                        cornerRadius = corner,
                    )
                }
            }
        }

        if (armed) {
            val badgeAlignment = when (sendingEdge) {
                DeviceEdge.LEFT -> Alignment.CenterStart
                DeviceEdge.RIGHT -> Alignment.CenterEnd
                DeviceEdge.TOP -> Alignment.TopCenter
                DeviceEdge.BOTTOM -> Alignment.BottomCenter
            }
            val arrowIcon = when (sendingEdge) {
                DeviceEdge.LEFT -> Icons.AutoMirrored.Rounded.ArrowBack
                DeviceEdge.RIGHT -> Icons.AutoMirrored.Rounded.ArrowForward
                DeviceEdge.TOP -> Icons.Rounded.ArrowUpward
                DeviceEdge.BOTTOM -> Icons.Rounded.ArrowDownward
            }
            Surface(
                modifier = Modifier
                    .align(badgeAlignment)
                    .padding(16.dp),
                shape = RoundedCornerShape(999.dp),
                color = if (highlighted) IslandColors.SuccessContainer else IslandColors.AccentContainer,
                border = BorderStroke(
                    1.dp,
                    if (highlighted) IslandColors.Success else IslandColors.Accent,
                ),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = arrowIcon,
                        contentDescription = null,
                        tint = if (highlighted) IslandColors.Success else IslandColors.AccentSoft,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        text = if (highlighted) {
                            stringResource(R.string.browser_drag_release_label)
                        } else {
                            stringResource(
                                R.string.browser_drag_edge_hint,
                                sendingEdge.wireName.replaceFirstChar { it.uppercaseChar() },
                            )
                        },
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = if (highlighted) IslandColors.Success else IslandColors.AccentSoft,
                    )
                }
            }
        }
    }
}

private fun vibrateOneShot(context: Context) {
    try {
        val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
            manager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (vibrator?.hasVibrator() == true) {
            vibrator.vibrate(VibrationEffect.createOneShot(35L, VibrationEffect.DEFAULT_AMPLITUDE))
        }
    } catch (_: Exception) {
        // HapticFeedback already ran; ignore device-specific vibrator errors.
    }
}
