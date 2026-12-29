import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeviceEvent, MediaState, NotesEvent, TransferEvent } from '@islandbridge/shared';
import { app, shell } from 'electron';
import { ConfigStore } from './config-store';
import { DiscoveryService } from './discovery';
import { IPC_CHANNELS } from './ipc-channels';
import { registerIpcHandlers } from './ipc-handlers';
import { sanitizeTransferEventForLan } from './lan-events';
import { LanServer } from './lan-server';
import { MediaBridge } from './media-bridge';
import { NotesStore } from './notes-store';
import { resolveAppPaths } from './paths';
import { ensureTlsIdentity } from './tls-manager';
import { TransferManager } from './transfer-manager';
import { TrayManager } from './tray-manager';
import { IslandWindowManager } from './window-manager';

const mainDir = path.dirname(fileURLToPath(import.meta.url));

function resolveResourcePath(fileName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, fileName);
  }
  return path.resolve(mainDir, '../../resources', fileName);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  let windowManager: IslandWindowManager | null = null;
  let trayManager: TrayManager | null = null;
  let mediaBridge: MediaBridge | null = null;
  let discoveryService: DiscoveryService | null = null;
  let lanServer: LanServer | null = null;
  let notesStore: NotesStore | null = null;
  let unregisterIpc: (() => void) | null = null;
  let isQuitting = false;
  let isCleaningUp = false;

  const stopAllServices = async (): Promise<void> => {
    unregisterIpc?.();
    unregisterIpc = null;
    mediaBridge?.stop();
    mediaBridge = null;
    discoveryService?.stop();
    discoveryService = null;
    notesStore?.dispose();
    notesStore = null;
    trayManager?.destroy();
    trayManager = null;
    windowManager?.dispose();
    windowManager = null;

    const server = lanServer;
    lanServer = null;
    if (server) {
      await server.stop().catch(() => {});
    }
  };

  const sendToRenderer = (channel: string, payload: unknown): void => {
    const win = windowManager?.getWindow();
    if (!win || win.webContents.isDestroyed()) {
      return;
    }
    win.webContents.send(channel, payload);
  };

  const emitDeviceEvent = (event: DeviceEvent): void => {
    sendToRenderer(IPC_CHANNELS.devicesEvent, event);
  };

  app.on('second-instance', () => {
    windowManager?.show();
    trayManager?.refreshMenu();
  });

  app.on('window-all-closed', () => {
    // Keep IslandBridge running in the system tray until explicit Quit.
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (isCleaningUp) {
      return;
    }
    isCleaningUp = true;
    event.preventDefault();

    void stopAllServices().finally(() => {
      app.quit();
    });
  });

  void app.whenReady().then(async () => {
    if (isQuitting) {
      return;
    }
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.islandbridge.desktop');
    }

    const paths = resolveAppPaths();
    const laptopName = os.hostname() || 'IslandBridge PC';
    const iconPath = resolveResourcePath('icon.png');
    const gsmtcScriptPath = resolveResourcePath('gsmtc-bridge.ps1');

    const configStore = new ConfigStore(paths.configPath);
    await configStore.load();
    if (isQuitting) {
      await stopAllServices();
      return;
    }

    const tlsIdentity = await ensureTlsIdentity(paths.tlsDir);
    if (isQuitting) {
      await stopAllServices();
      return;
    }

    const storeNotes = new NotesStore(
      paths.notesInternalDir,
      () => configStore.getConfig().externalNotesFolder,
      (dir) => configStore.setExternalNotesFolder(dir),
      (event: NotesEvent) => {
        sendToRenderer(IPC_CHANNELS.notesEvent, event);
      },
    );
    notesStore = storeNotes;
    await storeNotes.init();
    if (isQuitting) {
      storeNotes.dispose();
      await stopAllServices();
      return;
    }

    const transferOwners = new Map<string, string>();
    const transferManager = new TransferManager(
      paths.transfersPath,
      undefined,
      (event: TransferEvent) => {
        if ('transfer' in event && event.transfer) {
          transferOwners.set(event.transfer.id, event.transfer.deviceId);
        }

        sendToRenderer(IPC_CHANNELS.transfersEvent, event);

        const sanitized = sanitizeTransferEventForLan(event, (id) => transferOwners.get(id));
        if (sanitized && lanServer) {
          lanServer.sendEventToDevice(sanitized.deviceId, sanitized.payload);
        }

        if (event.type === 'dismissed') {
          transferOwners.delete(event.transferId);
        }
      },
    );
    await transferManager.init();
    if (isQuitting) {
      await stopAllServices();
      return;
    }
    for (const transfer of transferManager.listTransfers()) {
      transferOwners.set(transfer.id, transfer.deviceId);
    }

    const server = new LanServer({
      configStore,
      transferManager,
      tlsIdentity,
      laptopName,
      onDevicePaired: (device) => {
        emitDeviceEvent({ type: 'paired', device });
      },
    });
    lanServer = server;

    const discovery = new DiscoveryService();
    discoveryService = discovery;

    try {
      const started = await server.start(configStore.getConfig().port);
      if (isQuitting) {
        await server.stop().catch(() => {});
        await stopAllServices();
        return;
      }
      discovery.start({
        port: started.port,
        laptopName,
        fingerprintSha256: started.fingerprintSha256,
      });
    } catch (error) {
      console.error('Failed to start IslandBridge LAN server:', error);
    }
    if (isQuitting) {
      await stopAllServices();
      return;
    }

    const media = new MediaBridge({
      scriptPath: gsmtcScriptPath,
      onState: (state: MediaState) => {
        sendToRenderer(IPC_CHANNELS.mediaState, state);
      },
    });
    mediaBridge = media;
    media.start();

    const preloadPath = path.resolve(mainDir, '../preload/index.cjs');
    const rendererHtmlPath = path.resolve(mainDir, '../renderer/index.html');
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;

    const wm = new IslandWindowManager({
      preloadPath,
      rendererUrl,
      rendererHtmlPath,
      onVisibilityChange: () => {
        trayManager?.refreshMenu();
      },
    });
    windowManager = wm;
    wm.setFullscreenHide(configStore.getConfig().fullscreenHide);

    unregisterIpc = registerIpcHandlers({
      windowManager: wm,
      configStore,
      tlsIdentity,
      transferManager,
      lanServer: server,
      notesStore: storeNotes,
      mediaBridge: media,
      laptopName,
      iconPath,
      emitDeviceEvent,
    });

    await wm.create();
    if (isQuitting) {
      wm.dispose();
      await stopAllServices();
      return;
    }

    const tray = new TrayManager({
      iconPath,
      isVisible: () => wm.isVisible(),
      isFullscreenHidePaused: () => wm.isFullscreenHidePaused(),
      onToggleVisible: () => {
        wm.toggleVisible();
      },
      onTogglePauseFullscreenHide: (paused) => {
        wm.setFullscreenHidePaused(paused);
      },
      onOpenNotesFolder: () => {
        const cfg = storeNotes.getConfig();
        const dir = cfg.externalAvailable && cfg.externalDir ? cfg.externalDir : cfg.internalDir;
        void shell.openPath(dir);
      },
      onRotatePairingPin: () => {
        void configStore
          .rotatePairingPin()
          .then((pairingPin) => {
            emitDeviceEvent({ type: 'pin-rotated', pairingPin });
          })
          .catch((err) => {
            console.error('[IslandBridge] Failed to rotate pairing PIN:', err);
          });
      },
      onQuit: () => {
        app.quit();
      },
    });
    trayManager = tray;
    tray.create();
  });
}
