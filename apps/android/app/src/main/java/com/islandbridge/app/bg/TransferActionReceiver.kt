package com.islandbridge.app.bg

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.islandbridge.app.IslandBridgeApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class TransferActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != TransferForegroundService.ACTION_PAUSE &&
            action != TransferForegroundService.ACTION_CANCEL
        ) {
            return
        }

        val app = context.applicationContext as? IslandBridgeApp ?: return
        val pendingResult = goAsync()
        val explicitTransferId = intent.getStringExtra(TransferForegroundService.EXTRA_TRANSFER_ID)

        app.appScope.launch(Dispatchers.IO) {
            try {
                val targetId = explicitTransferId ?: app.activeTransferId
                if (targetId != null) {
                    when (action) {
                        TransferForegroundService.ACTION_PAUSE -> {
                            app.transferEngine.pauseTransfer(targetId)
                        }

                        TransferForegroundService.ACTION_CANCEL -> {
                            app.transferEngine.cancelTransfer(targetId)
                        }
                    }
                }
                if (!app.isForegroundServiceRunning &&
                    (app.activeTransferId == null || app.activeTransferId == targetId)
                ) {
                    TransferNotifications.cancelProgress(app)
                }
            } catch (_: Exception) {
                // Best-effort notification action; queue state reconciles on next worker/service pass.
            } finally {
                pendingResult.finish()
            }
        }
    }
}
