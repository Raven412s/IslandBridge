package com.islandbridge.app.overlay

import android.content.ClipData
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Parcel
import android.os.SystemClock
import android.view.DragEvent
import com.islandbridge.app.transfer.TransferEnqueueHelper
import java.util.concurrent.atomic.AtomicReference

data class PendingDrop(
    val event: DragEvent,
    val uris: List<Uri>,
    val clipData: ClipData?,
    val createdAtMs: Long,
)

object PendingDropHolder {
    const val STALE_TIMEOUT_MS = 5_000L

    private val pendingRef = AtomicReference<PendingDrop?>(null)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val stalePruneRunnable = Runnable { pruneIfStale() }

    fun store(event: DragEvent, nowMs: Long = SystemClock.elapsedRealtime()): Boolean {
        val clip = event.clipData ?: return false
        val uris = extractAllowedUris(clip)
        if (uris.isEmpty()) return false

        val retainedEvent = cloneDragEvent(event) ?: return false

        val next = PendingDrop(
            event = retainedEvent,
            uris = uris,
            clipData = retainedEvent.clipData ?: clip,
            createdAtMs = nowMs,
        )
        pendingRef.getAndSet(next)

        mainHandler.removeCallbacks(stalePruneRunnable)
        mainHandler.postDelayed(stalePruneRunnable, STALE_TIMEOUT_MS + 50L)
        return true
    }

    fun take(nowMs: Long = SystemClock.elapsedRealtime()): PendingDrop? {
        mainHandler.removeCallbacks(stalePruneRunnable)
        val current = pendingRef.getAndSet(null) ?: return null
        if (nowMs - current.createdAtMs > STALE_TIMEOUT_MS) {
            return null
        }
        return current
    }

    fun pruneIfStale(nowMs: Long = SystemClock.elapsedRealtime()) {
        val current = pendingRef.get() ?: return
        if (nowMs - current.createdAtMs > STALE_TIMEOUT_MS) {
            pendingRef.compareAndSet(current, null)
        }
    }

    fun clearAndRecycle() {
        mainHandler.removeCallbacks(stalePruneRunnable)
        pendingRef.set(null)
    }

    internal fun cloneDragEvent(source: DragEvent): DragEvent? {
        val parcel = Parcel.obtain()
        return try {
            source.writeToParcel(parcel, 0)
            parcel.setDataPosition(0)
            DragEvent.CREATOR.createFromParcel(parcel)
        } catch (_: Exception) {
            null
        } finally {
            parcel.recycle()
        }
    }

    internal fun extractAllowedUris(clipData: ClipData?): List<Uri> {
        if (clipData == null) return emptyList()
        val unique = LinkedHashSet<Uri>()
        for (i in 0 until clipData.itemCount) {
            val uri = clipData.getItemAt(i)?.uri ?: continue
            if (TransferEnqueueHelper.isAllowedShareScheme(uri.scheme)) {
                unique.add(uri)
            }
        }
        return unique.toList()
    }
}
