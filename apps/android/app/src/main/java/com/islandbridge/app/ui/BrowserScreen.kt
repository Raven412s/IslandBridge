package com.islandbridge.app.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.util.LruCache
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.PermMedia
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.TouchApp
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.bg.TransferNotifications
import com.islandbridge.app.model.DeviceEdge
import com.islandbridge.app.model.EdgeMirror
import com.islandbridge.app.transfer.EnqueueResult
import com.islandbridge.app.transfer.PendingUriItem
import com.islandbridge.app.transfer.SafEntry
import com.islandbridge.app.transfer.SafListResult
import com.islandbridge.app.transfer.TransferEnqueueHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

private enum class BrowserSubTab(val labelRes: Int) {
    MEDIA(R.string.browser_tab_media),
    FILES(R.string.browser_tab_files),
}

private data class MediaItem(
    val id: Long,
    val uri: Uri,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val dateAddedSec: Long,
    val durationMs: Long,
    val isVideo: Boolean,
)

private data class PersistedTreeRoot(
    val treeUri: Uri,
    val rootDocId: String,
    val displayName: String,
)

private data class FolderBreadcrumb(
    val documentId: String,
    val name: String,
)

private data class MediaPermissionStatus(
    val hasAnyAccess: Boolean,
    val isPartialOnly: Boolean,
)

private const val MAX_MEDIA_ITEMS = 300
private const val THUMB_CACHE_SIZE = 48
private const val THUMB_SIZE_PX = 256

