package com.islandbridge.app.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CameraAlt
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.VideocamOff
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.data.PairingRecord
import com.islandbridge.app.model.DEFAULT_HTTPS_PORT
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.model.QrPayload
import com.islandbridge.app.net.ApiException
import com.islandbridge.app.net.DiscoveryClient
import com.islandbridge.app.net.IslandApiClient
import com.islandbridge.app.net.VpnDetector
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.security.cert.CertificateException
import java.util.concurrent.Executors
import javax.net.ssl.SSLException

private enum class ConnectionBadgeState {
    UNPAIRED,
    CHECKING,
    CONNECTED,
    OFFLINE,
}

@Composable
fun PairingScreen(
    app: IslandBridgeApp,
    onPaired: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()

    var currentPairing by remember { mutableStateOf(app.pairStore.getPairing()) }
    var skipNextAutoCheckKey by remember { mutableStateOf<String?>(null) }
    var connectionState by remember {
        mutableStateOf(
            if (currentPairing != null) ConnectionBadgeState.CHECKING else ConnectionBadgeState.UNPAIRED,
        )
    }
    var cameraGranted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    var cameraDeniedOnce by rememberSaveable { mutableStateOf(false) }
    var scannerActive by remember { mutableStateOf(false) }
    var showUnpairDialog by remember { mutableStateOf(false) }
    var isPairing by remember { mutableStateOf(false) }
    var statusMessage by remember { mutableStateOf<String?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var successMessage by remember { mutableStateOf<String?>(null) }
    var pendingPreview by remember { mutableStateOf<QrPayload?>(null) }
    var retryAfterSeconds by rememberSaveable { mutableLongStateOf(0L) }
    var vpnActive by remember { mutableStateOf(VpnDetector.isVpnActive(context)) }
    var scannerResetSignal by remember { mutableLongStateOf(0L) }

    var hostsInput by rememberSaveable { mutableStateOf("") }
    var portInput by rememberSaveable { mutableStateOf(DEFAULT_HTTPS_PORT.toString()) }
    var pinInput by rememberSaveable { mutableStateOf("") }
    var fingerprintInput by rememberSaveable { mutableStateOf("") }
    var laptopNameInput by rememberSaveable { mutableStateOf("") }
    var fingerprintConfirmed by rememberSaveable { mutableStateOf(false) }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        cameraGranted = granted
        if (granted) {
            scannerActive = currentPairing == null
        } else {
            cameraDeniedOnce = true
            scannerActive = false
        }
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    cameraGranted = ContextCompat.checkSelfPermission(
                        context,
                        Manifest.permission.CAMERA,
                    ) == PackageManager.PERMISSION_GRANTED
                    vpnActive = VpnDetector.isVpnActive(context)
                    val latest = app.pairStore.getPairing()
                    currentPairing = latest
                    if (latest == null) {
                        connectionState = ConnectionBadgeState.UNPAIRED
                    } else {
                        scannerActive = false
                    }
                }

                Lifecycle.Event.ON_STOP -> {
                    scannerActive = false
                }

                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            scannerActive = false
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    LaunchedEffect(currentPairing?.deviceId, currentPairing?.certFingerprintSha256) {
        val record = currentPairing
        if (record == null) {
            skipNextAutoCheckKey = null
            connectionState = ConnectionBadgeState.UNPAIRED
            return@LaunchedEffect
        }
        val key = pairingKey(record)
        if (skipNextAutoCheckKey == key) {
            skipNextAutoCheckKey = null
            connectionState = ConnectionBadgeState.CONNECTED
            return@LaunchedEffect
        }
        connectionState = ConnectionBadgeState.CHECKING
        val reachable = withContext(Dispatchers.IO) {
            try {
                val clientPair = app.openApiClientForPaired() ?: return@withContext null
                val status = clientPair.first.status()
                app.pairStore.updateAssignedEdge(status.assignedEdge)
                status
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
        }
        if (reachable != null) {
            app.notifyEdgeUpdated(reachable.assignedEdge)
            currentPairing = app.pairStore.getPairing()
            connectionState = ConnectionBadgeState.CONNECTED
        } else {
            connectionState = ConnectionBadgeState.OFFLINE
        }
    }

    LaunchedEffect(retryAfterSeconds) {
        if (retryAfterSeconds > 0L) {
            delay(1_000L)
            retryAfterSeconds = (retryAfterSeconds - 1L).coerceAtLeast(0L)
        }
    }

    fun performPairing(payload: QrPayload) {
        if (currentPairing != null || isPairing || retryAfterSeconds > 0L) return
        pendingPreview = payload
        errorMessage = null
        successMessage = null
        statusMessage = context.getString(R.string.pairing_probing_status, payload.hostCandidates.first())
        isPairing = true
        scannerActive = false

        scope.launch {
            try {
                val matched = withContext(Dispatchers.IO) {
                    DiscoveryClient.probeHostCandidates(
                        hosts = payload.hostCandidates,
                        port = payload.port,
                        fingerprintHex = payload.certFingerprintSha256,
                        token = null,
                    )
                }
                if (matched == null) {
                    val vpnHint = if (VpnDetector.isVpnActive(context)) {
                        context.getString(R.string.pairing_error_vpn_hint)
                    } else {
                        ""
                    }
                    errorMessage = context.getString(
                        R.string.pairing_error_unreachable,
                        payload.hostCandidates.joinToString(", "),
                        payload.port,
                        vpnHint,
                    )
                    statusMessage = null
                    return@launch
                }

                statusMessage = context.getString(R.string.pairing_completing_status, matched.host)
                val pairResponse = withContext(Dispatchers.IO) {
                    val client = IslandApiClient.forHost(
                        host = matched.host,
                        port = matched.port,
                        fingerprintHex = payload.certFingerprintSha256,
                    ) { null }
                    client.pair(
                        pin = payload.pairingPin,
                        deviceName = tabletDeviceName(context),
                        deviceType = "tablet",
                    )
                }

                val orderedHosts = buildList {
                    add(matched.host)
                    payload.hostCandidates.forEach { host ->
                        if (host != matched.host) add(host)
                    }
                }
                val record = PairingRecord(
                    deviceId = pairResponse.deviceId,
                    token = pairResponse.token,
                    assignedEdge = pairResponse.assignedEdge,
                    laptopName = pairResponse.laptopName.ifBlank { payload.laptopName },
                    port = matched.port,
                    hostCandidates = orderedHosts,
                    certFingerprintSha256 = payload.certFingerprintSha256,
                )
                withContext(Dispatchers.IO) {
                    app.pairStore.savePairing(record)
                }
                val previousKey = currentPairing?.let(::pairingKey)
                val nextKey = pairingKey(record)
                if (previousKey != nextKey) {
                    skipNextAutoCheckKey = nextKey
                }
                app.notifyEdgeUpdated(record.assignedEdge)
                currentPairing = record
                connectionState = ConnectionBadgeState.CONNECTED
                successMessage = context.getString(
                    R.string.pairing_success_message,
                    record.laptopName,
                    EdgeMirror.describeDirection(record.assignedEdge),
                )
                statusMessage = null
                pinInput = ""
                onPaired()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                statusMessage = null
                when (e.statusCode) {
                    401 -> {
                        errorMessage = context.getString(R.string.pairing_error_invalid_pin)
                    }

                    429 -> {
                        val waitSeconds = (e.retryAfterSeconds ?: 60L).coerceAtLeast(1L)
                        retryAfterSeconds = waitSeconds
                        errorMessage = null
                    }

                    else -> {
                        errorMessage = context.getString(R.string.pairing_error_http, e.statusCode, e.message)
                    }
                }
            } catch (_: CertificateException) {
                statusMessage = null
                errorMessage = context.getString(R.string.pairing_error_cert_mismatch)
            } catch (_: SSLException) {
                statusMessage = null
                errorMessage = context.getString(R.string.pairing_error_tls_handshake)
            } catch (e: Exception) {
                statusMessage = null
                errorMessage = e.message?.takeIf { it.isNotBlank() }
                    ?: context.getString(R.string.pairing_error_generic)
            } finally {
                isPairing = false
            }
        }
    }

    fun handleQrRawText(rawText: String) {
        if (currentPairing != null || isPairing || retryAfterSeconds > 0L) return
        scannerActive = false
        when (val result = Formatters.parseAndValidateQrPayload(rawText)) {
            is QrParseResult.Invalid -> {
                errorMessage = result.message
                successMessage = null
            }

            is QrParseResult.Valid -> {
                hostsInput = result.payload.hostCandidates.joinToString(", ")
                portInput = result.payload.port.toString()
                pinInput = result.payload.pairingPin
                fingerprintInput = result.normalizedFingerprint
                laptopNameInput = result.payload.laptopName
                fingerprintConfirmed = true
                performPairing(result.payload)
            }
        }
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
                .widthIn(max = 960.dp)
                .padding(horizontal = 20.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.pairing_title),
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = IslandColors.TextPrimary,
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = stringResource(R.string.pairing_subtitle),
                        style = MaterialTheme.typography.bodyMedium,
                        color = IslandColors.TextSecondary,
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                ConnectionBadge(connectionState)
            }

            if (vpnActive) {
                InlineBanner(
                    icon = Icons.Rounded.WarningAmber,
                    title = stringResource(R.string.settings_vpn_title),
                    body = stringResource(R.string.settings_vpn_body),
                    accent = IslandColors.Warning,
                    container = IslandColors.WarningContainer,
                )
            }

            currentPairing?.let { paired ->
                PairedSummaryCard(
                    record = paired,
                    onGoToSend = onPaired,
                    onRequestUnpair = { showUnpairDialog = true },
                )
            }

            if (retryAfterSeconds > 0L) {
                InlineBanner(
                    icon = Icons.Rounded.WarningAmber,
                    title = stringResource(R.string.pairing_rate_limit_title),
                    body = stringResource(
                        R.string.pairing_rate_limit_body,
                        Formatters.formatDurationSeconds(retryAfterSeconds),
                    ),
                    accent = IslandColors.Warning,
                    container = IslandColors.WarningContainer,
                )
            }

            statusMessage?.let { msg ->
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = IslandColors.AccentContainer,
                    border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.4f)),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                            color = IslandColors.Accent,
                        )
                        Text(
                            text = msg,
                            style = MaterialTheme.typography.bodyMedium,
                            color = IslandColors.AccentSoft,
                        )
                    }
                }
            }

            successMessage?.let { msg ->
                InlineBanner(
                    icon = Icons.Rounded.CheckCircle,
                    title = stringResource(R.string.status_connected),
                    body = msg,
                    accent = IslandColors.Success,
                    container = IslandColors.SuccessContainer,
                )
            }

            errorMessage?.let { msg ->
                InlineBanner(
                    icon = Icons.Rounded.ErrorOutline,
                    title = stringResource(R.string.pairing_issue_title),
                    body = msg,
                    accent = IslandColors.Error,
                    container = IslandColors.ErrorContainer,
                )
            }

            if (currentPairing == null) {
                pendingPreview?.let { preview ->
                    val grouped = Formatters.formatFingerprintGroupedOrNull(preview.certFingerprintSha256)
                    if (grouped != null) {
                        FingerprintPreviewCard(
                            laptopName = preview.laptopName,
                            hostsSummary = "${preview.hostCandidates.joinToString(", ")}:${preview.port}",
                            multilineFingerprint = Formatters.formatFingerprintMultiline(preview.certFingerprintSha256),
                        )
                    }
                }

                val startScannerAction = {
                    errorMessage = null
                    if (cameraGranted) {
                        scannerResetSignal++
                        scannerActive = true
                    } else {
                        cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    }
                }
                val stopScannerAction = {
                    scannerActive = false
                }
                val manualSubmitAction = {
                    val parsedPort = Formatters.normalizePortInput(portInput)
                    if (parsedPort == null) {
                        errorMessage = context.getString(R.string.pairing_error_invalid_port)
                    } else {
                        val validation = Formatters.validatePairingInput(
                            hostCandidates = Formatters.parseHostCandidatesInput(hostsInput),
                            port = parsedPort,
                            pin = pinInput,
                            fingerprintRaw = fingerprintInput,
                            laptopName = laptopNameInput,
                            requireLaptopName = false,
                        )
                        when (validation) {
                            is QrParseResult.Invalid -> {
                                errorMessage = validation.message
                                successMessage = null
                            }

                            is QrParseResult.Valid -> performPairing(validation.payload)
                        }
                    }
                }

                BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                    val twoColumns = maxWidth >= 760.dp
                    if (twoColumns) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(16.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            QrScannerCard(
                                cameraGranted = cameraGranted,
                                cameraDeniedOnce = cameraDeniedOnce,
                                scannerActive = scannerActive && !isPairing && retryAfterSeconds == 0L,
                                resetSignal = scannerResetSignal,
                                onRequestPermission = { cameraPermissionLauncher.launch(Manifest.permission.CAMERA) },
                                onOpenAppSettings = { openAppDetails(context) },
                                onQrDetected = ::handleQrRawText,
                                onStartScan = startScannerAction,
                                onStopScan = stopScannerAction,
                                modifier = Modifier.weight(1f),
                            )
                            ManualPairingCard(
                                hostsInput = hostsInput,
                                onHostsChange = { hostsInput = it },
                                portInput = portInput,
                                onPortChange = { portInput = it.filter { ch -> ch.isDigit() }.take(5) },
                                pinInput = pinInput,
                                onPinChange = { pinInput = it.filter { ch -> ch.isDigit() }.take(6) },
                                fingerprintInput = fingerprintInput,
                                onFingerprintChange = {
                                    fingerprintInput = it
                                    fingerprintConfirmed = false
                                },
                                laptopNameInput = laptopNameInput,
                                onLaptopNameChange = { laptopNameInput = it },
                                fingerprintConfirmed = fingerprintConfirmed,
                                onFingerprintConfirmedChange = { fingerprintConfirmed = it },
                                isBusy = isPairing,
                                retryAfterSeconds = retryAfterSeconds,
                                onSubmit = manualSubmitAction,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    } else {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            QrScannerCard(
                                cameraGranted = cameraGranted,
                                cameraDeniedOnce = cameraDeniedOnce,
                                scannerActive = scannerActive && !isPairing && retryAfterSeconds == 0L,
                                resetSignal = scannerResetSignal,
                                onRequestPermission = { cameraPermissionLauncher.launch(Manifest.permission.CAMERA) },
                                onOpenAppSettings = { openAppDetails(context) },
                                onQrDetected = ::handleQrRawText,
                                onStartScan = startScannerAction,
                                onStopScan = stopScannerAction,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            ManualPairingCard(
                                hostsInput = hostsInput,
                                onHostsChange = { hostsInput = it },
                                portInput = portInput,
                                onPortChange = { portInput = it.filter { ch -> ch.isDigit() }.take(5) },
                                pinInput = pinInput,
                                onPinChange = { pinInput = it.filter { ch -> ch.isDigit() }.take(6) },
                                fingerprintInput = fingerprintInput,
                                onFingerprintChange = {
                                    fingerprintInput = it
                                    fingerprintConfirmed = false
                                },
                                laptopNameInput = laptopNameInput,
                                onLaptopNameChange = { laptopNameInput = it },
                                fingerprintConfirmed = fingerprintConfirmed,
                                onFingerprintConfirmedChange = { fingerprintConfirmed = it },
                                isBusy = isPairing,
                                retryAfterSeconds = retryAfterSeconds,
                                onSubmit = manualSubmitAction,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        }
    }

    if (showUnpairDialog) {
        AlertDialog(
            onDismissRequest = { showUnpairDialog = false },
            containerColor = IslandColors.SurfaceCard,
            titleContentColor = IslandColors.TextPrimary,
            textContentColor = IslandColors.TextSecondary,
            title = { Text(stringResource(R.string.settings_unpair_title)) },
            text = { Text(stringResource(R.string.settings_unpair_body)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showUnpairDialog = false
                        scope.launch {
                            withContext(Dispatchers.IO) {
                                app.pairStore.clear()
                            }
                            app.notifyPairingChanged()
                            scannerActive = false
                            pendingPreview = null
                            successMessage = null
                            errorMessage = null
                            pinInput = ""
                            fingerprintConfirmed = false
                            currentPairing = null
                            connectionState = ConnectionBadgeState.UNPAIRED
                        }
                    },
                ) {
                    Text(
                        text = stringResource(R.string.action_unpair),
                        color = IslandColors.Error,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showUnpairDialog = false }) {
                    Text(
                        text = stringResource(R.string.action_cancel),
                        color = IslandColors.TextSecondary,
                    )
                }
            },
        )
    }
}

@Composable
private fun ConnectionBadge(state: ConnectionBadgeState) {
    when (state) {
        ConnectionBadgeState.CONNECTED -> StatusPill(
            label = stringResource(R.string.status_connected),
            accentColor = IslandColors.Success,
            containerColor = IslandColors.SuccessContainer,
        )

        ConnectionBadgeState.CHECKING -> StatusPill(
            label = stringResource(R.string.status_checking),
            accentColor = IslandColors.Accent,
            containerColor = IslandColors.AccentContainer,
        )

        ConnectionBadgeState.OFFLINE -> StatusPill(
            label = stringResource(R.string.status_offline),
            accentColor = IslandColors.Warning,
            containerColor = IslandColors.WarningContainer,
        )

        ConnectionBadgeState.UNPAIRED -> StatusPill(
            label = stringResource(R.string.status_not_paired),
            accentColor = IslandColors.TextSecondary,
            containerColor = IslandColors.SurfaceElevated,
        )
    }
}

@Composable
private fun PairedSummaryCard(
    record: PairingRecord,
    onGoToSend: () -> Unit,
    onRequestUnpair: () -> Unit,
) {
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
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Laptop,
                    contentDescription = null,
                    tint = IslandColors.Accent,
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.pairing_already_paired_title),
                        style = MaterialTheme.typography.labelMedium,
                        color = IslandColors.Success,
                    )
                    Text(
                        text = record.laptopName,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = EdgeMirror.describeDirection(record.assignedEdge),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.AccentSoft,
                    )
                }
            }
            Text(
                text = stringResource(R.string.pairing_already_paired_body, record.laptopName),
                style = MaterialTheme.typography.bodySmall,
                color = IslandColors.TextSecondary,
            )
            Text(
                text = stringResource(
                    R.string.pairing_pinned_prefix,
                    Formatters.formatFingerprintShort(record.certFingerprintSha256),
                ),
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = IslandColors.TextSecondary,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Button(
                    onClick = onGoToSend,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = IslandColors.Accent,
                        contentColor = IslandColors.OnAccent,
                    ),
                ) {
                    Text(stringResource(R.string.pairing_go_to_send))
                }
                OutlinedButton(onClick = onRequestUnpair) {
                    Text(
                        text = stringResource(R.string.pairing_unpair_to_repair),
                        color = IslandColors.Error,
                    )
                }
            }
        }
    }
}

