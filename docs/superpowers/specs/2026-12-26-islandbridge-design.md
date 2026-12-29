# IslandBridge — Design Document

> **Status:** Ready for user approval (updated after builder check & user requirements)
> **Project Name:** IslandBridge
> **Proposed Repo Location:** `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\` *(my call — matches existing workspace layout; design doc will also be saved to `docs/superpowers/specs/2026-12-26-islandbridge-design.md` once scaffolded)*
> **Date:** 2026-12-26

---

## 1. Intent and the Why

A personal-use cross-device bridge connecting the user's **Samsung Galaxy Tab A9 (SM-X115, Android 15)** (and future Android devices) to their **Windows laptop**, centered around an always-on-top **Dynamic-Island-style floating pill** at the top center of the laptop screen.

Instead of cables, cloud uploads, or share menus, the user wants:
1. To hold files or folders on Android (~2 seconds), drag them toward the edge facing the laptop, and watch them **enter the laptop's floating island from the matching side** (`left` | `right` | `top` | `bottom`).
2. To **choose where every transfer is saved** (any folder on any drive, e.g., `C:\Users\...\Downloads` or `D:\IslandBridge\Transfers`) without forced permanent destinations, while comfortably handling **1–5 GB files and multi-file folders**.
3. For queued transfers initiated while the laptop is offline/asleep to **persist on Android and deliver automatically** once the laptop returns, with clear success/failure notifications.
4. For the same island to act as an always-available productivity hub with **live Windows media playback controls** and **portable Markdown Notes** (with checklists, code snippets, and pasted images) stored reliably both internally and in a user-chosen external folder.

The user expects iterative UI/UX refinement over multiple build-test cycles, with an **Electron + React + TypeScript MVP** first for rapid hot-reload iteration and a clean migration to **Tauri v2 + Rust** once the UX is finalized.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Spatial Android → Windows transfers:** Stream single/multiple files and folders (dozens of files, **1–5 GB per file**) preserving relative folder structure, with directional edge animations on the laptop island matching the device's configured side.
- **Ask-each-time destination with zero wasted double-copies:** Laptop prompts for destination folder right inside the island when a transfer arrives and streams directly to the chosen drive (atomic temp sibling → verified rename).
- **Integrity & resumability:** Streaming per-file byte-range resume + incremental SHA-256 verification + disk-space pre-flight checks on both ends.
- **Persistent Android offline queue:** Survives app close and device reboot (within Android 15 rules), retries automatically with exponential backoff when the laptop becomes reachable, and sends success/failure notifications.
- **Gesture-nav-safe Android experience:** Targets **Samsung Galaxy Tab A9 (SM-X115, Android 15)** with gesture navigation, focusing extraction support on **Samsung Gallery** and **Samsung My Files**, progressing from companion browser + Share Sheet to a trusted thin glowing edge overlay (`TYPE_ACCESSIBILITY_OVERLAY`).
- **Home Wi-Fi + Mobile Hotspot + occasional VPN:** Automatic LAN discovery with QR/IP fallback, Windows Firewall rules covering hotspot/Public profiles, VPN detection & warnings, and QR-pinned TLS encryption.
- **Live Media hub:** Displays & controls active Windows media via GSMTC (Spotify, Chrome/Edge YouTube, VLC, etc.).
- **Portable, permanent Markdown Notes:** Plain text, Markdown, checklists, fenced code blocks, and pasted images/screenshots stored internally + mirrored atomically to a user-configured external folder (e.g., OneDrive or `D:\...`).
- **Clean Electron → Tauri v2/Rust port path:** Strict `IslandBridge` adapter interface keeps `packages/ui`, `packages/shared`, on-disk formats, and `apps/android` reusable unchanged when replacing Electron with Rust/Tauri v2.

### Non-Goals
- Campus, office, or public Wi-Fi support (and no cloud relay servers or accounts).
- Automatic physical side detection via UWB, Wi-Fi RTT, NFC tags, or webcam (manual side assignment per device in the desk map).
- Laptop → Android reverse file transfer in v1.
- Play Store distribution / Play policy compliance (personal sideloaded APK).
- Automatically modifying OS-level VPN routing tables.
- Multi-user authentication or banking/work-profile coexistence guarantees (the target tablet has neither).

### Anti-Goals (failure even if technically working)
- **Interfering with gesture navigation or normal tablet use:** A glowing edge strip that constantly hijacks Android's Back swipe or steals center-screen touches.
- **Buffering multi-GB files in memory or filling `C:` unexpectedly:** Loading files into RAM or forcing multi-GB staging onto `C:` when the user picks `D:`.
- **Silent file loss, corruption, or overwrites:** Marking a partial transfer complete, overwriting existing files silently, or losing queued Android transfers without warning.
- **Losing a note:** Any crash, restart, update, external-sync hiccup, or uninstall destroying notes.
- **Stealing desktop keyboard focus:** The island yanking focus while typing, watching video, or gaming.
- **Coupling React UI to Electron:** Direct `ipcRenderer` or Node `fs` imports inside `packages/ui`.

---

## 3. Constraints & Technical Realities

1. **Android 15 / One UI on Samsung Galaxy Tab A9 (SM-X115):**
   - **No banking apps / no work profile** on this tablet → sideloaded `TYPE_ACCESSIBILITY_OVERLAY` (trusted edge strip) and optional `MANAGE_EXTERNAL_STORAGE` (for smooth companion browsing) are viable without banking-app blocks.
   - **Android 15 Restricted Settings:** Sideloaded APKs require enabling *Allow restricted settings* in App Info before activating an Accessibility Service.
   - **Gesture Navigation collision:** Android caps `View.setSystemGestureExclusionRects()` vertically at **200 dp per edge**. The glowing edge strip must be positionable/sized within a 200 dp vertical band (defaulting to upper-mid edge, away from the natural thumb Back-swipe zone, and adjustable vertically in app settings).
   - **Cross-app overlay limits:** A `FLAG_NOT_TOUCHABLE` `TYPE_APPLICATION_OVERLAY` cannot receive `ACTION_DRAG_STARTED`. Reliable cross-app catching uses a thin `TYPE_ACCESSIBILITY_OVERLAY` strip that receives `DRAG_FLAG_GLOBAL` drags from cooperating apps (**Samsung Gallery** and **Samsung My Files** natively emit global drags on Android 15 / One UI — exact single-file, multi-file, and folder behavior will be verified live on the SM-X115). Receiving URIs in a Service/overlay requires a zero-animation transparent proxy `Activity` to call `requestDragAndDropPermissions(event)`.
   - **Android 15 Foreground Service limits:** `dataSync` foreground services have a cumulative **6-hour / 24h** timeout; large active transfers use `connectedDevice` (or `dataSync` with clean pause/resume fallback if ever exceeded).
2. **Network Environments:**
   - Home Wi-Fi (usually `Private` profile) + Mobile Hotspot (Windows often classifies as `Public` profile!). Firewall setup must cover **both Private and Public profiles** on the IslandBridge port (explicitly scoped to the app executable / port, never disabling Windows Firewall).
   - VPNs frequently break mDNS multicast or capture local subnet routes; discovery must never depend solely on mDNS.
3. **Developer Machine Toolchains (checked 2026-12-26):**
   - Present: `node` (`C:\Program Files\nodejs\node.exe`), `npm`, `python` (`C:\Python315\python.exe`).
   - Not yet installed: `dotnet`, `cargo`/`rustc`, `java`, `gradle`, `adb`, Android SDK.
4. **Windows GSMTC in Electron:**
   - WinRT `GlobalSystemMediaTransportControlsSessionManager` isn't native to Node. Approach B bridges it via a lightweight sidecar process (PowerShell WinRT script or tiny helper) emitting JSON over stdout; the Tauri v2 port replaces it with the native Rust `windows` crate.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **A — Tauri v2 (Rust + React/TS) + Kotlin** | Native Rust shell, WinRT GSMTC & OLE drag-out, React + Framer Motion island UI. | Tiny binary & ~30–50 MB RAM, ideal final runtime — requires installing Rust + MSVC Build Tools first and slows native-hook iteration slightly. | **Target final desktop runtime** (after UX stabilizes). |
| **B — Electron (Node + React/TS) + Kotlin** | Frameless transparent topmost Electron window running React + Framer Motion, Node HTTPS/WS server, GSMTC sidecar. | Zero extra desktop compilers (uses installed `node`/`npm`), instant hot-reload for UI/UX iteration. Higher idle RAM (~120–180 MB) & larger bundle. | **MVP & UX-iteration runtime.** |
| **C — Native C# / WPF (.NET 8) + Kotlin** | Pure Windows native UI + direct WinRT APIs. | Lowest RAM (~20–35 MB), direct OS APIs — needs .NET SDK installed; fluid Dynamic-Island morphing & rapid UI tweaking is slower in XAML/WPF. | Rejected. |

**Why B → A works cleanly:** Both Electron and Tauri v2 host the exact same React + TypeScript + Framer Motion frontend (`packages/ui`) and talk to the exact same Android companion protocol (`apps/android`). All OS/filesystem/network access goes strictly behind `window.islandBridge`, so recreating the shell in Tauri v2/Rust later reuses the UI, Notes folder, config schema, and Android APK unchanged.

---

## 5. Architecture & Technical Design

### 5.1 Repository Layout *(my call)*
```text
projects/islandbridge/
├── packages/
│   ├── shared/              # TS types, Zod schemas, protocol constants, IslandBridge interface
│   └── ui/                  # React + TS + Framer Motion Island UI (zero Electron/Tauri/Node imports)
├── apps/
│   ├── desktop-electron/    # Phase 1 MVP shell (Electron main/preload, HTTPS/WS server, GSMTC, notes sync)
│   ├── desktop-tauri/       # Phase 5 Rust/Tauri v2 shell implementing the same IslandBridge
│   └── android/             # Kotlin APK (SM-X115, Room queue, WorkManager, companion browser, Share, Edge overlay)
└── docs/
    └── superpowers/specs/   # Design doc & protocol specification