@Composable
fun BrowserScreen(
    app: IslandBridgeApp,
    onNavigateToPair: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val snackbarHostState = remember { SnackbarHostState() }
    val uiScope = rememberCoroutineScope()
    val isScreenAttached = remember { AtomicBoolean(true) }
    val dragState = rememberHoldToDragState()
    val thumbCache = remember { LruCache<String, ImageBitmap>(THUMB_CACHE_SIZE) }

    var pairing by remember { mutableStateOf(app.pairStore.getPairing()) }
    var subTab by remember { mutableStateOf(BrowserSubTab.MEDIA) }
    var isEnqueueing by remember { mutableStateOf(false) }

    // Media tab state
    var mediaPerm by remember { mutableStateOf(checkMediaPermission(context)) }
    var mediaItems by remember { mutableStateOf<List<MediaItem>>(emptyList()) }
    var mediaLoading by remember { mutableStateOf(false) }
    var mediaRefreshNonce by remember { mutableIntStateOf(0) }
    val selectedMedia = remember { mutableStateMapOf<Uri, MediaItem>() }

    // Files & Folders (SAF) tab state
    var treeRoots by remember { mutableStateOf<List<PersistedTreeRoot>>(emptyList()) }
    var activeTree by remember { mutableStateOf<PersistedTreeRoot?>(null) }
    val breadcrumbs = remember { mutableStateListOf<FolderBreadcrumb>() }
    var safEntries by remember { mutableStateOf<List<SafEntry>>(emptyList()) }
    var safError by remember { mutableStateOf<String?>(null) }
    var safLoading by remember { mutableStateOf(false) }
    var safRefreshNonce by remember { mutableIntStateOf(0) }
    val selectedSaf = remember { mutableStateMapOf<String, SafEntry>() }
    var allFilesGranted by remember { mutableStateOf(isAllFilesAccessGranted()) }

    val laptopEdge = pairing?.assignedEdge ?: DeviceEdge.LEFT
    val sendingEdge = EdgeMirror.tabletSendingEdgeFor(laptopEdge)
    val sendingEdgeLabel = sendingEdge.wireName.replaceFirstChar { it.uppercaseChar() }

    val mediaPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        mediaPerm = checkMediaPermission(context)
        if (mediaPerm.hasAnyAccess) {
            mediaRefreshNonce++
        }
    }

    val folderPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocumentTree(),
    ) { pickedUri ->
        if (pickedUri != null) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    pickedUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            } catch (_: SecurityException) {
                // Provider may decline persistable flag; still allow current-session browse.
            }
            app.appScope.launch {
                val roots = loadPersistedTrees(context)
                val added = roots.firstOrNull { it.treeUri == pickedUri }
                    ?: buildTreeRoot(context, pickedUri)
                withContext(Dispatchers.Main.immediate) {
                    treeRoots = if (roots.any { it.treeUri == pickedUri }) roots else roots + added
                    activeTree = added
                    breadcrumbs.clear()
                    breadcrumbs.add(FolderBreadcrumb(added.rootDocId, added.displayName))
                    selectedSaf.clear()
                    safRefreshNonce++
                }
            }
        }
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                pairing = app.pairStore.getPairing()
                mediaPerm = checkMediaPermission(context)
                allFilesGranted = isAllFilesAccessGranted()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(Unit) {
        isScreenAttached.set(true)
        onDispose { isScreenAttached.set(false) }
    }

    DisposableEffect(app, uiScope) {
        val unsubscribe = app.addEdgeListener { updatedEdge ->
            uiScope.launch(Dispatchers.Main.immediate) {
                pairing = pairing?.copy(assignedEdge = updatedEdge) ?: app.pairStore.getPairing()
            }
        }
        onDispose { unsubscribe() }
    }

    LaunchedEffect(mediaPerm.hasAnyAccess, mediaRefreshNonce) {
        if (!mediaPerm.hasAnyAccess) {
            mediaItems = emptyList()
            return@LaunchedEffect
        }
        mediaLoading = true
        try {
            val loaded = withContext(Dispatchers.IO) { queryRecentMedia(context) }
            mediaItems = loaded
            val validUris = loaded.mapTo(HashSet()) { it.uri }
            selectedMedia.keys.retainAll(validUris)
        } finally {
            mediaLoading = false
        }
    }

    LaunchedEffect(Unit) {
        val roots = withContext(Dispatchers.IO) { loadPersistedTrees(context) }
        treeRoots = roots
    }

    LaunchedEffect(activeTree, breadcrumbs.size, safRefreshNonce) {
        val tree = activeTree ?: run {
            safEntries = emptyList()
            safError = null
            return@LaunchedEffect
        }
        val currentDocId = breadcrumbs.lastOrNull()?.documentId ?: tree.rootDocId
        safLoading = true
        safError = null
        try {
            when (val listed = TransferEnqueueHelper.listSafChildren(context, tree.treeUri, currentDocId)) {
                is SafListResult.Success -> {
                    safEntries = listed.entries
                    safError = null
                }

                is SafListResult.Error -> {
                    safEntries = emptyList()
                    safError = listed.message
                }
            }
        } finally {
            safLoading = false
        }
    }

    fun showFeedback(message: String, notifyIfDetached: Boolean = false) {
        if (isScreenAttached.get()) {
            uiScope.launch(Dispatchers.Main.immediate) {
                try {
                    snackbarHostState.showSnackbar(message)
                } catch (_: CancellationException) {
                    if (notifyIfDetached) {
                        TransferNotifications.showEnqueueError(app, message)
                    }
                }
            }
        } else if (notifyIfDetached) {
            TransferNotifications.showEnqueueError(app, message)
        }
    }

    fun enqueueResolvedItems(
        producer: suspend () -> List<PendingUriItem>,
        clearSelectionOnSuccess: Boolean,
    ) {
        val currentPairing = app.pairStore.getPairing()
        val laptopName = currentPairing?.laptopName
        if (isEnqueueing) {
            showFeedback(context.getString(R.string.browser_enqueue_in_progress))
            return
        }
        isEnqueueing = true
        showFeedback(
            if (laptopName != null) {
                context.getString(R.string.browser_sending_to_laptop, laptopName)
            } else {
                context.getString(R.string.browser_queued_waiting)
            },
        )
        // Run enqueue mutations on app.appScope so switching tabs never cancels an in-flight copy/walk.
        app.appScope.launch {
            try {
                val items = producer()
                val result = TransferEnqueueHelper.enqueueItems(
                    app = app,
                    items = items,
                    triggerImmediate = true,
                )
                withContext(Dispatchers.Main.immediate) {
                    when (result) {
                        is EnqueueResult.Queued -> {
                            if (clearSelectionOnSuccess) {
                                if (subTab == BrowserSubTab.MEDIA) {
                                    selectedMedia.clear()
                                } else {
                                    selectedSaf.clear()
                                }
                            }
                            if (laptopName == null) {
                                showFeedback(context.getString(R.string.browser_queued_waiting))
                            }
                        }

                        is EnqueueResult.InsufficientSpace -> {
                            showFeedback(
                                message = context.getString(
                                    R.string.browser_enqueue_low_space,
                                    Formatters.formatBytes(result.requiredBytes),
                                    Formatters.formatBytes(result.availableBytes),
                                ),
                                notifyIfDetached = true,
                            )
                        }

                        EnqueueResult.Empty -> {
                            showFeedback(context.getString(R.string.browser_enqueue_empty))
                        }

                        is EnqueueResult.Error -> {
                            showFeedback(
                                message = context.getString(R.string.browser_enqueue_error, result.message),
                                notifyIfDetached = true,
                            )
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                showFeedback(
                    message = context.getString(
                        R.string.browser_enqueue_error,
                        e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName,
                    ),
                    notifyIfDetached = true,
                )
            } finally {
                withContext(Dispatchers.Main.immediate) {
                    isEnqueueing = false
                }
            }
        }
    }

    fun sendMediaSelection(items: List<MediaItem>, clearAfter: Boolean) {
        if (items.isEmpty()) return
        val requiresSnapshot = mediaPerm.isPartialOnly
        val paths = TransferEnqueueHelper.deduplicateRelativePaths(items.map { it.name })
        val pending = items.mapIndexed { idx, media ->
            PendingUriItem(
                uri = media.uri,
                relativePath = paths[idx],
                sizeBytes = media.sizeBytes,
                mimeType = media.mimeType,
                requiresSnapshot = requiresSnapshot,
            )
        }
        enqueueResolvedItems(
            producer = { pending },
            clearSelectionOnSuccess = clearAfter,
        )
    }

    fun sendSafEntries(tree: PersistedTreeRoot, entries: List<SafEntry>, clearAfter: Boolean) {
        if (entries.isEmpty()) return
        // Capture Compose snapshot state on the main thread before entering app.appScope (IO).
        val inSubfolder = breadcrumbs.size > 1
        val currentFolder = breadcrumbs.lastOrNull()?.name
        val folderPrefix = if (inSubfolder && !currentFolder.isNullOrBlank()) currentFolder else null
        enqueueResolvedItems(
            producer = {
                val collected = ArrayList<PendingUriItem>()
                for (entry in entries) {
                    if (entry.isDirectory) {
                        val subItems = TransferEnqueueHelper.resolveSubtree(
                            context = context,
                            treeUri = tree.treeUri,
                            startDocId = entry.documentId,
                            startFolderPath = TransferEnqueueHelper.joinRelativePath(folderPrefix, entry.name),
                        )
                        collected.addAll(subItems)
                    } else {
                        collected.add(
                            PendingUriItem(
                                uri = entry.uri,
                                relativePath = TransferEnqueueHelper.joinRelativePath(folderPrefix, entry.name),
                                sizeBytes = entry.sizeBytes,
                                mimeType = entry.mimeType.ifBlank { "application/octet-stream" },
                                requiresSnapshot = false,
                            ),
                        )
                    }
                }
                val unique = TransferEnqueueHelper.deduplicateRelativePaths(collected.map { it.relativePath })
                collected.mapIndexed { idx, item -> item.copy(relativePath = unique[idx]) }
            },
            clearSelectionOnSuccess = clearAfter,
        )
    }

    fun sendWholeTreeFolder(tree: PersistedTreeRoot, docId: String, folderName: String) {
        enqueueResolvedItems(
            producer = {
                TransferEnqueueHelper.resolveSubtree(
                    context = context,
                    treeUri = tree.treeUri,
                    startDocId = docId,
                    startFolderPath = TransferEnqueueHelper.sanitizeRelativePath(folderName),
                )
            },
            clearSelectionOnSuccess = false,
        )
    }

    val selectedCount = if (subTab == BrowserSubTab.MEDIA) selectedMedia.size else selectedSaf.size

    Box(modifier = modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.browser_title),
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = IslandColors.TextPrimary,
                    )
                    val activePairing = pairing
                    if (activePairing != null) {
                        Text(
                            text = "${activePairing.laptopName} • ${EdgeMirror.describeDirection(activePairing.assignedEdge)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = IslandColors.AccentSoft,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                IconButton(
                    onClick = {
                        if (subTab == BrowserSubTab.MEDIA) {
                            mediaRefreshNonce++
                        } else {
                            safRefreshNonce++
                        }
                    },
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = stringResource(R.string.browser_refresh),
                        tint = IslandColors.TextSecondary,
                    )
                }
            }

            if (pairing == null) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 4.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = IslandColors.WarningContainer,
                    border = BorderStroke(1.dp, IslandColors.Warning.copy(alpha = 0.45f)),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.WarningAmber,
                            contentDescription = null,
                            tint = IslandColors.Warning,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = stringResource(R.string.browser_hint_unpaired),
                            style = MaterialTheme.typography.bodySmall,
                            color = IslandColors.TextPrimary,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = onNavigateToPair) {
                            Text(stringResource(R.string.browser_go_to_pair), color = IslandColors.Warning)
                        }
                    }
                }
            } else {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 4.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = IslandColors.SurfaceCard,
                    border = BorderStroke(1.dp, IslandColors.Border),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.TouchApp,
                            contentDescription = null,
                            tint = IslandColors.Accent,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = stringResource(R.string.browser_hint_drag, sendingEdgeLabel),
                            style = MaterialTheme.typography.bodySmall,
                            color = IslandColors.TextSecondary,
                        )
                    }
                }
            }

            // Sub-tabs
            TabRow(
                selectedTabIndex = subTab.ordinal,
                containerColor = IslandColors.Background,
                contentColor = IslandColors.Accent,
                indicator = { tabPositions ->
                    if (subTab.ordinal < tabPositions.size) {
                        TabRowDefaults.SecondaryIndicator(
                            modifier = Modifier.tabIndicatorOffset(tabPositions[subTab.ordinal]),
                            color = IslandColors.Accent,
                        )
                    }
                },
                modifier = Modifier.padding(top = 6.dp),
            ) {
                BrowserSubTab.entries.forEach { tab ->
                    Tab(
                        selected = subTab == tab,
                        onClick = { subTab = tab },
                        text = {
                            Text(
                                text = stringResource(tab.labelRes),
                                fontWeight = if (subTab == tab) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        },
                        selectedContentColor = IslandColors.Accent,
                        unselectedContentColor = IslandColors.TextSecondary,
                    )
                }
            }

            // Selection action bar
            if (selectedCount > 0 || isEnqueueing) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 8.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = IslandColors.AccentContainer,
                    border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.45f)),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (isEnqueueing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = IslandColors.AccentSoft,
                            )
                        }
                        Text(
                            text = if (isEnqueueing) {
                                stringResource(R.string.browser_enqueue_in_progress)
                            } else {
                                stringResource(R.string.browser_selected_count, selectedCount)
                            },
                            style = MaterialTheme.typography.labelLarge,
                            color = IslandColors.AccentSoft,
                            modifier = Modifier.weight(1f),
                        )
                        if (selectedCount > 0) {
                            TextButton(
                                onClick = {
                                    if (subTab == BrowserSubTab.MEDIA) {
                                        selectedMedia.clear()
                                    } else {
                                        selectedSaf.clear()
                                    }
                                },
                            ) {
                                Text(
                                    text = stringResource(R.string.browser_clear_selection),
                                    color = IslandColors.TextSecondary,
                                )
                            }
                            Button(
                                enabled = !isEnqueueing,
                                onClick = {
                                    if (subTab == BrowserSubTab.MEDIA) {
                                        sendMediaSelection(selectedMedia.values.toList(), clearAfter = true)
                                    } else {
                                        val tree = activeTree
                                        if (tree != null) {
                                            sendSafEntries(tree, selectedSaf.values.toList(), clearAfter = true)
                                        }
                                    }
                                },
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = IslandColors.Accent,
                                    contentColor = IslandColors.OnAccent,
                                ),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.CloudUpload,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(stringResource(R.string.browser_send_selected, selectedCount))
                            }
                        }
                    }
                }
            }

            // Tab content
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
                when (subTab) {
                    BrowserSubTab.MEDIA -> MediaBrowserContent(
                        mediaPerm = mediaPerm,
                        items = mediaItems,
                        loading = mediaLoading,
                        selectedMedia = selectedMedia,
                        thumbCache = thumbCache,
                        dragState = dragState,
                        sendingEdge = sendingEdge,
                        onRequestPermission = {
                            mediaPermissionLauncher.launch(requiredMediaPermissions())
                        },
                        onToggleSelect = { item ->
                            if (selectedMedia.containsKey(item.uri)) {
                                selectedMedia.remove(item.uri)
                            } else {
                                selectedMedia[item.uri] = item
                            }
                        },
                        onDropMedia = { heldItem ->
                            val payload = if (selectedMedia.containsKey(heldItem.uri)) {
                                selectedMedia.values.toList()
                            } else {
                                listOf(heldItem)
                            }
                            sendMediaSelection(payload, clearAfter = selectedMedia.containsKey(heldItem.uri))
                        },
                    )

                    BrowserSubTab.FILES -> FilesBrowserContent(
                        treeRoots = treeRoots,
                        activeTree = activeTree,
                        breadcrumbs = breadcrumbs,
                        entries = safEntries,
                        errorMessage = safError,
                        loading = safLoading,
                        selectedSaf = selectedSaf,
                        allFilesGranted = allFilesGranted,
                        dragState = dragState,
                        sendingEdge = sendingEdge,
                        onPickFolder = { folderPickerLauncher.launch(null) },
                        onOpenTree = { root ->
                            activeTree = root
                            breadcrumbs.clear()
                            breadcrumbs.add(FolderBreadcrumb(root.rootDocId, root.displayName))
                            selectedSaf.clear()
                        },
                        onRemoveTree = { root ->
                            try {
                                context.contentResolver.releasePersistableUriPermission(
                                    root.treeUri,
                                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                                )
                            } catch (_: Exception) {
                                // Already revoked.
                            }
                            treeRoots = treeRoots.filterNot { it.treeUri == root.treeUri }
                            if (activeTree?.treeUri == root.treeUri) {
                                activeTree = null
                                breadcrumbs.clear()
                                safEntries = emptyList()
                                selectedSaf.clear()
                            }
                        },
                        onNavigateBreadcrumb = { index ->
                            if (index < 0) {
                                activeTree = null
                                breadcrumbs.clear()
                                selectedSaf.clear()
                            } else if (index < breadcrumbs.lastIndex) {
                                while (breadcrumbs.size > index + 1) {
                                    breadcrumbs.removeAt(breadcrumbs.lastIndex)
                                }
                                selectedSaf.clear()
                            }
                        },
                        onOpenFolder = { entry ->
                            breadcrumbs.add(FolderBreadcrumb(entry.documentId, entry.name))
                            selectedSaf.clear()
                        },
                        onToggleSelect = { entry ->
                            if (selectedSaf.containsKey(entry.documentId)) {
                                selectedSaf.remove(entry.documentId)
                            } else {
                                selectedSaf[entry.documentId] = entry
                            }
                        },
                        onSendFolderRoot = { root ->
                            sendWholeTreeFolder(root, root.rootDocId, root.displayName)
                        },
                        onSendCurrentFolder = { tree ->
                            val current = breadcrumbs.lastOrNull()
                            if (current != null) {
                                sendWholeTreeFolder(tree, current.documentId, current.name)
                            }
                        },
                        onSendEntryFolder = { tree, entry ->
                            sendWholeTreeFolder(tree, entry.documentId, entry.name)
                        },
                        onDropEntry = { tree, held ->
                            val payload = if (selectedSaf.containsKey(held.documentId)) {
                                selectedSaf.values.toList()
                            } else {
                                listOf(held)
                            }
                            sendSafEntries(tree, payload, clearAfter = selectedSaf.containsKey(held.documentId))
                        },
                        onDropTreeRoot = { root ->
                            sendWholeTreeFolder(root, root.rootDocId, root.displayName)
                        },
                        onOpenAllFilesSettings = {
                            openAllFilesAccessSettings(context)
                        },
                    )
                }
            }
        }

        HoldToDragOverlay(
            state = dragState,
            sendingEdge = sendingEdge,
            showAmbientRail = pairing != null,
            modifier = Modifier.fillMaxSize(),
        )

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 12.dp, start = 16.dp, end = 16.dp),
        )
    }
}

