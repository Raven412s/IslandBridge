# IslandBridge Plan 2 (Native Kotlin Android APK) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the native Kotlin Android companion APK (`apps/android/`) for the **Samsung Galaxy Tab A9 (SM-X115, Android 15, gesture navigation)** that pairs via QR-pinned TLS with the Windows IslandBridge app, queues 1–5 GB files/folders offline in Room with `WorkManager` retry + notifications, provides a Companion Browser with true 2-second hold-to-drag + Share Sheet integration for **Samsung Gallery** and **Samsung My Files**, and adds a gesture-nav-safe glowing edge overlay (`TYPE_ACCESSIBILITY_OVERLAY`).

**Architecture:** Standalone Gradle Kotlin DSL Android app at `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\apps\android\` talking to the existing Phase 1 Windows HTTPS/WSS server (`47821` HTTPS/WSS, `47822` UDP beacon, `_islandbridge._tcp.` mDNS) with zero changes required on the laptop.

**Tech Stack:** Kotlin 2.x, JDK 17, Android SDK 35 (`minSdk = 26`, `targetSdk = 35`), Jetpack Compose + Material 3, OkHttp 4 (pinned `X509TrustManager` + streaming `RequestBody` + WebSocket), Kotlinx Serialization, Room (SQLite), WorkManager, CameraX + ML Kit / ZXing QR scanner, JUnit 4 + MockWebServer + Coroutines Test.

**Spec:** [islandbridge-design.md](file:///C:/Users/Ashutosh%20Sharan/.gemini/antigravity/brain/5957b772-6bd4-4ec0-bb20-24c4cbb65110/islandbridge-design.md)
**Live Wire Contract (verified from Phase 1):** `packages/shared/src/schemas.ts`, `apps/desktop-electron/src/main/{lan-server,discovery,lan-events}.ts`, `ipc-handlers.ts` (`buildPairingInfo`).

## Global Constraints

- Repo path: `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\apps\android\` (branch `phase-1-windows-mvp` or new branch `plan-2-android-apk` created from `35ac654`).
- Target device: **Samsung Galaxy Tab A9 (SM-X115), Android 15 (One UI)**, gesture navigation, no banking/payment apps, no work profile.
- Primary source apps: **Samsung Gallery** and **Samsung My Files**.
- Transfers must support **1–5 GB individual files** and folders with dozens of files: **zero whole-file RAM buffering**, **no ZIP packaging**, **4 MB streaming chunks** with `Content-Range`, `HEAD` offset resume, incremental disk-streamed SHA-256, and per-file `relativePath` preservation.
- **Exact laptop wire contract:**
  - mDNS/NSD: `_islandbridge._tcp.` (`TXT`: `v`, `name`, `fp`, `port`) + UDP port `47822` query `ISLANDBRIDGE_DISCOVER_V1` → JSON `{ type: "ISLANDBRIDGE_BEACON_V1", laptopName, port, fingerprintSha256, protocolVersion }`.
  - QR payload JSON: `{ hostCandidates, port, pairingPin, certFingerprintSha256, laptopName }`.
  - TLS pinning (TOFU): Leaf X.509 cert SHA-256 hex digest (lowercase, colon-free) must equal `certFingerprintSha256` exactly (independent of IPv4 so Home Wi-Fi ↔ Hotspot works without re-pairing).
  - `POST /api/pair` → `{ deviceId, token, assignedEdge, laptopName, protocolVersion }`.
  - Bearer auth on `GET /api/status`, `POST /api/transfers/offer`, `HEAD /api/transfers/:tid/files/:fid`, `PUT /api/transfers/:tid/files/:fid`, `POST /api/transfers/:tid/complete`, `POST /api/transfers/:tid/cancel`, and `WSS /ws?token=<token>`.
  - WSS events: `offer`, `accepted`, `completed`, `status`, `failed`, `progress`, and `device:edge-updated` (`{ edge }`).
- **Spatial edge mirroring:** Laptop edge `left` → tablet sending edge `right`; `right` → `left`; `top` → `bottom`; `bottom` → `top`.
- **Gesture-nav safety:** `TYPE_ACCESSIBILITY_OVERLAY` strip height **≤ 200 dp**, positioned in a user-configurable vertical band (default upper-mid edge, away from the lower Back-swipe thumb area) with `View.setSystemGestureExclusionRects()`. Never block center-screen touches.
- **Android 15 FGS & Restricted Settings:** Use `connectedDevice` foreground service for active transfers; include guided onboarding for sideloaded *Allow restricted settings* before enabling Accessibility Service.
- **Temporary grant safety:** Share Sheet and `DRAG_FLAG_GLOBAL` URIs expire once the proxy Activity finishes — stream immediately if laptop is online; if offline/unreachable, snapshot into `filesDir/queue/<transferId>/` after a free-space check, show queued size in UI, and delete snapshot automatically after `COMPLETED` or cancel.
- Shell syntax on Windows: PowerShell 5.1 (`;`, never `&&` or `||`).

## Toolchain Reality (checked 2026-12-26)

- Present: `winget` (`C:\Users\Ashutosh Sharan\AppData\Local\Microsoft\WindowsApps\winget.exe`).
- Missing: `java`, `javac`, `gradle`, `adb`, `sdkmanager`, Android SDK (`%LOCALAPPDATA%\Android\Sdk`), Android Studio.
- **Task 1 installs JDK 17 + Android Command-Line Tools (Platform 35, Build-Tools 35.0.0, Platform-Tools/`adb`)** — lightweight (~250 MB vs. Android Studio's ~1.5+ GB) so we compile & sideload real APKs cleanly from the terminal. *(Android Studio can optionally be installed later if you want a visual layout/debugger IDE.)*

## Review Focus

1. **Expired `content://` grant on offline Share/Edge-Drop of a multi-GB file:** If the laptop is offline when sharing from Samsung Gallery/My Files, Android must check tablet `StatFs` free space *before* copying into `filesDir/queue/<tid>/` (and reject cleanly with a notification instead of filling tablet storage), and delete the snapshot once verified `COMPLETED`. *(Test in Task 3.)*
2. **TLS pinning failure / MITM / regenerated laptop cert:** Any server certificate whose SHA-256 fingerprint does not match the pinned `certFingerprintSha256` must fail closed immediately (never fall back to trust-all). *(Test in Task 2.)*
3. **Host switching between Home Wi-Fi and Mobile Hotspot:** Trying all cached `hostCandidates` + mDNS + UDP beacon results in parallel/sequence must seamlessly recover connectivity when the laptop IP changes, without losing `certFingerprintSha256` pinning or queued transfers. *(Test in Task 2.)*
4. **Gesture-nav Back-swipe collision on SM-X115:** Clamping the edge overlay height to `<= 200 dp` (converted accurately to px via density) and keeping the default vertical center in the upper-mid edge (`y = 0.25–0.45`) prevents hijacking Android's Back gesture. *(Unit test on band clamp logic in Task 7 + live tablet check in Task 8.)*
5. **Streaming SHA-256 & chunk resume across process death / mid-upload drop:** `TransferEngine` must resume from `HEAD` `X-Bytes-Received`, stream-hash `[0, offset)` + `[offset, size)` in fixed buffers (constant RAM), and never lose Room queue rows across app restart or `BOOT_COMPLETED`. *(Test in Task 3.)*

