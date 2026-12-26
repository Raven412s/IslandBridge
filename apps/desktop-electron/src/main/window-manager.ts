import { execFile } from 'node:child_process';
import type { DisplayInfo, InteractiveRect } from '@islandbridge/shared';
import type { BrowserWindow, Screen } from 'electron';

export const ISLAND_WINDOW_WIDTH = 680;
export const ISLAND_WINDOW_HEIGHT = 560;

const HIT_TEST_POLL_MS = 32;
const FULLSCREEN_POLL_MS = 2000;

const FULLSCREEN_CHECK_PS = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class WinFsCheck {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);',
  '}',
  '"@ -ErrorAction Stop',
  '$h = [WinFsCheck]::GetForegroundWindow()',
  'if ($h -eq [IntPtr]::Zero) { "0"; exit 0 }',
  '[uint32]$fgPid = 0',
  '[void][WinFsCheck]::GetWindowThreadProcessId($h, [ref]$fgPid)',
  'if ($fgPid -eq $env:ISLAND_SELF_PID) { "0"; exit 0 }',
  '$r = New-Object WinFsCheck+RECT',
  'if (-not [WinFsCheck]::GetWindowRect($h, [ref]$r)) { "0"; exit 0 }',
  '$sw = [WinFsCheck]::GetSystemMetrics(0)',
  '$sh = [WinFsCheck]::GetSystemMetrics(1)',
  'if ($r.Left -le 0 -and $r.Top -le 0 -and $r.Right -ge $sw -and $r.Bottom -ge $sh) { "1" } else { "0" }',
].join('\n');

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
  private fullscreenCheckInFlight = false;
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
      const allowedDevOrigin = this.options.rendererUrl
        ? new URL(this.options.rendererUrl).origin
        : null;
      const isAllowedDev =
        allowedDevOrigin !== null && targetUrl.startsWith(allowedDevOrigin);
      const isLocalFile = targetUrl.startsWith('file://');
      if (!isAllowedDev && !isLocalFile) {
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

  private evaluateHitTest(): void {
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

    if (shouldIgnore !== this.ignoringMouse) {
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
    this.fullscreenCheckInFlight = true;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', FULLSCREEN_CHECK_PS],
      {
        windowsHide: true,
        timeout: 1500,
        env: { ...process.env, ISLAND_SELF_PID: String(process.pid) },
      },
      (error, stdout) => {
        this.fullscreenCheckInFlight = false;
        if (
          error ||
          this.disposed ||
          !this.fullscreenHideEnabled ||
          this.fullscreenHidePaused ||
          !this.manuallyVisible
        ) {
          return;
        }
        const isFullscreen = stdout.trim() === '1';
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
      },
    );
  }
}
