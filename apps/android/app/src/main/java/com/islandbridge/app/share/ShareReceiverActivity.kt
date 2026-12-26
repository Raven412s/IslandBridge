package com.islandbridge.app.share

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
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
import com.islandbridge.app.ui.MainActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ShareReceiverActivity : ComponentActivity() {
    private var startedHandling = false
    private var progressOverlay: View? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (startedHandling) return
        startedHandling = true

        val app = applicationContext as IslandBridgeApp
        if (app.pairStore.getPairing() == null) {
            Toast.makeText(this, R.string.share_not_paired_toast, Toast.LENGTH_LONG).show()
            val pairIntent = Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(TransferNotifications.EXTRA_OPEN_TAB, MainActivity.TAB_PAIR)
            }
            startActivity(pairIntent)
            finish()
            return
        }

        val uris = extractShareUris(intent)
        if (uris.isEmpty()) {
            Toast.makeText(this, R.string.share_no_files_toast, Toast.LENGTH_SHORT).show()
            finish()
            return
        }

        // Keep Activity alive until temp-grant URIs are fully snapshotted to filesDir/queue/.
        val revealJob = lifecycleScope.launch {
            delay(PROGRESS_REVEAL_DELAY_MS)
            showProgressPill()
        }

        lifecycleScope.launch {
            try {
                val resolved = TransferEnqueueHelper.resolveShareUris(
                    context = this@ShareReceiverActivity,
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
                    finish()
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
                    Toast.makeText(this@ShareReceiverActivity, msg, Toast.LENGTH_LONG).show()
                    finish()
                }
            }
        }
    }

    private fun handleResult(result: EnqueueResult) {
        when (result) {
            is EnqueueResult.Queued -> {
                val msg = resources.getQuantityString(
                    R.plurals.share_queued_toast,
                    result.fileCount,
                    result.fileCount,
                )
                Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
            }

            is EnqueueResult.InsufficientSpace -> {
                val msg = getString(
                    R.string.share_low_space_message,
                    Formatters.formatBytes(result.requiredBytes),
                    Formatters.formatBytes(result.availableBytes),
                )
                TransferNotifications.showEnqueueError(applicationContext, msg)
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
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

    private fun extractShareUris(intent: Intent?): List<Uri> {
        if (intent == null) return emptyList()
        val collected = LinkedHashSet<Uri>()

        when (intent.action) {
            Intent.ACTION_SEND -> {
                val streamUri = readSingleStreamUri(intent)
                if (streamUri != null) {
                    collected.add(streamUri)
                }
            }

            Intent.ACTION_SEND_MULTIPLE -> {
                for (uri in readMultipleStreamUris(intent)) {
                    collected.add(uri)
                }
            }
        }

        // Fallback / supplement: Samsung Gallery and Samsung My Files sometimes populate clipData.
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                val uri = clip.getItemAt(i)?.uri
                if (uri != null) {
                    collected.add(uri)
                }
            }
        }

        return collected.filter { TransferEnqueueHelper.isAllowedShareScheme(it.scheme) }
    }

    private fun readSingleStreamUri(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
        }

    private fun readMultipleStreamUris(intent: Intent): List<Uri> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
        }

    companion object {
        private const val PROGRESS_REVEAL_DELAY_MS = 400L
    }
}