@Composable
private fun FingerprintPreviewCard(
    laptopName: String,
    hostsSummary: String,
    multilineFingerprint: String,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceInset),
        border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.4f)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Security,
                    contentDescription = null,
                    tint = IslandColors.Accent,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = stringResource(R.string.pairing_pinned_cert_header, laptopName),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = IslandColors.TextPrimary,
                )
            }
            Text(
                text = hostsSummary,
                style = MaterialTheme.typography.bodySmall,
                color = IslandColors.TextSecondary,
            )
            Text(
                text = multilineFingerprint,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                color = IslandColors.AccentSoft,
            )
        }
    }
}

@Composable
private fun QrScannerCard(
    cameraGranted: Boolean,
    cameraDeniedOnce: Boolean,
    scannerActive: Boolean,
    resetSignal: Long,
    onRequestPermission: () -> Unit,
    onOpenAppSettings: () -> Unit,
    onQrDetected: (String) -> Unit,
    onStartScan: () -> Unit,
    onStopScan: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
        border = BorderStroke(1.dp, IslandColors.Border),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.QrCodeScanner,
                    contentDescription = null,
                    tint = IslandColors.Accent,
                )
                Text(
                    text = stringResource(R.string.pairing_scanner_title),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = IslandColors.TextPrimary,
                )
            }

            if (!cameraGranted) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(IslandColors.SurfaceInset)
                        .padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CameraAlt,
                        contentDescription = null,
                        tint = IslandColors.AccentSoft,
                        modifier = Modifier.size(36.dp),
                    )
                    Text(
                        text = stringResource(R.string.pairing_camera_rationale),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = onRequestPermission,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = IslandColors.Accent,
                                contentColor = IslandColors.OnAccent,
                            ),
                        ) {
                            Text(stringResource(R.string.pairing_grant_camera))
                        }
                        if (cameraDeniedOnce) {
                            OutlinedButton(onClick = onOpenAppSettings) {
                                Text(stringResource(R.string.action_app_info))
                            }
                        }
                    }
                }
            } else if (!scannerActive) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(IslandColors.SurfaceInset)
                        .padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.VideocamOff,
                        contentDescription = null,
                        tint = IslandColors.TextSecondary,
                        modifier = Modifier.size(36.dp),
                    )
                    Text(
                        text = stringResource(R.string.pairing_scanner_off_body),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )
                    Button(
                        onClick = onStartScan,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = IslandColors.Accent,
                            contentColor = IslandColors.OnAccent,
                        ),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.QrCodeScanner,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.pairing_start_scanner))
                    }
                }
            } else {
                CameraQrPreview(
                    paused = false,
                    resetSignal = resetSignal,
                    onQrDetected = onQrDetected,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(4f / 3f)
                        .clip(RoundedCornerShape(12.dp)),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = stringResource(R.string.pairing_scanner_hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )
                    OutlinedButton(onClick = onStopScan) {
                        Icon(
                            imageVector = Icons.Rounded.VideocamOff,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(stringResource(R.string.pairing_stop_scanner))
                    }
                }
            }
        }
    }
}

