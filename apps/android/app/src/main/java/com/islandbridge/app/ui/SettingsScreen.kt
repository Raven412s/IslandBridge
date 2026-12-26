package com.islandbridge.app.ui

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.BatteryChargingFull
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.bg.BatteryOptHelper
import com.islandbridge.app.bg.TransferNotifications
import com.islandbridge.app.data.PairStore
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.net.ApiException
import com.islandbridge.app.net.VpnDetector
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private const val EDGE_OVERLAY_SERVICE_CLASS = "com.islandbridge.app.overlay.EdgeOverlayService"
private const val MIN_BAND_FRACTION = 0.15f
private const val MAX_BAND_FRACTION = 0.60f
private const val REFERENCE_TABLET_HEIGHT_DP = 800f

private enum class CheckStatusKind {
    IDLE,
    CHECKING,
    REACHABLE,
    UNREACHABLE,
    ERROR,
}

@Composable
fun SettingsScreen(
    app: IslandBridgeApp,
    onPairingChanged: () -> Unit,
    onNavigateToPair: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()

    var pairing by remember { mutableStateOf(app.pairStore.getPairing()) }
    var vpnActive by remember { mutableStateOf(VpnDetector.isVpnActive(context)) }
    var batteryExempt by remember { mutableStateOf(BatteryOptHelper.isIgnoringBatteryOptimizations(context)) }
    var accessibilityEnabled by remember { mutableStateOf(isEdgeAccessibilityServiceEnabled(context)) }
    var notificationsEnabled by remember { mutableStateOf(TransferNotifications.canPostNotifications(context)) }

    var bandFraction by remember {
        mutableFloatStateOf(app.pairStore.edgeBandFraction.coerceIn(MIN_BAND_FRACTION, MAX_BAND_FRACTION))
    }
    var bandHeightDp by remember {
        mutableIntStateOf(
            app.pairStore.edgeBandHeightDp.coerceIn(
                PairStore.MIN_EDGE_BAND_HEIGHT_DP,
                PairStore.MAX_EDGE_BAND_HEIGHT_DP,
            ),
        )
    }

    var checkKind by remember { mutableStateOf(CheckStatusKind.IDLE) }
    var checkMessage by remember { mutableStateOf<String?>(null) }
    var showUnpairDialog by remember { mutableStateOf(false) }

    val notificationPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) {
        notificationsEnabled = TransferNotifications.canPostNotifications(context)
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                pairing = app.pairStore.getPairing()
                vpnActive = VpnDetector.isVpnActive(context)
                batteryExempt = BatteryOptHelper.isIgnoringBatteryOptimizations(context)
                accessibilityEnabled = isEdgeAccessibilityServiceEnabled(context)
                notificationsEnabled = TransferNotifications.canPostNotifications(context)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(app, scope) {
        val unsubscribe = app.addEdgeListener { updatedEdge ->
            scope.launch(Dispatchers.Main.immediate) {
                pairing = pairing?.copy(assignedEdge = updatedEdge) ?: app.pairStore.getPairing()
            }
        }
        onDispose { unsubscribe() }
    }

    fun runConnectionCheck() {
        if (checkKind == CheckStatusKind.CHECKING) return
        checkKind = CheckStatusKind.CHECKING
        checkMessage = "Checking pinned HTTPS connection…"
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val connected = app.openApiClientForPaired() ?: return@withContext null
                    val status = connected.first.status()
                    app.pairStore.updateAssignedEdge(status.assignedEdge)
                    connected.second to status
                }
                if (result == null) {
                    checkKind = CheckStatusKind.UNREACHABLE
                    checkMessage = "Laptop is offline or unreachable on your current network."
                } else {
                    val (host, status) = result
                    app.notifyEdgeUpdated(status.assignedEdge)
                    pairing = app.pairStore.getPairing()
                    checkKind = CheckStatusKind.REACHABLE
                    checkMessage = "Connected to ${status.laptopName} at ${host.host}:${host.port}."
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                checkKind = CheckStatusKind.ERROR
                checkMessage = if (e.statusCode == 401) {
                    "Pairing token rejected (HTTP 401). Please re-pair with your laptop."
                } else {
                    "Status check failed (HTTP ${e.statusCode}): ${e.message}"
                }
            } catch (e: Exception) {
                checkKind = CheckStatusKind.ERROR
                checkMessage = e.message?.takeIf { it.isNotBlank() } ?: "Connection check failed."
            }
        }
    }

    if (showUnpairDialog) {
        AlertDialog(
            onDismissRequest = { showUnpairDialog = false },
            containerColor = IslandColors.SurfaceCard,
            title = {
                Text(
                    text = stringResource(R.string.settings_unpair_title),
                    color = IslandColors.TextPrimary,
                )
            },
            text = {
                Text(
                    text = stringResource(R.string.settings_unpair_body),
                    color = IslandColors.TextSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showUnpairDialog = false
                        app.pairStore.clear()
                        pairing = null
                        checkKind = CheckStatusKind.IDLE
                        checkMessage = null
                        onPairingChanged()
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = IslandColors.Error,
                        contentColor = Color.White,
                    ),
                ) {
                    Text("Unpair")
                }
            },
            dismissButton = {
                TextButton(onClick = { showUnpairDialog = false }) {
                    Text("Cancel", color = IslandColors.TextSecondary)
                }
            },
        )
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 860.dp)
                .padding(horizontal = 20.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                text = stringResource(R.string.settings_title),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                color = IslandColors.TextPrimary,
            )

            if (vpnActive) {
                InlineBanner(
                    icon = Icons.Rounded.WarningAmber,
                    title = stringResource(R.string.settings_vpn_title),
                    body = stringResource(R.string.settings_vpn_body),
                    accent = IslandColors.Warning,
                    container = IslandColors.WarningContainer,
                )
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !notificationsEnabled) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = IslandColors.AccentContainer,
                    border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.4f)),
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.NotificationsActive,
                            contentDescription = null,
                            tint = IslandColors.Accent,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Transfer notifications disabled",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = IslandColors.TextPrimary,
                            )
                            Text(
                                text = "Enable notifications to see live upload progress and retry alerts.",
                                style = MaterialTheme.typography.bodySmall,
                                color = IslandColors.TextSecondary,
                            )
                        }
                        TextButton(
                            onClick = {
                                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            },
                        ) {
                            Text("Allow", color = IslandColors.Accent)
                        }
                    }
                }
            }

            // Paired Laptop Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                border = BorderStroke(1.dp, IslandColors.Border),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    val activePairing = pairing
                    if (activePairing == null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Laptop,
                                contentDescription = null,
                                tint = IslandColors.TextSecondary,
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "No laptop paired",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = IslandColors.TextPrimary,
                                )
                                Text(
                                    text = "Pair with IslandBridge Desktop to enable mirrored edge transfers.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = IslandColors.TextSecondary,
                                )
                            }
                        }
                        Button(
                            onClick = onNavigateToPair,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = IslandColors.Accent,
                                contentColor = IslandColors.OnAccent,
                            ),
                        ) {
                            Text("Go to Pair")
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Laptop,
                                    contentDescription = null,
                                    tint = IslandColors.Accent,
                                )
                                Column {
                                    Text(
                                        text = activePairing.laptopName,
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = IslandColors.TextPrimary,
                                    )
                                    Text(
                                        text = "Port ${activePairing.port}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = IslandColors.TextSecondary,
                                    )
                                }
                            }
                            when (checkKind) {
                                CheckStatusKind.REACHABLE -> StatusPill(
                                    label = "Connected",
                                    accentColor = IslandColors.Success,
                                    containerColor = IslandColors.SuccessContainer,
                                )

                                CheckStatusKind.CHECKING -> StatusPill(
                                    label = "Checking…",
                                    accentColor = IslandColors.Accent,
                                    containerColor = IslandColors.AccentContainer,
                                )

                                CheckStatusKind.UNREACHABLE -> StatusPill(
                                    label = "Offline",
                                    accentColor = IslandColors.Warning,
                                    containerColor = IslandColors.WarningContainer,
                                )

                                CheckStatusKind.ERROR -> StatusPill(
                                    label = "Error",
                                    accentColor = IslandColors.Error,
                                    containerColor = IslandColors.ErrorContainer,
                                )

                                CheckStatusKind.IDLE -> StatusPill(
                                    label = "Paired",
                                    accentColor = IslandColors.AccentSoft,
                                    containerColor = IslandColors.AccentContainer,
                                )
                            }
                        }

                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            color = IslandColors.AccentContainer,
                            border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.35f)),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    text = "Assigned mirrored edge",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = IslandColors.TextSecondary,
                                )
                                Text(
                                    text = EdgeMirror.describeDirection(activePairing.assignedEdge),
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = IslandColors.AccentSoft,
                                )
                            }
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = "Host candidates",
                                style = MaterialTheme.typography.labelSmall,
                                color = IslandColors.TextSecondary,
                            )
                            Text(
                                text = activePairing.hostCandidates.joinToString("  •  "),
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = FontFamily.Monospace,
                                color = IslandColors.TextPrimary,
                            )
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = "Pinned TLS SHA-256 fingerprint",
                                style = MaterialTheme.typography.labelSmall,
                                color = IslandColors.TextSecondary,
                            )
                            Text(
                                text = Formatters.formatFingerprintMultiline(activePairing.certFingerprintSha256),
                                style = MaterialTheme.typography.bodySmall,
                                fontFamily = FontFamily.Monospace,
                                color = IslandColors.AccentSoft,
                            )
                        }

                        checkMessage?.let { msg ->
                            Text(
                                text = msg,
                                style = MaterialTheme.typography.bodySmall,
                                color = when (checkKind) {
                                    CheckStatusKind.REACHABLE -> IslandColors.Success
                                    CheckStatusKind.UNREACHABLE -> IslandColors.Warning
                                    CheckStatusKind.ERROR -> IslandColors.Error
                                    else -> IslandColors.TextSecondary
                                },
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Button(
                                onClick = ::runConnectionCheck,
                                enabled = checkKind != CheckStatusKind.CHECKING,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = IslandColors.Accent,
                                    contentColor = IslandColors.OnAccent,
                                ),
                            ) {
                                if (checkKind == CheckStatusKind.CHECKING) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(16.dp),
                                        strokeWidth = 2.dp,
                                        color = IslandColors.OnAccent,
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Check Connection")
                            }

                            OutlinedButton(
                                onClick = { showUnpairDialog = true },
                                border = BorderStroke(1.dp, IslandColors.Error.copy(alpha = 0.5f)),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = IslandColors.Error),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.LinkOff,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("Unpair")
                            }
                        }
                    }
                }
            }

            // Edge Overlay Band Controls Card
            val previewLaptopEdge = pairing?.assignedEdge ?: DeviceEdge.LEFT
            EdgeBandControlsCard(
                laptopEdge = previewLaptopEdge,
                isPaired = pairing != null,
                centerFraction = bandFraction,
                heightDp = bandHeightDp,
                onCenterFractionChange = { next ->
                    val clamped = next.coerceIn(MIN_BAND_FRACTION, MAX_BAND_FRACTION)
                    bandFraction = clamped
                    app.pairStore.edgeBandFraction = clamped
                    app.notifyEdgeBandChanged()
                },
                onHeightDpChange = { next ->
                    val clamped = next.coerceIn(
                        PairStore.MIN_EDGE_BAND_HEIGHT_DP,
                        PairStore.MAX_EDGE_BAND_HEIGHT_DP,
                    )
                    bandHeightDp = clamped
                    app.pairStore.edgeBandHeightDp = clamped
                    app.notifyEdgeBandChanged()
                },
                onResetDefaults = {
                    bandFraction = PairStore.DEFAULT_EDGE_BAND_FRACTION
                    bandHeightDp = PairStore.DEFAULT_EDGE_BAND_HEIGHT_DP
                    app.pairStore.edgeBandFraction = PairStore.DEFAULT_EDGE_BAND_FRACTION
                    app.pairStore.edgeBandHeightDp = PairStore.DEFAULT_EDGE_BAND_HEIGHT_DP
                    app.notifyEdgeBandChanged()
                },
            )

            // Battery Optimization Exemption Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                border = BorderStroke(1.dp, IslandColors.Border),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.BatteryChargingFull,
                                contentDescription = null,
                                tint = if (batteryExempt) IslandColors.Success else IslandColors.Warning,
                            )
                            Text(
                                text = stringResource(R.string.settings_battery_title),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = IslandColors.TextPrimary,
                            )
                        }
                        StatusPill(
                            label = if (batteryExempt) "Unrestricted" else "Optimized",
                            accentColor = if (batteryExempt) IslandColors.Success else IslandColors.Warning,
                            containerColor = if (batteryExempt) IslandColors.SuccessContainer else IslandColors.WarningContainer,
                        )
                    }
                    Text(
                        text = if (batteryExempt) {
                            "IslandBridge is exempt from battery optimization so queued transfers retry reliably in the background."
                        } else {
                            "Allow unrestricted battery usage so One UI does not pause queued transfers when the screen turns off."
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )
                    OutlinedButton(
                        onClick = {
                            safeStartActivity(context, BatteryOptHelper.createRequestExemptionIntent(context))
                        },
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.OpenInNew,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            if (batteryExempt) "Open Battery Settings" else stringResource(R.string.settings_battery_exempt_action),
                        )
                    }
                }
            }

            // Android 15 Restricted Settings -> Accessibility Overlay Onboarding Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                border = BorderStroke(1.dp, IslandColors.Border),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.AccessibilityNew,
                                contentDescription = null,
                                tint = if (accessibilityEnabled) IslandColors.Success else IslandColors.Accent,
                            )
                            Text(
                                text = stringResource(R.string.settings_restricted_title),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = IslandColors.TextPrimary,
                            )
                        }
                        StatusPill(
                            label = if (accessibilityEnabled) "Enabled" else "Disabled",
                            accentColor = if (accessibilityEnabled) IslandColors.Success else IslandColors.Warning,
                            containerColor = if (accessibilityEnabled) IslandColors.SuccessContainer else IslandColors.WarningContainer,
                        )
                    }

                    Text(
                        text = "Android 15 locks Accessibility toggles for sideloaded APKs until you allow restricted settings once:",
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )

                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OnboardingStep(
                            number = 1,
                            text = "Tap Open App Info below.",
                        )
                        OnboardingStep(
                            number = 2,
                            text = "Tap the ⋮ menu in the top-right corner and select Allow restricted settings.",
                        )
                        OnboardingStep(
                            number = 3,
                            text = "Return here and tap Open Accessibility Settings.",
                        )
                        OnboardingStep(
                            number = 4,
                            text = "Open Installed apps → IslandBridge Edge Drop Zone and toggle it On.",
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedButton(
                            onClick = {
                                val intent = Intent(
                                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                    Uri.parse("package:${context.packageName}"),
                                )
                                safeStartActivity(context, intent)
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(stringResource(R.string.settings_open_app_info))
                        }

                        Button(
                            onClick = {
                                safeStartActivity(context, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                            },
                            colors = ButtonDefaults.buttonColors(
                                containerColor = IslandColors.Accent,
                                contentColor = IslandColors.OnAccent,
                            ),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(stringResource(R.string.settings_open_accessibility))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EdgeBandControlsCard(
    laptopEdge: DeviceEdge,
    isPaired: Boolean,
    centerFraction: Float,
    heightDp: Int,
    onCenterFractionChange: (Float) -> Unit,
    onHeightDpChange: (Int) -> Unit,
    onResetDefaults: () -> Unit,
) {
    val sendingEdge = EdgeMirror.tabletSendingEdgeFor(laptopEdge)

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
        border = BorderStroke(1.dp, IslandColors.Border),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.settings_edge_band_title),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = if (isPaired) {
                            EdgeMirror.describeDirection(laptopEdge)
                        } else {
                            "${EdgeMirror.describeDirection(laptopEdge)} (default preview)"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.AccentSoft,
                    )
                }
                TextButton(onClick = onResetDefaults) {
                    Text("Reset", color = IslandColors.AccentSoft)
                }
            }

            TabletEdgePreviewDiagram(
                sendingEdge = sendingEdge,
                centerFraction = centerFraction,
                heightDp = heightDp,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(176.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(IslandColors.SurfaceInset),
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LegendChip(color = IslandColors.Accent, label = "Sending band")
                LegendChip(color = IslandColors.Warning, label = "Back-swipe safety zone")
            }

            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "Vertical position",
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = "${(centerFraction * 100f).roundToInt()}% from top",
                        style = MaterialTheme.typography.labelMedium,
                        fontFamily = FontFamily.Monospace,
                        color = IslandColors.AccentSoft,
                    )
                }
                Slider(
                    value = centerFraction,
                    onValueChange = onCenterFractionChange,
                    valueRange = MIN_BAND_FRACTION..MAX_BAND_FRACTION,
                    colors = SliderDefaults.colors(
                        thumbColor = IslandColors.Accent,
                        activeTrackColor = IslandColors.Accent,
                        inactiveTrackColor = IslandColors.SurfaceElevated,
                    ),
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "Strip height",
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = "$heightDp dp (max ${PairStore.MAX_EDGE_BAND_HEIGHT_DP} dp)",
                        style = MaterialTheme.typography.labelMedium,
                        fontFamily = FontFamily.Monospace,
                        color = IslandColors.AccentSoft,
                    )
                }
                Slider(
                    value = heightDp.toFloat(),
                    onValueChange = { raw ->
                        onHeightDpChange(
                            raw.roundToInt().coerceIn(
                                PairStore.MIN_EDGE_BAND_HEIGHT_DP,
                                PairStore.MAX_EDGE_BAND_HEIGHT_DP,
                            ),
                        )
                    },
                    valueRange = PairStore.MIN_EDGE_BAND_HEIGHT_DP.toFloat()..PairStore.MAX_EDGE_BAND_HEIGHT_DP.toFloat(),
                    colors = SliderDefaults.colors(
                        thumbColor = IslandColors.Accent,
                        activeTrackColor = IslandColors.Accent,
                        inactiveTrackColor = IslandColors.SurfaceElevated,
                    ),
                )
            }
        }
    }
}

