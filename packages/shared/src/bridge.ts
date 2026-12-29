import type {
  ConflictPolicy,
  DeviceEdge,
  DeviceEvent,
  DisplayInfo,
  InteractiveRect,
  MediaCommand,
  MediaState,
  NetworkDiagnostics,
  NoteDocument,
  NotesConfig,
  NotesEvent,
  NoteSummary,
  PairedDevice,
  PairingInfo,
  TransferEvent,
  TransferRecord,
} from './types';

export interface IslandBridge {
  // Window & Hit-testing
  setInteractiveRects(rects: InteractiveRect[]): Promise<void>;
  setFocusable(focusable: boolean): Promise<void>;
  setFullscreenHide(enabled: boolean): Promise<void>;
  getDisplayInfo(): Promise<DisplayInfo>;
  moveWindowBy(deltaX: number, deltaY: number): Promise<void>;
  resetWindowPosition(): Promise<void>;

  // Transfers & Drops
  listTransfers(): Promise<TransferRecord[]>;
  pickDestinationFolder(defaultDir?: string): Promise<string | null>;
  acceptTransfer(
    transferId: string,
    destDir: string,
    conflictPolicy: ConflictPolicy,
  ): Promise<TransferRecord>;
  cancelTransfer(transferId: string): Promise<void>;
  pauseTransfer(transferId: string): Promise<void>;
  resumeTransfer(transferId: string): Promise<TransferRecord>;
  openInExplorer(targetPath: string): Promise<void>;
  startDragOut(filePath: string): Promise<{ ok: boolean; error?: string }>;
  dismissTransfer(transferId: string): Promise<void>;
  getDriveFreeSpace(targetPath: string): Promise<number>;
  listFavoriteFolders(): Promise<string[]>;
  setFavoriteFolders(dirs: string[]): Promise<string[]>;
  onTransferEvent(cb: (event: TransferEvent) => void): () => void;

  // Devices, Network & Pairing
  getPairingInfo(): Promise<PairingInfo>;
  listDevices(): Promise<PairedDevice[]>;
  updateDeviceEdge(deviceId: string, edge: DeviceEdge): Promise<PairedDevice>;
  unpairDevice(deviceId: string): Promise<void>;
  rotatePairingPin(): Promise<string>;
  getNetworkDiagnostics(): Promise<NetworkDiagnostics>;
  onDeviceEvent(cb: (event: DeviceEvent) => void): () => void;

  // Media
  getMediaState(): Promise<MediaState>;
  mediaCommand(cmd: MediaCommand, positionMs?: number): Promise<void>;
  onMediaState(cb: (state: MediaState) => void): () => void;

  // Notes
  listNotes(): Promise<NoteSummary[]>;
  getNote(id: string): Promise<NoteDocument | null>;
  createNote(draft: {
    title?: string;
    body: string;
    pinned?: boolean;
  }): Promise<NoteDocument>;
  updateNote(
    id: string,
    patch: {
      title?: string;
      body?: string;
      pinned?: boolean;
    },
  ): Promise<NoteDocument>;
  deleteNote(id: string): Promise<void>;
  restoreNote(id: string): Promise<NoteDocument | null>;
  emptyTrash(): Promise<void>;
  saveAttachment(
    noteId: string,
    mimeType: string,
    bytesBase64: string,
  ): Promise<{ relPath: string }>;
  readAttachmentDataUrl(relPath: string): Promise<string | null>;
  getNotesConfig(): Promise<NotesConfig>;
  chooseExternalNotesFolder(): Promise<NotesConfig | null>;
  openNotesFolder(): Promise<void>;
  onNotesEvent(cb: (event: NotesEvent) => void): () => void;
}
