import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DisplayInfo, InteractiveRect } from '@islandbridge/shared';
import type { BrowserWindow, Screen } from 'electron';

export const ISLAND_WINDOW_WIDTH = 680;
export const ISLAND_WINDOW_HEIGHT = 560;

const WINDOW_MIN_COMPACT_WIDTH = 200;
const WINDOW_MIN_COMPACT_HEIGHT = 64;
const WINDOW_FIT_PAD_PX = 24;
const WINDOW_SHRINK_DELAY_MS = 260;
const FULLSCREEN_POLL_MS = 2000;
const MAX_FULLSCREEN_HELPER_RESTARTS = 3;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Sizes the native OS window to tightly wrap the active island shell centered at
 * the top of the primary work area. Fitting the window eliminates the fragile
 * WS_EX_TRANSPARENT click-through polling loop: every pixel of the island is
 * natively clickable and areas outside the island have no window covering them.
 */
export function computeFittedWindowBounds(
  workArea: WindowBounds,
  rects: readonly InteractiveRect[],
  anchor?: { centerX: number; topY: number } | null,
): WindowBounds {
  let maxW = 0;
  let maxH = 0;

  for (const rect of rects) {
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      continue;
    }
    if (rect.width > maxW) maxW = rect.width;
    if (rect.height > maxH) maxH = rect.height;
  }

  const rawWidth = maxW > 0 ? Math.round(maxW) + WINDOW_FIT_PAD_PX : WINDOW_MIN_COMPACT_WIDTH;
  const rawHeight = maxH > 0 ? Math.round(maxH) + WINDOW_FIT_PAD_PX : WINDOW_MIN_COMPACT_HEIGHT;
  const width = Math.min(ISLAND_WINDOW_WIDTH, Math.max(160, rawWidth));
  const height = Math.min(ISLAND_WINDOW_HEIGHT, Math.max(WINDOW_MIN_COMPACT_HEIGHT, rawHeight));
  const desiredX = anchor
    ? Math.round(anchor.centerX - width / 2)
    : Math.round(workArea.x + (workArea.width - width) / 2);
  const desiredY = anchor ? Math.round(anchor.topY) : workArea.y;
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  const x = Math.min(maxX, Math.max(workArea.x, desiredX));
  const y = Math.min(maxY, Math.max(workArea.y, desiredY));
  return { x, y, width, height };
}

export const FULLSCREEN_CHECK_PS = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Text;',
  'using System.Runtime.InteropServices;',
  'public static class WinFsCheck {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public uint cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);',
  '  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);',
  '  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);',
  '}',
  '"@ -ErrorAction Stop',
  '[uint32]$selfPid = 0',
  '[void][uint32]::TryParse($env:ISLAND_SELF_PID, [ref]$selfPid)',
  '$classBuf = New-Object System.Text.StringBuilder 256',
  'while ($true) {',
  '  $line = [Console]::In.ReadLine()',
  '  if ($null -eq $line -or $line -eq "quit") { break }',
  '  if ($line -ne "check") { continue }',
  '  $h = [WinFsCheck]::GetForegroundWindow()',
  '  if ($h -eq [IntPtr]::Zero) { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  [uint32]$fgPid = 0',
  '  [void][WinFsCheck]::GetWindowThreadProcessId($h, [ref]$fgPid)',
  '  if ($selfPid -ne 0 -and $fgPid -eq $selfPid) { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  $classBuf.Clear() | Out-Null',
  '  $clsLen = [WinFsCheck]::GetClassName($h, $classBuf, $classBuf.Capacity)',
  '  $cls = if ($clsLen -gt 0) { $classBuf.ToString() } else { "" }',
  '  if ($cls -ieq "Progman" -or $cls -ieq "WorkerW") { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  $mon = [WinFsCheck]::MonitorFromWindow($h, 2)',
  '  if ($mon -eq [IntPtr]::Zero) { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  $mi = New-Object WinFsCheck+MONITORINFO',
  '  $mi.cbSize = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf($mi)',
  '  if (-not [WinFsCheck]::GetMonitorInfo($mon, [ref]$mi)) { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  $r = New-Object WinFsCheck+RECT',
  '  if (-not [WinFsCheck]::GetWindowRect($h, [ref]$r)) { [Console]::Out.WriteLine("0"); [Console]::Out.Flush(); continue }',
  '  $m = $mi.rcMonitor',
  '  if ($r.Left -le $m.Left -and $r.Top -le $m.Top -and $r.Right -ge $m.Right -and $r.Bottom -ge $m.Bottom) { [Console]::Out.WriteLine("1") } else { [Console]::Out.WriteLine("0") }',
  '  [Console]::Out.Flush()',
  '}',
].join('\n');