@Composable
private fun MediaBrowserContent(
    mediaPerm: MediaPermissionStatus,
    items: List<MediaItem>,
    loading: Boolean,
    selectedMedia: Map<Uri, MediaItem>,
    thumbCache: LruCache<String, ImageBitmap>,
    dragState: HoldToDragState,
    sendingEdge: DeviceEdge,
    onRequestPermission: () -> Unit,
    onToggleSelect: (MediaItem) -> Unit,
    onDropMedia: (MediaItem) -> Unit,
) {
    if (!mediaPerm.hasAnyAccess) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(18.dp),
                colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                border = BorderStroke(1.dp, IslandColors.Border),
            ) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(IslandColors.AccentContainer),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.PermMedia,
                            contentDescription = null,
                            tint = IslandColors.Accent,
                            modifier = Modifier.size(28.dp),
                        )
                    }
                    Text(
                        text = stringResource(R.string.browser_media_permission_title),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = stringResource(R.string.browser_media_permission_body),
                        style = MaterialTheme.typography.bodyMedium,
                        color = IslandColors.TextSecondary,
                    )
                    Button(
                        onClick = onRequestPermission,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = IslandColors.Accent,
                            contentColor = IslandColors.OnAccent,
                        ),
                    ) {
                        Text(stringResource(R.string.browser_grant_media))
                    }
                }
            }
        }
        return
    }

    Column(modifier = Modifier.fillMaxSize()) {
        if (mediaPerm.isPartialOnly) {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 8.dp),
                shape = RoundedCornerShape(10.dp),
                color = IslandColors.SurfaceCard,
                border = BorderStroke(1.dp, IslandColors.Border),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.browser_media_partial_hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = onRequestPermission) {
                        Text(stringResource(R.string.browser_grant_media), color = IslandColors.Accent)
                    }
                }
            }
        }

        if (loading && items.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = IslandColors.Accent)
            }
        } else if (items.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Image,
                        contentDescription = null,
                        tint = IslandColors.TextMuted,
                        modifier = Modifier.size(40.dp),
                    )
                    Text(
                        text = stringResource(R.string.browser_media_empty_title),
                        style = MaterialTheme.typography.titleMedium,
                        color = IslandColors.TextPrimary,
                    )
                    Text(
                        text = stringResource(R.string.browser_media_empty_body),
                        style = MaterialTheme.typography.bodySmall,
                        color = IslandColors.TextSecondary,
                    )
                }
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 132.dp),
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(
                    items = items,
                    key = { it.uri.toString() },
                ) { item ->
                    val isSelected = selectedMedia.containsKey(item.uri)
                    MediaTile(
                        item = item,
                        selected = isSelected,
                        thumbCache = thumbCache,
                        dragState = dragState,
                        sendingEdge = sendingEdge,
                        dragCount = {
                            if (selectedMedia.containsKey(item.uri)) selectedMedia.size else 1
                        },
                        dragLabel = {
                            if (selectedMedia.containsKey(item.uri) && selectedMedia.size > 1) {
                                "${item.name}…"
                            } else {
                                item.name
                            }
                        },
                        onToggle = { onToggleSelect(item) },
                        onDrop = { onDropMedia(item) },
                    )
                }
            }
        }
    }
}