---

## File Structure

```text
apps/android/
├── settings.gradle.kts
├── build.gradle.kts
├── gradle.properties
├── gradle/libs.versions.toml
├── gradlew / gradlew.bat / gradle/wrapper/*
└── app/
    ├── build.gradle.kts
    ├── src/main/
    │   ├── AndroidManifest.xml
    │   ├── res/
    │   │   ├── xml/accessibility_service_config.xml
    │   │   ├── xml/network_security_config.xml
    │   │   └── values/{strings,themes}.xml
    │   └── java/com/islandbridge/app/
    │       ├── IslandBridgeApp.kt                # DI container, notification channels, WorkManager init
    │       ├── model/
    │       │   ├── Models.kt                     # DeviceEdge, TransferState, QrPayload, DiscoveredHost
    │       │   └── EdgeMirror.kt                 # laptop edge <-> tablet sending edge math
    │       ├── net/
    │       │   ├── TlsPinning.kt                 # SHA-256 pinned X509TrustManager + OkHttpClient factory
    │       │   ├── IslandApiClient.kt            # pair, status, offer, HEAD, streaming PUT, complete, cancel, WSS
    │       │   ├── DiscoveryClient.kt            # NSD (_islandbridge._tcp.), UDP 47822 beacon, multi-host probe
    │       │   └── VpnDetector.kt                # ConnectivityManager active VPN transport detector
    │       ├── data/
    │       │   ├── PairStore.kt                  # EncryptedSharedPreferences / Keystore token & settings store
    │       │   ├── QueueEntities.kt              # Room TransferEntity & TransferFileEntity
    │       │   ├── QueueDao.kt                   # Reactive Flow queries + state transitions
    │       │   └── IslandDatabase.kt             # Room database singleton
    │       ├── transfer/
    │       │   ├── StreamingHasher.kt            # Constant-memory SHA-256 over InputStream / byte range
    │       │   ├── UriSnapshotter.kt             # StatFs check + snapshot temp-grant URIs + cleanup
    │       │   └── TransferEngine.kt             # Offer -> wait_dest -> HEAD resume -> 4MB PUT -> complete
    │       ├── bg/
    │       │   ├── TransferNotifications.kt      # Progress / Completed / Failed & Waiting channels
    │       │   ├── TransferWorker.kt             # WorkManager backoff retry (30s -> 2m -> 10m -> 30m)
    │       │   ├── TransferForegroundService.kt  # Android 15 connectedDevice FGS for active transfers
    │       │   ├── NetworkWatcher.kt             # ConnectivityManager callback triggering immediate retry
    │       │   ├── BootReceiver.kt               # Reschedule pending Room transfers on BOOT_COMPLETED
    │       │   └── BatteryOptHelper.kt           # Optional battery-optimization exemption shortcut
    │       ├── overlay/
    │       │   ├── EdgeBandMath.kt               # Pure 200dp clamp + gesture exclusion rect calculation
    │       │   ├── EdgeOverlayService.kt         # TYPE_ACCESSIBILITY_OVERLAY glowing edge strip (DRAG_FLAG_GLOBAL)
    │       │   └── DragDropProxyActivity.kt      # Transparent zero-anim Activity calling requestDragAndDropPermissions
    │       ├── share/
    │       │   └── ShareReceiverActivity.kt      # ACTION_SEND / ACTION_SEND_MULTIPLE handler (Gallery & My Files)
    │       └── ui/
    │           ├── MainActivity.kt               # Compose host + bottom nav (Send, Queue, Pair/Settings)
    │           ├── PairingScreen.kt              # QR scanner (CameraX + ML Kit / ZXing) + manual IP/PIN
    │           ├── BrowserScreen.kt              # Companion browser (MediaStore + SAF tree) + 2s hold-to-drag
    │           ├── HoldToDragModifier.kt         # True 2s hold, radial ring, haptic tick, edge release trigger
    │           ├── QueueScreen.kt                # Live queue states, progress, Retry/Cancel, snapshot footprint
    │           └── SettingsScreen.kt             # VPN warning, battery toggle, edge band slider, Accessibility guide
    └── src/test/java/com/islandbridge/app/
        ├── EdgeMirrorTest.kt
        ├── TlsPinningTest.kt
        ├── IslandApiClientTest.kt
        ├── DiscoveryClientTest.kt
        ├── StreamingHasherTest.kt
        ├── TransferEngineTest.kt
        └── EdgeBandMathTest.kt
```

