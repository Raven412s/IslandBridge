import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DisplayInfo, InteractiveRect } from '@islandbridge/shared';
import type { BrowserWindow, Screen } from 'electron';

export const ISLAND_WINDOW_WIDTH = 680;
export const ISLAND_WINDOW_HEIGHT = 560;

const HIT_TEST_POLL_MS = 16;
const FULLSCREEN_POLL_MS = 2000;
const MAX_FULLSCREEN_HELPER_RESTARTS = 3;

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
  private ignoringMouse = true;
  private hitTestTimer: ReturnType<typeof setInterval> | null = null;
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
    const position = this.computeTopCenterBounds();

    const win = new BrowserWindow({
      width: ISLAND_WINDOW_WIDTH,
      height: ISLAND_WINDOW_HEIGHT,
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
      focusable: false,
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
    win.setIgnoreMouseEvents(true, { forward: true });
    this.ignoringMouse = true;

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
      this.stopHitTesting();
      this.stopFullscreenPolling();
      this.win = null;
    });

    this.win = win;
    this.screen.on('display-metrics-changed', this.onDisplayChanged);
    this.screen.on('display-added', this.onDisplayChanged);
    this.screen.on('display-removed', this.onDisplayChanged);

    this.startHitTesting();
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
    this.evaluateHitTest();
  }

  setFocusable(focusable: boolean): void {
    const win = this.getWindow();
    if (!win) {
      return;
    }
    const next = Boolean(focusable);
    win.setFocusable(next);
    if (next) {
      win.focus();
    } else if (win.isFocused()) {
      win.blur();
    }
    // Modifying Win32 extended styles via setFocusable can desync WS_EX_TRANSPARENT.
    this.evaluateHitTest(true);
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
      win.showInactive();
      this.evaluateHitTest(true);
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
        this.evaluateHitTest(true);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopHitTesting();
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

  private computeTopCenterBounds(): { x: number; y: number } {
    const display = this.screen?.getPrimaryDisplay();
    if (!display) {
      return { x: 0, y: 0 };
    }
    const { workArea } = display;
    const x = Math.round(workArea.x + (workArea.width - ISLAND_WINDOW_WIDTH) / 2);
    const y = workArea.y;
    return { x, y };
  }

  private repositionTopCenter(): void {
    const win = this.getWindow();
    if (!win) {
      return;
    }
    const { x, y } = this.computeTopCenterBounds();
    win.setBounds({
      x,
      y,
      width: ISLAND_WINDOW_WIDTH,
      height: ISLAND_WINDOW_HEIGHT,
    });
    this.evaluateHitTest(true);
  }

  private startHitTesting(): void {
    if (this.hitTestTimer !== null) {
      return;
    }
    this.hitTestTimer = setInterval(() => {
      this.evaluateHitTest();
    }, HIT_TEST_POLL_MS);
    this.hitTestTimer.unref?.();
  }

  private stopHitTesting(): void {
    if (this.hitTestTimer !== null) {
      clearInterval(this.hitTestTimer);
      this.hitTestTimer = null;
    }
  }

  private evaluateHitTest(force = false): void {
    const win = this.getWindow();
    const screen = this.screen;
    if (!win || !screen || !win.isVisible()) {
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const localX = cursor.x - bounds.x;
    const localY = cursor.y - bounds.y;
    const inside = isPointInInteractiveRects(localX, localY, this.interactiveRects);
    const shouldIgnore = !inside;

    if (force || shouldIgnore !== this.ignoringMouse) {
      this.ignoringMouse = shouldIgnore;
      win.setIgnoreMouseEvents(shouldIgnore, { forward: true });
    }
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
