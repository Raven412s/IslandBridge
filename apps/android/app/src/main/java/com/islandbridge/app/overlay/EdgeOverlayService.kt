package com.islandbridge.app.overlay

import android.accessibilityservice.AccessibilityService
import android.animation.ValueAnimator
import android.content.ClipDescription
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.DisplayMetrics
import android.view.DragEvent
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.animation.DecelerateInterpolator
import android.widget.Toast
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.net.LanWsEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.WebSocket
import java.util.Locale
import kotlin.math.roundToInt

class EdgeOverlayService : AccessibilityService() {

    private lateinit var app: IslandBridgeApp
    private var windowManager: WindowManager? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var overlayView: EdgeStripView? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private var isViewAttached = false
    private var isServiceBound = false

    private var isGlobalDragActive = false
    private var isDragHovered = false

    private var removeEdgeListener: (() -> Unit)? = null
    private var removeEdgeBandListener: (() -> Unit)? = null
    private var removePairingListener: (() -> Unit)? = null

    private var wssMonitorJob: Job? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        app = applicationContext as IslandBridgeApp
        windowManager = getSystemService(WINDOW_SERVICE) as? WindowManager
        isServiceBound = true

        subscribeToAppListeners()
        refreshOverlayState()
        syncWssMonitor()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Strict privacy: never inspect or retain window/screen content.
    }

    override fun onInterrupt() {
        // No-op.
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!isServiceBound) return
        mainHandler.post { refreshOverlayState() }
    }

    override fun onUnbind(intent: Intent?): Boolean {
        teardownOverlayAndListeners()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        teardownOverlayAndListeners()
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun subscribeToAppListeners() {
        removeEdgeListener?.invoke()
        removeEdgeBandListener?.invoke()
        removePairingListener?.invoke()

        removeEdgeListener = app.addEdgeListener {
            mainHandler.post {
                refreshOverlayState()
                syncWssMonitor()
            }
        }
        removeEdgeBandListener = app.addEdgeBandListener {
            mainHandler.post { refreshOverlayState() }
        }
        removePairingListener = app.addPairingListener {
            mainHandler.post {
                refreshOverlayState()
                syncWssMonitor()
            }
        }
    }

    private fun teardownOverlayAndListeners() {
        isServiceBound = false
        mainHandler.removeCallbacksAndMessages(null)

        removeEdgeListener?.invoke()
        removeEdgeListener = null
        removeEdgeBandListener?.invoke()
        removeEdgeBandListener = null
        removePairingListener?.invoke()
        removePairingListener = null

        wssMonitorJob?.cancel()
        wssMonitorJob = null

        detachOverlayView()
        PendingDropHolder.clearAndRecycle()
    }

    private fun syncWssMonitor() {
        val paired = isServiceBound && app.pairStore.getAssignedEdge() != null
        if (!paired) {
            wssMonitorJob?.cancel()
            wssMonitorJob = null
            return
        }
        if (wssMonitorJob?.isActive == true) return

        wssMonitorJob = serviceScope.launch {
            var backoffMs = INITIAL_WSS_RECONNECT_MS
            while (isActive && isServiceBound && app.pairStore.getAssignedEdge() != null) {
                var activeSocket: WebSocket? = null
                try {
                    val connected = app.openApiClientForPaired()
                    if (connected == null) {
                        delay(backoffMs)
                        backoffMs = (backoffMs * 2L).coerceAtMost(MAX_WSS_RECONNECT_MS)
                        continue
                    }

                    val api = connected.first
                    val status = try {
                        api.status()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    if (status != null) {
                        app.notifyEdgeUpdated(status.assignedEdge)
                    }

                    val closedSignal = CompletableDeferred<Unit>()
                    activeSocket = api.openWebSocket(
                        listener = { wsEvent ->
                            if (wsEvent is LanWsEvent.EdgeUpdated) {
                                app.notifyEdgeUpdated(wsEvent.edge)
                            }
                        },
                        onFailure = {
                            closedSignal.complete(Unit)
                        },
                        onOpen = {
                            backoffMs = INITIAL_WSS_RECONNECT_MS
                        },
                        onClosed = {
                            closedSignal.complete(Unit)
                        },
                    )
                    closedSignal.await()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Fall through to reconnect backoff.
                } finally {
                    try {
                        activeSocket?.close(1000, "EdgeOverlayService stopped")
                    } catch (_: Exception) {
                        // Ignore close failures.
                    }
                }

                if (!isActive || !isServiceBound || app.pairStore.getAssignedEdge() == null) {
                    break
                }
                delay(backoffMs)
                backoffMs = (backoffMs * 2L).coerceAtMost(MAX_WSS_RECONNECT_MS)
            }
        }
    }

    private fun refreshOverlayState() {
        if (!isServiceBound) return
        val assignedEdge = app.pairStore.getAssignedEdge()
        if (assignedEdge == null) {
            isGlobalDragActive = false
            isDragHovered = false
            detachOverlayView()
            return
        }

        val sendingEdge = EdgeMirror.tabletSendingEdgeFor(assignedEdge)
        val (screenWidthPx, screenHeightPx) = queryScreenSizePx()
        val density = resources.displayMetrics.density.takeIf { it.isFinite() && it > 0f } ?: 1f
        val layout = EdgeBandMath.computeLayout(
            edge = sendingEdge,
            screenWidthPx = screenWidthPx,
            screenHeightPx = screenHeightPx,
            density = density,
            centerFraction = app.pairStore.edgeBandFraction,
            heightDp = app.pairStore.edgeBandHeightDp,
            isDragging = isGlobalDragActive,
        )

        val view = ensureOverlayView()
        view.updateVisualState(
            sendingEdge = sendingEdge,
            layout = layout,
            dragging = isGlobalDragActive,
            hovered = isDragHovered,
        )

        val wm = windowManager ?: return
        if (!isViewAttached) {
            val params = WindowManager.LayoutParams(
                layout.width,
                layout.height,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT,
            ).apply {
                gravity = Gravity.TOP or Gravity.START
                x = layout.x
                y = layout.y
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
            try {
                wm.addView(view, params)
                overlayParams = params
                isViewAttached = true
                applyExclusionRect(view, layout)
            } catch (_: WindowManager.BadTokenException) {
                isViewAttached = false
            } catch (_: IllegalArgumentException) {
                isViewAttached = false
            } catch (_: IllegalStateException) {
                isViewAttached = false
            }
        } else {
            val params = overlayParams ?: return
            val needsLayoutUpdate = params.x != layout.x ||
                params.y != layout.y ||
                params.width != layout.width ||
                params.height != layout.height
            if (needsLayoutUpdate) {
                params.x = layout.x
                params.y = layout.y
                params.width = layout.width
                params.height = layout.height
                try {
                    wm.updateViewLayout(view, params)
                } catch (_: WindowManager.BadTokenException) {
                    isViewAttached = false
                } catch (_: IllegalArgumentException) {
                    isViewAttached = false
                } catch (_: IllegalStateException) {
                    isViewAttached = false
                }
            }
            applyExclusionRect(view, layout)
        }
    }

    private fun ensureOverlayView(): EdgeStripView {
        overlayView?.let { return it }
        val view = EdgeStripView(this).apply {
            setOnDragListener { v, event -> handleDragEvent(v, event) }
            addOnLayoutChangeListener { changedView, _, _, _, _, _, _, _, _ ->
                (changedView as? EdgeStripView)?.currentLayout?.let { latest ->
                    applyExclusionRect(changedView, latest)
                }
            }
        }
        overlayView = view
        return view
    }

    private fun detachOverlayView() {
        val wm = windowManager
        val view = overlayView
        if (wm != null && view != null && isViewAttached) {
            try {
                wm.removeView(view)
            } catch (_: IllegalArgumentException) {
                // View already detached.
            } catch (_: IllegalStateException) {
                // View not attached.
            }
        }
        isViewAttached = false
        overlayParams = null
        overlayView = null
    }

    private fun applyExclusionRect(view: View, layout: OverlayLayout) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val rect = Rect(
                layout.exclusionRect.left,
                layout.exclusionRect.top,
                layout.exclusionRect.right,
                layout.exclusionRect.bottom,
            )
            view.systemGestureExclusionRects = listOf(rect)
        }
    }

    private fun handleDragEvent(view: View, event: DragEvent): Boolean {
        return when (event.action) {
            DragEvent.ACTION_DRAG_STARTED -> {
                if (!isServiceBound || app.pairStore.getAssignedEdge() == null) {
                    return false
                }
                if (!isSupportedDragDescription(event.clipDescription)) {
                    return false
                }
                isGlobalDragActive = true
                isDragHovered = false
                refreshOverlayState()
                true
            }

            DragEvent.ACTION_DRAG_ENTERED -> {
                isDragHovered = true
                refreshOverlayState()
                performSubtleHapticTick(view)
                true
            }

            DragEvent.ACTION_DRAG_LOCATION -> true

            DragEvent.ACTION_DRAG_EXITED -> {
                isDragHovered = false
                refreshOverlayState()
                true
            }

            DragEvent.ACTION_DROP -> {
                isDragHovered = false
                isGlobalDragActive = false
                refreshOverlayState()

                val stored = PendingDropHolder.store(event)
                if (!stored) {
                    Toast.makeText(this, R.string.share_no_files_toast, Toast.LENGTH_SHORT).show()
                    return false
                }

                val proxyIntent = Intent(this, DragDropProxyActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
                }
                return try {
                    startActivity(proxyIntent)
                    true
                } catch (_: Exception) {
                    PendingDropHolder.clearAndRecycle()
                    Toast.makeText(this, R.string.share_error_generic, Toast.LENGTH_SHORT).show()
                    false
                }
            }

            DragEvent.ACTION_DRAG_ENDED -> {
                isDragHovered = false
                isGlobalDragActive = false
                refreshOverlayState()
                true
            }

            else -> false
        }
    }

    private fun queryScreenSizePx(): Pair<Int, Int> {
        val wm = windowManager
        if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            if (bounds.width() > 0 && bounds.height() > 0) {
                return bounds.width() to bounds.height()
            }
        }
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm?.defaultDisplay?.getRealMetrics(metrics)
        if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
            return metrics.widthPixels to metrics.heightPixels
        }
        val resMetrics = resources.displayMetrics
        return resMetrics.widthPixels.coerceAtLeast(1) to resMetrics.heightPixels.coerceAtLeast(1)
    }

    private fun performSubtleHapticTick(view: View) {
        try {
            view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        } catch (_: Exception) {
            // Ignore view haptic failures.
        }
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                manager?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (vibrator?.hasVibrator() == true) {
                vibrator.vibrate(VibrationEffect.createOneShot(22L, VibrationEffect.DEFAULT_AMPLITUDE))
            }
        } catch (_: Exception) {
            // Ignore device vibrator errors.
        }
    }

    private class EdgeStripView(context: Context) : View(context) {
        private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val pillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val pillBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
        }
        private val pillRect = RectF()

        private var sendingEdge: DeviceEdge = DeviceEdge.RIGHT
        internal var currentLayout: OverlayLayout? = null
            private set
        private var dragging = false
        private var hovered = false
        private var dragGlowProgress = 0f
        private var glowAnimator: ValueAnimator? = null

        init {
            setWillNotDraw(false)
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        fun updateVisualState(
            sendingEdge: DeviceEdge,
            layout: OverlayLayout,
            dragging: Boolean,
            hovered: Boolean,
        ) {
            val dragChanged = this.dragging != dragging
            this.sendingEdge = sendingEdge
            this.currentLayout = layout
            this.dragging = dragging
            this.hovered = hovered

            if (dragChanged) {
                glowAnimator?.cancel()
                val target = if (dragging) 1f else 0f
                glowAnimator = ValueAnimator.ofFloat(dragGlowProgress, target).apply {
                    duration = 160L
                    interpolator = DecelerateInterpolator()
                    addUpdateListener { anim ->
                        dragGlowProgress = anim.animatedValue as Float
                        invalidate()
                    }
                    start()
                }
            } else {
                invalidate()
            }
        }

        override fun onDetachedFromWindow() {
            glowAnimator?.cancel()
            glowAnimator = null
            super.onDetachedFromWindow()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return

            val density = resources.displayMetrics.density.takeIf { it.isFinite() && it > 0f } ?: 1f
            val baseColor = if (hovered) COLOR_HOVER_GREEN else COLOR_GLOW_CYAN
            val glowAlpha = ((if (hovered) 0.72f else 0.46f) * dragGlowProgress).coerceIn(0f, 1f)

            if (glowAlpha > 0.01f) {
                val edgeColor = Color.argb(
                    (glowAlpha * 255f).roundToInt().coerceIn(0, 255),
                    Color.red(baseColor),
                    Color.green(baseColor),
                    Color.blue(baseColor),
                )
                val midColor = Color.argb(
                    (glowAlpha * 110f).roundToInt().coerceIn(0, 255),
                    Color.red(baseColor),
                    Color.green(baseColor),
                    Color.blue(baseColor),
                )
                val shader = when (sendingEdge) {
                    DeviceEdge.LEFT -> LinearGradient(
                        0f,
                        0f,
                        w,
                        0f,
                        intArrayOf(edgeColor, midColor, Color.TRANSPARENT),
                        floatArrayOf(0f, 0.42f, 1f),
                        Shader.TileMode.CLAMP,
                    )

                    DeviceEdge.RIGHT -> LinearGradient(
                        w,
                        0f,
                        0f,
                        0f,
                        intArrayOf(edgeColor, midColor, Color.TRANSPARENT),
                        floatArrayOf(0f, 0.42f, 1f),
                        Shader.TileMode.CLAMP,
                    )

                    DeviceEdge.TOP -> LinearGradient(
                        0f,
                        0f,
                        0f,
                        h,
                        intArrayOf(edgeColor, midColor, Color.TRANSPARENT),
                        floatArrayOf(0f, 0.42f, 1f),
                        Shader.TileMode.CLAMP,
                    )

                    DeviceEdge.BOTTOM -> LinearGradient(
                        0f,
                        h,
                        0f,
                        0f,
                        intArrayOf(edgeColor, midColor, Color.TRANSPARENT),
                        floatArrayOf(0f, 0.42f, 1f),
                        Shader.TileMode.CLAMP,
                    )
                }
                glowPaint.shader = shader
                canvas.drawRect(0f, 0f, w, h, glowPaint)
            }

            // Draw the edge hairline pill (subtle at idle, vivid when dragging/hovered).
            val pillThickness = when {
                hovered -> 8f * density
                dragging -> 6f * density
                else -> 3.5f * density
            }
            val edgeInset = 2f * density
            val endInset = 4f * density
            when (sendingEdge) {
                DeviceEdge.LEFT -> pillRect.set(
                    edgeInset,
                    endInset,
                    (edgeInset + pillThickness).coerceAtMost(w),
                    (h - endInset).coerceAtLeast(endInset + 1f),
                )

                DeviceEdge.RIGHT -> pillRect.set(
                    (w - edgeInset - pillThickness).coerceAtLeast(0f),
                    endInset,
                    (w - edgeInset).coerceAtLeast(1f),
                    (h - endInset).coerceAtLeast(endInset + 1f),
                )

                DeviceEdge.TOP -> pillRect.set(
                    endInset,
                    edgeInset,
                    (w - endInset).coerceAtLeast(endInset + 1f),
                    (edgeInset + pillThickness).coerceAtMost(h),
                )

                DeviceEdge.BOTTOM -> pillRect.set(
                    endInset,
                    (h - edgeInset - pillThickness).coerceAtLeast(0f),
                    (w - endInset).coerceAtLeast(endInset + 1f),
                    (h - edgeInset).coerceAtLeast(1f),
                )
            }

            val pillAlpha = when {
                hovered -> 235
                dragging -> 210
                else -> 92
            }
            pillPaint.color = Color.argb(
                pillAlpha,
                Color.red(baseColor),
                Color.green(baseColor),
                Color.blue(baseColor),
            )
            val cornerRadius = pillThickness / 2f
            canvas.drawRoundRect(pillRect, cornerRadius, cornerRadius, pillPaint)

            pillBorderPaint.strokeWidth = 1f * density
            pillBorderPaint.color = Color.argb(
                if (dragging) 220 else 120,
                Color.red(COLOR_GLOW_SOFT),
                Color.green(COLOR_GLOW_SOFT),
                Color.blue(COLOR_GLOW_SOFT),
            )
            canvas.drawRoundRect(pillRect, cornerRadius, cornerRadius, pillBorderPaint)
        }
    }

    companion object {
        private const val INITIAL_WSS_RECONNECT_MS = 3_000L
        private const val MAX_WSS_RECONNECT_MS = 30_000L

        private val COLOR_GLOW_CYAN = Color.parseColor("#38BDF8")
        private val COLOR_GLOW_SOFT = Color.parseColor("#7DD3FC")
        private val COLOR_HOVER_GREEN = Color.parseColor("#22C55E")

        internal fun isSupportedDragDescription(desc: ClipDescription?): Boolean {
            if (desc == null || desc.mimeTypeCount <= 0) return false
            for (i in 0 until desc.mimeTypeCount) {
                val mime = desc.getMimeType(i)?.lowercase(Locale.ROOT) ?: continue
                if (mime == ClipDescription.MIMETYPE_TEXT_URILIST ||
                    mime.startsWith("image/") ||
                    mime.startsWith("video/") ||
                    mime.startsWith("audio/") ||
                    mime.startsWith("application/") ||
                    mime.startsWith("vnd.") ||
                    mime == "*/*" ||
                    (mime.startsWith("text/") &&
                        mime != ClipDescription.MIMETYPE_TEXT_PLAIN &&
                        mime != ClipDescription.MIMETYPE_TEXT_HTML)
                ) {
                    return true
                }
            }
            return false
        }
    }
}