@Composable
private fun CameraQrPreview(
    paused: Boolean,
    resetSignal: Long,
    onQrDetected: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var cameraError by remember { mutableStateOf<String?>(null) }

    val analyzerPaused = remember { mutableStateOf(paused) }
    analyzerPaused.value = paused

    val callbackHolder = remember { mutableStateOf(onQrDetected) }
    callbackHolder.value = onQrDetected

    val analyzer = remember {
        QrCodeAnalyzer(
            onQrDetected = { raw ->
                ContextCompat.getMainExecutor(context).execute {
                    callbackHolder.value(raw)
                }
            },
            paused = { analyzerPaused.value },
        )
    }

    LaunchedEffect(resetSignal) {
        if (resetSignal > 0L) {
            analyzer.resetLastResult()
        }
    }

    val previewView = remember {
        PreviewView(context).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
    }

    DisposableEffect(lifecycleOwner, previewView) {
        val executor = Executors.newSingleThreadExecutor()
        val mainExecutor = ContextCompat.getMainExecutor(context)
        val providerFuture = ProcessCameraProvider.getInstance(context)
        var provider: ProcessCameraProvider? = null
        var disposed = false

        providerFuture.addListener(
            {
                if (disposed) return@addListener
                try {
                    val cameraProvider = providerFuture.get()
                    provider = cameraProvider
                    val preview = Preview.Builder().build().apply {
                        setSurfaceProvider(previewView.surfaceProvider)
                    }
                    val resolutionSelector = ResolutionSelector.Builder()
                        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
                        .setResolutionStrategy(
                            ResolutionStrategy(
                                android.util.Size(1280, 720),
                                ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                            ),
                        )
                        .build()
                    val imageAnalysis = ImageAnalysis.Builder()
                        .setResolutionSelector(resolutionSelector)
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                        .apply {
                            setAnalyzer(executor, analyzer)
                        }

                    val selector = if (cameraProvider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
                        CameraSelector.DEFAULT_BACK_CAMERA
                    } else {
                        CameraSelector.DEFAULT_FRONT_CAMERA
                    }

                    cameraProvider.unbindAll()
                    cameraProvider.bindToLifecycle(
                        lifecycleOwner,
                        selector,
                        preview,
                        imageAnalysis,
                    )
                    cameraError = null
                } catch (e: Exception) {
                    cameraError = e.message?.takeIf { it.isNotBlank() }
                        ?: context.getString(R.string.pairing_camera_unavailable)
                }
            },
            mainExecutor,
        )

        onDispose {
            disposed = true
            try {
                provider?.unbindAll()
            } catch (_: Exception) {
                // Ignore unbind errors during teardown.
            }
            executor.shutdown()
        }
    }

    Box(
        modifier = modifier.background(IslandColors.SurfaceInset),
        contentAlignment = Alignment.Center,
    ) {
        if (cameraError != null) {
            Column(
                modifier = Modifier.padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.VideocamOff,
                    contentDescription = null,
                    tint = IslandColors.Warning,
                    modifier = Modifier.size(32.dp),
                )
                Text(
                    text = cameraError.orEmpty(),
                    style = MaterialTheme.typography.bodySmall,
                    color = IslandColors.TextSecondary,
                )
            }
        } else {
            AndroidView(
                factory = { previewView },
                modifier = Modifier.fillMaxSize(),
            )
            ViewfinderOverlay(modifier = Modifier.fillMaxSize())
        }
    }
}