---

### Task 1: Toolchain Install (JDK 17 + Android SDK 35) & Gradle Project Scaffold

**Files:**
- Create: `apps/android/{settings.gradle.kts,build.gradle.kts,gradle.properties}`, `apps/android/gradle/libs.versions.toml`, Gradle wrapper files
- Create: `apps/android/app/{build.gradle.kts,src/main/AndroidManifest.xml}`
- Create: `apps/android/app/src/main/res/values/{strings.xml,themes.xml}`, `apps/android/app/src/main/res/xml/{accessibility_service_config.xml,network_security_config.xml}`
- Create: `apps/android/app/src/main/java/com/islandbridge/app/IslandBridgeApp.kt`, `ui/MainActivity.kt` (minimal Compose shell), `model/{Models.kt,EdgeMirror.kt}`
- Test: `apps/android/app/src/test/java/com/islandbridge/app/EdgeMirrorTest.kt`

- [ ] **Step 1: Install Microsoft OpenJDK 17 and Android SDK Command-Line Tools**
  - Run `winget install --id Microsoft.OpenJDK.17 -e --accept-source-agreements --accept-package-agreements` (outside sandbox, user approves).
  - Download Google's official Android Command-Line Tools zip to `%LOCALAPPDATA%\Android\Sdk\cmdline-tools\latest`, accept licenses, and run `sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"`.
  - Verify `java -version`, `adb version`, and `Test-Path "$env:LOCALAPPDATA\Android\Sdk\platforms\android-35"`.
