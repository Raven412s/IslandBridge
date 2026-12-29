import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ConflictPolicySchema,
  type DeviceEvent,
  DeviceEdgeSchema,
  type InteractiveRect,
  type MediaCommand,
  type PairingInfo,
} from '@islandbridge/shared';
import { dialog, ipcMain, type IpcMainInvokeEvent, shell } from 'electron';
import QRCode from 'qrcode';
import type { ConfigStore } from './config-store';
import { startCopySafeDragOut } from './drag-out';
import { IPC_CHANNELS } from './ipc-channels';
import type { LanServer } from './lan-server';
import type { MediaBridge } from './media-bridge';
import { getNetworkDiagnostics } from './network-diagnostics';
import type { NotesStore } from './notes-store';
import type { TlsIdentity } from './tls-manager';
import type { TransferManager } from './transfer-manager';
import type { IslandWindowManager } from './window-manager';

const VALID_MEDIA_COMMANDS = new Set<MediaCommand>([
  'play',
  'pause',
  'toggle',
  'next',
  'prev',
  'seek',
]);

export interface IpcHandlerDeps {
  windowManager: IslandWindowManager;
  configStore: ConfigStore;
  tlsIdentity: TlsIdentity;
  transferManager: TransferManager;
  lanServer: LanServer;
  notesStore: NotesStore;
  mediaBridge: MediaBridge;
  laptopName: string;
  iconPath: string;
  emitDeviceEvent: (event: DeviceEvent) => void;
}

export async function buildPairingInfo(deps: {
  configStore: ConfigStore;
  lanServer: LanServer;
  tlsIdentity: TlsIdentity;
  laptopName: string;
}): Promise<PairingInfo> {
  const port = deps.lanServer.getPort() || deps.configStore.getConfig().port;
  const diagnostics = getNetworkDiagnostics(port);
  const hostCandidates = diagnostics.hostCandidates;
  const pairingPin = deps.configStore.getPairingPin();
  const certFingerprintSha256 = deps.tlsIdentity.fingerprintSha256;

  const qrPayload = JSON.stringify({
    hostCandidates,
    port,
    pairingPin,
    certFingerprintSha256,
    laptopName: deps.laptopName,
  });

  let qrDataUrl: string | null = null;
  try {
    qrDataUrl = await QRCode.toDataURL(qrPayload, {
      margin: 2,
      width: 512,
      errorCorrectionLevel: 'M',
    });
  } catch {
    qrDataUrl = null;
  }

  const firstHost = hostCandidates[0];
  const sendUrl = firstHost ? `https://${firstHost}:${port}/send` : null;

  return {
    laptopName: deps.laptopName,
    port,
    hostCandidates,
    pairingPin,
    certFingerprintSha256,
    qrPayload,
    qrDataUrl,
    sendUrl,
  };
}