@Composable
private fun MediaTile(
    item: MediaItem,
    selected: Boolean,
    thumbCache: LruCache<String, ImageBitmap>,
    dragState: HoldToDragState,
    sendingEdge: DeviceEdge,
    dragCount: () -> Int,
    dragLabel: () -> String,
    onToggle: () -> Unit,
    onDrop: () -> Unit,
) {
    val context = LocalContext.current
    val cacheKey = item.uri.toString()
    var thumbnail by remember(cacheKey) { mutableStateOf(thumbCache.get(cacheKey)) }

    LaunchedEffect(cacheKey) {
        if (thumbnail != null) return@LaunchedEffect
        val loaded = loadMediaThumbnail(context, item.uri, item.id, item.isVideo)
        if (loaded != null) {
            thumbCache.put(cacheKey, loaded)
            thumbnail = loaded
        }
    }

    Box(
        modifier = Modifier
            .aspectRatio(1f)
            .clip(RoundedCornerShape(12.dp))
            .background(IslandColors.SurfaceCard)
            .border(
                width = if (selected) 2.dp else 1.dp,
                color = if (selected) IslandColors.Accent else IslandColors.Border,
                shape = RoundedCornerShape(12.dp),
            )
            .clickable(onClick = onToggle)
            .holdToDragSource(
                state = dragState,
                sendingEdge = sendingEdge,
                itemCount = dragCount,
                label = dragLabel,
                onDropToEdge = onDrop,
            ),
    ) {
        val bmp = thumbnail
        if (bmp != null) {
            Image(
                bitmap = bmp,
                contentDescription = item.name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(IslandColors.SurfaceInset),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = if (item.isVideo) Icons.Rounded.Videocam else Icons.Rounded.Image,
                    contentDescription = null,
                    tint = IslandColors.TextMuted,
                    modifier = Modifier.size(28.dp),
                )
            }
        }

        // Top selection check
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(6.dp)
                .size(24.dp)
                .clip(CircleShape)
                .background(IslandColors.Background.copy(alpha = if (selected) 0.85f else 0.45f)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = if (selected) Icons.Rounded.CheckCircle else Icons.Rounded.RadioButtonUnchecked,
                contentDescription = null,
                tint = if (selected) IslandColors.Accent else Color.White.copy(alpha = 0.85f),
                modifier = Modifier.size(20.dp),
            )
        }

        // Video indicator
        if (item.isVideo) {
            Surface(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(6.dp),
                shape = RoundedCornerShape(6.dp),
                color = IslandColors.Background.copy(alpha = 0.72f),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PlayArrow,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(12.dp),
                    )
                    Text(
                        text = if (item.durationMs > 0L) {
                            formatVideoDuration(item.durationMs)
                        } else {
                            stringResource(R.string.browser_video_badge)
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = Color.White,
                    )
                }
            }
        }

        // Bottom caption strip
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(IslandColors.Background.copy(alpha = 0.68f))
                .padding(horizontal = 6.dp, vertical = 4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = item.name,
                    style = MaterialTheme.typography.labelSmall,
                    color = IslandColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (item.sizeBytes > 0L) {
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(
                        text = Formatters.formatBytes(item.sizeBytes),
                        style = MaterialTheme.typography.labelSmall,
                        color = IslandColors.TextSecondary,
                    )
                }
            }
        }
    }
}

