package com.islandbridge.app.bg

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.islandbridge.app.IslandBridgeApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            return
        }

        val pendingResult = goAsync()
        val app = context.applicationContext as? IslandBridgeApp
        if (app == null) {
            pendingResult.finish()
            return
        }

        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                TransferNotifications.ensureChannels(app)
                if (app.pairStore.getPairing() == null) return@launch
                val pending = app.queueDao.getPending()
                if (pending.isNotEmpty()) {
                    app.clearPendingRetryGates(resetRetryCount = false)
                    TransferScheduler.enqueueImmediate(app)
                }
            } catch (_: Exception) {
                // Best-effort boot reschedule; WorkManager / NetworkWatcher handle subsequent triggers.
            } finally {
                pendingResult.finish()
            }
        }
    }
}