- [ ] **Step 2: Create Gradle Kotlin DSL scaffold, Version Catalog, `AndroidManifest.xml`, and `local.properties` (git-ignored)**
  - Declare permissions: `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `CAMERA` (QR scan), `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `VIBRATE`, optional `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, optional `MANAGE_EXTERNAL_STORAGE`.
  - Register `ShareReceiverActivity` (`ACTION_SEND` + `ACTION_SEND_MULTIPLE` for `*/*`), `DragDropProxyActivity` (`Theme.Translucent.NoTitleBar`), `EdgeOverlayService` (`BIND_ACCESSIBILITY_SERVICE`), `TransferForegroundService` (`foregroundServiceType="connectedDevice"`), and `BootReceiver`.
- [ ] **Step 3: Write failing `EdgeMirrorTest.kt`, run `gradlew.bat testDebugUnitTest`, implement `Models.kt` & `EdgeMirror.kt`, verify GREEN + `gradlew.bat assembleDebug`**
- [ ] **Step 4: Commit on `plan-2-android-apk` branch** (branched from `phase-1-windows-mvp` HEAD `35ac654`).

---

### Task 2: Pinned TLS Client, Wire API Client, Discovery & VPN Detector

**Files:**
- Create: `net/{TlsPinning.kt,IslandApiClient.kt,DiscoveryClient.kt,VpnDetector.kt}`, `data/PairStore.kt`
- Test: `TlsPinningTest.kt`, `IslandApiClientTest.kt`, `DiscoveryClientTest.kt`

**Interfaces:**
- `TlsPinning.buildPinnedClient(expectedFingerprintHex: String): OkHttpClient` — rejects any leaf cert whose lowercase colon-free SHA-256 hex != `expectedFingerprintHex` (no hostname failure for LAN/hotspot IPv4).
- `IslandApiClient` — `pair(host, port, pin, deviceName)`, `status()`, `offer(req)`, `headFile(tid, fid)`, `putChunk(tid, fid, offset, end, total, bytes)`, `complete(tid, files)`, `cancel(tid)`, `openWebSocket(listener)`.
- `DiscoveryClient` — parses UDP beacon JSON `ISLANDBRIDGE_BEACON_V1` on `47822`, NSD `_islandbridge._tcp.`, and probes `hostCandidates` concurrently returning the first reachable matching fingerprint!
- `PairStore` — persists `token`, `deviceId`, `assignedEdge`, `laptopName`, `port`, `hostCandidates`, `certFingerprintSha256`, `edgeBandFraction`, `edgeBandHeightDp` (clamped `<= 200`), and `batteryExemptionPrompted`.

- [ ] **Step 1: Write failing tests (MockWebServer TLS with real self-signed certs testing matched vs. mismatched fingerprint fail-closed, pair + offer + HEAD + PUT `Content-Range` + complete + cancel, UDP beacon JSON parser, multi-host fallback when first IP fails)**
- [ ] **Step 2: Run `gradlew.bat testDebugUnitTest` → verify RED**
- [ ] **Step 3: Implement `TlsPinning.kt`, `IslandApiClient.kt`, `DiscoveryClient.kt`, `VpnDetector.kt`, `PairStore.kt`**
- [ ] **Step 4: Run `gradlew.bat testDebugUnitTest` → verify GREEN**
- [ ] **Step 5: Commit**

---

### Task 3: Room Persistent Offline Queue & Streaming Resumable Transfer Engine

**Files:**
- Create: `data/{QueueEntities.kt,QueueDao.kt,IslandDatabase.kt}`, `transfer/{StreamingHasher.kt,UriSnapshotter.kt,TransferEngine.kt}`
- Test: `StreamingHasherTest.kt`, `TransferEngineTest.kt`

**Interfaces:**
- States: `QUEUED`, `WAITING_DEST`, `TRANSFERRING`, `PAUSED`, `COMPLETED`, `FAILED`.
- `StreamingHasher`: `sha256Stream(input, maxBytes?)`, `hashRange(openStream, offsetBytes, bufferSize = 64KB)` — **zero whole-file RAM buffering**.
- `UriSnapshotter`: checks `StatFs` free bytes (with 64 MB safety margin) before copying temporary-grant Share/Drag URIs into `filesDir/queue/<transferId>/<fileId>`; cleans snapshot on `COMPLETED` or `CANCELLED`. SAF persistent URIs store `uriString` directly (zero duplicate copy!).
- `TransferEngine`: orchestrates discovery → `offer` → wait for `ACCEPTED` (via WSS + 2.5s poll fallback) → `HEAD` `X-Bytes-Received` → stream-hash `[0, offset)` if resuming → upload **4 MB chunks** with 3 per-chunk retries + exponential backoff → `complete` with verified SHA-256 digests → delete snapshots & persist `COMPLETED`.

- [ ] **Step 1: Write failing tests (`StreamingHasher` vs `MessageDigest` across boundaries & ranges; `TransferEngine` offline → stays `QUEUED` → laptop returns → resumes from `HEAD` offset → verifies SHA-256 → deletes snapshot; `StatFs` low-space rejects snapshot before filling disk; `WAITING_DEST` waits for WSS `accepted`)**
- [ ] **Step 2: Run `gradlew.bat testDebugUnitTest` → verify RED**
- [ ] **Step 3: Implement Room entities/DAO/DB, `StreamingHasher`, `UriSnapshotter`, `TransferEngine`**
- [ ] **Step 4: Run `gradlew.bat testDebugUnitTest` → verify GREEN**
- [ ] **Step 5: Commit**

---

### Task 4: Background Retry, Notifications, Foreground Service & Boot Recovery

**Files:**
- Create: `bg/{TransferNotifications.kt,TransferWorker.kt,TransferForegroundService.kt,NetworkWatcher.kt,BootReceiver.kt,BatteryOptHelper.kt}`
- Modify: `IslandBridgeApp.kt`

- [ ] **Step 1: Create 3 notification channels:** `transfer_progress` (silent ongoing bar with Pause/Cancel), `transfer_completed` (count & size summary), `transfer_failed` (reason + Retry / Open Queue actions).
- [ ] **Step 2: Implement `TransferWorker` (`NetworkType.CONNECTED`, exponential backoff `30s → 2m → 10m → 30m` cap), `TransferForegroundService` (`connectedDevice` FGS complying with Android 15 rules), `NetworkWatcher` (immediate retry trigger on Wi-Fi/hotspot reconnect), `BootReceiver` (reschedules pending Room items), and `BatteryOptHelper` (optional one-tap exemption shortcut).**
- [ ] **Step 3: Build & run unit tests (`gradlew.bat testDebugUnitTest assembleDebug`)**
- [ ] **Step 4: Commit**

---

### Task 5: Jetpack Compose UI — QR Pairing, Queue & Settings

**Files:**
- Create: `ui/{PairingScreen.kt,QueueScreen.kt,SettingsScreen.kt}`, update `ui/MainActivity.kt`

- [ ] **Step 1: `PairingScreen.kt`** — CameraX + ML Kit / ZXing QR scanner parsing `{ hostCandidates, port, pairingPin, certFingerprintSha256, laptopName }` + manual IP/port/PIN fallback + clear TLS fingerprint preview + live connection badge.
- [ ] **Step 2: `QueueScreen.kt`** — Lists `QUEUED`, `WAITING_DEST`, `TRANSFERRING`, `PAUSED`, `COMPLETED`, `FAILED` items with per-file progress, byte counts, snapshot storage footprint readout, **Retry**, **Pause/Cancel**, and **Clear Completed**.
- [ ] **Step 3: `SettingsScreen.kt`** — Active laptop & assigned mirrored edge readout (`Laptop Left → Drag Right edge`), **VPN detected warning banner**, optional **Battery optimization exemption** button, **Edge Strip vertical position & height slider (capped at `<= 200 dp`)** with visual Back-swipe safety zone indicator, and step-by-step **Android 15 *Allow restricted settings* → Enable Accessibility Overlay** guide.
- [ ] **Step 4: Build & verify (`gradlew.bat assembleDebug`)**
- [ ] **Step 5: Commit**

---

### Task 6: Companion Browser (True 2s Hold-to-Drag) & Share Sheet Receiver

**Files:**
- Create: `ui/{HoldToDragModifier.kt,BrowserScreen.kt}`, `share/ShareReceiverActivity.kt`

- [ ] **Step 1: `HoldToDragModifier.kt`** — Detects true **2-second touch-and-hold** (cancelled immediately on normal scroll/drag movement > touch slop!) with subtle haptic tick + animated radial progress ring; once armed, dragging a floating ghost card past the mirrored sending edge lights up the glowing edge rail and releasing enqueues directly into `TransferEngine` (showing immediate *"Queued — waiting for laptop"* if offline).
- [ ] **Step 2: `BrowserScreen.kt`** — Clean tablet-friendly 2-pane/grid view with **Photos & Videos** (`MediaStore` newest first, thumbnails) + **Folders / Files** (`ACTION_OPEN_DOCUMENT_TREE` persistent SAF folder picker + optional `MANAGE_EXTERNAL_STORAGE` full browse shortcut) supporting multi-select and full recursive folder traversal preserving `relativePath`.
- [ ] **Step 3: `ShareReceiverActivity.kt`** — Handles `ACTION_SEND` & `ACTION_SEND_MULTIPLE` directly from **Samsung Gallery** and **Samsung My Files**, resolves display names & sizes, hands off to `TransferEngine` (immediate stream when reachable, `UriSnapshotter` into persistent queue when offline!), shows compact confirmation toast/notification, and finishes cleanly.
- [ ] **Step 4: Build & verify (`gradlew.bat assembleDebug`)**
- [ ] **Step 5: Commit**

---

### Task 7: Gesture-Nav-Safe Glowing Edge Overlay (`TYPE_ACCESSIBILITY_OVERLAY`) & Proxy Activity

**Files:**
- Create: `overlay/{EdgeBandMath.kt,EdgeOverlayService.kt,DragDropProxyActivity.kt}`
- Test: `EdgeBandMathTest.kt`

- [ ] **Step 1: Write failing `EdgeBandMathTest.kt`** — verifies clamping height to `<= 200 dp`, computing pixel bounds for `left`/`right`/`top`/`bottom` mirrored edges, and verifying default vertical band (`centerFraction = 0.30f`) stays strictly above the lower Back-swipe thumb zone.
- [ ] **Step 2: Run `gradlew.bat testDebugUnitTest` → verify RED**
- [ ] **Step 3: Implement `EdgeBandMath.kt`, `EdgeOverlayService.kt`, and `DragDropProxyActivity.kt`**
  - `EdgeOverlayService` attaches a thin edge strip via `TYPE_ACCESSIBILITY_OVERLAY` (transparent/subtle during normal use, **never blocking center touches**), applies `View.setSystemGestureExclusionRects(...)` strictly within the `<= 200 dp` band, reacts to `DragEvent.ACTION_DRAG_STARTED` (`DRAG_FLAG_GLOBAL`) by expanding & glowing smoothly along the mirrored sending edge, and on `ACTION_DROP` hands off via `DragDropProxyActivity` (transparent, zero-animation) to call `requestDragAndDropPermissions(event)` and immediately enqueue URIs into `TransferEngine`!
  - Updates sending edge live whenever laptop sends `device:edge-updated` over WSS.
- [ ] **Step 4: Run `gradlew.bat testDebugUnitTest assembleDebug` → verify GREEN**
- [ ] **Step 5: Commit**

---

### Task 8: Final Debug APK Build, `adb` Sideload & Live Galaxy Tab A9 Checklist

- [ ] **Step 1:** Run full `gradlew.bat testDebugUnitTest assembleDebug` and verify APK output at `apps/android/app/build/outputs/apk/debug/app-debug.apk`.
- [ ] **Step 2:** Verify `adb devices` (USB debugging on SM-X115) and install via `adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk`.
- [ ] **Step 3:** Live verification checklist on **Samsung Galaxy Tab A9 (SM-X115, Android 15)**:
  - [ ] Scan QR code from laptop IslandBridge **Devices** tab → pairs silently with pinned TLS (no cert warning!).
  - [ ] Toggle Tab A9 edge (`Left` ↔ `Right`) on laptop → sending edge on tablet switches live!
  - [ ] **Companion Browser:** Hold photo/video/folder for 2s → haptic tick + radial ring → drag to glowing edge → lands in laptop **Drops** tab with ask-each-time destination prompt & directional glow!
  - [ ] **Large file test:** Send the 231 MB+ video (or 1–2 GB file) → constant memory, live progress, pause/disconnect/resume, SHA-256 verified!
  - [ ] **Offline queue test:** Close IslandBridge on laptop → share photo/video from **Samsung Gallery** / **Samsung My Files** → shows `QUEUED` + notification → reopen IslandBridge on laptop → auto-delivers + completion notification!
  - [ ] **Gesture nav + Edge Overlay:** Enable *Allow restricted settings* → turn on IslandBridge Edge Overlay → verify lower-edge Back swipe still works naturally; test dragging a photo/file from **Samsung Gallery** and **Samsung My Files** onto the upper glowing edge strip (document exact single/multi/folder behavior on One UI / Android 15!).
  - [ ] **Hotspot test:** Switch both devices to mobile hotspot → discovery reconnects automatically with pinned TLS intact!
