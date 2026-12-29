# IslandBridge — Windows MVP (Phase 1)

Always-on-top Dynamic-Island-style floating pill for Windows that receives streaming, resumable, SHA-256-verified files and folders over local HTTPS/WSS from Android devices (starting with the Samsung Galaxy Tab A9 browser `/send` page), plus live Windows media controls (GSMTC) and dual-persisted Markdown Notes.

## Quick Start

Install dependencies once from the repo root (if not already installed):

```powershell
npm install
```

### Run in Development (Hot Reload)

```powershell
npm run dev --workspace=@islandbridge/desktop-electron
```

### Build & Verify

```powershell
# Run full unit + integration + end-to-end test suite
npx vitest run

# Type-check all workspaces
npm run typecheck

# Build the Electron app (main, preload, renderer -> apps/desktop-electron/out)
npm run build --workspace=@islandbridge/desktop-electron

# Build all workspaces
npm run build
```

All app state (config, self-signed TLS cert, transfer manifest, and internal notes) is stored under `%LOCALAPPDATA%\IslandBridge\`.

## Windows Firewall Setup (Wi-Fi + Mobile Hotspot)

Windows often classifies a phone/laptop Mobile Hotspot as a **Public** network profile and home Wi-Fi as **Private**. Allow inbound TCP port `47821` on both profiles from an **elevated (Administrator) PowerShell** window:

```powershell
netsh advfirewall firewall add rule name="IslandBridge LAN (TCP 47821)" dir=in action=allow protocol=TCP localport=47821 profile=private,public
```

To remove the rule later:

```powershell
netsh advfirewall firewall delete rule name="IslandBridge LAN (TCP 47821)"
```

> If a VPN adapter is active (WireGuard, Tailscale, OpenVPN, etc.), enable LAN bypass / split tunneling for local traffic, or connect over Windows Mobile Hotspot using the direct IP shown in the **Devices / Settings** tab.

## Testing from Samsung Galaxy Tab A9 (`/send`)

1. Launch IslandBridge on Windows and open the **Devices / Settings** tab.
2. Note the laptop IPv4 address and the rotating 6-digit pairing PIN. (The QR code carries the JSON pairing payload — `hostCandidates`, `port`, `pairingPin`, `certFingerprintSha256`, and `laptopName` — for the native Android app; for browser testing, open `https://<laptop-ip>:47821/send` directly.)
3. On the Galaxy Tab A9 (connected to the same home Wi-Fi or Windows Mobile Hotspot), open Chrome/Samsung Internet and navigate to:

   ```text
   https://<laptop-ip>:47821/send
   ```

4. **Expected TLS warning (browser only):** Accept the self-signed certificate warning once (`Advanced` → `Proceed`). The planned native Android APK pins the ECDSA P-256 certificate SHA-256 fingerprint from the pairing QR silently (TOFU) without browser warnings.
5. Enter the 6-digit PIN to pair the tablet and receive a per-device Bearer token.
6. Select single/multiple files or a folder (`webkitdirectory` in Chromium browsers) and tap **Send**:
   - Accept the incoming offer on the Windows island pill by choosing a destination folder (or favorite drive chip) and conflict policy (`Keep both`, `Replace`, or `Skip`).
   - Files stream directly to `<destDir>\.islandbridge-part-<transferId>\` on the target drive, verify SHA-256 digests, and atomically move into place with zero `.part` leftovers.

## Architecture & Tauri v2 / Rust Migration Boundary

```text
packages/
  shared/            # Protocol constants, Zod schemas, path sanitizer, IslandBridge interface
  ui/                # React + Framer Motion Tab Island UI (zero Electron/Node/Tauri imports)
apps/
  desktop-electron/  # Phase 1 MVP shell (Electron main/preload, HTTPS/WSS server, GSMTC sidecar, Notes sync)
  desktop-tauri/     # Planned Phase 5 Rust/Tauri v2 shell implementing the same IslandBridge
```

- All OS, filesystem, dialog, media, tray, and network operations go strictly through the `IslandBridge` interface (`packages/shared/src/bridge.ts`), injected at runtime as `window.islandBridge` by `apps/desktop-electron/src/preload/index.ts`.
- `packages/ui/test/no-node-imports.test.ts` enforces zero `electron`, `node:*`, `fs`, `path`, or `@tauri-apps/*` imports inside `packages/ui/src`.
- Swapping in `apps/desktop-tauri` maps each `IslandBridge` method and event listener 1:1 to Tauri `invoke` commands and events while reusing `packages/ui`, `packages/shared`, the external Markdown Notes folder layout, and the LAN protocol unchanged.

## Live Windows Smoke-Check Checklist

- [ ] **Window & Click-Through:** Pill sits top-center, always-on-top, with no taskbar button; clicking outside the pill passes straight through to underlying browser tabs/titlebars.
- [ ] **Tray Icon:** System tray icon toggles Show/Hide, pauses fullscreen auto-hide, opens the Notes folder, rotates the pairing PIN, and quits cleanly.
- [ ] **Focus Hygiene:** Hovering media/transfers does not steal keyboard focus; opening the Notes editor enables typing cleanly and returns to non-focusable mode when collapsed/unfocused.
- [ ] **Fullscreen Auto-Hide:** Toggling fullscreen auto-hide hides the pill during a fullscreen video/game and restores it on exit (unless paused from the tray).
- [ ] **Media Hub (GSMTC):** Active playback in Spotify, Chrome/Edge, or VLC updates track info/art and responds to play/pause, next/prev, and seek.
- [ ] **LAN Transfer & Resume:** Firewall rule allows Galaxy Tab A9 `/send` over both home Wi-Fi and Mobile Hotspot; incoming glow matches the device's configured edge; destination picker shows free space; multi-file folder preserves hierarchy and cleans up `.islandbridge-part-*`.
- [ ] **Drag-Out Copy Safety:** Dragging a completed transfer from **Drops** into Explorer or Discord copies the file (`DROPEFFECT_COPY`) without deleting or moving the source file.
- [ ] **Notes Dual Persistence & Recovery:** Creating a note with a checklist, code block, and pasted PNG writes both internal (`%LOCALAPPDATA%\IslandBridge\notes-internal\`) and external folders; external edits reload (or emit `.conflict-*.md` on concurrent edits); uninstalling or wiping internal storage and re-pointing at the external folder restores notes and images cleanly.
