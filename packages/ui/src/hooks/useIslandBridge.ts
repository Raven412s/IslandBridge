import type {
  DeviceEvent,
  IslandBridge,
  MediaState,
  NetworkDiagnostics,
  NotesConfig,
  NotesEvent,
  NoteSummary,
  PairedDevice,
  PairingInfo,
  TransferEvent,
  TransferRecord,
} from '@islandbridge/shared';
import { useCallback, useEffect, useState } from 'react';

const EMPTY_MEDIA: MediaState = {
  playing: false,
  title: '',
  artist: '',
  album: '',
  sourceApp: '',
  positionMs: 0,
  durationMs: 0,
  thumbnailDataUrl: null,
  canSeek: false,
  updatedAt: '',
};

function sortNotes(list: NoteSummary[]): NoteSummary[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function upsertTransfer(list: TransferRecord[], next: TransferRecord): TransferRecord[] {
  const idx = list.findIndex((t) => t.id === next.id);
  if (idx < 0) return [next, ...list];
  const copy = [...list];
  copy[idx] = next;
  return copy;
}

function applyTransferEvent(list: TransferRecord[], event: TransferEvent): TransferRecord[] {
  switch (event.type) {
    case 'offer':
    case 'accepted':
    case 'completed':
      return upsertTransfer(list, event.transfer);
    case 'progress':
      return list.map((item) => {
        if (item.id !== event.transferId) return item;
        return {
          ...item,
          status: item.status === 'WAITING_DEST' ? 'TRANSFERRING' : item.status,
          bytesReceived: event.totalBytesReceived,
          totalBytes: event.totalBytes,
          files: item.files.map((f) =>
            f.fileId === event.fileId
              ? { ...f, bytesReceived: event.fileBytesReceived, status: 'TRANSFERRING' }
              : f,
          ),
        };
      });
    case 'status':
      if (event.transfer) return upsertTransfer(list, event.transfer);
      return list.map((item) =>
        item.id === event.transferId
          ? { ...item, status: event.status, error: event.error }
          : item,
      );
    case 'failed':
      if (event.transfer) return upsertTransfer(list, event.transfer);
      return list.map((item) =>
        item.id === event.transferId
          ? { ...item, status: 'FAILED', error: event.error }
          : item,
      );
    case 'dismissed':
      return list.filter((item) => item.id !== event.transferId);
  }
}

export interface PairedDeviceNotification {
  device: PairedDevice;
  seq: number;
}

export interface IslandBridgeState {
  bridge: IslandBridge | null;
  ready: boolean;
  transfers: TransferRecord[];
  devices: PairedDevice[];
  lastPairedEvent: PairedDeviceNotification | null;
  media: MediaState;
  notes: NoteSummary[];
  notesConfig: NotesConfig | null;
  pairing: PairingInfo | null;
  diagnostics: NetworkDiagnostics | null;
  favorites: string[];
  fullscreenHide: boolean;
  setTransfers: React.Dispatch<React.SetStateAction<TransferRecord[]>>;
  setDevices: React.Dispatch<React.SetStateAction<PairedDevice[]>>;
  setNotes: React.Dispatch<React.SetStateAction<NoteSummary[]>>;
  setNotesConfig: React.Dispatch<React.SetStateAction<NotesConfig | null>>;
  setFavorites: React.Dispatch<React.SetStateAction<string[]>>;
  setPairing: React.Dispatch<React.SetStateAction<PairingInfo | null>>;
  refreshPairingAndDiagnostics: () => Promise<void>;
  refreshNotes: () => Promise<void>;
  toggleFullscreenHide: (enabled: boolean) => Promise<void>;
}

export function useIslandBridge(): IslandBridgeState {
  const bridge = typeof window !== 'undefined' ? (window.islandBridge ?? null) : null;

  const [ready, setReady] = useState(false);
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [lastPairedEvent, setLastPairedEvent] = useState<PairedDeviceNotification | null>(null);
  const [media, setMedia] = useState<MediaState>(EMPTY_MEDIA);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [notesConfig, setNotesConfig] = useState<NotesConfig | null>(null);
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [diagnostics, setDiagnostics] = useState<NetworkDiagnostics | null>(null);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [fullscreenHide, setFullscreenHide] = useState(false);

  const refreshPairingAndDiagnostics = useCallback(async () => {
    if (!bridge) return;
    const [nextPairing, nextDiag] = await Promise.all([
      bridge.getPairingInfo(),
      bridge.getNetworkDiagnostics(),
    ]);
    setPairing(nextPairing);
    setDiagnostics(nextDiag);
  }, [bridge]);

  const refreshNotes = useCallback(async () => {
    if (!bridge) return;
    const [nextNotes, nextCfg] = await Promise.all([
      bridge.listNotes(),
      bridge.getNotesConfig(),
    ]);
    setNotes(sortNotes(nextNotes));
    setNotesConfig(nextCfg);
  }, [bridge]);

  const toggleFullscreenHide = useCallback(
    async (enabled: boolean) => {
      setFullscreenHide(enabled);
      await bridge?.setFullscreenHide(enabled);
    },
    [bridge],
  );

  useEffect(() => {
    if (!bridge) {
      setReady(true);
      return;
    }

    let cancelled = false;

    const hydrate = async (): Promise<void> => {
      try {
        const [
          initialTransfers,
          initialDevices,
          initialMedia,
          initialNotes,
          initialNotesConfig,
          initialPairing,
          initialDiag,
          initialFavorites,
        ] = await Promise.allSettled([
          bridge.listTransfers(),
          bridge.listDevices(),
          bridge.getMediaState(),
          bridge.listNotes(),
          bridge.getNotesConfig(),
          bridge.getPairingInfo(),
          bridge.getNetworkDiagnostics(),
          bridge.listFavoriteFolders(),
        ]);

        if (cancelled) return;
        if (initialTransfers.status === 'fulfilled') setTransfers(initialTransfers.value);
        if (initialDevices.status === 'fulfilled') setDevices(initialDevices.value);
        if (initialMedia.status === 'fulfilled') setMedia(initialMedia.value);
        if (initialNotes.status === 'fulfilled') setNotes(sortNotes(initialNotes.value));
        if (initialNotesConfig.status === 'fulfilled') setNotesConfig(initialNotesConfig.value);
        if (initialPairing.status === 'fulfilled') setPairing(initialPairing.value);
        if (initialDiag.status === 'fulfilled') setDiagnostics(initialDiag.value);
        if (initialFavorites.status === 'fulfilled') setFavorites(initialFavorites.value);
      } finally {
        if (!cancelled) setReady(true);
      }
    };

    void hydrate();

    const offTransfer = bridge.onTransferEvent((event: TransferEvent) => {
      setTransfers((prev) => applyTransferEvent(prev, event));
    });

    const offDevice = bridge.onDeviceEvent((event: DeviceEvent) => {
      if (event.type === 'paired' || event.type === 'updated') {
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.id === event.device.id);
          if (idx < 0) return [...prev, event.device];
          const copy = [...prev];
          copy[idx] = event.device;
          return copy;
        });
        if (event.type === 'paired') {
          setLastPairedEvent((prev) => ({ device: event.device, seq: (prev?.seq ?? 0) + 1 }));
        }
      } else if (event.type === 'unpaired') {
        setDevices((prev) => prev.filter((d) => d.id !== event.deviceId));
      } else if (event.type === 'pin-rotated') {
        setPairing((prev) => (prev ? { ...prev, pairingPin: event.pairingPin } : prev));
      }
    });

    const offMedia = bridge.onMediaState((nextMedia: MediaState) => {
      setMedia(nextMedia);
    });

    const offNotes = bridge.onNotesEvent((event: NotesEvent) => {
      if (event.type === 'updated' || event.type === 'restored') {
        setNotes((prev) => {
          const filtered = prev.filter((n) => n.id !== event.note.id);
          return sortNotes([event.note, ...filtered]);
        });
      } else if (event.type === 'deleted') {
        setNotes((prev) => prev.filter((n) => n.id !== event.noteId));
      } else if (event.type === 'conflict') {
        setNotes((prev) =>
          prev.map((n) => (n.id === event.noteId ? { ...n, hasConflict: true } : n)),
        );
        void bridge.getNotesConfig().then((cfg) => {
          if (!cancelled) setNotesConfig(cfg);
        });
      } else if (event.type === 'external-status') {
        setNotesConfig((prev) =>
          prev
            ? {
                ...prev,
                externalAvailable: event.externalAvailable,
                externalDir: event.externalDir,
              }
            : prev,
        );
      }
    });

    return () => {
      cancelled = true;
      offTransfer();
      offDevice();
      offMedia();
      offNotes();
    };
  }, [bridge]);

  return {
    bridge,
    ready,
    transfers,
    devices,
    lastPairedEvent,
    media,
    notes,
    notesConfig,
    pairing,
    diagnostics,
    favorites,
    fullscreenHide,
    setTransfers,
    setDevices,
    setNotes,
    setNotesConfig,
    setFavorites,
    setPairing,
    refreshPairingAndDiagnostics,
    refreshNotes,
    toggleFullscreenHide,
  };
}