@Composable
private fun FilesBrowserContent(
    treeRoots: List<PersistedTreeRoot>,
    activeTree: PersistedTreeRoot?,
    breadcrumbs: List<FolderBreadcrumb>,
    entries: List<SafEntry>,
    errorMessage: String?,
    loading: Boolean,
    selectedSaf: Map<String, SafEntry>,
    allFilesGranted: Boolean,
    dragState: HoldToDragState,
    sendingEdge: DeviceEdge,
    onPickFolder: () -> Unit,
    onOpenTree: (PersistedTreeRoot) -> Unit,
    onRemoveTree: (PersistedTreeRoot) -> Unit,
    onNavigateBreadcrumb: (Int) -> Unit,
    onOpenFolder: (SafEntry) -> Unit,
    onToggleSelect: (SafEntry) -> Unit,
    onSendFolderRoot: (PersistedTreeRoot) -> Unit,
    onSendCurrentFolder: (PersistedTreeRoot) -> Unit,
    onSendEntryFolder: (PersistedTreeRoot, SafEntry) -> Unit,
    onDropEntry: (PersistedTreeRoot, SafEntry) -> Unit,
    onDropTreeRoot: (PersistedTreeRoot) -> Unit,
    onOpenAllFilesSettings: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "saf_toolbar") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = onPickFolder,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = IslandColors.Accent,
                        contentColor = IslandColors.OnAccent,
                    ),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CreateNewFolder,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(stringResource(R.string.browser_add_folder))
                }

                if (activeTree != null) {
                    OutlinedButton(
                        onClick = { onSendCurrentFolder(activeTree) },
                        border = BorderStroke(1.dp, IslandColors.Accent.copy(alpha = 0.5f)),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CloudUpload,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = IslandColors.Accent,
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.browser_send_this_folder),
                            color = IslandColors.AccentSoft,
                        )
                    }
                }
            }
        }

        if (activeTree != null) {
            item(key = "breadcrumbs") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    TextButton(onClick = { onNavigateBreadcrumb(-1) }) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                            tint = IslandColors.AccentSoft,
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = stringResource(R.string.browser_folder_root_label),
                            color = IslandColors.AccentSoft,
                        )
                    }
                    breadcrumbs.forEachIndexed { index, crumb ->
                        Text("/", color = IslandColors.TextMuted)
                        TextButton(onClick = { onNavigateBreadcrumb(index) }) {
                            Text(
                                text = crumb.name,
                                fontWeight = if (index == breadcrumbs.lastIndex) FontWeight.Bold else FontWeight.Normal,
                                color = if (index == breadcrumbs.lastIndex) IslandColors.TextPrimary else IslandColors.TextSecondary,
                            )
                        }
                    }
                }
            }

            if (loading) {
                item(key = "saf_loading") {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(32.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(color = IslandColors.Accent)
                    }
                }
            } else if (errorMessage != null) {
                item(key = "saf_error") {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = IslandColors.ErrorContainer,
                        border = BorderStroke(1.dp, IslandColors.Error.copy(alpha = 0.45f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = IslandColors.Error,
                            )
                            Text(
                                text = stringResource(R.string.browser_folder_read_error, errorMessage),
                                style = MaterialTheme.typography.bodyMedium,
                                color = Color(0xFFFCA5A5),
                            )
                        }
                    }
                }
            } else if (entries.isEmpty()) {
                item(key = "saf_empty") {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                        color = IslandColors.SurfaceCard,
                        border = BorderStroke(1.dp, IslandColors.Border),
                    ) {
                        Text(
                            text = stringResource(R.string.browser_folder_empty),
                            style = MaterialTheme.typography.bodyMedium,
                            color = IslandColors.TextSecondary,
                            modifier = Modifier.padding(20.dp),
                        )
                    }
                }
            } else {
                items(
                    items = entries,
                    key = { it.documentId },
                ) { entry ->
                    val isSelected = selectedSaf.containsKey(entry.documentId)
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                if (entry.isDirectory) {
                                    onOpenFolder(entry)
                                } else {
                                    onToggleSelect(entry)
                                }
                            }
                            .holdToDragSource(
                                state = dragState,
                                sendingEdge = sendingEdge,
                                itemCount = {
                                    if (selectedSaf.containsKey(entry.documentId)) selectedSaf.size else 1
                                },
                                label = { entry.name },
                                onDropToEdge = { onDropEntry(activeTree, entry) },
                            ),
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(
                            containerColor = if (isSelected) IslandColors.AccentContainer else IslandColors.SurfaceCard,
                        ),
                        border = BorderStroke(
                            width = if (isSelected) 1.5.dp else 1.dp,
                            color = if (isSelected) IslandColors.Accent else IslandColors.Border,
                        ),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Checkbox(
                                checked = isSelected,
                                onCheckedChange = { onToggleSelect(entry) },
                                colors = CheckboxDefaults.colors(
                                    checkedColor = IslandColors.Accent,
                                    checkmarkColor = IslandColors.OnAccent,
                                    uncheckedColor = IslandColors.TextSecondary,
                                ),
                            )
                            Icon(
                                imageVector = if (entry.isDirectory) Icons.Rounded.Folder else Icons.AutoMirrored.Rounded.InsertDriveFile,
                                contentDescription = null,
                                tint = if (entry.isDirectory) IslandColors.Warning else IslandColors.AccentSoft,
                                modifier = Modifier.size(22.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = entry.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                    color = IslandColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = if (entry.isDirectory) {
                                        stringResource(R.string.browser_folder_item_label)
                                    } else if (entry.sizeBytes >= 0L) {
                                        Formatters.formatBytes(entry.sizeBytes)
                                    } else {
                                        entry.mimeType
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = IslandColors.TextSecondary,
                                )
                            }
                            if (entry.isDirectory) {
                                TextButton(onClick = { onSendEntryFolder(activeTree, entry) }) {
                                    Text(
                                        text = stringResource(R.string.browser_send_this_folder),
                                        color = IslandColors.AccentSoft,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        } else {
            if (treeRoots.isEmpty()) {
                item(key = "no_trees") {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                        border = BorderStroke(1.dp, IslandColors.Border),
                    ) {
                        Column(
                            modifier = Modifier.padding(22.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.FolderOpen,
                                contentDescription = null,
                                tint = IslandColors.Accent,
                                modifier = Modifier.size(36.dp),
                            )
                            Text(
                                text = stringResource(R.string.browser_folders_empty_title),
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                                color = IslandColors.TextPrimary,
                            )
                            Text(
                                text = stringResource(R.string.browser_folders_empty_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = IslandColors.TextSecondary,
                            )
                        }
                    }
                }
            } else {
                items(
                    items = treeRoots,
                    key = { it.treeUri.toString() },
                ) { root ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenTree(root) }
                            .holdToDragSource(
                                state = dragState,
                                sendingEdge = sendingEdge,
                                itemCount = { 1 },
                                label = { root.displayName },
                                onDropToEdge = { onDropTreeRoot(root) },
                            ),
                        shape = RoundedCornerShape(14.dp),
                        colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                        border = BorderStroke(1.dp, IslandColors.Border),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Folder,
                                contentDescription = null,
                                tint = IslandColors.Warning,
                                modifier = Modifier.size(26.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = root.displayName,
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = IslandColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = stringResource(R.string.browser_folder_item_label),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = IslandColors.TextSecondary,
                                )
                            }
                            TextButton(onClick = { onSendFolderRoot(root) }) {
                                Text(
                                    text = stringResource(R.string.browser_send_this_folder),
                                    color = IslandColors.Accent,
                                )
                            }
                            IconButton(onClick = { onRemoveTree(root) }) {
                                Icon(
                                    imageVector = Icons.Rounded.DeleteOutline,
                                    contentDescription = stringResource(R.string.browser_remove_folder),
                                    tint = IslandColors.TextMuted,
                                )
                            }
                        }
                    }
                }
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            item(key = "all_files_card") {
                Spacer(modifier = Modifier.height(6.dp))
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = IslandColors.SurfaceCard),
                    border = BorderStroke(1.dp, IslandColors.Border),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = stringResource(R.string.browser_all_files_title),
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = IslandColors.TextPrimary,
                            )
                            Text(
                                text = stringResource(R.string.browser_all_files_body),
                                style = MaterialTheme.typography.bodySmall,
                                color = IslandColors.TextSecondary,
                            )
                        }
                        if (allFilesGranted) {
                            StatusPill(
                                label = stringResource(R.string.browser_all_files_enabled),
                                accentColor = IslandColors.Success,
                                containerColor = IslandColors.SuccessContainer,
                            )
                        } else {
                            OutlinedButton(onClick = onOpenAllFilesSettings) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.OpenInNew,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(stringResource(R.string.browser_all_files_action))
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun requiredMediaPermissions(): Array<String> = when {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
        Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
    )

    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
    )

    else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
}