@Composable
private fun TabletEdgePreviewDiagram(
    sendingEdge: DeviceEdge,
    centerFraction: Float,
    heightDp: Int,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.padding(16.dp)) {
        val tabletHeight = size.height * 0.88f
        val tabletWidth = minOf(size.width * 0.78f, tabletHeight * 1.65f)
        val left = (size.width - tabletWidth) / 2f
        val top = (size.height - tabletHeight) / 2f
        val corner = CornerRadius(14.dp.toPx(), 14.dp.toPx())

        // Tablet body silhouette
        drawRoundRect(
            color = IslandColors.SurfaceCard,
            topLeft = Offset(left, top),
            size = Size(tabletWidth, tabletHeight),
            cornerRadius = corner,
        )
        drawRoundRect(
            color = IslandColors.Border,
            topLeft = Offset(left, top),
            size = Size(tabletWidth, tabletHeight),
            cornerRadius = corner,
            style = Stroke(width = 2.dp.toPx()),
        )

        // Subtle inner screen frame
        val bezel = 8.dp.toPx()
        val screenLeft = left + bezel
        val screenTop = top + bezel
        val screenWidth = tabletWidth - bezel * 2f
        val screenHeight = tabletHeight - bezel * 2f
        drawRoundRect(
            color = Color(0xFF0A0F14),
            topLeft = Offset(screenLeft, screenTop),
            size = Size(screenWidth, screenHeight),
            cornerRadius = CornerRadius(8.dp.toPx(), 8.dp.toPx()),
        )

        // Shaded lower Back-swipe safety zones on left & right lower edges (bottom 35%)
        val safetyZoneHeight = screenHeight * 0.35f
        val safetyTop = screenTop + screenHeight - safetyZoneHeight
        val safetyWidth = 10.dp.toPx()
        drawRoundRect(
            color = IslandColors.Warning.copy(alpha = 0.22f),
            topLeft = Offset(screenLeft, safetyTop),
            size = Size(safetyWidth, safetyZoneHeight),
            cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
        )
        drawRoundRect(
            color = IslandColors.Warning.copy(alpha = 0.22f),
            topLeft = Offset(screenLeft + screenWidth - safetyWidth, safetyTop),
            size = Size(safetyWidth, safetyZoneHeight),
            cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
        )

        // Subtle horizontal safety hatch lines inside the lower side zones
        var hatchY = safetyTop + 5.dp.toPx()
        val hatchStep = 7.dp.toPx()
        while (hatchY < safetyTop + safetyZoneHeight - 2.dp.toPx()) {
            drawLine(
                color = IslandColors.Warning.copy(alpha = 0.5f),
                start = Offset(screenLeft + 1.dp.toPx(), hatchY),
                end = Offset(screenLeft + safetyWidth - 1.dp.toPx(), hatchY),
                strokeWidth = 1.dp.toPx(),
            )
            drawLine(
                color = IslandColors.Warning.copy(alpha = 0.5f),
                start = Offset(screenLeft + screenWidth - safetyWidth + 1.dp.toPx(), hatchY),
                end = Offset(screenLeft + screenWidth - 1.dp.toPx(), hatchY),
                strokeWidth = 1.dp.toPx(),
            )
            hatchY += hatchStep
        }

        // Sending edge band proportional to slider values
        val bandFractionHeight = (heightDp.toFloat() / REFERENCE_TABLET_HEIGHT_DP).coerceIn(0.10f, 0.30f)
        val bandThickness = 7.dp.toPx()
        val glowThickness = 14.dp.toPx()

        when (sendingEdge) {
            DeviceEdge.LEFT, DeviceEdge.RIGHT -> {
                val bandHeight = (screenHeight * bandFractionHeight).coerceAtLeast(18.dp.toPx())
                val minBandTop = screenTop + 4.dp.toPx()
                val maxBandTop = maxOf(minBandTop, safetyTop - bandHeight - 2.dp.toPx())
                val bandTop = (screenTop + screenHeight * centerFraction - bandHeight / 2f)
                    .coerceIn(minBandTop, maxBandTop)
                val bandX = if (sendingEdge == DeviceEdge.LEFT) {
                    screenLeft
                } else {
                    screenLeft + screenWidth - bandThickness
                }
                val glowX = if (sendingEdge == DeviceEdge.LEFT) {
                    screenLeft
                } else {
                    screenLeft + screenWidth - glowThickness
                }
                drawRoundRect(
                    color = IslandColors.Accent.copy(alpha = 0.30f),
                    topLeft = Offset(glowX, bandTop - 4.dp.toPx()),
                    size = Size(glowThickness, bandHeight + 8.dp.toPx()),
                    cornerRadius = CornerRadius(8.dp.toPx(), 8.dp.toPx()),
                )
                drawRoundRect(
                    color = IslandColors.Accent,
                    topLeft = Offset(bandX, bandTop),
                    size = Size(bandThickness, bandHeight),
                    cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
                )
            }

            DeviceEdge.TOP, DeviceEdge.BOTTOM -> {
                val bandWidth = (screenWidth * (bandFractionHeight * 1.6f)).coerceAtLeast(36.dp.toPx())
                val bandLeft = screenLeft + (screenWidth - bandWidth) / 2f
                val bandY = if (sendingEdge == DeviceEdge.TOP) {
                    screenTop
                } else {
                    screenTop + screenHeight - bandThickness
                }
                val glowY = if (sendingEdge == DeviceEdge.TOP) {
                    screenTop
                } else {
                    screenTop + screenHeight - glowThickness
                }
                drawRoundRect(
                    color = IslandColors.Accent.copy(alpha = 0.30f),
                    topLeft = Offset(bandLeft - 4.dp.toPx(), glowY),
                    size = Size(bandWidth + 8.dp.toPx(), glowThickness),
                    cornerRadius = CornerRadius(8.dp.toPx(), 8.dp.toPx()),
                )
                drawRoundRect(
                    color = IslandColors.Accent,
                    topLeft = Offset(bandLeft, bandY),
                    size = Size(bandWidth, bandThickness),
                    cornerRadius = CornerRadius(4.dp.toPx(), 4.dp.toPx()),
                )
            }
        }
    }
}

