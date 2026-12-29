package com.islandbridge.app.overlay

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.DragAndDropPermissions
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.bg.TransferNotifications
import com.islandbridge.app.transfer.EnqueueResult
import com.islandbridge.app.transfer.TransferEnqueueHelper
import com.islandbridge.app.ui.Formatters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class DragDropProxyActivity : ComponentActivity() {
    private var startedHandling = false
    private var progressOverlay: View? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyZeroTransitions()
        if (startedHandling) return
        startedHandling = true

        val pending = PendingDropHolder.take()
        if (pending == null) {
            finishWithoutAnimation()
            return
        }

        val app = applicationContext as IslandBridgeApp
        if (app.pairStore.getAssignedEdge() == null) {
            Toast.makeText(this, R.string.share_not_paired_toast, Toast.LENGTH_LONG).show()
            finishWithoutAnimation()
            return
        }

        val uris = pending.uris.filter { TransferEnqueueHelper.isAllowedShareScheme(it.scheme) }
        if (uris.isEmpty()) {
            Toast.makeText(this, R.string.share_no_files_toast, Toast.LENGTH_SHORT).show()
            finishWithoutAnimation()
            return
        }

        val perms: DragAndDropPermissions? = try {
            requestDragAndDropPermissions(pending.event)
        } catch (_: Exception) {
            null
        }

        val revealJob = lifecycleScope.launch {
            delay(PROGRESS_REVEAL_DELAY_MS)
            showProgressPill()
        }

        lifecycleScope.launch {
            try {
                val resolved = TransferEnqueueHelper.resolveShareUris(
                    context = this@DragDropProxyActivity,
                    uris = uris,
                    requiresSnapshot = true,
                )
                val result = TransferEnqueueHelper.enqueueItems(
                    app = app,
                    items = resolved,
                    triggerImmediate = true,
                )
                revealJob.cancel()
                withContext(Dispatchers.Main.immediate) {
                    handleResult(result)
                }
            } catch (e: CancellationException) {
                revealJob.cancel()
                TransferNotifications.showEnqueueError(
                    applicationContext,
                    getString(R.string.share_cancelled_message),
                )
                throw e
            } catch (e: Exception) {
                revealJob.cancel()
                val detail = e.message?.takeIf { it.isNotBlank() }
                    ?: getString(R.string.share_error_generic)
                val msg = getString(R.string.share_error_message, detail)
                TransferNotifications.showEnqueueError(applicationContext, msg)
                withContext(Dispatchers.Main.immediate) {
                    Toast.makeText(this@DragDropProxyActivity, msg, Toast.LENGTH_LONG).show()
                }
            } finally {
                revealJob.cancel()
                try {
                    perms?.release()
                } catch (_: Exception) {
                    // Ignore provider release errors.
                }
                withContext(NonCancellable + Dispatchers.Main.immediate) {
                    if (!isFinishing && !isDestroyed) {
                        finishWithoutAnimation()
                    }
                }
            }
        }
    }

    private fun handleResult(result: EnqueueResult) {
        when (result) {
            is EnqueueResult.Queued -> {
                val msg = resources.getQuantityString(
                    R.plurals.overlay_queued_toast,
                    result.fileCount,
                    result.fileCount,
                )
                Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }

            is EnqueueResult.InsufficientSpace -> {
                val detailMsg = getString(
                    R.string.share_low_space_message,
                    Formatters.formatBytes(result.requiredBytes),
                    Formatters.formatBytes(result.availableBytes),
                )
                TransferNotifications.showEnqueueError(applicationContext, detailMsg)
                Toast.makeText(this, R.string.overlay_low_space_toast, Toast.LENGTH_LONG).show()
            }

            EnqueueResult.Empty -> {
                Toast.makeText(this, R.string.share_no_files_toast, Toast.LENGTH_SHORT).show()
            }

            is EnqueueResult.Error -> {
                val msg = getString(R.string.share_error_message, result.message)
                TransferNotifications.showEnqueueError(applicationContext, msg)
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun showProgressPill() {
        if (progressOverlay != null || isFinishing || isDestroyed) return
        val dp = { value: Int ->
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value.toFloat(),
                resources.displayMetrics,
            ).toInt()
        }
        val root = FrameLayout(this)
        val pill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(14), dp(22), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#E6161B22"))
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), Color.parseColor("#FF30363D"))
            }
        }
        val spinner = ProgressBar(this).apply {
            isIndeterminate = true
        }
        val spinnerParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply {
            marginEnd = dp(12)
        }
        val label = TextView(this).apply {
            setText(R.string.share_caching_progress)
            setTextColor(Color.parseColor("#FFE6EDF3"))
            textSize = 14f
        }
        pill.addView(spinner, spinnerParams)
        pill.addView(label)
        root.addView(
            pill,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        setContentView(root)
        progressOverlay = root
    }

    private fun applyZeroTransitions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            overrideActivityTransition(OVERRIDE_TRANSITION_OPEN, 0, 0)
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0)
        } else {
            @Suppress("DEPRECATION")
            overridePendingTransition(0, 0)
        }
    }

    private fun finishWithoutAnimation() {
        finish()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            @Suppress("DEPRECATION")
            overridePendingTransition(0, 0)
        }
    }

    companion object {
        private const val PROGRESS_REVEAL_DELAY_MS = 400L
    }
}