private fun checkMediaPermission(context: Context): MediaPermissionStatus {
    return when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
            val images = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_MEDIA_IMAGES,
            ) == PackageManager.PERMISSION_GRANTED
            val video = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_MEDIA_VIDEO,
            ) == PackageManager.PERMISSION_GRANTED
            val partial = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                false
            }
            MediaPermissionStatus(
                hasAnyAccess = images || video || partial,
                isPartialOnly = partial && !images && !video,
            )
        }

        else -> {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_EXTERNAL_STORAGE,
            ) == PackageManager.PERMISSION_GRANTED
            MediaPermissionStatus(hasAnyAccess = granted, isPartialOnly = false)
        }
    }
}

private fun queryRecentMedia(context: Context): List<MediaItem> {
    val combined = ArrayList<MediaItem>(MAX_MEDIA_ITEMS)
    queryMediaCollection(
        context = context,
        collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        isVideo = false,
        out = combined,
    )
    queryMediaCollection(
        context = context,
        collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
        isVideo = true,
        out = combined,
    )
    return combined
        .sortedByDescending { it.dateAddedSec }
        .take(MAX_MEDIA_ITEMS)
}

private fun queryMediaCollection(
    context: Context,
    collection: Uri,
    isVideo: Boolean,
    out: MutableList<MediaItem>,
) {
    val projection = buildList {
        add(MediaStore.MediaColumns._ID)
        add(MediaStore.MediaColumns.DISPLAY_NAME)
        add(MediaStore.MediaColumns.MIME_TYPE)
        add(MediaStore.MediaColumns.SIZE)
        add(MediaStore.MediaColumns.DATE_ADDED)
        if (isVideo) {
            add(MediaStore.Video.VideoColumns.DURATION)
        }
    }.toTypedArray()

    try {
        context.contentResolver.query(
            collection,
            projection,
            null,
            null,
            "${MediaStore.MediaColumns.DATE_ADDED} DESC",
        )?.use { cursor ->
            val idIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
            val nameIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
            val mimeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE)
            val sizeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
            val dateIdx = cursor.getColumnIndex(MediaStore.MediaColumns.DATE_ADDED)
            val durIdx = if (isVideo) cursor.getColumnIndex(MediaStore.Video.VideoColumns.DURATION) else -1

            var fetched = 0
            while (cursor.moveToNext() && fetched < MAX_MEDIA_ITEMS) {
                val id = cursor.getLong(idIdx)
                val uri = ContentUris.withAppendedId(collection, id)
                val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    cursor.getString(nameIdx)
                } else {
                    if (isVideo) "video_$id.mp4" else "image_$id.jpg"
                }
                val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) {
                    cursor.getString(mimeIdx)
                } else {
                    if (isVideo) "video/*" else "image/*"
                }
                val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    cursor.getLong(sizeIdx).takeIf { it >= 0L } ?: -1L
                } else {
                    -1L
                }
                val dateAdded = if (dateIdx >= 0 && !cursor.isNull(dateIdx)) cursor.getLong(dateIdx) else 0L
                val duration = if (durIdx >= 0 && !cursor.isNull(durIdx)) cursor.getLong(durIdx) else 0L
                out.add(
                    MediaItem(
                        id = id,
                        uri = uri,
                        name = name,
                        mimeType = mime,
                        sizeBytes = size,
                        dateAddedSec = dateAdded,
                        durationMs = duration.coerceAtLeast(0L),
                        isVideo = isVideo,
                    ),
                )
                fetched++
            }
        }
    } catch (_: SecurityException) {
        // Partial permission or revoked access.
    } catch (_: Exception) {
        // Defensive against OEM MediaStore quirks.
    }
}