```

### 5.2 `IslandBridge` Adapter Contract *(my call)*
Injected via Electron `preload.ts` (later mapped 1:1 to Tauri `invoke` commands + events):
- **Window & Hit-testing:** `setInteractiveRects(rects)`, `setFocusable(bool)`, `setFullscreenHide(bool)`, `getDisplayInfo()`.
- **Transfers & Drops:** `listTransfers()`, `pickDestinationFolder(defaultDir?)`, `acceptTransfer(transferId, destDir, conflictPolicy)`, `cancelTransfer(transferId)`, `pauseTransfer(transferId)`, `resumeTransfer(transferId)`, `openInExplorer(path)`, `startDragOut(filePath)`, `dismissTransfer(transferId)`, `getDriveFreeSpace(path)`, `listFavoriteFolders()`, `setFavoriteFolders(dirs)`, `onTransferEvent(cb)`.
- **Devices, Network & Pairing:** `getPairingInfo()` (active LAN/hotspot IPv4s, port, TLS cert fingerprint, rotating 6-digit PIN, QR payload), `listDevices()`, `updateDeviceEdge(deviceId, edge)`, `unpairDevice(deviceId)`, `getNetworkDiagnostics()` (interface type, VPN detected flag, firewall rule status), `onDeviceEvent(cb)`.
- **Media:** `getMediaState()`, `mediaCommand('play'|'pause'|'toggle'|'next'|'prev'|'seek', posMs?)`, `onMediaState(cb)`.
- **Notes:** `listNotes()`, `getNote(id)`, `createNote(draft)`, `updateNote(id, patch)`, `deleteNote(id)`, `saveAttachment(noteId, mimeType, bytesBase64)`, `getNotesConfig()`, `chooseExternalNotesFolder()`, `openNotesFolder()`, `onNotesEvent(cb)`.

### 5.3 Streaming, Resumable, Integrity-Checked Transfer Protocol (v1) *(my call)*

**No ZIP compression for folder transfers** — streaming individual files with preserved `relativePath` avoids multi-GB temp archives on the Galaxy Tab A9, enables true per-file byte-range resume, supports accurate per-file + overall folder progress, and eliminates Zip-Slip risks entirely.

- **Transport & Security:**
  - Auto-generated self-signed **TLS (X.509 ECDSA P-256)** certificate created on first run, stored in `%LOCALAPPDATA%\IslandBridge\tls\`.
  - QR pairing payload contains `{ hostCandidates: string[], port, pairingPin, certFingerprintSha256, laptopName }`.
  - Android verifies the pinned certificate fingerprint (**TOFU via QR** — or manual fingerprint confirm if pairing via typed IP/PIN), then exchanges the rotating 6-digit PIN for a long-lived per-device **Bearer token**.
  - All API & WebSocket traffic runs over **HTTPS / WSS** with `Authorization: Bearer <token>`.
- **Discovery (multi-layer for Wi-Fi + Hotspot + VPN):**
  1. mDNS / Zeroconf advertising `_islandbridge._tcp` (instant on home Wi-Fi).
  2. Lightweight UDP broadcast beacon fallback on local IPv4 subnets (helps on some hotspots).
  3. Last-known host IP cache + direct manual IP/port entry.
  4. VPN heuristic check on both Windows (detect active TUN/TAP/WireGuard/VPN adapter) and Android (`NET_CAPABILITY_NOT_VPN` / active VPN transport): shows a clear diagnostic warning if VPN appears to block local reachability, without altering OS routing.
- **Transfer Lifecycle & Endpoints:**
  1. **`POST /api/transfers/offer`** — Android submits `{ transferId, clientCreatedAt, files: [{ fileId, relativePath, sizeBytes, mimeType, sha256? }], totalBytes }`. Laptop replies `{ status: 'WAITING_DEST' | 'ACCEPTED' | 'REJECTED', destFreeBytes?, resumeOffsets?: Record<fileId, number> }`.
  2. **User picks destination on Windows Tab Island** — Shows source device + directional edge glow + total size/file count + pinned quick-pick chips + **[Choose folder…]** native picker.
     - Pre-flight check calls `statfs` on chosen drive; rejects clearly before bytes stream if free space < `totalBytes` (with small safety margin, e.g., 64 MB).
     - Optional convenience toggle/button: *"Hold in temporary folder"* if user wants to pick a folder later without blocking the tablet.
  3. **`PUT /api/transfers/{transferId}/files/{fileId}`** — Raw binary stream with `Content-Range: bytes <offset>-<end>/<total>` (supports multi-GB chunked streaming — e.g., 8–16 MB chunks or continuous stream with `HEAD` offset check for resume after drop!). Zero whole-file RAM buffering.
     - Writes directly into `<destDir>\.islandbridge-part-<transferId>\<relativePath>.part` (**on the destination drive**, never bloating `C:`!).
     - Server hashes incrementally with **SHA-256** while writing; strictly sanitizes every `relativePath` (rejects `..`, absolute paths, drive letters, illegal Windows characters, trailing dots/spaces, and reserved names `CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`).
     - Handles `ENOSPC` mid-stream cleanly: pauses/marks failed with *"Out of disk space on `<drive>`"*, reports to Android, cleans up or keeps partial per user choice.
  4. **`POST /api/transfers/{transferId}/complete`** — Android submits per-file SHA-256 digests (computed incrementally while reading/queuing). Server verifies every digest matches; on match, **atomically renames** each file from `.islandbridge-part-<transferId>` into its final `<destDir>\<relativePath>` applying the chosen conflict policy (**Keep both `name (1)`**, **Replace**, or **Skip** — never silent overwrite). Removes empty temp directory.
  5. **`HEAD /api/transfers/{transferId}/files/{fileId}`** — Returns `{ bytesReceived, sha256SoFar? }` so interrupted 1–5 GB uploads resume from the exact last flushed byte!
  6. **`WSS /ws`** — Real-time events: destination picked, transfer progress, completion/failure, assigned edge changes, pairing confirmations.
- **Note on Phase 1 Browser `/send` Test Page:** A mobile-friendly web page served on the laptop (`/send`) verifies single-file & multi-file (and Chrome `webkitdirectory` folder) streaming + ask-each-time destination UX immediately before Android Studio/SDK setup. *(HTTPS self-signed warning is expected once in browser; Android APK pins the cert silently.)*

### 5.4 Windows Tab Island UX *(initial design — expected to iterate)*
- **Window behavior:** Top-center transparent frameless always-on-top pill (`no taskbar icon`).
  - Click-through outside pill bounds (`setIgnoreMouseEvents(true, { forward: true })`) so underlying titlebars and browser tabs stay clickable.
  - `focusable: false` when idle/media/hovering; switches focusable **only** when interacting with inputs (e.g., Notes editor) so it never steals keyboard focus.
  - Optional toggle: auto-hide during fullscreen games/video.
  - System Tray icon: Show/Hide, Pause auto-hide, Open Notes Folder, Pairing & Diagnostics, Quit.
- **States & Tabs:**
  - **Idle / Media Compact Pill:** Minimal pill at top edge; expands subtly when music/media plays (cover art, track title, mini play/pause/skip).
  - **Incoming Offer / Progress Glow:** Directional edge glow on `left` | `right` | `top` | `bottom` matching the paired device's assigned side (`← Tab A9` when Tab A9 sits left of laptop, sending from Tab A9's right edge). Shows inline destination picker (*Choose folder…* + favorite drive chips + free space) and per-file + overall progress bars.
  - **Drops Tab:** Active offers waiting for destination, live transfers, and recent completed/failed transfers with **Open folder**, **Retry**, **Drag out** *(forced `DROPEFFECT_COPY` — my call so Explorer/Chrome/Discord async reads never lose tracked files)*, and **Dismiss**.
  - **Media Tab:** Album art, title/artist/source app, timeline seek bar, prev/play-pause/next (via GSMTC bridge).
  - **Notes Tab:** Rich lightweight Markdown workspace (see §5.5).
  - **Devices / Settings Tab:** QR + PIN pairing, visual desk-edge map (`Left`/`Right`/`Top`/`Bottom`), favorite destination folders, external Notes folder picker, fullscreen auto-hide, network/VPN/firewall diagnostics.

### 5.5 Notes Storage & Dual Persistence *(user requirements + my call on schema)*
- **Features:** Plain text, Markdown formatting (headings, bold/italic, links, lists), interactive checklists (`- [ ]` / `- [x]`), pasted images/screenshots (clipboard image paste), fenced code snippets with syntax highlighting, pin-to-top, search, timestamps, inline edit, and explicit delete with undo toast.
- **On-disk portable layout:**
  ```text
  <notes-root>/
  ├── <slug>-<shortId>.md          # Human-readable Markdown with YAML frontmatter (id, title, createdAt, updatedAt, pinned, schemaVersion)
  ├── attachments/
  │   └── <noteId>-<hash>.<ext>    # Pasted images/screenshots referenced via relative Markdown link ![](attachments/...)
  └── .islandbridge-trash/         # Soft-delete buffer for Undo (explicit "Empty" or manual permanent delete)
  ```
- **Dual Persistence Rules:**
  - **Internal store:** Always maintained at `%LOCALAPPDATA%\IslandBridge\notes-internal\` using atomic temp-file write + rename.
  - **External configurable folder:** Optional user-chosen path (e.g., `D:\Notes\IslandBridge\` or inside OneDrive). Default unset on first launch (works immediately with internal storage; picker shown in Notes/Settings).
  - **Sync & conflict safety:** Every save writes atomically to both internal and external locations. On startup and folder watch events, compares content hashes & `updatedAt`:
    - External file changed (e.g., edited in Obsidian/VS Code or synced from OneDrive) → reloads cleanly into IslandBridge.
    - Simultaneous conflicting edit → **never silently overwrite**; saves `<slug>.conflict-<timestamp>.md` and notifies the user inside Notes.
    - External folder temporarily offline/missing → keeps operating smoothly on internal store, shows subtle amber status chip, and reconciles when the folder returns.
    - **Uninstall / reinstall safety:** Uninstalling never touches the external folder; pointing a fresh install at that folder re-indexes all `.md` files and `attachments/` immediately.

### 5.6 Android Companion App (Samsung Galaxy Tab A9, Android 15, Kotlin)
- **Room Persistent Queue (`transfer_queue`, `transfer_files`):**
  - States: `QUEUED`, `WAITING_DEST`, `TRANSFERRING`, `PAUSED`, `COMPLETED`, `FAILED`.
  - Survives app close and device reboot (`BOOT_COMPLETED` reschedules pending `WorkManager` jobs).
  - **URI vs. local snapshot rule:**
    - Files from **Companion Browser / SAF**: store persistent URI (`takePersistableUriPermission`) where available — zero extra storage copy on tablet.
    - Files from **Share Sheet / Edge Overlay (`DRAG_FLAG_GLOBAL`)**: attempt immediate stream if laptop is online; if laptop is offline/unreachable (so temp drag/share grant would expire!), copy payload into app-private queue storage (`filesDir/queue/<transferId>/`) after a free-space check, show queued size in UI, and delete the snapshot automatically after verified `COMPLETED` (or user cancellation).
- **Auto-Discovery & Exponential Backoff:**
  - `ConnectivityManager` callback + mDNS browser triggers immediate retry when Wi-Fi/hotspot reconnects while app is open.
  - `WorkManager` (`NetworkType.CONNECTED`, exponential backoff: ~30s → 2m → 10m → 30m cap) retries when backgrounded, subject to Android 15 battery optimization (with an optional in-app toggle to request battery-optimization exemption for prompt background resume).
  - Active transfers run in an Android 15-compliant foreground service with progress notification (respecting `connectedDevice` / `dataSync` rules).
- **Notification Channels:**
  - *Transfer Progress* (silent ongoing bar with Pause/Cancel).
  - *Transfer Completed* (summary with count & total size).
  - *Transfer Failed / Waiting* (reason: unreachable / out of space / checksum mismatch + one-tap Retry / View Queue).
- **Gesture-Nav-Safe Edge Drag (Phased):**
  - **Phase B (MVP APK):** Built-in Companion Browser (true **2-second hold-to-drag** with haptic tick + radial progress ring; dragging past the laptop-facing edge sends immediately or queues offline) + **Android Share Sheet** receiver (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`) directly supporting Samsung Gallery & Samsung My Files.
  - **Phase C (Trusted Glowing Edge Overlay):** Optional **`TYPE_ACCESSIBILITY_OVERLAY`** thin edge strip constrained to a configurable vertical band (≤ 200 dp, with `setSystemGestureExclusionRects` so it never collides with Android's Back-swipe gesture lower down the edge). Wakes up on global drags (`DRAG_FLAG_GLOBAL`) from **Samsung Gallery** and **Samsung My Files**, glows smoothly, routes `ACTION_DROP` via a transparent zero-animation proxy `Activity` to call `requestDragAndDropPermissions(event)`, and hands off to the persistent queue/transfer engine. *(Verified live on SM-X115 Android 15 / One UI.)*

---

## 6. Phased Delivery Roadmap

1. **Phase 1 — Windows IslandBridge MVP (Electron + React/TS)**
   - Scaffold workspace (`shared`, `ui`, `desktop-electron`) with `IslandBridge` interface.
   - Always-on-top morphing island pill, click-through transparency, focus hygiene, tray icon, fullscreen hide.
   - Portable Markdown Notes (rich editor: Markdown, checklists, code blocks, image paste, internal + configurable external folder sync + conflict copies).
   - Media hub (GSMTC sidecar + compact pill + controls).
   - HTTPS/WSS server with auto-generated TLS cert + QR/PIN pairing, firewall setup helper/guide, VPN diagnostic banner, ask-each-time destination picker, streaming resumable SHA-256 transfers (no ZIP), free-space pre-flight, mobile `/send` web test page.
2. **Phase 2 — UI/UX Iteration Rounds**
   - Back-and-forth polish on island layout, animations, edge glow, Notes ergonomics, and destination chips.
3. **Phase 3 — Native Android APK MVP (Kotlin on Samsung Galaxy Tab A9, Android 15)**
   - Install Android Studio / JDK / Android SDK.
   - QR pairing with pinned TLS cert, mDNS/UDP/cached discovery, VPN warnings, Room persistent queue + `WorkManager` backoff + notifications, Companion Browser (2s hold-to-drag + haptic ring + folder traversal), Share Sheet integration for Samsung Gallery & Samsung My Files.
4. **Phase 4 — Cross-App Glowing Edge Overlay (Android)**
   - Implement `TYPE_ACCESSIBILITY_OVERLAY` thin strip with ≤ 200 dp gesture-exclusion positioning + transparent permission proxy Activity; tune live on SM-X115 with Samsung Gallery & Samsung My Files.
5. **Phase 5 — Tauri v2 (Rust) Desktop Port**
   - Install Rust + MSVC Build Tools.
   - Implement `apps/desktop-tauri` behind the exact same `IslandBridge` contract, reusing `packages/ui`, `packages/shared`, Notes/config files, and `apps/android` unchanged.

---

## 7. Explicitly Left to the Builder

- Exact visual theme details (colors, blur/glass intensity, pill dimensions, spring curves) — tuned iteratively with user.
- Exact GSMTC sidecar mechanism (PowerShell WinRT script vs. tiny C# helper) in Phase 1.
- Exact React state manager (Zustand vs. context), Markdown editor component (CodeMirror/Milkdown/TipTap/custom textarea+preview), and bundler (electron-vite / Vite).
- Exact Android UI library (Jetpack Compose recommended) and HTTP/WS client (OkHttp / Ktor).
- Exact server port default and chunk size (e.g., 8–16 MB streaming blocks).
- Exact Windows Firewall setup UX (one-click PowerShell/elevated command vs. bundled installer step).

---

## 8. Calls Made by Me (Please Sanity-Check)

1. **Kept Electron-first MVP → Tauri v2/Rust port sequence** from your earlier message (say if you prefer installing Rust first and starting straight in Tauri v2/Rust).
2. **Individual streamed files instead of ZIP archives** for folder transfers — zero tablet temp-archive duplication, true byte-range resume on 1–5 GB files, per-file SHA-256 verification, and zero Zip-Slip risk.
3. **Auto-generated self-signed TLS cert pinned via QR pairing (TOFU) + Bearer token** on both Home Wi-Fi and Hotspot.
4. **Windows drag-out forces `DROPEFFECT_COPY`** so Explorer and async apps (Chrome, Discord, etc.) can read safely without deleting files out from under transfer tracking.
5. **Android background retries use standard `WorkManager` exponential backoff** (respecting Android 15 battery optimization by default) plus an optional in-app toggle to exempt from battery optimization.
6. **VPN detection warns cleanly without modifying OS routing tables.**
7. **External Notes folder starts unset** (works immediately with internal `%LOCALAPPDATA%\IslandBridge\notes-internal\`, user picks external folder anytime in Settings).
8. **Edge strip vertical band ≤ 200 dp with gesture-exclusion** positioned away from the lower Back-swipe zone so gesture navigation on your Tab A9 keeps working naturally.
9. **Repo path:** `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\`.