/**
 * Validates navigation targets strictly against the dev server origin (exact match)
 * or the bundled local renderer HTML file (ignoring query and hash fragments).
 */
export function isAllowedNavigationUrl(
  targetUrl: string,
  options: { rendererUrl?: string; rendererHtmlPath: string },
): boolean {
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (options.rendererUrl) {
    try {
      const devUrl = new URL(options.rendererUrl);
      if (devUrl.origin !== 'null' && parsed.origin === devUrl.origin) {
        return true;
      }
    } catch {
      // Ignore malformed rendererUrl and fall through to file check.
    }
  }

  if (parsed.protocol === 'file:') {
    try {
      const expectedFileUrl = pathToFileURL(path.resolve(options.rendererHtmlPath));
      const normalizedTarget = new URL(parsed.href);
      normalizedTarget.hash = '';
      normalizedTarget.search = '';
      expectedFileUrl.hash = '';
      expectedFileUrl.search = '';
      if (process.platform === 'win32') {
        return normalizedTarget.href.toLowerCase() === expectedFileUrl.href.toLowerCase();
      }
      return normalizedTarget.href === expectedFileUrl.href;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Pure hit-test helper checking whether a window-local point lies within any
 * reported interactive rectangle (inclusive left/top, exclusive right/bottom).
 * Kept free of top-level Electron imports so Vitest can test it directly.
 */
export function isPointInInteractiveRects(
  x: number,
  y: number,
  rects: readonly InteractiveRect[],
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || rects.length === 0) {
    return false;
  }

  for (const rect of rects) {
    if (
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      continue;
    }

    if (
      x >= rect.x &&
      x < rect.x + rect.width &&
      y >= rect.y &&
      y < rect.y + rect.height
    ) {
      return true;
    }
  }

  return false;
}

export interface IslandWindowOptions {
  preloadPath: string;
  rendererUrl?: string;
  rendererHtmlPath: string;
  onVisibilityChange?: (visible: boolean) => void;
}

type ElectronModule = typeof import('electron');

export class IslandWindowManager {
  private readonly options: IslandWindowOptions;
  private electron: ElectronModule | null = null;
  private win: BrowserWindow | null = null;
  private screen: Screen | null = null;
  private interactiveRects: InteractiveRect[] = [];
  private customAnchor: { centerX: number; topY: number } | null = null;
  private shrinkTimer: ReturnType<typeof setTimeout> | null = null;
  private fullscreenTimer: ReturnType<typeof setInterval> | null = null;
  private fullscreenProc: ChildProcess | null = null;
  private fullscreenStdoutBuffer = '';
  private fullscreenCheckInFlight = false;
  private fullscreenHelperRestarts = 0;
  private manuallyVisible = true;
  private fullscreenHideEnabled = false;
  private fullscreenHidePaused = false;
  private hiddenForFullscreen = false;
  private disposed = false;

  private readonly onDisplayChanged = (): void => {
    this.repositionTopCenter();
  };

  constructor(options: IslandWindowOptions) {
    this.options = options;
  }

  async create(): Promise<BrowserWindow> {
    if (this.win !== null && !this.win.isDestroyed()) {
      return this.win;
    }

    const electronMod = await import('electron');
    this.electron = electronMod;
    this.screen = electronMod.screen;

    const { BrowserWindow, shell } = electronMod;
    const position = this.computeFittedBounds();

    const win = new BrowserWindow({
      width: position.width,
      height: position.height,
      x: position.x,
      y: position.y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: true,
      show: false,
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
    // Keep the fitted window natively clickable at all times (no WS_EX_TRANSPARENT polling).
    win.setIgnoreMouseEvents(false);

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (
        !isAllowedNavigationUrl(targetUrl, {
          rendererUrl: this.options.rendererUrl,
          rendererHtmlPath: this.options.rendererHtmlPath,
        })
      ) {
        event.preventDefault();
      }
    });

    win.once('ready-to-show', () => {
      if (!this.disposed && this.manuallyVisible && !this.hiddenForFullscreen) {
        win.showInactive();
        this.options.onVisibilityChange?.(true);
      }
    });

    win.on('closed', () => {
      this.clearShrinkTimer();
      this.stopFullscreenPolling();
      this.win = null;
    });

    this.win = win;
    this.screen.on('display-metrics-changed', this.onDisplayChanged);
    this.screen.on('display-added', this.onDisplayChanged);
    this.screen.on('display-removed', this.onDisplayChanged);

    this.syncFullscreenPolling();

    if (this.options.rendererUrl) {
      await win.loadURL(this.options.rendererUrl);
    } else {
      await win.loadFile(this.options.rendererHtmlPath);
    }

    return win;
  }

  getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  setInteractiveRects(rects: readonly InteractiveRect[]): void {
    const valid: InteractiveRect[] = [];
    for (const rect of rects) {
      if (
        rect &&
        Number.isFinite(rect.x) &&
        Number.isFinite(rect.y) &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        valid.push({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        });
      }
    }
    this.interactiveRects = valid;
    this.applyFittedWindowSize();
  }

  setFocusable(focusable: boolean): void {
    const win = this.getWindow();
    if (!win) {
      return;
    }
    const next = Boolean(focusable);
    // Keep the fitted window natively focusable on Windows so clicking the pill
    // or Notes inputs always works on the first click; just blur on collapse.
    win.setFocusable(true);
    if (next) {
      win.focus();
    } else if (win.isFocused()) {
      win.blur();
    }
  }

  setFullscreenHide(enabled: boolean): void {
    this.fullscreenHideEnabled = Boolean(enabled);
    if (!this.fullscreenHideEnabled) {
      this.restoreFromFullscreenHide();
    }
    this.syncFullscreenPolling();
  }

  setFullscreenHidePaused(paused: boolean): void {
    this.fullscreenHidePaused = Boolean(paused);
    if (this.fullscreenHidePaused) {
      this.restoreFromFullscreenHide();
    }
    this.syncFullscreenPolling();
  }

  isFullscreenHidePaused(): boolean {
    return this.fullscreenHidePaused;
  }

  getDisplayInfo(): DisplayInfo {
    const display = this.screen?.getPrimaryDisplay();
    if (!display) {
      return {
        width: ISLAND_WINDOW_WIDTH,
        height: ISLAND_WINDOW_HEIGHT,
        workAreaWidth: ISLAND_WINDOW_WIDTH,
        workAreaHeight: ISLAND_WINDOW_HEIGHT,
        scaleFactor: 1,
      };
    }
    return {
      width: display.bounds.width,
      height: display.bounds.height,
      workAreaWidth: display.workArea.width,
      workAreaHeight: display.workArea.height,
      scaleFactor: display.scaleFactor,
    };
  }

  moveBy(deltaX: number, deltaY: number): void {
    const win = this.getWindow();
    if (!win || (!deltaX && !deltaY)) {
      return;
    }
    const current = win.getBounds();
    const display = this.screen?.getDisplayMatching(current) ?? this.screen?.getPrimaryDisplay();
    const workArea: WindowBounds = display
      ? display.workArea
      : { x: 0, y: 0, width: ISLAND_WINDOW_WIDTH, height: ISLAND_WINDOW_HEIGHT };
    const baseCenterX = this.customAnchor
      ? this.customAnchor.centerX
      : current.x + current.width / 2;
    const baseTopY = this.customAnchor ? this.customAnchor.topY : current.y;
    const nextAnchor = {
      centerX: baseCenterX + deltaX,
      topY: baseTopY + deltaY,
    };
    const nextBounds = computeFittedWindowBounds(workArea, this.interactiveRects, nextAnchor);
    this.customAnchor = {
      centerX: nextBounds.x + nextBounds.width / 2,
      topY: nextBounds.y,
    };
    this.clearShrinkTimer();
    win.setBounds(nextBounds);
  }

  resetPosition(): void {
    this.customAnchor = null;
    this.clearShrinkTimer();
    this.repositionTopCenter();
  }

  isVisible(): boolean {
    const win = this.getWindow();
    return win !== null && win.isVisible();
  }

  show(): void {
    this.manuallyVisible = true;
    this.hiddenForFullscreen = false;
    const win = this.getWindow();
    if (win) {
      this.repositionTopCenter();
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setIgnoreMouseEvents(false);
      win.showInactive();
    }
    this.options.onVisibilityChange?.(true);
    this.syncFullscreenPolling();
  }

  hide(): void {
    this.manuallyVisible = false;
    const win = this.getWindow();
    if (win) {
      win.hide();
    }
    this.options.onVisibilityChange?.(false);
    this.syncFullscreenPolling();
  }

  toggleVisible(): boolean {
    if (this.manuallyVisible && this.isVisible()) {
      this.hide();
      return false;
    }
    this.show();
    return true;
  }

  async withDialogOverlaySuspended<T>(fn: () => Promise<T>): Promise<T> {
    const win = this.getWindow();
    if (!win) {
      return fn();
    }
    win.setAlwaysOnTop(false);
    try {
      return await fn();
    } finally {
      if (!win.isDestroyed()) {
        win.setAlwaysOnTop(true, 'screen-saver');
        win.setIgnoreMouseEvents(false);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearShrinkTimer();
    this.stopFullscreenPolling();
    if (this.screen) {
      this.screen.off('display-metrics-changed', this.onDisplayChanged);
      this.screen.off('display-added', this.onDisplayChanged);
      this.screen.off('display-removed', this.onDisplayChanged);
      this.screen = null;
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
    this.electron = null;
  }

  private computeFittedBounds(): WindowBounds {
    const display = this.screen?.getPrimaryDisplay();
    const workArea: WindowBounds = display
      ? display.workArea
      : { x: 0, y: 0, width: ISLAND_WINDOW_WIDTH, height: ISLAND_WINDOW_HEIGHT };
    return computeFittedWindowBounds(workArea, this.interactiveRects, this.customAnchor);
  }

  private repositionTopCenter(): void {
    const win = this.getWindow();
    if (!win) {
      return;
    }
    const target = this.computeFittedBounds();
    const current = win.getBounds();
    if (
      current.x === target.x &&
      current.y === target.y &&
      current.width === target.width &&
      current.height === target.height
    ) {
      return;
    }
    win.setBounds(target);
  }

  private clearShrinkTimer(): void {
    if (this.shrinkTimer !== null) {
      clearTimeout(this.shrinkTimer);
      this.shrinkTimer = null;
    }
  }

  private applyFittedWindowSize(): void {
    const win = this.getWindow();
    if (!win) {
      return;
    }
    const target = this.computeFittedBounds();
    const current = win.getBounds();
    if (
      current.x === target.x &&
      current.y === target.y &&
      current.width === target.width &&
      current.height === target.height
    ) {
      this.clearShrinkTimer();
      return;
    }

    const growing = target.width > current.width || target.height > current.height;
    if (growing) {
      this.clearShrinkTimer();
      win.setBounds(target);
      return;
    }

    this.clearShrinkTimer();
    this.shrinkTimer = setTimeout(() => {
      this.shrinkTimer = null;
      this.repositionTopCenter();
    }, WINDOW_SHRINK_DELAY_MS);
    this.shrinkTimer.unref?.();
  }

  private syncFullscreenPolling(): void {
    const shouldPoll =
      !this.disposed &&
      process.platform === 'win32' &&
      this.fullscreenHideEnabled &&
      !this.fullscreenHidePaused &&
      this.manuallyVisible;

    if (shouldPoll && this.fullscreenTimer === null) {
      this.ensureFullscreenHelper();
      this.checkFullscreenWindow();
      this.fullscreenTimer = setInterval(() => {
        this.checkFullscreenWindow();
      }, FULLSCREEN_POLL_MS);
      this.fullscreenTimer.unref?.();
    } else if (!shouldPoll) {
      this.stopFullscreenPolling();
    }
  }

  private stopFullscreenPolling(): void {
    if (this.fullscreenTimer !== null) {
      clearInterval(this.fullscreenTimer);
      this.fullscreenTimer = null;
    }
    this.stopFullscreenHelper();
  }

  private ensureFullscreenHelper(): ChildProcess | null {
    if (this.fullscreenProc !== null) {
      return this.fullscreenProc;
    }
    if (this.disposed || this.fullscreenHelperRestarts >= MAX_FULLSCREEN_HELPER_RESTARTS) {
      return null;
    }

    let proc: ChildProcess;
    try {
      proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', FULLSCREEN_CHECK_PS],
        {
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
          env: { ...process.env, ISLAND_SELF_PID: String(process.pid) },
        },
      );
    } catch {
      this.fullscreenHelperRestarts += 1;
      return null;
    }

    this.fullscreenProc = proc;
    this.fullscreenStdoutBuffer = '';
    this.fullscreenCheckInFlight = false;

    proc.stdin?.on('error', () => {
      // Ignore EPIPE when helper exits concurrently.
    });

    proc.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.fullscreenProc !== proc) {
        return;
      }
      this.fullscreenStdoutBuffer += chunk.toString();
      let newlineIdx = this.fullscreenStdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.fullscreenStdoutBuffer.slice(0, newlineIdx).trim();
        this.fullscreenStdoutBuffer = this.fullscreenStdoutBuffer.slice(newlineIdx + 1);
        if (line === '0' || line === '1') {
          this.fullscreenCheckInFlight = false;
          this.applyFullscreenResult(line === '1');
        }
        newlineIdx = this.fullscreenStdoutBuffer.indexOf('\n');
      }
    });

    proc.stdout?.on('error', () => {
      // Exit handler cleans up helper state.
    });

    const onClose = (): void => {
      if (this.fullscreenProc === proc) {
        this.fullscreenProc = null;
        this.fullscreenStdoutBuffer = '';
        this.fullscreenCheckInFlight = false;
        if (!this.disposed && this.fullscreenHideEnabled && !this.fullscreenHidePaused) {
          this.fullscreenHelperRestarts += 1;
        }
      }
    };
    proc.once('error', onClose);
    proc.once('exit', onClose);

    return proc;
  }

  private stopFullscreenHelper(): void {
    const proc = this.fullscreenProc;
    this.fullscreenProc = null;
    this.fullscreenStdoutBuffer = '';
    this.fullscreenCheckInFlight = false;
    this.fullscreenHelperRestarts = 0;

    if (proc === null) {
      return;
    }
    try {
      if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
        proc.stdin.write('quit\n');
        proc.stdin.end();
      }
    } catch {
      // Ignore broken pipe during shutdown.
    }
    try {
      proc.kill();
    } catch {
      // Process already exited.
    }
  }

  private applyFullscreenResult(isFullscreen: boolean): void {
    if (
      this.disposed ||
      !this.fullscreenHideEnabled ||
      this.fullscreenHidePaused ||
      !this.manuallyVisible
    ) {
      return;
    }
    const win = this.getWindow();
    if (!win) {
      return;
    }
    if (isFullscreen && !this.hiddenForFullscreen) {
      this.hiddenForFullscreen = true;
      win.hide();
      this.options.onVisibilityChange?.(false);
    } else if (!isFullscreen && this.hiddenForFullscreen) {
      this.restoreFromFullscreenHide();
    }
  }

  private restoreFromFullscreenHide(): void {
    if (!this.hiddenForFullscreen) {
      return;
    }
    this.hiddenForFullscreen = false;
    const win = this.getWindow();
    if (win && this.manuallyVisible && !this.disposed) {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.showInactive();
      this.options.onVisibilityChange?.(true);
    }
  }

  private checkFullscreenWindow(): void {
    if (this.fullscreenCheckInFlight || this.disposed) {
      return;
    }
    const proc = this.ensureFullscreenHelper();
    if (!proc || !proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
      return;
    }
    this.fullscreenCheckInFlight = true;
    try {
      proc.stdin.write('check\n');
    } catch {
      this.fullscreenCheckInFlight = false;
    }
  }
}