private suspend fun loadMediaThumbnail(
    context: Context,
    uri: Uri,
    mediaId: Long,
    isVideo: Boolean,
): ImageBitmap? = withContext(Dispatchers.IO) {
    val signal = CancellationSignal()
    suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { signal.cancel() }
        val bitmap: Bitmap? = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                context.contentResolver.loadThumbnail(uri, Size(THUMB_SIZE_PX, THUMB_SIZE_PX), signal)
            } else {
                @Suppress("DEPRECATION")
                if (isVideo) {
                    MediaStore.Video.Thumbnails.getThumbnail(
                        context.contentResolver,
                        mediaId,
                        MediaStore.Video.Thumbnails.MINI_KIND,
                        null,
                    )
                } else {
                    MediaStore.Images.Thumbnails.getThumbnail(
                        context.contentResolver,
                        mediaId,
                        MediaStore.Images.Thumbnails.MINI_KIND,
                        null,
                    )
                }
            }
        } catch (_: Exception) {
            null
        }
        if (cont.isActive) {
            cont.resume(bitmap?.asImageBitmap())
        }
    }
}

private fun loadPersistedTrees(context: Context): List<PersistedTreeRoot> {
    val perms = context.contentResolver.persistedUriPermissions
    return perms
        .filter { it.isReadPermission && DocumentsContract.isTreeUri(it.uri) }
        .map { buildTreeRoot(context, it.uri) }
        .sortedBy { it.displayName.lowercase(Locale.ROOT) }
}

private fun buildTreeRoot(context: Context, treeUri: Uri): PersistedTreeRoot {
    val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
    val label = TransferEnqueueHelper.queryDocumentDisplayName(context, treeUri, rootDocId)
        ?.takeIf { it.isNotBlank() }
        ?: rootDocId.substringAfterLast('/').substringAfterLast(':').ifBlank { "Folder" }
    return PersistedTreeRoot(
        treeUri = treeUri,
        rootDocId = rootDocId,
        displayName = label,
    )
}

private fun isAllFilesAccessGranted(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Environment.isExternalStorageManager()
    } else {
        true
    }

private fun openAllFilesAccessSettings(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    val packageIntent = Intent(
        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
        Uri.parse("package:${context.packageName}"),
    )
    try {
        context.startActivity(packageIntent)
    } catch (_: ActivityNotFoundException) {
        try {
            context.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
        } catch (_: ActivityNotFoundException) {
            // No handler available.
        }
    }
}

private fun formatVideoDuration(durationMs: Long): String {
    val totalSec = (durationMs / 1000L).coerceAtLeast(0L)
    val mins = totalSec / 60L
    val secs = totalSec % 60L
    return String.format(Locale.US, "%d:%02d", mins, secs)
}
