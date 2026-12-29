import type {
  ConflictPolicy,
  DeviceEdge,
  DeviceEvent,
  InteractiveRect,
  IslandBridge,
  MediaCommand,
  MediaState,
  NotesEvent,
  TransferEvent,
} from '@islandbridge/shared';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_CHANNELS } from '../main/ipc-channels';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const islandBridge: IslandBridge = {
  // Window & Hit-testing
  setInteractiveRects: (rects: InteractiveRect[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.windowSetInteractiveRects, rects),
  setFocusable: (focusable: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.windowSetFocusable, focusable),
  setFullscreenHide: (enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.windowSetFullscreenHide, enabled),
  getDisplayInfo: () => ipcRenderer.invoke(IPC_CHANNELS.windowGetDisplayInfo),
  moveWindowBy: (deltaX: number, deltaY: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.windowMoveBy, deltaX, deltaY),
  resetWindowPosition: () => ipcRenderer.invoke(IPC_CHANNELS.windowResetPosition),

  // Transfers & Drops
  listTransfers: () => ipcRenderer.invoke(IPC_CHANNELS.transfersList),
  pickDestinationFolder: (defaultDir?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersPickDestinationFolder, defaultDir),
  acceptTransfer: (transferId: string, destDir: string, conflictPolicy: ConflictPolicy) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersAccept, transferId, destDir, conflictPolicy),
  cancelTransfer: (transferId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersCancel, transferId),
  pauseTransfer: (transferId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersPause, transferId),
  resumeTransfer: (transferId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersResume, transferId),
  openInExplorer: (targetPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersOpenInExplorer, targetPath),
  startDragOut: (filePath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersStartDragOut, filePath),
  dismissTransfer: (transferId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersDismiss, transferId),
  getDriveFreeSpace: (targetPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersGetFreeSpace, targetPath),
  listFavoriteFolders: () => ipcRenderer.invoke(IPC_CHANNELS.transfersListFavoriteFolders),
  setFavoriteFolders: (dirs: string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.transfersSetFavoriteFolders, dirs),
  onTransferEvent: (cb: (event: TransferEvent) => void) =>
    subscribe<TransferEvent>(IPC_CHANNELS.transfersEvent, cb),

  // Devices, Network & Pairing
  getPairingInfo: () => ipcRenderer.invoke(IPC_CHANNELS.devicesGetPairingInfo),
  listDevices: () => ipcRenderer.invoke(IPC_CHANNELS.devicesList),
  updateDeviceEdge: (deviceId: string, edge: DeviceEdge) =>
    ipcRenderer.invoke(IPC_CHANNELS.devicesUpdateEdge, deviceId, edge),
  unpairDevice: (deviceId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.devicesUnpair, deviceId),
  rotatePairingPin: () => ipcRenderer.invoke(IPC_CHANNELS.devicesRotatePin),
  getNetworkDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.devicesGetNetworkDiagnostics),
  onDeviceEvent: (cb: (event: DeviceEvent) => void) =>
    subscribe<DeviceEvent>(IPC_CHANNELS.devicesEvent, cb),

  // Media
  getMediaState: () => ipcRenderer.invoke(IPC_CHANNELS.mediaGetState),
  mediaCommand: (cmd: MediaCommand, positionMs?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.mediaCommand, cmd, positionMs),
  onMediaState: (cb: (state: MediaState) => void) =>
    subscribe<MediaState>(IPC_CHANNELS.mediaState, cb),

  // Notes
  listNotes: () => ipcRenderer.invoke(IPC_CHANNELS.notesList),
  getNote: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.notesGet, id),
  createNote: (draft: { title?: string; body: string; pinned?: boolean }) =>
    ipcRenderer.invoke(IPC_CHANNELS.notesCreate, draft),
  updateNote: (id: string, patch: { title?: string; body?: string; pinned?: boolean }) =>
    ipcRenderer.invoke(IPC_CHANNELS.notesUpdate, id, patch),
  deleteNote: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.notesDelete, id),
  restoreNote: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.notesRestore, id),
  emptyTrash: () => ipcRenderer.invoke(IPC_CHANNELS.notesEmptyTrash),
  saveAttachment: (noteId: string, mimeType: string, bytesBase64: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.notesSaveAttachment, noteId, mimeType, bytesBase64),
  readAttachmentDataUrl: (relPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.notesReadAttachmentDataUrl, relPath),
  getNotesConfig: () => ipcRenderer.invoke(IPC_CHANNELS.notesGetConfig),
  chooseExternalNotesFolder: () => ipcRenderer.invoke(IPC_CHANNELS.notesChooseExternalFolder),
  openNotesFolder: () => ipcRenderer.invoke(IPC_CHANNELS.notesOpenFolder),
  onNotesEvent: (cb: (event: NotesEvent) => void) =>
    subscribe<NotesEvent>(IPC_CHANNELS.notesEvent, cb),
};

contextBridge.exposeInMainWorld('islandBridge', islandBridge);
