import type {
  ConflictPolicy,
  DeviceEdge,
  DeviceEvent,
  DisplayInfo,
  InteractiveRect,
  IslandBridge,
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
} from '@islandbridge/shared';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

function subscribe<T>(eventName: string, cb: (payload: T) => void): () => void {
  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  void listen<T>(eventName, (event) => {
    if (!disposed) {
      cb(event.payload);
    }
  }).then((fn) => {
    if (disposed) {
      fn();
    } else {
      unlisten = fn;
    }
  });

  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}

export function createTauriBridge(): IslandBridge {
  return {
    // Window & Hit-testing
    setInteractiveRects: (rects: InteractiveRect[]) =>
      invoke<void>('window_set_interactive_rects', { rects }),
    setFocusable: (focusable: boolean) =>
      invoke<void>('window_set_focusable', { focusable }),
    setFullscreenHide: (enabled: boolean) =>
      invoke<void>('window_set_fullscreen_hide', { enabled }),
    getDisplayInfo: () => invoke<DisplayInfo>('window_get_display_info'),
    moveWindowBy: (deltaX: number, deltaY: number) =>
      invoke<void>('window_move_by', { deltaX, deltaY }),
    resetWindowPosition: () => invoke<void>('window_reset_position'),

    // Transfers & Drops
    listTransfers: () => invoke<TransferRecord[]>('transfers_list'),
    pickDestinationFolder: (defaultDir?: string) =>
      invoke<string | null>('transfers_pick_destination_folder', {
        defaultDir: defaultDir ?? null,
      }),
    acceptTransfer: (
      transferId: string,
      destDir: string,
      conflictPolicy: ConflictPolicy,
    ) =>
      invoke<TransferRecord>('transfers_accept', {
        transferId,
        destDir,
        conflictPolicy,
      }),
    cancelTransfer: (transferId: string) =>
      invoke<void>('transfers_cancel', { transferId }),
    pauseTransfer: (transferId: string) =>
      invoke<void>('transfers_pause', { transferId }),
    resumeTransfer: (transferId: string) =>
      invoke<TransferRecord>('transfers_resume', { transferId }),
    openInExplorer: (targetPath: string) =>
      invoke<void>('transfers_open_in_explorer', { targetPath }),
    startDragOut: (filePath: string) =>
      invoke<{ ok: boolean; error?: string }>('transfers_start_drag_out', {
        filePath,
      }),
    dismissTransfer: (transferId: string) =>
      invoke<void>('transfers_dismiss', { transferId }),
    getDriveFreeSpace: (targetPath: string) =>
      invoke<number>('transfers_get_free_space', { targetPath }),
    listFavoriteFolders: () =>
      invoke<string[]>('transfers_list_favorite_folders'),
    setFavoriteFolders: (dirs: string[]) =>
      invoke<string[]>('transfers_set_favorite_folders', { dirs }),
    onTransferEvent: (cb: (event: TransferEvent) => void) =>
      subscribe<TransferEvent>('islandbridge://transfer', cb),

    // Devices, Network & Pairing
    getPairingInfo: () => invoke<PairingInfo>('devices_get_pairing_info'),
    listDevices: () => invoke<PairedDevice[]>('devices_list'),
    updateDeviceEdge: (deviceId: string, edge: DeviceEdge) =>
      invoke<PairedDevice>('devices_update_edge', { deviceId, edge }),
    unpairDevice: (deviceId: string) =>
      invoke<void>('devices_unpair', { deviceId }),
    rotatePairingPin: () => invoke<string>('devices_rotate_pin'),
    getNetworkDiagnostics: () =>
      invoke<NetworkDiagnostics>('devices_get_network_diagnostics'),
    onDeviceEvent: (cb: (event: DeviceEvent) => void) =>
      subscribe<DeviceEvent>('islandbridge://device', cb),

    // Media
    getMediaState: () => invoke<MediaState>('media_get_state'),
    mediaCommand: (cmd: MediaCommand, positionMs?: number) =>
      invoke<void>('media_command', {
        cmd,
        positionMs: positionMs ?? null,
      }),
    onMediaState: (cb: (state: MediaState) => void) =>
      subscribe<MediaState>('islandbridge://media', cb),

    // Notes
    listNotes: () => invoke<NoteSummary[]>('notes_list'),
    getNote: (id: string) => invoke<NoteDocument | null>('notes_get', { id }),
    createNote: (draft: { title?: string; body: string; pinned?: boolean }) =>
      invoke<NoteDocument>('notes_create', { draft }),
    updateNote: (
      id: string,
      patch: { title?: string; body?: string; pinned?: boolean },
    ) => invoke<NoteDocument>('notes_update', { id, patch }),
    deleteNote: (id: string) => invoke<void>('notes_delete', { id }),
    restoreNote: (id: string) =>
      invoke<NoteDocument | null>('notes_restore', { id }),
    emptyTrash: () => invoke<void>('notes_empty_trash'),
    saveAttachment: (noteId: string, mimeType: string, bytesBase64: string) =>
      invoke<{ relPath: string }>('notes_save_attachment', {
        noteId,
        mimeType,
        bytesBase64,
      }),
    readAttachmentDataUrl: (relPath: string) =>
      invoke<string | null>('notes_read_attachment_data_url', { relPath }),
    getNotesConfig: () => invoke<NotesConfig>('notes_get_config'),
    chooseExternalNotesFolder: () =>
      invoke<NotesConfig | null>('notes_choose_external_folder'),
    openNotesFolder: () => invoke<void>('notes_open_folder'),
    onNotesEvent: (cb: (event: NotesEvent) => void) =>
      subscribe<NotesEvent>('islandbridge://notes', cb),
  };
}