@Composable
private fun ViewfinderOverlay(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier) {
        val boxSize = minOf(size.width, size.height) * 0.62f
        val left = (size.width - boxSize) / 2f
        val top = (size.height - boxSize) / 2f
        val right = left + boxSize
        val bottom = top + boxSize
        val corner = boxSize * 0.18f
        val stroke = 3.5.dp.toPx()
        val color = IslandColors.Accent

        drawLine(color, Offset(left, top), Offset(left + corner, top), stroke, StrokeCap.Round)
        drawLine(color, Offset(left, top), Offset(left, top + corner), stroke, StrokeCap.Round)
        drawLine(color, Offset(right, top), Offset(right - corner, top), stroke, StrokeCap.Round)
        drawLine(color, Offset(right, top), Offset(right, top + corner), stroke, StrokeCap.Round)
        drawLine(color, Offset(left, bottom), Offset(left + corner, bottom), stroke, StrokeCap.Round)
        drawLine(color, Offset(left, bottom), Offset(left, bottom - corner), stroke, StrokeCap.Round)
        drawLine(color, Offset(right, bottom), Offset(right - corner, bottom), stroke, StrokeCap.Round)
        drawLine(color, Offset(right, bottom), Offset(right, bottom - corner), stroke, StrokeCap.Round)
    }
}

