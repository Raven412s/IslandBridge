package com.islandbridge.app.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.islandbridge.app.IslandBridgeApp
import com.islandbridge.app.R
import com.islandbridge.app.bg.TransferNotifications
import com.islandbridge.app.model.TransferState

internal object IslandColors {
    val Background = Color(0xFF0D1117)
    val SurfaceCard = Color(0xFF161B22)
    val SurfaceElevated = Color(0xFF1C2128)
    val SurfaceInset = Color(0xFF11161D)
    val Border = Color(0xFF30363D)
    val Accent = Color(0xFF38BDF8)
    val AccentContainer = Color(0xFF0C344A)
    val AccentSoft = Color(0xFF7DD3FC)
    val OnAccent = Color(0xFF05202E)
    val Success = Color(0xFF22C55E)
    val SuccessContainer = Color(0xFF0D2E1D)
    val Warning = Color(0xFFF59E0B)
    val WarningContainer = Color(0xFF332308)
    val Error = Color(0xFFEF4444)
    val ErrorContainer = Color(0xFF3A1214)
    val TextPrimary = Color(0xFFE6EDF3)
    val TextSecondary = Color(0xFF8B949E)
    val TextMuted = Color(0xFF6E7681)
}

private val IslandDarkColorScheme = darkColorScheme(
    primary = IslandColors.Accent,
    onPrimary = IslandColors.OnAccent,
    primaryContainer = IslandColors.AccentContainer,
    onPrimaryContainer = IslandColors.AccentSoft,
    secondary = IslandColors.AccentSoft,
    onSecondary = IslandColors.OnAccent,
    secondaryContainer = IslandColors.SurfaceElevated,
    onSecondaryContainer = IslandColors.TextPrimary,
    tertiary = IslandColors.Success,
    onTertiary = Color(0xFF042211),
    background = IslandColors.Background,
    onBackground = IslandColors.TextPrimary,
    surface = IslandColors.Background,
    onSurface = IslandColors.TextPrimary,
    surfaceVariant = IslandColors.SurfaceCard,
    onSurfaceVariant = IslandColors.TextSecondary,
    surfaceContainerLowest = Color(0xFF090D12),
    surfaceContainerLow = IslandColors.SurfaceInset,
    surfaceContainer = IslandColors.SurfaceCard,
    surfaceContainerHigh = IslandColors.SurfaceElevated,
    surfaceContainerHighest = Color(0xFF21262D),
    outline = Color(0xFF484F58),
    outlineVariant = IslandColors.Border,
    error = IslandColors.Error,
    onError = Color.White,
    errorContainer = IslandColors.ErrorContainer,
    onErrorContainer = Color(0xFFFCA5A5),
)

enum class IslandTab(
    val route: String,
    val labelRes: Int,
    val icon: ImageVector,
) {
    SEND("send", R.string.tab_send, Icons.Rounded.CloudUpload),
    QUEUE("queue", R.string.tab_queue, Icons.Rounded.SwapHoriz),
    PAIR("pair", R.string.tab_pair, Icons.Rounded.QrCodeScanner),
    SETTINGS("settings", R.string.tab_settings, Icons.Rounded.Settings),
}

@Composable
internal fun IslandBridgeTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = IslandDarkColorScheme,
        typography = Typography(),
        content = content,
    )
}

@Composable
internal fun StatusPill(
    label: String,
    accentColor: Color,
    containerColor: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(999.dp),
        color = containerColor,
        border = BorderStroke(1.dp, accentColor.copy(alpha = 0.45f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(accentColor),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = accentColor,
            )
        }
    }
}

class MainActivity : ComponentActivity() {
    private var requestedTabState by mutableStateOf<IslandTab?>(null)
    private var requestedTabNonce by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = applicationContext as IslandBridgeApp
        val initialTab = resolveTabFromIntent(intent) ?: resolveDefaultTab(app)