@Composable
private fun LegendChip(color: Color, label: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(color),
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = IslandColors.TextSecondary,
        )
    }
}

@Composable
private fun OnboardingStep(number: Int, text: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(IslandColors.AccentContainer),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = number.toString(),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Bold,
                color = IslandColors.AccentSoft,
            )
        }
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = IslandColors.TextPrimary,
            modifier = Modifier.padding(top = 2.dp),
        )
    }
}

internal fun isEdgeAccessibilityServiceEnabled(context: Context): Boolean {
    val expected = ComponentName(context.packageName, EDGE_OVERLAY_SERVICE_CLASS)
    val enabledSetting = try {
        Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        )
    } catch (_: Exception) {
        null
    }
    if (!enabledSetting.isNullOrBlank()) {
        val matchedInSettings = enabledSetting.split(':')
            .mapNotNull { ComponentName.unflattenFromString(it.trim()) }
            .any { it == expected }
        if (matchedInSettings) {
            return true
        }
    }

    val accessibilityManager =
        context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
            ?: return false
    return try {
        accessibilityManager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { info ->
                val serviceInfo = info.resolveInfo?.serviceInfo ?: return@any false
                serviceInfo.packageName == context.packageName &&
                    serviceInfo.name == EDGE_OVERLAY_SERVICE_CLASS
            }
    } catch (_: Exception) {
        false
    }
}

private fun safeStartActivity(context: Context, intent: Intent) {
    try {
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        // Ignore on devices missing the target settings activity.
    }
}
