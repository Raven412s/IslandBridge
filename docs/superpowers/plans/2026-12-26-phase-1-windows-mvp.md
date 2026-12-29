# IslandBridge Phase 1 (Windows MVP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the working Windows **IslandBridge** MVP (`apps/desktop-electron` + `packages/shared` + `packages/ui`) featuring an always-on-top morphing Dynamic-Island pill, live GSMTC media controls, dual-persisted portable Markdown Notes, QR-pinned HTTPS/WSS LAN server, ask-each-time streaming resumable 1–5 GB transfers, and a mobile `/send` web test page — decoupled behind `IslandBridge` so a future Tauri v2/Rust shell swaps in cleanly.

**Architecture:** npm workspaces monorepo at `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\`. All OS, filesystem, WinRT media, and LAN server code stays inside `apps/desktop-electron`; `packages/ui` is pure React + TypeScript + Framer Motion talking solely through `window.islandBridge` (typed in `packages/shared`).

**Tech Stack:** Node.js + npm workspaces, TypeScript 5, Electron (latest stable), React 18/19, Vite, electron-vite, Framer Motion, Tailwind CSS, Vitest, Zod, `ws`, `@peculiar/x509`, `qrcode`, `bonjour-service`, `gray-matter`, PowerShell WinRT (GSMTC).

**Spec:** [islandbridge-design.md](file:///C:/Users/Ashutosh%20Sharan/.gemini/antigravity/brain/5957b772-6bd4-4ec0-bb20-24c4cbb65110/islandbridge-design.md) *(mirrored to `docs/superpowers/specs/2026-12-26-islandbridge-design.md` inside the repo during Task 1)*

> **Multi-Subsystem Scope Note:** The approved spec spans 3 independently shippable subsystems. This plan covers **Phase 1 (Windows IslandBridge MVP)** only, which produces a complete runnable desktop app testable from the Galaxy Tab A9 browser via `/send`. Separate plans will follow when ready:
> - **Plan 2 (Phases 3–4):** Native Android Kotlin APK (`apps/android`) on Samsung Galaxy Tab A9 (Android 15) — Room queue, `WorkManager` backoff, Companion Browser 2s hold-to-drag, Share Sheet, `TYPE_ACCESSIBILITY_OVERLAY` glowing edge strip.
> - **Plan 3 (Phase 5):** Tauri v2 + Rust desktop port (`apps/desktop-tauri`) implementing the identical `IslandBridge` contract.

## Global Constraints

- Target repo path: `d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\`.
- Zero Electron, Node (`node:*`, `fs`, `path`, `electron`), or Tauri imports inside `packages/ui` or `packages/shared`.
- Portable data root on Windows: `%LOCALAPPDATA%\IslandBridge\` (`config.json`, `tls\`, `notes-internal\`, `transfers.json`).
- Transfers must support **1–5 GB individual files** and folders with dozens of files: **no whole-file RAM buffering**, **no ZIP packaging**, direct streaming to `<destDir>\.islandbridge-part-<transferId>\<relativePath>.part`, byte-range resume (`Content-Range` + `HEAD`), incremental SHA-256 verification, and 64 MB free-space pre-flight margin.
- Destination is **ask-each-time** (never forced onto `C:` or a permanent directory). Conflict policies: `keep_both`, `replace`, `skip` — never silent overwrite.
- Notes format: human-readable `.md` with YAML frontmatter (`id`, `title`, `createdAt`, `updatedAt`, `pinned`, `schemaVersion`), adjacent `attachments/<noteId>-<hash>.<ext>`, soft-delete `.islandbridge-trash/`. Dual persistence (internal + user-configurable external folder). Never silently overwrite concurrent external edits — write `<slug>.conflict-<timestamp>.md`.
- Security: Auto-generated stable self-signed ECDSA P-256 TLS cert pinned by SHA-256 fingerprint in QR payload (TOFU) + rotating 6-digit PIN + per-device Bearer token on all transfer/control routes. Cover both Private and Public Windows Firewall profiles for hotspot support.
- Drag-out on Windows forces copy semantics (`DROPEFFECT_COPY` — never remove tracked files via Explorer move).
- Island window: top-center, transparent, frameless, always-on-top, no taskbar icon, click-through outside pill rects, `focusable: false` except while editing Notes/inputs, optional fullscreen auto-hide toggle.
- Shell syntax in all commands: Windows PowerShell 5.1 (use `;`, never `&&` or `||`).

## Review Focus

1. **Overlapping/retried chunk writes on resume (`PUT /api/transfers/:tid/files/:fid`):** If a client retries from an offset `< bytesReceived` after a dropped ACK, the server must safely seek/truncate to the offset and recompute or re-sync the incremental SHA-256 rather than double-appending bytes and corrupting a multi-GB file. *(Test added in Task 4.)*
2. **Windows path edge cases (Unicode/emoji, case-insensitive collisions, reserved names, trailing dots/spaces):** `CON.txt`, `nul`, `dir/file. `, `../../evil`, `C:\abs`, and `Photo.jpg` vs `photo.jpg` in the same folder must be rejected or disambiguated cleanly. *(Test added in Task 1.)*
3. **Concurrent offline Notes edits (internal vs. external OneDrive/editor):** Both sides modified while external folder was offline must produce a `.conflict-<timestamp>.md` copy and preserve **both** note bodies without losing data. *(Test added in Task 3.)*
4. **Unauthenticated LAN requests & pairing PIN brute-force:** Missing/invalid Bearer tokens on `/api/transfers/*` and `/ws` must return `401` / close `4401`; repeated wrong PINs on `POST /api/pair` must hit a cooldown (`429`). *(Test added in Task 5.)*
5. **Malformed or crashing GSMTC PowerShell sidecar output:** Non-ASCII track titles, missing album art, garbage stdout lines, or sudden sidecar exit must never crash the Electron main process; bridge recovers with bounded restart backoff. *(Test added in Task 6.)*

---

## File Structure

```text
d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge\
├── package.json                                  # npm workspaces + root scripts
├── tsconfig.base.json                            # shared strict TS compiler options
├── vitest.config.ts                              # unit + integration test runner
├── docs/superpowers/
│   ├── specs/2026-12-26-islandbridge-design.md   # approved spec mirror
│   └── plans/2026-12-26-phase-1-windows-mvp.md   # this plan mirror
├── packages/
│   ├── shared/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts                          # barrel export
│   │       ├── types.ts                          # domain types & constants
│   │       ├── schemas.ts                        # Zod validation schemas for wire + disk
│   │       ├── path-sanitize.ts                  # strict Windows relativePath sanitizer
│   │       └── bridge.ts                         # IslandBridge adapter interface
│   └── ui/
│       ├── package.json
│       ├── tsconfig.json
│       ├── src/
│       │   ├── index.ts                          # exports <IslandApp />
│       │   ├── styles/island.css                 # theme variables & glass styling
│       │   ├── hooks/
│       │   │   ├── useIslandBridge.ts            # subscribes to window.islandBridge
│       │   │   └── useInteractiveRects.ts        # ResizeObserver -> setInteractiveRects
│       │   └── components/
│       │       ├── IslandApp.tsx                 # root shell, state machine & tabs
│       │       ├── EdgeGlow.tsx                  # directional edge glow indicator
│       │       ├── CompactPill.tsx               # idle / mini media / progress pill
│       │       ├── TransferOfferCard.tsx         # inline ask-each-time destination prompt
│       │       ├── DropsTab.tsx                  # offers, active progress, completed/failed, drag-out
│       │       ├── MediaTab.tsx                  # GSMTC art, title/artist, seek, controls
│       │       ├── NotesTab.tsx                  # list + pin + search + undo trash + editor host
│       │       ├── MarkdownNoteEditor.tsx        # Markdown, checklists, code blocks, image paste
│       │       └── DevicesSettingsTab.tsx        # QR/PIN pairing, edge map, favorites, notes folder, VPN/firewall
│       └── test/
│           ├── no-node-imports.test.ts           # static guard against electron/node/tauri imports
│           └── island-app.test.tsx               # mock IslandBridge UI interaction tests
└── apps/
    └── desktop-electron/
        ├── package.json
        ├── electron.vite.config.ts
        ├── tsconfig.json
        ├── resources/
        │   ├── gsmtc-bridge.ps1                  # WinRT GSMTC stdin/stdout JSON bridge
        │   └── icon.png                          # tray & drag fallback icon
        ├── src/
        │   ├── main/
        │   │   ├── index.ts                      # app bootstrap, single-instance lock, lifecycle
        │   │   ├── atomic-file.ts                # temp-write + fsync + rename helper
        │   │   ├── paths.ts                      # %LOCALAPPDATA%\IslandBridge path resolution
        │   │   ├── config-store.ts               # devices, edge map, favorites, settings, tokens
        │   │   ├── tls-manager.ts                # stable ECDSA P-256 self-signed cert + fingerprint
        │   │   ├── network-diagnostics.ts        # LAN/hotspot IPv4s, VPN detect, firewall rule cmd
        │   │   ├── frontmatter.ts                # Markdown YAML frontmatter parse/serialize
        │   │   ├── notes-store.ts                # dual internal/external Markdown + attachments + conflicts
        │   │   ├── transfer-manager.ts           # offer, pre-flight, Content-Range stream, SHA-256, finalize
        │   │   ├── lan-server.ts                 # HTTPS + WSS API + Bearer auth + PIN rate limit
        │   │   ├── discovery.ts                  # mDNS _islandbridge._tcp + UDP beacon
        │   │   ├── send-page.ts                  # responsive mobile /send web sender HTML/JS
        │   │   ├── media-bridge.ts               # PowerShell GSMTC child process supervisor
        │   │   ├── window-manager.ts             # topmost transparent pill, click-through, focus, fullscreen hide
        │   │   ├── tray-manager.ts               # tray menu & actions
        │   │   ├── drag-out.ts                   # copy-safe native startDrag wrapper
        │   │   └── ipc-handlers.ts               # wires IslandBridge methods to Electron IPC
        │   ├── preload/
        │   │   └── index.ts                      # contextBridge exposes window.islandBridge
        │   └── renderer/
        │       ├── index.html
        │       └── main.tsx                      # mounts <IslandApp /> from @islandbridge/ui
        └── test/
            ├── config-store.test.ts
            ├── tls-manager.test.ts
            ├── network-diagnostics.test.ts
            ├── notes-store.test.ts
            ├── transfer-manager.test.ts
            ├── lan-server.test.ts
            ├── media-bridge.test.ts
            └── drag-out.test.ts
```

---

### Task 1: Workspace Scaffold, Spec Mirror & `packages/shared` Contracts

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`
- Create: `docs/superpowers/specs/2026-12-26-islandbridge-design.md`, `docs/superpowers/plans/2026-12-26-phase-1-windows-mvp.md`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`, `packages/shared/src/path-sanitize.ts`, `packages/shared/src/bridge.ts`
- Test: `packages/shared/test/path-sanitize.test.ts`

**Interfaces:**
- Produces (`@islandbridge/shared`):
  - Types: `DeviceEdge = 'left' | 'right' | 'top' | 'bottom'`, `ConflictPolicy = 'keep_both' | 'replace' | 'skip'`, `TransferStatus = 'WAITING_DEST' | 'ACCEPTED' | 'TRANSFERRING' | 'PAUSED' | 'VERIFYING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'`, `PairedDevice`, `TransferFileMeta`, `TransferRecord`, `TransferEvent`, `MediaState`, `MediaCommand`, `NoteSummary`, `NoteDocument`, `NotesConfig`, `NotesEvent`, `PairingInfo`, `NetworkDiagnostics`, `InteractiveRect`, `DisplayInfo`, `TransferOfferRequest`, `TransferOfferResponse`, `TransferCompleteRequest`.
  - Constants: `DEFAULT_PORT = 47821`, `MIN_FREE_SPACE_MARGIN_BYTES = 64 * 1024 * 1024`, `PROTOCOL_VERSION = 1`, `SCHEMA_VERSION = 1`.
  - `PathValidationError extends Error`
  - `sanitizeRelativePath(input: string): string` (returns normalized forward-slash relative path for wire/manifest or throws `PathValidationError`).
  - `toWindowsRelativePath(sanitizedRel: string): string`
  - `detectCaseCollision(paths: string[]): string[]`
  - `IslandBridge` interface (full contract matching design §5.2 plus `restoreNote(id)`, `emptyTrash()`, `readAttachmentDataUrl(relPath)`).
  - Zod schemas: `PairRequestSchema`, `TransferOfferRequestSchema`, `TransferCompleteRequestSchema`, `DeviceEdgeSchema`, `ConflictPolicySchema`, `NoteFrontmatterSchema`, `ConfigFileSchema`.

- [ ] **Step 1: Verify Node/npm version and scaffold workspace directory**

Run: `node -v; npm -v; New-Item -ItemType Directory -Force -Path "d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge" | Out-Null; Set-Location "d:\RAVEN_UNLEASHED\Ashutosh-Sharan\projects\islandbridge"; git init`
Expected: Node `>= 20`, npm `>= 10`, empty git repo initialized at `projects\islandbridge`.

- [ ] **Step 2: Create root workspace configs (`package.json`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`) and mirror spec/plan into `docs/superpowers/`**

Configure npm workspaces `["packages/*", "apps/desktop-electron"]`, root scripts `test`, `typecheck`, `dev`, `build`, install `typescript`, `vitest`, `zod` in root/shared. Copy the approved spec and this plan into `docs/superpowers/specs/` and `docs/superpowers/plans/`.

- [ ] **Step 3: Write the failing test `packages/shared/test/path-sanitize.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import {
  sanitizeRelativePath,
  toWindowsRelativePath,
  detectCaseCollision,
  PathValidationError,
} from '../src/path-sanitize';

describe('sanitizeRelativePath', () => {
  it('accepts normal nested paths, unicode, and emoji', () => {
    expect(sanitizeRelativePath('Trip 2026/beach 🏖️/IMG_001.jpg'))
      .toBe('Trip 2026/beach 🏖️/IMG_001.jpg');
    expect(sanitizeRelativePath('sub\\nested\\video.mp4'))
      .toBe('sub/nested/video.mp4');
  });

  it('rejects traversal, absolute paths, drive letters, and empty segments', () => {
    for (const bad of ['', '..', '../secret.txt', 'a/../../b', '/etc/passwd', '\\root\\a', 'C:\\win\\a.txt', 'D:foo.txt', 'a//b', './a.txt']) {
      expect(() => sanitizeRelativePath(bad)).toThrow(PathValidationError);
    }
  });

  it('rejects Windows reserved names, illegal chars, control chars, and trailing dots/spaces', () => {
    for (const bad of ['CON', 'con.txt', 'dir/nul.jpg', 'COM1/a.txt', 'LPT9.log', 'a<b>c.txt', 'file?.mp4', 'dir/name .txt', 'dir/name.', 'a\0b.txt']) {
      expect(() => sanitizeRelativePath(bad)).toThrow(PathValidationError);
    }
  });

  it('converts sanitized path to Windows separators', () => {
    expect(toWindowsRelativePath('Trip/day1/a.jpg')).toBe('Trip\\day1\\a.jpg');
  });

  it('detects case-insensitive collisions on Windows', () => {
    expect(detectCaseCollision(['Trip/Photo.jpg', 'trip/photo.JPG', 'other.png']))
      .toEqual(['trip/photo.JPG']);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run packages/shared/test/path-sanitize.test.ts`
Expected: FAIL with module not found (`../src/path-sanitize`).

- [ ] **Step 5: Implement `packages/shared/src/{types,schemas,path-sanitize,bridge,index}.ts`**

Check every segment against: empty/`.`/`..`, leading/trailing spaces or dots (allow single leading dot like `.gitignore` only if not `.` or `..`; reject trailing dot or trailing space per Windows rule), regex `/[<>:"|?*\x00-\x1f]/`, and base-name-before-first-dot regex `/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i`. `detectCaseCollision` checks lowercased paths in a `Set` and returns duplicates.

- [ ] **Step 6: Run test and typecheck**

Run: `npx vitest run packages/shared/test/path-sanitize.test.ts; npm run typecheck --workspace=@islandbridge/shared`
Expected: PASS (5 tests).

- [ ] **Step 7: Commit**

Run: `git add package.json tsconfig.base.json vitest.config.ts .gitignore docs packages/shared; git commit -m "chore: scaffold workspace and add shared contracts and path sanitizer"`

---

### Task 2: Atomic File Helper, Config Store, TLS Cert Manager & Network Diagnostics

**Files:**
- Create: `apps/desktop-electron/package.json`, `apps/desktop-electron/tsconfig.json`
- Create: `apps/desktop-electron/src/main/atomic-file.ts`
- Create: `apps/desktop-electron/src/main/paths.ts`
- Create: `apps/desktop-electron/src/main/config-store.ts`
- Create: `apps/desktop-electron/src/main/tls-manager.ts`
- Create: `apps/desktop-electron/src/main/network-diagnostics.ts`
- Test: `apps/desktop-electron/test/config-store.test.ts`, `apps/desktop-electron/test/tls-manager.test.ts`, `apps/desktop-electron/test/network-diagnostics.test.ts`

**Interfaces:**
- Consumes: `DeviceEdge`, `PairedDevice`, `ConfigFileSchema`, `DEFAULT_PORT` from `@islandbridge/shared`.
- Produces:
  - `atomicWriteFile(filePath: string, data: string | Uint8Array): Promise<void>` (writes `<filePath>.tmp-<pid>-<rand>`, `fsync`, renames with brief Windows `EPERM`/`EBUSY` retry).
  - `resolveAppPaths(baseOverride?: string): AppPaths` (`root`, `configPath`, `transfersPath`, `tlsDir`, `notesInternalDir`).
  - `ConfigStore`: `load()`, `getConfig()`, `getPairingPin()`, `rotatePairingPin()`, `addPairedDevice(name, type): { device, token }`, `verifyToken(token): PairedDevice | null`, `updateDeviceEdge(deviceId, edge)`, `unpairDevice(deviceId)`, `setFavoriteFolders(dirs)`, `setExternalNotesFolder(dir | null)`, `setFullscreenHide(enabled)`, `setPort(port)`.
  - `ensureTlsIdentity(tlsDir: string): Promise<{ keyPem: string; certPem: string; fingerprintSha256: string }>` (uses `@peculiar/x509` + Node `crypto.webcrypto` to generate ECDSA P-256 cert once; loads existing key/cert on subsequent launches so pinned fingerprint stays identical across Wi-Fi ↔ Hotspot switches).
  - `getNetworkDiagnostics(port: number, interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): NetworkDiagnostics` (`hostCandidates`, `vpnDetected`, `vpnInterfaces`, `firewallCommand`, `recommendedHint`).

- [ ] **Step 1: Set up `apps/desktop-electron/package.json` & install dependencies (`@peculiar/x509`, `ws`, `qrcode`, `bonjour-service`, `gray-matter`, `@types/ws`, `@types/qrcode`)**

Keep Electron itself installed in `apps/desktop-electron` devDependencies (if offline/slow, Task 2 tests run purely in Node via Vitest without launching Electron).

- [ ] **Step 2: Write failing tests for `config-store`, `tls-manager`, and `network-diagnostics`**

Key assertions:
- `config-store.test.ts`: persists paired device tokens as SHA-256 hashes (never plaintext in `config.json`), verifies valid token and rejects wrong token, rotates 6-digit PIN (`^\d{6}$`), updates device edge (`left` → `right`), unpairs revoking token immediately, recovers gracefully from `config.json.bak` if primary JSON is truncated.
- `tls-manager.test.ts`: creates valid ECDSA P-256 cert & key on first call, returns colon-free lowercase 64-char hex `fingerprintSha256`, second call reuses exact same cert/fingerprint (no rotation), cert parses cleanly with `new crypto.X509Certificate(certPem)`.
- `network-diagnostics.test.ts`: extracts non-internal IPv4 candidates excluding link-local `169.254.*`, flags `tun0` / `WireGuard Tunnel` / `TAP-Windows` / `Tailscale` as `vpnDetected: true`, builds a scoped `netsh advfirewall firewall add rule` string covering `profile=private,public` and exact TCP port (never `set allprofiles state off`).

- [ ] **Step 3: Run tests to verify failure**

Run: `npx vitest run apps/desktop-electron/test/config-store.test.ts apps/desktop-electron/test/tls-manager.test.ts apps/desktop-electron/test/network-diagnostics.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 4: Implement `atomic-file.ts`, `paths.ts`, `config-store.ts`, `tls-manager.ts`, `network-diagnostics.ts`**

Store token hashes (`crypto.createHash('sha256')`) with `crypto.timingSafeEqual` on verification. Use `node:crypto` `X509Certificate.fingerprint256` normalized to lowercase hex without colons. In `atomicWriteFile`, create parent dir if needed, write `.tmp-...`, `handle.sync()`, `handle.close()`, rename with up to 3 short retries (25/50/100ms) for Windows antivirus/OneDrive locks.

- [ ] **Step 5: Run tests to verify pass**

Run: `npx vitest run apps/desktop-electron/test/config-store.test.ts apps/desktop-electron/test/tls-manager.test.ts apps/desktop-electron/test/network-diagnostics.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

Run: `git add apps/desktop-electron; git commit -m "feat(desktop): add atomic store, config/device registry, pinned TLS cert, and network diagnostics"`

---

### Task 3: Dual-Persisted Portable Markdown Notes Engine

**Files:**
- Create: `apps/desktop-electron/src/main/frontmatter.ts`
- Create: `apps/desktop-electron/src/main/notes-store.ts`
- Test: `apps/desktop-electron/test/notes-store.test.ts`

**Interfaces:**
- Consumes: `NoteDocument`, `NoteSummary`, `NotesConfig`, `NoteFrontmatterSchema`, `SCHEMA_VERSION` from `@islandbridge/shared`; `atomicWriteFile` from `./atomic-file`.
- Produces:
  - `parseNoteFile(raw: string): { meta: NoteFrontmatter; body: string; extraFrontmatter: Record<string, unknown> }`
  - `serializeNoteFile(meta: NoteFrontmatter, body: string, extraFrontmatter?: Record<string, unknown>): string`
  - `NotesStore`:
    - `constructor(internalDir: string, getExternalDir: () => string | null, setExternalDir: (dir: string | null) => Promise<void>, onEvent?: (e: NotesEvent) => void)`
    - `init(): Promise<void>`
    - `listNotes(): Promise<NoteSummary[]>` (pinned first, then `updatedAt` desc)
    - `getNote(id: string): Promise<NoteDocument | null>`
    - `createNote(draft: { title?: string; body: string; pinned?: boolean }): Promise<NoteDocument>`
    - `updateNote(id: string, patch: { title?: string; body?: string; pinned?: boolean }): Promise<NoteDocument>`
    - `deleteNote(id: string): Promise<void>` (moves `.md` into `.islandbridge-trash/` for Undo)
    - `restoreNote(id: string): Promise<NoteDocument | null>`
    - `emptyTrash(): Promise<void>`
    - `saveAttachment(noteId: string, mimeType: string, bytesBase64: string): Promise<{ relPath: string }>` (writes `attachments/<noteId>-<sha256_12>.<ext>` to internal + external if set)
    - `readAttachmentDataUrl(relPath: string): Promise<string | null>` (validates `relPath` strictly inside `attachments/` — rejects traversal!)
    - `chooseExternalFolder(dir: string): Promise<NotesConfig>` (imports existing `.md` + `attachments/`, merges without overwriting)
    - `reconcileExternal(): Promise<{ imported: string[]; conflicts: string[] }>`
    - `getConfig(): NotesConfig`
    - `dispose(): void` (closes `fs.watch`)

- [ ] **Step 1: Write failing tests in `apps/desktop-electron/test/notes-store.test.ts`**

Assertions to include:
- Round-trips plain text, Markdown headings, checklists (`- [ ]`/`- [x]`), fenced code blocks, and preserves unknown YAML frontmatter keys (e.g., Obsidian `tags`).
- Writes atomically to both `internalDir` and `externalDir`, keeping human-readable `<slug>-<shortId>.md` filenames.
- `saveAttachment` stores PNG bytes under `attachments/<noteId>-<hash>.png` in **both** dirs and returns relative Markdown path `attachments/...`; `readAttachmentDataUrl('../config.json')` returns `null` (blocks traversal).
- `deleteNote` moves note into `.islandbridge-trash/` and `restoreNote` recovers it intact; `emptyTrash` removes trashed files permanently.
- Uninstalling simulation: create brand-new `NotesStore` with empty `internalDir2` pointed at the existing `externalDir` → recovers all notes & attachments intact.
- **Review Focus #3 test (concurrent offline conflict):** Edit note in `internalDir` while `externalDir` is temporarily missing/offline, also modify the same `.md` file directly inside `externalDir` (different body & timestamp), then reconnect and call `reconcileExternal()` → creates `<slug>-<shortId>.conflict-<timestamp>.md` preserving **both** versions and emitting a conflict `NotesEvent`; neither body is lost.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/desktop-electron/test/notes-store.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `frontmatter.ts` and `notes-store.ts`**

Keep a small `.sync-state.json` inside `internalDir` recording last-synced SHA-256 hash per note ID so `reconcileExternal()` distinguishes cleanly between "only external changed" (safe reload), "only internal changed" (safe push), and "both changed since last sync" (create conflict copy + keep both!). Debounce `fs.watch` events (250ms) and ignore self-writes via active-write set.

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run apps/desktop-electron/test/notes-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/desktop-electron/src/main/frontmatter.ts apps/desktop-electron/src/main/notes-store.ts apps/desktop-electron/test/notes-store.test.ts; git commit -m "feat(desktop): add dual-persisted Markdown notes store with attachments and conflict safety"`

---

### Task 4: Streaming Resumable Transfer Manager (No ZIP, Direct-to-Destination, SHA-256)

**Files:**
- Create: `apps/desktop-electron/src/main/transfer-manager.ts`
- Test: `apps/desktop-electron/test/transfer-manager.test.ts`

**Interfaces:**
- Consumes: `TransferOfferRequest`, `TransferOfferResponse`, `TransferCompleteRequest`, `TransferRecord`, `TransferEvent`, `ConflictPolicy`, `MIN_FREE_SPACE_MARGIN_BYTES`, `sanitizeRelativePath`, `toWindowsRelativePath`, `detectCaseCollision` from `@islandbridge/shared`; `atomicWriteFile` from `./atomic-file`.
- Produces:
  - `TransferManager`:
    - `constructor(manifestPath: string, getFreeSpaceBytes?: (dir: string) => Promise<number>, onEvent?: (e: TransferEvent) => void)`
    - `init(): Promise<void>` (loads persisted records; marks any interrupted `TRANSFERRING` as `PAUSED` with `bytesReceived` verified against `.part` file size)
    - `createOffer(deviceId: string, deviceName: string, edge: DeviceEdge, offer: TransferOfferRequest): Promise<TransferOfferResponse>`
    - `acceptTransfer(transferId: string, destDir: string, conflictPolicy: ConflictPolicy): Promise<TransferRecord>` (pre-flight free-space check against `totalBytes + MIN_FREE_SPACE_MARGIN_BYTES`; rejects cleanly with descriptive error before any bytes stream)
    - `writeFileChunk(transferId: string, fileId: string, offset: number, totalSize: number, stream: NodeJS.ReadableStream): Promise<{ bytesReceived: number }>` (streams directly to `<destDir>\.islandbridge-part-<transferId>\<winRel>.part`; **handles overlapping retry offset safely**; catches `ENOSPC` and sets `FAILED` with drive error)
    - `getFileStatus(transferId: string, fileId: string): Promise<{ bytesReceived: number; sizeBytes: number } | null>`
    - `completeTransfer(transferId: string, req: TransferCompleteRequest): Promise<TransferRecord>` (verifies **per-file SHA-256** streamed from disk; on match, atomically moves files to final `<destDir>\<winRel>` applying `keep_both` | `replace` | `skip` and cleans empty `.islandbridge-part-<transferId>`; on mismatch, marks `FAILED` without finalizing corrupt files)
    - `cancelTransfer(transferId: string): Promise<void>` (deletes `.islandbridge-part-<transferId>`)
    - `pauseTransfer(transferId: string): Promise<void>`
    - `resumeTransfer(transferId: string): Promise<TransferRecord>`
    - `dismissTransfer(transferId: string): Promise<void>`
    - `listTransfers(): TransferRecord[]`
    - `getFreeSpace(dir: string): Promise<number>`

- [ ] **Step 1: Write failing tests in `apps/desktop-electron/test/transfer-manager.test.ts`**

Assertions to include:
- Offer rejects traversal paths and case-insensitive collisions in `files`.
- `acceptTransfer` rejects cleanly when mocked `getFreeSpaceBytes` < `totalBytes + 64 MB` without creating `.islandbridge-part-*`.
- Streams multi-file nested folder directly into `<destDir>\.islandbridge-part-<tid>\`, verifies SHA-256, moves to final `<destDir>\<rel>`, deletes temp folder, emits `progress` and `completed`.
- **Review Focus #1 test (overlapping chunk retry):** Upload bytes `0..1024`, then retry sending bytes `512..2048` (simulating lost ACK) → final file size is exactly `2048`, contents match original bytes, and SHA-256 passes (never `2560` bytes!).
- Conflict policy tests: `keep_both` creates `photo (1).jpg`, `skip` leaves existing file untouched, `replace` replaces atomically.
- Checksum mismatch fails cleanly and leaves destination folder untouched (no corrupt finalized file).
- `ENOSPC` thrown mid-stream marks transfer `FAILED` with `"Out of disk space"` error message.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/desktop-electron/test/transfer-manager.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `transfer-manager.ts`**

For `writeFileChunk`: serialize writes per `(transferId, fileId)` via a simple promise mutex so concurrent retries cannot race. If `offset > currentSize`, throw HTTP-mapped `409 Conflict` (`Offset ahead of received bytes`). If `offset <= currentSize`, open with `'r+'` (or create `'w'` if missing) starting at `offset`, pipe incoming chunk with exact byte count check against `totalSize`, update `bytesReceived = Math.max(...)` — wait: if `offset < currentSize` and writing ends before `currentSize`, truncate only when explicitly overwriting at end or keep existing tail bytes? Safely: if retry writes `offset..offset+len` cleanly, handle with positional `fileHandle.write` and track `bytesReceived` as the high-water mark (only advancing when contiguous, verifying final SHA-256 over the full `.part` file from disk before atomic finalize!). Computing final SHA-256 incrementally via a read stream on `completeTransfer` guarantees 100% accuracy across any crash, restart, or overlapping retry, with zero RAM overhead (even for a 5 GB file, hashing runs fast at ~500+ MB/s on SSD)!

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run apps/desktop-electron/test/transfer-manager.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/desktop-electron/src/main/transfer-manager.ts apps/desktop-electron/test/transfer-manager.test.ts; git commit -m "feat(desktop): add streaming resumable SHA-256 transfer manager"`

---

### Task 5: HTTPS/WSS LAN Server, Discovery (mDNS + UDP) & Mobile `/send` Web Sender

**Files:**
- Create: `apps/desktop-electron/src/main/lan-server.ts`
- Create: `apps/desktop-electron/src/main/discovery.ts`
- Create: `apps/desktop-electron/src/main/send-page.ts`
- Test: `apps/desktop-electron/test/lan-server.test.ts`

**Interfaces:**
- Consumes: `ConfigStore`, `ensureTlsIdentity`, `TransferManager`, `getNetworkDiagnostics`, `PairRequestSchema`, `TransferOfferRequestSchema`, `TransferCompleteRequestSchema`.
- Produces:
  - `LanServer`:
    - `start(port?: number): Promise<{ port: number; fingerprintSha256: string }>`
    - `stop(): Promise<void>`
    - `broadcastEvent(event: Record<string, unknown>): void`
    - `getPort(): number`
  - `DiscoveryService`:
    - `start(info: { port: number; laptopName: string; fingerprintSha256: string }): void` (publishes mDNS `_islandbridge._tcp` via `bonjour-service` + responds to UDP beacon `ISLANDBRIDGE_DISCOVER_V1` on port `47822`)
    - `stop(): void`
  - `renderSendPageHtml(): string` (zero-dependency mobile-friendly HTML/JS served at `GET /send`: PIN pair once into `localStorage`, select single/multiple files or folder via `webkitdirectory`, shows live `Waiting for destination on laptop…` → progress bar → SHA-256 complete status using WebCrypto or pure-JS fallback!).

- [ ] **Step 1: Write failing tests in `apps/desktop-electron/test/lan-server.test.ts`**

Use ephemeral port `0` and Node `https.request` with `ca: certPem` (exact pinned cert, no `rejectUnauthorized: false` needed when passing `certPem`!). Assertions:
- `POST /api/pair` exchanges valid PIN for `{ deviceId, token, assignedEdge }`.
- **Review Focus #4 tests:** `GET /api/status`, `POST /api/transfers/offer`, and `WSS /ws` without/with invalid Bearer token return `401` / close code `4401`; 5 consecutive wrong PIN attempts on `POST /api/pair` from same IP return `429` cooldown.
- Full round-trip over real HTTPS: `offer` → server `acceptTransfer(id, tempDest, 'keep_both')` → `PUT` 2 chunks with `Content-Range` → `HEAD` reports exact offset → `complete` with real SHA-256 → verifies file on disk matches byte-for-byte.
- `GET /send` returns `200` `text/html` containing file input and `webkitdirectory` folder picker.
- WSS `/ws` receives real-time `transfer:accepted`, `transfer:progress`, and `transfer:completed` events for authenticated client.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/desktop-electron/test/lan-server.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `lan-server.ts`, `discovery.ts`, `send-page.ts`**

Parse `Content-Range: bytes <start>-<end>/<total>` strictly (also allow simple `X-Offset` fallback). Never use `express` or heavy body parsers — raw Node `https.createServer` handles multi-GB streaming backpressure natively with minimal memory and zero deps! Rate-limit failed PIN attempts in memory (`5` failures → `30s` cooldown per remote IP). Note that on `/send` page over LAN IP, browsers treat self-signed HTTPS as a one-time warning and support `crypto.subtle` inside secure contexts (HTTPS!).

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run apps/desktop-electron/test/lan-server.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/desktop-electron/src/main/lan-server.ts apps/desktop-electron/src/main/discovery.ts apps/desktop-electron/src/main/send-page.ts apps/desktop-electron/test/lan-server.test.ts; git commit -m "feat(desktop): add HTTPS/WSS LAN server, discovery, and mobile /send web sender"`

---

### Task 6: Windows GSMTC Media Bridge Sidecar

**Files:**
- Create: `apps/desktop-electron/resources/gsmtc-bridge.ps1`
- Create: `apps/desktop-electron/src/main/media-bridge.ts`
- Test: `apps/desktop-electron/test/media-bridge.test.ts`

**Interfaces:**
- Consumes: `MediaState`, `MediaCommand` from `@islandbridge/shared`.
- Produces:
  - `MediaBridge`:
    - `constructor(options?: { spawnFn?: typeof spawn; onState?: (state: MediaState) => void })`
    - `start(): void`
    - `getState(): MediaState`
    - `sendCommand(cmd: MediaCommand, positionMs?: number): void`
    - `stop(): void`

- [ ] **Step 1: Write failing tests in `apps/desktop-electron/test/media-bridge.test.ts`**

Use a fake `spawnFn` emitting mock `PassThrough` stdout/stdin streams (runs cleanly without playing music in CI/Vitest!). Assertions:
- Parses valid JSON line with Unicode track title (`"Gaana — 🎵 Night Drive"`), album art data URL, and updates `getState()`.
- Sends newline-delimited JSON command (`{"cmd":"toggle"}\n`, `{"cmd":"seek","positionMs":42000}\n`) to sidecar stdin.
- **Review Focus #5 tests:** Ignores malformed/garbage stdout lines and missing `thumbnail` cleanly without throwing; when sidecar emits `exit` unexpectedly, resets state to idle and schedules bounded restart (stops restarting after `stop()` or max retry cap).

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/desktop-electron/test/media-bridge.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `gsmtc-bridge.ps1` and `media-bridge.ts`**

In `gsmtc-bridge.ps1`: load `Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager` via WinRT reflection (`[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]`), output UTF-8 JSON line per change/poll (every 1s when playing for timeline sync, skipping redundant thumbnail base64 unless track changed), read stdin commands asynchronously for `play`, `pause`, `toggle`, `next`, `prev`, `seek`. In `media-bridge.ts`: handle UTF-8 line buffering, ignore malformed lines, bounded exponential restart (`1s → 3s → 10s → 30s`, max 5 consecutive crashes), clean `SIGTERM`/`kill()` on `stop()`.

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run apps/desktop-electron/test/media-bridge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/desktop-electron/resources/gsmtc-bridge.ps1 apps/desktop-electron/src/main/media-bridge.ts apps/desktop-electron/test/media-bridge.test.ts; git commit -m "feat(desktop): add GSMTC Windows media bridge sidecar and tests"`

---

### Task 7: Electron Main Shell, Preload `IslandBridge`, Hit-Testing, Tray & Copy-Safe Drag-Out

**Files:**
- Create: `apps/desktop-electron/electron.vite.config.ts`
- Create: `apps/desktop-electron/resources/icon.png` (simple clean geometric icon generated deterministically via script or PNG buffer)
- Create: `apps/desktop-electron/src/main/window-manager.ts`
- Create: `apps/desktop-electron/src/main/tray-manager.ts`
- Create: `apps/desktop-electron/src/main/drag-out.ts`
- Create: `apps/desktop-electron/src/main/ipc-handlers.ts`
- Create: `apps/desktop-electron/src/main/index.ts`
- Create: `apps/desktop-electron/src/preload/index.ts`
- Create: `apps/desktop-electron/src/renderer/index.html`, `apps/desktop-electron/src/renderer/main.tsx`
- Test: `apps/desktop-electron/test/drag-out.test.ts`

**Interfaces:**
- Consumes: `ConfigStore`, `ensureTlsIdentity`, `NotesStore`, `TransferManager`, `LanServer`, `DiscoveryService`, `MediaBridge`, `getNetworkDiagnostics`, `IslandBridge`.
- Produces:
  - `window.islandBridge: IslandBridge` exposed strictly via `contextBridge.exposeInMainWorld('islandBridge', ...)` with `nodeIntegration: false`, `contextIsolation: true`.
  - `isPointInInteractiveRects(x: number, y: number, rects: InteractiveRect[]): boolean`
  - `startCopySafeDragOut(webContents, filePath, iconPath): { ok: boolean; error?: string }` (checks file exists, invokes `webContents.startDrag({ file: filePath, icon: iconPath })`, never removes/untracks the file on drop; returns `{ ok: false, error }` cleanly if missing).

- [ ] **Step 1: Write failing test `apps/desktop-electron/test/drag-out.test.ts`**

Test `isPointInInteractiveRects` hit-testing geometry (inside, outside, border, multiple rects) and `startCopySafeDragOut` (rejects nonexistent file, rejects path outside tracked completed transfers unless valid local file, calls `startDrag` with exact path & icon, never deletes the file).

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/desktop-electron/test/drag-out.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `window-manager.ts`, `tray-manager.ts`, `drag-out.ts`, `ipc-handlers.ts`, `preload/index.ts`, `main/index.ts`, `electron.vite.config.ts`**

Window behavior details:
- Anchored top-center of primary display (`width: 680`, `height: 560` transparent overlay canvas so expanded hub & directional glows animate cleanly without window resize flicker!).
- `frame: false`, `transparent: true`, `alwaysOnTop: true` (`'screen-saver'` level), `skipTaskbar: true`, `hasShadow: false`, `resizable: false`, `focusable: false` initially.
- Click-through: `setIgnoreMouseEvents(true, { forward: true })`, toggled to `false` only while cursor lies inside any rect reported by `setInteractiveRects(rects)` (polled/tracked via `screen.getCursorScreenPoint()` lightly when hovered or mousemove forwarded — no CPU spin!).
- `setFocusable(true)` invoked strictly when clicking into an input (Notes editor / search / PIN input) and reset to `false` on blur/collapse.
- Fullscreen auto-hide toggle: optional lightweight foreground-window bounds check every 1.5s hiding the island when another app covers full monitor bounds (skipped when user hovers pause-auto-hide in Tray).
- Single-instance lock (`app.requestSingleInstanceLock()`).
- Wire `drag-out` to verify file exists and stays intact (copy semantics). Note: Windows `webContents.startDrag` passes `DROPEFFECT_COPY` by default when no move callback deletes the file — explicitly documented and verified manually with Explorer in Task 9.
- Note: also implement `qrcode.toDataURL(...)` inside `getPairingInfo()` so `packages/ui` doesn't need any QR library or Node code!

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run apps/desktop-electron/test/drag-out.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add apps/desktop-electron; git commit -m "feat(desktop): add Electron transparent island shell, tray, IPC bridge, and drag-out"`

---

### Task 8: Decoupled React + Framer Motion Tab Island UI (`packages/ui`)

**Files:**
- Create: `packages/ui/package.json`, `packages/ui/tsconfig.json`, `packages/ui/src/index.ts`
- Create: `packages/ui/src/styles/island.css`
- Create: `packages/ui/src/hooks/useIslandBridge.ts`, `packages/ui/src/hooks/useInteractiveRects.ts`
- Create: `packages/ui/src/components/IslandApp.tsx`, `EdgeGlow.tsx`, `CompactPill.tsx`, `TransferOfferCard.tsx`, `DropsTab.tsx`, `MediaTab.tsx`, `NotesTab.tsx`, `MarkdownNoteEditor.tsx`, `DevicesSettingsTab.tsx`
- Test: `packages/ui/test/no-node-imports.test.ts`, `packages/ui/test/island-app.test.tsx`

**Interfaces:**
- Consumes: `@islandbridge/shared` types + `window.islandBridge` ONLY (zero Electron, Node, or Tauri imports!).
- Produces: `<IslandApp />` default/named export rendered inside `apps/desktop-electron/src/renderer/main.tsx` (and later inside `apps/desktop-tauri`).

- [ ] **Step 1: Write failing tests `packages/ui/test/no-node-imports.test.ts` and `packages/ui/test/island-app.test.tsx`**

- `no-node-imports.test.ts`: scans every `.ts`/`.tsx` under `packages/ui/src` and fails if any import matches `electron`, `node:*`, `fs`, `path`, `crypto`, `child_process`, `@tauri-apps/*`.
- `island-app.test.tsx`: mounts `<IslandApp />` with a mocked `window.islandBridge` and verifies:
  1. Compact pill displays active media title when `MediaState.playing === true`.
  2. Incoming `WAITING_DEST` offer triggers `EdgeGlow` matching `device.edge` (`left`/`right`) and renders `TransferOfferCard` with *"Choose folder…"* button calling `pickDestinationFolder()` + `acceptTransfer()`.
  3. Notes tab creates a note, toggles a checklist line (`- [ ]` → `- [x]`), triggers `deleteNote()`, and offers Undo calling `restoreNote()`.
  4. Devices/Settings tab renders QR image from `getPairingInfo()`, edge selector updating `updateDeviceEdge()`, and shows VPN warning banner when `networkDiagnostics.vpnDetected === true`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run packages/ui/test/no-node-imports.test.ts packages/ui/test/island-app.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `packages/ui` components & dark translucent glass Dynamic-Island aesthetic**

Keep the visual styling crisp, modern, and easily tweakable via CSS custom properties in `island.css` (ready for Phase 2 UI/UX iteration rounds with the user!):
- Deep obsidian frosted pill (`rgba(16,18,24,0.88)`, subtle hairline border, smooth Framer Motion spring layout morph).
- Directional `EdgeGlow` pulses on the matching side (`left`/`right`/`top`/`bottom`) with device label (`← Tab A9` / `Tab A9 →`).
- `MarkdownNoteEditor`: clean edit/preview toggle + live interactive checklist clicks (`- [ ]`/`- [x]`), fenced code blocks (`<pre><code>` with subtle monospace card & copy button), clipboard `onPaste` image handler calling `saveAttachment()` and inserting `![](attachments/...)` rendered via `readAttachmentDataUrl()`, and calls `setFocusable(true)` on focus / `false` on blur.
- `DropsTab`: shows offers waiting for destination (with favorite drive/folder chips + free-space readout + `Choose folder…`), active per-file + overall progress bars, completed items with `Open folder`, `Drag out` (draggable via `onDragStart` → `startDragOut`), and `Dismiss`.
- `DevicesSettingsTab`: QR code for pairing, rotating 6-digit PIN, visual desk-edge selector (Top/Left/Right/Bottom around a Laptop diagram), favorite destination folder manager, External Notes folder picker + sync/conflict indicator, Fullscreen Auto-Hide toggle, VPN diagnostic banner + copyable Windows Firewall `netsh` command for hotspot/Public profile.
- `useInteractiveRects`: `ResizeObserver` reports the exact bounding rect of the pill/expanded card to `islandBridge.setInteractiveRects([rect])` so areas outside the pill pass clicks through effortlessly.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run packages/ui/test/no-node-imports.test.ts packages/ui/test/island-app.test.tsx; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/ui apps/desktop-electron/src/renderer; git commit -m "feat(ui): build decoupled React + Framer Motion Tab Island UI"`

---

### Task 9: Full Build, End-to-End Integration Verification & Live Windows Checklist

**Files:**
- Create: `apps/desktop-electron/test/e2e-transfer-flow.test.ts`
- Modify: `README.md` (concise launch, firewall rule for hotspot, `/send` test instructions, and Tauri v2 migration boundary notes)

**Interfaces:**
- Consumes: full workspace (`@islandbridge/shared`, `@islandbridge/ui`, `apps/desktop-electron`).

- [ ] **Step 1: Write `apps/desktop-electron/test/e2e-transfer-flow.test.ts`**

Real end-to-end Node integration test spinning up `ConfigStore`, `ensureTlsIdentity`, `TransferManager`, `LanServer` (ephemeral port), and `NotesStore` in a temp directory:
- Pairs a device with the 6-digit PIN over pinned HTTPS.
- Offers a nested 3-file folder (`Trip/a.txt`, `Trip/sub/b.bin` 10 MB synthetic buffer, `Trip/emoji 🎵.txt`).
- Accepts transfer to a temp destination directory, streams chunks out of order / with a simulated disconnect + `HEAD` offset check + resume + overlapping chunk retry, verifies SHA-256 on all 3 files, confirms final folder structure matches byte-for-byte, confirms `.islandbridge-part-*` is removed.
- Confirms `NotesStore` writes Markdown + PNG attachment to both internal and external temp dirs, and survives re-instantiation against a fresh internal dir.

- [ ] **Step 2: Run full test suite, typecheck, and desktop production build**

Run: `npx vitest run; npm run typecheck; npm run build --workspace=@islandbridge/desktop-electron`
Expected: All unit + integration tests PASS, zero TS errors, clean electron-vite build output.

- [ ] **Step 3: Launch IslandBridge on Windows for live manual smoke check**

Run: `npm run dev --workspace=@islandbridge/desktop-electron`
Verify on Windows (and hand checklist to user for interactive parts):
- [ ] Pill floats at top-center with no taskbar icon; clicks outside the pill hit underlying windows/browser tabs.
- [ ] Playing music/YouTube on laptop updates the pill via GSMTC and Play/Pause/Next buttons control playback.
- [ ] Creating a Markdown note with a checklist, code snippet, and pasted screenshot saves to `%LOCALAPPDATA%\IslandBridge\notes-internal\` and mirrors cleanly to a chosen external folder; survives restarting the app.
- [ ] Opening `https://<laptop-ip>:47821/send` on the Samsung Galaxy Tab A9 (after pairing with PIN) sends a photo/folder and a large video, triggers the directional edge glow + inline ask-each-time destination prompt, streams straight to the chosen drive (`D:` or `C:`), and verifies cleanly.
- [ ] Dragging a completed file out of the Drops tab into File Explorer copies safely without removing the staged record.
- [ ] Testing over mobile hotspot confirms the scoped Private+Public firewall rule allows connection; toggling VPN displays the VPN diagnostic banner without crashing.

- [ ] **Step 4: Commit**

Run: `git add apps/desktop-electron/test/e2e-transfer-flow.test.ts README.md; git commit -m "test: add end-to-end transfer and notes integration test and setup guide"`