export function registerIpcHandlers(deps: IpcHandlerDeps): () => void {
  const assertIslandSender = (event: IpcMainInvokeEvent): void => {
    const win = deps.windowManager.getWindow();
    if (!win || event.sender.id !== win.webContents.id) {
      throw new Error('Unauthorized IPC sender');
    }
  };

  const registeredChannels: string[] = [];
  const handle = <Args extends unknown[], Result>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
  ): void => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, ...args) => {
      assertIslandSender(event);
      return handler(event, ...(args as Args));
    });
    registeredChannels.push(channel);
  };

  // Window & Hit-testing
  handle(IPC_CHANNELS.windowSetInteractiveRects, (_event, rects: unknown) => {
    if (!Array.isArray(rects)) {
      throw new Error('Interactive rects must be an array');
    }
    deps.windowManager.setInteractiveRects(rects as InteractiveRect[]);
  });

  handle(IPC_CHANNELS.windowSetFocusable, (_event, focusable: unknown) => {
    deps.windowManager.setFocusable(Boolean(focusable));
  });

  handle(IPC_CHANNELS.windowSetFullscreenHide, async (_event, enabled: unknown) => {
    const next = Boolean(enabled);
    await deps.configStore.setFullscreenHide(next);
    deps.windowManager.setFullscreenHide(next);
  });

  handle(IPC_CHANNELS.windowGetDisplayInfo, () => {
    return deps.windowManager.getDisplayInfo();
  });

  handle(IPC_CHANNELS.windowMoveBy, (_event, deltaX: unknown, deltaY: unknown) => {
    if (
      typeof deltaX !== 'number' ||
      typeof deltaY !== 'number' ||
      !Number.isFinite(deltaX) ||
      !Number.isFinite(deltaY)
    ) {
      return;
    }
    deps.windowManager.moveBy(deltaX, deltaY);
  });

  handle(IPC_CHANNELS.windowResetPosition, () => {
    deps.windowManager.resetPosition();
  });

  // Transfers & Drops
  handle(IPC_CHANNELS.transfersList, () => {
    return deps.transferManager.listTransfers();
  });

  handle(IPC_CHANNELS.transfersPickDestinationFolder, async (_event, defaultDir?: unknown) => {
    const initialPath =
      typeof defaultDir === 'string' && defaultDir.trim().length > 0
        ? defaultDir.trim()
        : undefined;
    return deps.windowManager.withDialogOverlaySuspended(async () => {
      const result = await dialog.showOpenDialog({
        title: 'Choose destination folder',
        properties: ['openDirectory', 'createDirectory'],
        ...(initialPath ? { defaultPath: initialPath } : {}),
      });
      if (result.canceled || !result.filePaths[0]) {
        return null;
      }
      return result.filePaths[0];
    });
  });

  handle(
    IPC_CHANNELS.transfersAccept,
    async (_event, transferId: unknown, destDir: unknown, conflictPolicy: unknown) => {
      if (typeof transferId !== 'string' || typeof destDir !== 'string') {
        throw new Error('Invalid transfer acceptance arguments');
      }
      const policy = ConflictPolicySchema.parse(conflictPolicy);
      return deps.transferManager.acceptTransfer(transferId, destDir, policy);
    },
  );

  handle(IPC_CHANNELS.transfersCancel, async (_event, transferId: unknown) => {
    if (typeof transferId !== 'string') {
      throw new Error('Invalid transferId');
    }
    await deps.transferManager.cancelTransfer(transferId);
  });

  handle(IPC_CHANNELS.transfersPause, async (_event, transferId: unknown) => {
    if (typeof transferId !== 'string') {
      throw new Error('Invalid transferId');
    }
    await deps.transferManager.pauseTransfer(transferId);
  });

  handle(IPC_CHANNELS.transfersResume, async (_event, transferId: unknown) => {
    if (typeof transferId !== 'string') {
      throw new Error('Invalid transferId');
    }
    return deps.transferManager.resumeTransfer(transferId);
  });

  handle(IPC_CHANNELS.transfersOpenInExplorer, async (_event, targetPath: unknown) => {
    if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
      throw new Error('Target path must not be empty');
    }
    const resolved = path.resolve(targetPath);
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) {
      const err = await shell.openPath(resolved);
      if (err) {
        throw new Error(err);
      }
    } else {
      shell.showItemInFolder(resolved);
    }
  });

  // Keep synchronous (no await before startDrag) for native Windows OLE drag initiation.
  handle(IPC_CHANNELS.transfersStartDragOut, (event, filePath: unknown) => {
    if (typeof filePath !== 'string') {
      return { ok: false, error: 'File path must be a string' };
    }
    return startCopySafeDragOut(event.sender, filePath, deps.iconPath);
  });

  handle(IPC_CHANNELS.transfersDismiss, async (_event, transferId: unknown) => {
    if (typeof transferId !== 'string') {
      throw new Error('Invalid transferId');
    }
    await deps.transferManager.dismissTransfer(transferId);
  });

  handle(IPC_CHANNELS.transfersGetFreeSpace, async (_event, targetPath: unknown) => {
    if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
      throw new Error('Target path must not be empty');
    }
    return deps.transferManager.getFreeSpace(targetPath);
  });

  handle(IPC_CHANNELS.transfersListFavoriteFolders, () => {
    return deps.configStore.getConfig().favoriteFolders;
  });

  handle(IPC_CHANNELS.transfersSetFavoriteFolders, async (_event, dirs: unknown) => {
    if (!Array.isArray(dirs) || !dirs.every((d) => typeof d === 'string')) {
      throw new Error('Favorite folders must be an array of strings');
    }
    return deps.configStore.setFavoriteFolders(dirs);
  });

  // Devices, Network & Pairing
  handle(IPC_CHANNELS.devicesGetPairingInfo, () => {
    return buildPairingInfo({
      configStore: deps.configStore,
      lanServer: deps.lanServer,
      tlsIdentity: deps.tlsIdentity,
      laptopName: deps.laptopName,
    });
  });

  handle(IPC_CHANNELS.devicesList, () => {
    return deps.configStore.getConfig().pairedDevices;
  });

  handle(IPC_CHANNELS.devicesUpdateEdge, async (_event, deviceId: unknown, edge: unknown) => {
    if (typeof deviceId !== 'string') {
      throw new Error('Invalid deviceId');
    }
    const validatedEdge = DeviceEdgeSchema.parse(edge);
    const device = await deps.configStore.updateDeviceEdge(deviceId, validatedEdge);
    deps.emitDeviceEvent({ type: 'updated', device });
    deps.lanServer.sendEventToDevice(deviceId, {
      type: 'device:edge-updated',
      edge: validatedEdge,
    });
    return device;
  });

  handle(IPC_CHANNELS.devicesUnpair, async (_event, deviceId: unknown) => {
    if (typeof deviceId !== 'string') {
      throw new Error('Invalid deviceId');
    }
    const removed = await deps.configStore.unpairDevice(deviceId);
    if (removed) {
      deps.lanServer.disconnectDevice(deviceId);
      deps.emitDeviceEvent({ type: 'unpaired', deviceId });
    }
  });

  handle(IPC_CHANNELS.devicesRotatePin, async () => {
    const pairingPin = await deps.configStore.rotatePairingPin();
    deps.emitDeviceEvent({ type: 'pin-rotated', pairingPin });
    return pairingPin;
  });

  handle(IPC_CHANNELS.devicesGetNetworkDiagnostics, () => {
    const port = deps.lanServer.getPort() || deps.configStore.getConfig().port;
    return getNetworkDiagnostics(port);
  });

  // Media
  handle(IPC_CHANNELS.mediaGetState, () => {
    return deps.mediaBridge.getState();
  });

  handle(IPC_CHANNELS.mediaCommand, (_event, cmd: unknown, positionMs?: unknown) => {
    if (typeof cmd !== 'string' || !VALID_MEDIA_COMMANDS.has(cmd as MediaCommand)) {
      throw new Error(`Unsupported media command: ${String(cmd)}`);
    }
    const pos = typeof positionMs === 'number' && Number.isFinite(positionMs) ? positionMs : undefined;
    deps.mediaBridge.sendCommand(cmd as MediaCommand, pos);
  });

  // Notes
  handle(IPC_CHANNELS.notesList, () => {
    return deps.notesStore.listNotes();
  });

  handle(IPC_CHANNELS.notesGet, (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Invalid note id');
    }
    return deps.notesStore.getNote(id);
  });

  handle(IPC_CHANNELS.notesCreate, (_event, draft: unknown) => {
    if (typeof draft !== 'object' || draft === null) {
      throw new Error('Invalid note draft');
    }
    const input = draft as { title?: unknown; body?: unknown; pinned?: unknown };
    if (typeof input.body !== 'string') {
      throw new Error('Note body must be a string');
    }
    return deps.notesStore.createNote({
      ...(typeof input.title === 'string' ? { title: input.title } : {}),
      body: input.body,
      ...(typeof input.pinned === 'boolean' ? { pinned: input.pinned } : {}),
    });
  });

  handle(IPC_CHANNELS.notesUpdate, (_event, id: unknown, patch: unknown) => {
    if (typeof id !== 'string' || typeof patch !== 'object' || patch === null) {
      throw new Error('Invalid note update arguments');
    }
    const input = patch as { title?: unknown; body?: unknown; pinned?: unknown };
    return deps.notesStore.updateNote(id, {
      ...(typeof input.title === 'string' ? { title: input.title } : {}),
      ...(typeof input.body === 'string' ? { body: input.body } : {}),
      ...(typeof input.pinned === 'boolean' ? { pinned: input.pinned } : {}),
    });
  });

  handle(IPC_CHANNELS.notesDelete, (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Invalid note id');
    }
    return deps.notesStore.deleteNote(id);
  });

  handle(IPC_CHANNELS.notesRestore, (_event, id: unknown) => {
    if (typeof id !== 'string') {
      throw new Error('Invalid note id');
    }
    return deps.notesStore.restoreNote(id);
  });

  handle(IPC_CHANNELS.notesEmptyTrash, () => {
    return deps.notesStore.emptyTrash();
  });

  handle(
    IPC_CHANNELS.notesSaveAttachment,
    (_event, noteId: unknown, mimeType: unknown, bytesBase64: unknown) => {
      if (
        typeof noteId !== 'string' ||
        typeof mimeType !== 'string' ||
        typeof bytesBase64 !== 'string'
      ) {
        throw new Error('Invalid attachment arguments');
      }
      return deps.notesStore.saveAttachment(noteId, mimeType, bytesBase64);
    },
  );

  handle(IPC_CHANNELS.notesReadAttachmentDataUrl, (_event, relPath: unknown) => {
    if (typeof relPath !== 'string') {
      throw new Error('Invalid attachment path');
    }
    return deps.notesStore.readAttachmentDataUrl(relPath);
  });

  handle(IPC_CHANNELS.notesGetConfig, () => {
    return deps.notesStore.getConfig();
  });

  handle(IPC_CHANNELS.notesChooseExternalFolder, async () => {
    const current = deps.notesStore.getConfig().externalDir;
    const chosen = await deps.windowManager.withDialogOverlaySuspended(async () => {
      const result = await dialog.showOpenDialog({
        title: 'Choose external Notes folder',
        properties: ['openDirectory', 'createDirectory'],
        ...(current ? { defaultPath: current } : {}),
      });
      if (result.canceled || !result.filePaths[0]) {
        return null;
      }
      return result.filePaths[0];
    });
    if (!chosen) {
      return null;
    }
    return deps.notesStore.chooseExternalFolder(chosen);
  });

  handle(IPC_CHANNELS.notesOpenFolder, async () => {
    const config = deps.notesStore.getConfig();
    const targetDir =
      config.externalAvailable && config.externalDir
        ? config.externalDir
        : config.internalDir;
    const err = await shell.openPath(targetDir);
    if (err) {
      throw new Error(err);
    }
  });

  return () => {
    for (const channel of registeredChannels) {
      ipcMain.removeHandler(channel);
    }
  };
}