        setContent {
            IslandBridgeTheme {
                IslandBridgeShell(
                    app = app,
                    initialTab = initialTab,
                    requestedTab = requestedTabState,
                    requestedTabNonce = requestedTabNonce,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        resolveTabFromIntent(intent)?.let { target ->
            requestedTabState = target
            requestedTabNonce++
        }
    }

    private fun resolveTabFromIntent(intent: Intent?): IslandTab? =
        when (intent?.getStringExtra(TransferNotifications.EXTRA_OPEN_TAB)) {
            TransferNotifications.TAB_QUEUE -> IslandTab.QUEUE
            TAB_PAIR -> IslandTab.PAIR
            else -> null
        }

    private fun resolveDefaultTab(app: IslandBridgeApp): IslandTab =
        if (app.pairStore.getPairing() != null) IslandTab.SEND else IslandTab.PAIR

    companion object {
        const val TAB_PAIR = "pair"
    }
}

@Composable
private fun IslandBridgeShell(
    app: IslandBridgeApp,
    initialTab: IslandTab,
    requestedTab: IslandTab?,
    requestedTabNonce: Int,
) {
    var selectedTab by rememberSaveable { mutableStateOf(initialTab) }
    var isPaired by rememberSaveable { mutableStateOf(app.pairStore.getPairing() != null) }

    val transfers by app.queueDao.observeAll().collectAsState(initial = emptyList())
    val activeQueueCount = transfers.count { item ->
        item.transfer.state == TransferState.QUEUED ||
            item.transfer.state == TransferState.WAITING_DEST ||
            item.transfer.state == TransferState.TRANSFERRING ||
            item.transfer.state == TransferState.PAUSED
    }

    LaunchedEffect(requestedTabNonce) {
        if (requestedTab != null) {
            selectedTab = requestedTab
        }
    }

    val refreshPairedState = {
        isPaired = app.pairStore.getPairing() != null
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(IslandColors.Background),
    ) {
        val useRail = maxWidth >= 600.dp

        Scaffold(
            containerColor = IslandColors.Background,
            bottomBar = {
                if (!useRail) {
                    NavigationBar(
                        containerColor = IslandColors.SurfaceCard,
                        tonalElevation = 0.dp,
                    ) {
                        IslandTab.entries.forEach { tab ->
                            val selected = selectedTab == tab
                            NavigationBarItem(
                                selected = selected,
                                onClick = { selectedTab = tab },
                                icon = {
                                    TabIconWithBadge(
                                        tab = tab,
                                        activeQueueCount = activeQueueCount,
                                        showUnpairedDot = !isPaired && tab == IslandTab.PAIR,
                                    )
                                },
                                label = { Text(stringResource(tab.labelRes)) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = IslandColors.Accent,
                                    selectedTextColor = IslandColors.Accent,
                                    indicatorColor = IslandColors.AccentContainer,
                                    unselectedIconColor = IslandColors.TextSecondary,
                                    unselectedTextColor = IslandColors.TextSecondary,
                                ),
                            )
                        }
                    }
                }
            },
        ) { innerPadding ->
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                if (useRail) {
                    NavigationRail(
                        containerColor = IslandColors.SurfaceCard,
                        header = {
                            Column(
                                modifier = Modifier.padding(top = 12.dp, bottom = 16.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(IslandColors.AccentContainer),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(12.dp)
                                            .clip(CircleShape)
                                            .background(IslandColors.Accent),
                                    )
                                }
                                Text(
                                    text = "IB",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = IslandColors.AccentSoft,
                                )
                            }
                        },
                    ) {
                        Spacer(modifier = Modifier.weight(1f))
                        IslandTab.entries.forEach { tab ->
                            val selected = selectedTab == tab
                            NavigationRailItem(
                                selected = selected,
                                onClick = { selectedTab = tab },
                                icon = {
                                    TabIconWithBadge(
                                        tab = tab,
                                        activeQueueCount = activeQueueCount,
                                        showUnpairedDot = !isPaired && tab == IslandTab.PAIR,
                                    )
                                },
                                label = { Text(stringResource(tab.labelRes)) },
                                colors = NavigationRailItemDefaults.colors(
                                    selectedIconColor = IslandColors.Accent,
                                    selectedTextColor = IslandColors.Accent,
                                    indicatorColor = IslandColors.AccentContainer,
                                    unselectedIconColor = IslandColors.TextSecondary,
                                    unselectedTextColor = IslandColors.TextSecondary,
                                ),
                            )
                        }
                        Spacer(modifier = Modifier.weight(1f))
                    }
                    VerticalDivider(
                        modifier = Modifier.fillMaxHeight(),
                        color = IslandColors.Border,
                    )
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight(),
                ) {
                    when (selectedTab) {
                        IslandTab.SEND -> BrowserScreen(
                            app = app,
                            onNavigateToPair = { selectedTab = IslandTab.PAIR },
                            modifier = Modifier.fillMaxSize(),
                        )

                        IslandTab.QUEUE -> QueueScreen(
                            app = app,
                            modifier = Modifier.fillMaxSize(),
                        )

                        IslandTab.PAIR -> PairingScreen(
                            app = app,
                            onPaired = { refreshPairedState() },
                            modifier = Modifier.fillMaxSize(),
                        )

                        IslandTab.SETTINGS -> SettingsScreen(
                            app = app,
                            onPairingChanged = { refreshPairedState() },
                            onNavigateToPair = { selectedTab = IslandTab.PAIR },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TabIconWithBadge(
    tab: IslandTab,
    activeQueueCount: Int,
    showUnpairedDot: Boolean,
) {
    when {
        tab == IslandTab.QUEUE && activeQueueCount > 0 -> {
            BadgedBox(
                badge = {
                    Badge(
                        containerColor = IslandColors.Accent,
                        contentColor = IslandColors.OnAccent,
                    ) {
                        Text(text = if (activeQueueCount > 99) "99+" else activeQueueCount.toString())
                    }
                },
            ) {
                Icon(imageVector = tab.icon, contentDescription = stringResource(tab.labelRes))
            }
        }

        showUnpairedDot -> {
            BadgedBox(
                badge = {
                    Badge(containerColor = IslandColors.Warning)
                },
            ) {
                Icon(imageVector = tab.icon, contentDescription = stringResource(tab.labelRes))
            }
        }

        else -> {
            Icon(imageVector = tab.icon, contentDescription = stringResource(tab.labelRes))
        }
    }
}