@Composable
private fun ManualPairingCard(
    hostsInput: String,
    onHostsChange: (String) -> Unit,
    portInput: String,
    onPortChange: (String) -> Unit,
    pinInput: String,
    onPinChange: (String) -> Unit,
    fingerprintInput: String,
    onFingerprintChange: (String) -> Unit,
    laptopNameInput: String,
    onLaptopNameChange: (String) -> Unit,
    fingerprintConfirmed: Boolean,
    onFingerprintConfirmedChange: (Boolean) -> Unit,
    isBusy: Boolean,
    retryAfterSeconds: Long,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val groupedPreview = Formatters.formatFingerprintGroupedOrNull(fingerprintInput)
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = IslandColors.Accent,
        unfocusedBorderColor = IslandColors.Border,
        focusedLabelColor = IslandColors.AccentSoft,
        unfocusedLabelColor = IslandColors.TextSecondary,
        cursorColor = IslandColors.Accent,
        focusedTextColor = IslandColors.TextPrimary,
        unfocusedTextColor = IslandColors.TextPrimary,
    )

    Card(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
        border = BorderStroke(1.dp, IslandColors.Border),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Security,
                    contentDescription = null,
                    tint = IslandColors.Accent,
                )
                Text(
                    text = stringResource(R.string.pairing_manual_title),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = IslandColors.TextPrimary,
                )
            }

            OutlinedTextField(
                value = hostsInput,
                onValueChange = onHostsChange,
                label = { Text(stringResource(R.string.pairing_hosts_label)) },
                placeholder = { Text(stringResource(R.string.pairing_hosts_placeholder)) },
                singleLine = true,
                colors = fieldColors,
                modifier = Modifier.fillMaxWidth(),
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = portInput,
                    onValueChange = onPortChange,
                    label = { Text(stringResource(R.string.pairing_port_label)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    colors = fieldColors,
                    modifier = Modifier.weight(0.42f),
                )
                OutlinedTextField(
                    value = pinInput,
                    onValueChange = onPinChange,
                    label = { Text(stringResource(R.string.pairing_pin_label)) },
                    placeholder = { Text(stringResource(R.string.pairing_pin_placeholder)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    colors = fieldColors,
                    modifier = Modifier.weight(0.58f),
                )
            }

            OutlinedTextField(
                value = laptopNameInput,
                onValueChange = onLaptopNameChange,
                label = { Text(stringResource(R.string.pairing_laptop_name_label)) },
                singleLine = true,
                colors = fieldColors,
                modifier = Modifier.fillMaxWidth(),
            )

            OutlinedTextField(
                value = fingerprintInput,
                onValueChange = onFingerprintChange,
                label = { Text(stringResource(R.string.pairing_fingerprint_label)) },
                placeholder = { Text(stringResource(R.string.pairing_fingerprint_placeholder)) },
                isError = fingerprintInput.isNotBlank() && groupedPreview == null,
                supportingText = {
                    if (groupedPreview != null) {
                        Text(
                            text = Formatters.formatFingerprintMultiline(fingerprintInput),
                            fontFamily = FontFamily.Monospace,
                            color = IslandColors.AccentSoft,
                        )
                    } else {
                        Text(
                            text = stringResource(R.string.pairing_fingerprint_required_helper),
                            color = if (fingerprintInput.isNotBlank()) IslandColors.Error else IslandColors.TextMuted,
                        )
                    }
                },
                colors = fieldColors,
                modifier = Modifier.fillMaxWidth(),
            )

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Checkbox(
                    checked = fingerprintConfirmed,
                    onCheckedChange = onFingerprintConfirmedChange,
                    enabled = groupedPreview != null,
                    colors = CheckboxDefaults.colors(
                        checkedColor = IslandColors.Accent,
                        checkmarkColor = IslandColors.OnAccent,
                        uncheckedColor = IslandColors.TextSecondary,
                    ),
                )
                Text(
                    text = stringResource(R.string.pairing_fingerprint_confirm),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (groupedPreview != null) IslandColors.TextPrimary else IslandColors.TextMuted,
                )
            }

            Button(
                onClick = onSubmit,
                enabled = !isBusy && retryAfterSeconds == 0L && groupedPreview != null && fingerprintConfirmed,
                colors = ButtonDefaults.buttonColors(
                    containerColor = IslandColors.Accent,
                    contentColor = IslandColors.OnAccent,
                    disabledContainerColor = IslandColors.SurfaceElevated,
                    disabledContentColor = IslandColors.TextMuted,
                ),
                modifier = Modifier.fillMaxWidth(),
            ) {
                when {
                    isBusy -> {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = IslandColors.OnAccent,
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(stringResource(R.string.pairing_in_progress))
                    }

                    retryAfterSeconds > 0L -> {
                        Text(
                            stringResource(
                                R.string.pairing_wait_countdown,
                                Formatters.formatDurationSeconds(retryAfterSeconds),
                            ),
                        )
                    }

                    else -> {
                        Text(stringResource(R.string.pairing_submit_action))
                    }
                }
            }
        }
    }
}

@Composable
internal fun InlineBanner(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    body: String,
    accent: androidx.compose.ui.graphics.Color,
    container: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = container,
        border = BorderStroke(1.dp, accent.copy(alpha = 0.4f)),
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(20.dp),
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = accent,
                )
                Text(
                    text = body,
                    style = MaterialTheme.typography.bodySmall,
                    color = IslandColors.TextPrimary,
                )
            }
        }
    }
}

private fun pairingKey(record: PairingRecord): String =
    "${record.deviceId}:${record.certFingerprintSha256}"

private fun tabletDeviceName(context: android.content.Context): String {
    val model = Build.MODEL?.trim().orEmpty()
    val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
    return when {
        model.isEmpty() && manufacturer.isEmpty() -> context.getString(R.string.pairing_default_device_name)
        model.startsWith(manufacturer, ignoreCase = true) -> model
        manufacturer.isEmpty() -> model
        else -> "$manufacturer $model"
    }.trim()
}

private fun openAppDetails(context: android.content.Context) {
    val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:${context.packageName}"),
    )
    try {
        context.startActivity(intent)
    } catch (_: Exception) {
        // Ignore if settings activity is unavailable.
    }
}
