// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import type {
  DeviceEvent,
  IslandBridge,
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
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IslandApp } from '../src';

interface MockBridgeState {
  bridge: IslandBridge;
  emitTransfer: (event: TransferEvent) => void;
  emitDevice: (event: DeviceEvent) => void;
  emitMedia: (state: MediaState) => void;
  emitNotes: (event: NotesEvent) => void;
  notes: NoteDocument[];
}

function toSummary(note: NoteDocument): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    excerpt: note.excerpt,
    pinned: note.pinned,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    fileName: note.fileName,
    trashed: note.trashed,
    hasConflict: note.hasConflict,
  };
}

function createMockBridge(overrides?: {
  media?: MediaState;
  transfers?: TransferRecord[];
  devices?: PairedDevice[];
  notes?: NoteDocument[];
  pairing?: PairingInfo;
  diagnostics?: NetworkDiagnostics;
  notesConfig?: NotesConfig;
  favorites?: string[];
  pickedFolder?: string | null;
}): MockBridgeState {
  const transferListeners = new Set<(event: TransferEvent) => void>();
  const deviceListeners = new Set<(event: DeviceEvent) => void>();
  const mediaListeners = new Set<(state: MediaState) => void>();
  const notesListeners = new Set<(event: NotesEvent) => void>();

  const now = '2026-12-26T10:00:00.000Z';
  const notes: NoteDocument[] = overrides?.notes ? [...overrides.notes] : [];
  let trashedNote: NoteDocument | null = null;
  let favorites = overrides?.favorites ?? ['D:\\IslandBridge\\Transfers'];
  const devices: PairedDevice[] = overrides?.devices
    ? [...overrides.devices]
    : [
        {
          id: 'dev-tab-a9',
          name: 'Tab A9',
          type: 'tablet',
          edge: 'left',
          pairedAt: now,
          lastSeenAt: now,
        },
      ];

  const defaultMedia: MediaState = overrides?.media ?? {
    playing: false,
    title: '',
    artist: '',
    album: '',
    sourceApp: '',
    positionMs: 0,
    durationMs: 0,
    thumbnailDataUrl: null,
    canSeek: false,
    updatedAt: now,
  };

  const defaultPairing: PairingInfo = overrides?.pairing ?? {
    laptopName: 'WORKSTATION',
    port: 47821,
    hostCandidates: ['192.168.1.42'],
    pairingPin: '482910',
    certFingerprintSha256: 'ab'.repeat(32),
    qrPayload: '{"pin":"482910"}',
    qrDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    sendUrl: 'https://192.168.1.42:47821/send',
  };

  const defaultDiagnostics: NetworkDiagnostics = overrides?.diagnostics ?? {
    hostCandidates: ['192.168.1.42'],
    vpnDetected: false,
    vpnInterfaces: [],
    firewallCommand: 'netsh advfirewall firewall add rule name="IslandBridge" dir=in action=allow protocol=TCP localport=47821 profile=private,public',
    recommendedHint: null,
  };

  const defaultNotesConfig: NotesConfig = overrides?.notesConfig ?? {
    internalDir: 'C:\\Users\\Demo\\AppData\\Local\\IslandBridge\\notes-internal',
    externalDir: null,
    externalAvailable: false,
    lastSyncAt: null,
    conflictCount: 0,
    trashCount: 0,
  };

  const transfers: TransferRecord[] = overrides?.transfers ? [...overrides.transfers] : [];

  const bridge: IslandBridge = {
    setInteractiveRects: vi.fn(async () => undefined),
    setFocusable: vi.fn(async () => undefined),
    setFullscreenHide: vi.fn(async () => undefined),
    getDisplayInfo: vi.fn(async () => ({
      width: 1920,
      height: 1080,
      workAreaWidth: 1920,
      workAreaHeight: 1040,
      scaleFactor: 1,
    })),
    moveWindowBy: vi.fn(async () => undefined),
    resetWindowPosition: vi.fn(async () => undefined),

    listTransfers: vi.fn(async () => [...transfers]),
    pickDestinationFolder: vi.fn(async () =>
      overrides?.pickedFolder === undefined ? 'D:\\Drops\\Inbox' : overrides.pickedFolder,
    ),
    acceptTransfer: vi.fn(async (transferId, destDir, conflictPolicy) => {
      const existing = transfers.find((t) => t.id === transferId);
      const updated: TransferRecord = existing
        ? { ...existing, status: 'ACCEPTED', destDir, conflictPolicy }
        : {
            id: transferId,
            deviceId: 'dev-tab-a9',
            deviceName: 'Tab A9',
            edge: 'left',
            status: 'ACCEPTED',
            destDir,
            conflictPolicy,
            files: [],
            totalBytes: 0,
            bytesReceived: 0,
            createdAt: now,
            updatedAt: now,
          };
      const idx = transfers.findIndex((t) => t.id === transferId);
      if (idx >= 0) transfers[idx] = updated;
      return updated;
    }),
    cancelTransfer: vi.fn(async () => undefined),
    pauseTransfer: vi.fn(async () => undefined),
    resumeTransfer: vi.fn(async (transferId): Promise<TransferRecord> => {
      const existing = transfers.find((t) => t.id === transferId)!;
      return { ...existing, status: 'TRANSFERRING' };
    }),
    openInExplorer: vi.fn(async () => undefined),
    startDragOut: vi.fn(async () => ({ ok: true })),
    dismissTransfer: vi.fn(async () => undefined),
    getDriveFreeSpace: vi.fn(async () => 128 * 1024 * 1024 * 1024),
    listFavoriteFolders: vi.fn(async () => [...favorites]),
    setFavoriteFolders: vi.fn(async (dirs) => {
      favorites = [...dirs];
      return [...favorites];
    }),
    onTransferEvent: vi.fn((cb) => {
      transferListeners.add(cb);
      return () => {
        transferListeners.delete(cb);
      };
    }),

    getPairingInfo: vi.fn(async () => defaultPairing),
    listDevices: vi.fn(async () => [...devices]),
    updateDeviceEdge: vi.fn(async (deviceId, edge) => {
      const idx = devices.findIndex((d) => d.id === deviceId);
      const updated: PairedDevice = {
        ...devices[idx]!,
        edge,
      };
      devices[idx] = updated;
      return updated;
    }),
    unpairDevice: vi.fn(async () => undefined),
    rotatePairingPin: vi.fn(async () => '654321'),
    getNetworkDiagnostics: vi.fn(async () => defaultDiagnostics),
    onDeviceEvent: vi.fn((cb) => {
      deviceListeners.add(cb);
      return () => {
        deviceListeners.delete(cb);
      };
    }),

    getMediaState: vi.fn(async () => defaultMedia),
    mediaCommand: vi.fn(async () => undefined),
    onMediaState: vi.fn((cb) => {
      mediaListeners.add(cb);
      return () => {
        mediaListeners.delete(cb);
      };
    }),

    listNotes: vi.fn(async () => notes.map(toSummary)),
    getNote: vi.fn(async (id) => notes.find((n) => n.id === id) ?? null),
    createNote: vi.fn(async (draft) => {
      const id = `note-${notes.length + 1}`;
      const doc: NoteDocument = {
        id,
        title: draft.title ?? 'Untitled note',
        body: draft.body,
        excerpt: draft.body.slice(0, 80),
        pinned: Boolean(draft.pinned),
        createdAt: now,
        updatedAt: now,
        fileName: `${id}.md`,
        extraFrontmatter: {},
      };
      notes.unshift(doc);
      return doc;
    }),
    updateNote: vi.fn(async (id, patch) => {
      const idx = notes.findIndex((n) => n.id === id);
      const current = notes[idx]!;
      const updated: NoteDocument = {
        ...current,
        ...patch,
        excerpt: (patch.body ?? current.body).slice(0, 80),
        updatedAt: now,
      };
      notes[idx] = updated;
      return updated;
    }),
    deleteNote: vi.fn(async (id) => {
      const idx = notes.findIndex((n) => n.id === id);
      if (idx >= 0) {
        trashedNote = notes[idx]!;
        notes.splice(idx, 1);
      }
    }),
    restoreNote: vi.fn(async (id) => {
      if (trashedNote && trashedNote.id === id) {
        notes.unshift(trashedNote);
        const restored = trashedNote;
        trashedNote = null;
        return restored;
      }
      return null;
    }),
    emptyTrash: vi.fn(async () => {
      trashedNote = null;
    }),
    saveAttachment: vi.fn(async () => ({ relPath: 'attachments/sample.png' })),
    readAttachmentDataUrl: vi.fn(async () => null),
    getNotesConfig: vi.fn(async () => defaultNotesConfig),
    chooseExternalNotesFolder: vi.fn(async () => null),
    openNotesFolder: vi.fn(async () => undefined),
    onNotesEvent: vi.fn((cb) => {
      notesListeners.add(cb);
      return () => {
        notesListeners.delete(cb);
      };
    }),
  };

  return {
    bridge,
    notes,
    emitTransfer: (event) => transferListeners.forEach((cb) => cb(event)),
    emitDevice: (event) => deviceListeners.forEach((cb) => cb(event)),
    emitMedia: (state) => mediaListeners.forEach((cb) => cb(state)),
    emitNotes: (event) => notesListeners.forEach((cb) => cb(event)),
  };
}

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
  }
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  }
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('IslandApp', () => {
  it('displays active media title in the compact pill when playing', async () => {
    const mock = createMockBridge({
      media: {
        playing: true,
        title: 'Midnight City',
        artist: 'M83',
        album: 'Hurry Up, We Are Dreaming',
        sourceApp: 'Spotify',
        positionMs: 45_000,
        durationMs: 243_000,
        thumbnailDataUrl: null,
        canSeek: true,
        updatedAt: '2026-12-26T10:00:00.000Z',
      },
    });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    expect(await screen.findByText('Midnight City')).toBeInTheDocument();
  });

  it('shows directional EdgeGlow and TransferOfferCard on WAITING_DEST and accepts into picked folder', async () => {
    const offer: TransferRecord = {
      id: 'tx-101',
      deviceId: 'dev-tab-a9',
      deviceName: 'Tab A9',
      edge: 'right',
      status: 'WAITING_DEST',
      conflictPolicy: 'keep_both',
      files: [
        {
          fileId: 'f-1',
          relativePath: 'Trips/beach.mp4',
          sizeBytes: 256 * 1024 * 1024,
          mimeType: 'video/mp4',
          bytesReceived: 0,
          status: 'WAITING_DEST',
        },
      ],
      totalBytes: 256 * 1024 * 1024,
      bytesReceived: 0,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
    };

    const mock = createMockBridge({
      transfers: [offer],
      pickedFolder: 'E:\\Videos\\TabDrops',
    });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    const glow = await screen.findByTestId('edge-glow');
    expect(glow).toHaveAttribute('data-edge', 'right');
    expect(glow).toHaveTextContent('');
    expect(screen.getByTestId('compact-pill')).toHaveTextContent(/Tab A9/);
    expect(screen.getByTestId('transfer-offer-card')).toHaveTextContent(/Tab A9/);

    const chooseBtn = await screen.findByRole('button', { name: /Choose folder…/i });
    fireEvent.click(chooseBtn);

    await waitFor(() => {
      expect(mock.bridge.pickDestinationFolder).toHaveBeenCalledTimes(1);
      expect(mock.bridge.acceptTransfer).toHaveBeenCalledWith(
        'tx-101',
        'E:\\Videos\\TabDrops',
        'keep_both',
      );
    });
  });

  it('creates a note, toggles a checklist line, deletes, and restores via Undo', async () => {
    const mock = createMockBridge({ notes: [] });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    // Open island and switch to Notes tab
    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));

    // Create a note
    fireEvent.click(await screen.findByRole('button', { name: /New note/i }));
    await waitFor(() => expect(mock.bridge.createNote).toHaveBeenCalledTimes(1));

    // Edit note body to include a checklist item
    const editor = await screen.findByRole('textbox', { name: /Note body/i });
    fireEvent.change(editor, { target: { value: '- [ ] Pack USB-C cable' } });

    // Switch to Preview/rendered checklist mode if separate, or click checkbox directly
    const checkbox = await screen.findByRole('checkbox', { name: /Pack USB-C cable/i });
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(mock.bridge.updateNote).toHaveBeenCalledWith(
        'note-1',
        expect.objectContaining({ body: '- [x] Pack USB-C cable' }),
      );
    });

    // Delete note and verify Undo toast restores it
    fireEvent.click(screen.getByRole('button', { name: /Delete note/i }));
    await waitFor(() => expect(mock.bridge.deleteNote).toHaveBeenCalledWith('note-1'));

    const undoBtn = await screen.findByRole('button', { name: /Undo/i });
    fireEvent.click(undoBtn);
    await waitFor(() => expect(mock.bridge.restoreNote).toHaveBeenCalledWith('note-1'));
  });

  it('renders QR image, updates device edge, and shows VPN warning banner in Devices/Settings', async () => {
    const mock = createMockBridge({
      diagnostics: {
        hostCandidates: ['10.8.0.2', '192.168.1.42'],
        vpnDetected: true,
        vpnInterfaces: ['WireGuard Tunnel'],
        firewallCommand:
          'netsh advfirewall firewall add rule name="IslandBridge" dir=in action=allow protocol=TCP localport=47821 profile=private,public',
        recommendedHint: 'Split-tunnel LAN traffic or pause VPN while pairing.',
      },
    });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Devices|Settings/i }));

    const qrImg = await screen.findByRole('img', { name: /Pairing QR/i });
    expect(qrImg).toHaveAttribute('src', expect.stringMatching(/^data:image\/png;base64,/));

    expect(await screen.findByText(/VPN detected/i)).toBeInTheDocument();

    const rightEdgeBtn = screen.getByRole('button', { name: /^Right$/i });
    fireEvent.click(rightEdgeBtn);

    await waitFor(() => {
      expect(mock.bridge.updateDeviceEdge).toHaveBeenCalledWith('dev-tab-a9', 'right');
    });
  });

  it('batches rapid note typing into a single debounced updateNote call', async () => {
    const mock = createMockBridge({ notes: [] });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));
    fireEvent.click(await screen.findByRole('button', { name: /New note/i }));

    const editor = await screen.findByRole('textbox', { name: /Note body/i });
    fireEvent.change(editor, { target: { value: 'H' } });
    fireEvent.change(editor, { target: { value: 'He' } });
    fireEvent.change(editor, { target: { value: 'Hel' } });
    fireEvent.change(editor, { target: { value: 'Hell' } });
    fireEvent.change(editor, { target: { value: 'Hello' } });

    expect(mock.bridge.updateNote).not.toHaveBeenCalled();

    await waitFor(
      () => {
        expect(mock.bridge.updateNote).toHaveBeenCalledTimes(1);
        expect(mock.bridge.updateNote).toHaveBeenCalledWith('note-1', { body: 'Hello' });
      },
      { timeout: 1000 },
    );
  });

  it('renders and toggles CRLF Markdown headings and checklists while preserving CRLF', async () => {
    const crlfNote: NoteDocument = {
      id: 'note-crlf',
      title: 'Windows Note',
      body: '# Title\r\n- [ ] Task\r\n',
      excerpt: '# Title',
      pinned: false,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
      fileName: 'note-crlf.md',
      extraFrontmatter: {},
    };
    const mock = createMockBridge({ notes: [crlfNote] });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open note Windows Note' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Title' })).toBeInTheDocument();
    const checkbox = await screen.findByRole('checkbox', { name: 'Task' });
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(mock.bridge.updateNote).toHaveBeenCalledWith('note-crlf', {
        body: '# Title\r\n- [x] Task\r\n',
      });
    });
  });

  it('hydrates remaining slices via Promise.allSettled when one IPC call rejects', async () => {
    const mock = createMockBridge({
      media: {
        playing: true,
        title: 'Still Hydrated',
        artist: 'Artist',
        album: 'Album',
        sourceApp: 'Spotify',
        positionMs: 10_000,
        durationMs: 120_000,
        thumbnailDataUrl: null,
        canSeek: true,
        updatedAt: '2026-12-26T10:00:00.000Z',
      },
    });
    vi.mocked(mock.bridge.getNetworkDiagnostics).mockRejectedValueOnce(
      new Error('diagnostics unavailable'),
    );
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    expect(await screen.findByText('Still Hydrated')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Devices|Settings/i }));

    expect(await screen.findByRole('img', { name: /Pairing QR/i })).toBeInTheDocument();
  });

  it('does not re-fetch attachment image data URLs across note body keystrokes', async () => {
    const imgDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const noteWithImg: NoteDocument = {
      id: 'note-img',
      title: 'Screenshot Note',
      body: '![shot](attachments/shot.png)',
      excerpt: 'shot',
      pinned: false,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
      fileName: 'note-img.md',
      extraFrontmatter: {},
    };
    const mock = createMockBridge({ notes: [noteWithImg] });
    vi.mocked(mock.bridge.readAttachmentDataUrl).mockResolvedValue(imgDataUrl);
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open note Screenshot Note' }));

    const img = await screen.findByRole('img', { name: 'shot' });
    expect(img).toHaveAttribute('src', imgDataUrl);
    expect(mock.bridge.readAttachmentDataUrl).toHaveBeenCalledTimes(1);

    const editor = screen.getByRole('textbox', { name: /Note body/i });
    fireEvent.change(editor, { target: { value: '![shot](attachments/shot.png)\nLine 1' } });
    fireEvent.change(editor, { target: { value: '![shot](attachments/shot.png)\nLine 12' } });
    fireEvent.change(editor, { target: { value: '![shot](attachments/shot.png)\nLine 123' } });

    await waitFor(
      () => {
        expect(mock.bridge.updateNote).toHaveBeenCalledTimes(1);
      },
      { timeout: 1000 },
    );

    expect(mock.bridge.readAttachmentDataUrl).toHaveBeenCalledTimes(1);
  });

  it('inserts pasted image into the original note latest body without clobbering typed text or bleeding into another selected note', async () => {
    const noteA: NoteDocument = {
      id: 'note-a',
      title: 'Note A',
      body: 'Alpha ',
      excerpt: 'Alpha',
      pinned: false,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:01:00.000Z',
      fileName: 'note-a.md',
      extraFrontmatter: {},
    };
    const noteB: NoteDocument = {
      id: 'note-b',
      title: 'Note B',
      body: 'Beta body',
      excerpt: 'Beta body',
      pinned: false,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
      fileName: 'note-b.md',
      extraFrontmatter: {},
    };
    const mock = createMockBridge({ notes: [noteA, noteB] });

    const pendingResolvers: Array<(res: { relPath: string }) => void> = [];
    vi.mocked(mock.bridge.saveAttachment).mockImplementation(
      () =>
        new Promise<{ relPath: string }>((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );

    const OriginalFileReader = globalThis.FileReader;
    class MockFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      readAsDataURL(): void {
        this.result = 'data:image/png;base64,QUJD';
        this.onload?.();
      }
    }
    globalThis.FileReader = MockFileReader as unknown as typeof FileReader;

    try {
      window.islandBridge = mock.bridge;
      render(<IslandApp />);

      fireEvent.click(await screen.findByTestId('compact-pill'));
      fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open note Note A' }));

      const editorA = (await screen.findByRole('textbox', {
        name: /Note body/i,
      })) as HTMLTextAreaElement;
      await waitFor(() => expect(editorA.value).toBe('Alpha '));

      // Paste image into Note A at offset 6.
      editorA.setSelectionRange(6, 6);
      const imageFile = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' });
      fireEvent.paste(editorA, {
        clipboardData: {
          items: [{ type: 'image/png', getAsFile: () => imageFile }],
        },
      });
      await waitFor(() => expect(mock.bridge.saveAttachment).toHaveBeenCalledTimes(1));
      expect(mock.bridge.saveAttachment).toHaveBeenCalledWith('note-a', 'image/png', 'QUJD');

      // Subcase 1: user keeps typing in Note A before saveAttachment resolves.
      fireEvent.change(editorA, { target: { value: 'Alpha typed' } });
      pendingResolvers[0]!({ relPath: 'attachments/a1.png' });

      await waitFor(() => {
        expect(mock.bridge.updateNote).toHaveBeenCalledWith('note-a', {
          body: 'Alpha \n![](attachments/a1.png)\ntyped',
        });
      });

      // Subcase 2: paste another image in Note A, switch to Note B and edit Note B before resolution.
      fireEvent.paste(editorA, {
        clipboardData: {
          items: [{ type: 'image/png', getAsFile: () => imageFile }],
        },
      });
      await waitFor(() => expect(mock.bridge.saveAttachment).toHaveBeenCalledTimes(2));

      fireEvent.click(screen.getByRole('button', { name: /Back to notes/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open note Note B' }));
      const editorB = (await screen.findByRole('textbox', {
        name: /Note body/i,
      })) as HTMLTextAreaElement;
      await waitFor(() => expect(editorB.value).toBe('Beta body'));
      fireEvent.change(editorB, { target: { value: 'Beta edited' } });

      // Resolve second paste for Note A while Note B is active.
      pendingResolvers[1]!({ relPath: 'attachments/a2.png' });

      await waitFor(() => {
        expect(mock.bridge.updateNote).toHaveBeenCalledWith(
          'note-a',
          expect.objectContaining({ body: expect.stringContaining('attachments/a2.png') }),
        );
      });
      expect(editorB.value).toBe('Beta edited');
      await waitFor(
        () => {
          expect(mock.bridge.updateNote).toHaveBeenCalledWith('note-b', {
            body: 'Beta edited',
          });
        },
        { timeout: 1000 },
      );
      expect(mock.notes.find((n) => n.id === 'note-b')?.body).toBe('Beta edited');
      expect(mock.notes.find((n) => n.id === 'note-a')?.body).toContain('attachments/a2.png');
    } finally {
      globalThis.FileReader = OriginalFileReader;
    }
  });

  it('auto-collapses after 20 seconds of idle and resets timer on interaction', async () => {
    vi.useFakeTimers();
    try {
      const mock = createMockBridge();
      window.islandBridge = mock.bridge;

      render(<IslandApp />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });

      fireEvent.click(screen.getByTestId('compact-pill'));
      expect(screen.getByRole('button', { name: /Collapse island/i })).toBeInTheDocument();

      // Advance 19s — still open.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(19_000);
      });
      expect(screen.getByRole('button', { name: /Collapse island/i })).toBeInTheDocument();

      // Activity resets the 20s idle timer.
      fireEvent.pointerMove(screen.getByRole('tab', { name: /Media/i }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(19_000);
      });
      expect(screen.getByRole('button', { name: /Collapse island/i })).toBeInTheDocument();

      // Crossing 20s idle collapses back to compact pill.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_100);
      });
      expect(screen.getByTestId('compact-pill')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Collapse island/i })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps focusable enabled across all expanded tabs and disables only on collapse', async () => {
    const mock = createMockBridge({
      notes: [
        {
          id: 'note-focus',
          title: 'Initial',
          body: 'Hello',
          excerpt: 'Hello',
          pinned: false,
          createdAt: '2026-12-26T10:00:00.000Z',
          updatedAt: '2026-12-26T10:00:00.000Z',
          fileName: 'note-focus.md',
          extraFrontmatter: {},
        },
      ],
    });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);

    await waitFor(() => {
      expect(mock.bridge.setFocusable).toHaveBeenLastCalledWith(false);
    });

    fireEvent.click(screen.getByTestId('compact-pill'));
    await waitFor(() => {
      expect(mock.bridge.setFocusable).toHaveBeenLastCalledWith(true);
    });

    fireEvent.click(screen.getByRole('tab', { name: /Media/i }));
    await screen.findByText(/Nothing playing/i);
    expect(mock.bridge.setFocusable).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole('tab', { name: /Notes/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open note Initial' }));
    const titleInput = await screen.findByRole('textbox', { name: /Note title/i });
    fireEvent.focus(titleInput);
    fireEvent.change(titleInput, { target: { value: 'Renamed Note' } });
    fireEvent.blur(titleInput);
    // Still expanded — must NOT drop focusable to false while island stays open.
    expect(mock.bridge.setFocusable).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: /Collapse island/i }));
    await waitFor(() => {
      expect(mock.bridge.setFocusable).toHaveBeenLastCalledWith(false);
    });

    // Title rename persisted.
    await waitFor(() => {
      expect(mock.bridge.updateNote).toHaveBeenCalledWith('note-focus', {
        title: 'Renamed Note',
      });
    });
  });

  it('reports untransformed layout box for interactive hit-test rects instead of scaled Framer Motion bounds', async () => {
    const mock = createMockBridge();
    window.islandBridge = mock.bridge;

    render(<IslandApp />);
    const pill = await screen.findByTestId('compact-pill');
    const shell = pill.parentElement as HTMLElement;

    // Simulate Framer Motion frame-1 CSS scale transform while layout box is already 580x460.
    Object.defineProperty(shell, 'offsetLeft', { configurable: true, value: 50 });
    Object.defineProperty(shell, 'offsetTop', { configurable: true, value: 8 });
    Object.defineProperty(shell, 'offsetWidth', { configurable: true, value: 580 });
    Object.defineProperty(shell, 'offsetHeight', { configurable: true, value: 460 });
    Object.defineProperty(shell, 'offsetParent', { configurable: true, value: null });
    shell.getBoundingClientRect = () =>
      ({
        x: 259,
        y: 8,
        width: 162,
        height: 40,
        top: 8,
        left: 259,
        right: 421,
        bottom: 48,
        toJSON: () => ({}),
      }) as DOMRect;

    fireEvent.click(pill);

    await waitFor(() => {
      expect(mock.bridge.setInteractiveRects).toHaveBeenLastCalledWith([
        { x: 46, y: 4, width: 588, height: 468 },
      ]);
    });
  });

  it('shows a clear desktop-window notice when opened in a regular browser without islandBridge', () => {
    // @ts-expect-error simulating regular browser (localhost:5173) without preload
    window.islandBridge = undefined;

    render(<IslandApp />);

    expect(screen.getByText(/Open the floating IslandBridge desktop window/i)).toBeInTheDocument();
  });

  it('renders Google Keep-style board with quick checklist creation and note colors', async () => {
    const pinned: NoteDocument = {
      id: 'note-pin',
      title: 'Pinned Idea',
      body: '- [ ] Ship v2\n- [x] Fix Opera',
      excerpt: '- [ ] Ship v2\n- [x] Fix Opera',
      pinned: true,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
      fileName: 'pinned.md',
      extraFrontmatter: {},
    };
    const other: NoteDocument = {
      id: 'note-other',
      title: 'Grocery List',
      body: 'Milk and coffee',
      excerpt: 'Milk and coffee',
      pinned: false,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
      fileName: 'grocery.md',
      extraFrontmatter: {},
    };
    const mock = createMockBridge({ notes: [pinned, other] });
    window.islandBridge = mock.bridge;

    render(<IslandApp />);
    fireEvent.click(await screen.findByTestId('compact-pill'));
    fireEvent.click(await screen.findByRole('tab', { name: /Notes/i }));

    expect(await screen.findByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Others')).toBeInTheDocument();
    expect(screen.getByText('Ship v2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Color for Grocery List/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Amber' }));

    const groceryCard = screen.getByRole('button', { name: 'Open note Grocery List' }).closest('.ib-keep-card');
    expect(groceryCard).toHaveAttribute('data-color', 'amber');

    fireEvent.click(screen.getByRole('button', { name: /New checklist/i }));
    await waitFor(() => {
      expect(mock.bridge.createNote).toHaveBeenCalledWith({
        title: 'Checklist',
        body: '- [ ] ',
      });
    });
  });

  it('enforces Upload > Media > Device priority in compact pill with hover media controls and no overlapping glow badge', async () => {
    const activeUpload: TransferRecord = {
      id: 'tx-pri-1',
      deviceId: 'dev-tab-a9',
      deviceName: 'Tab A9',
      edge: 'right',
      status: 'TRANSFERRING',
      conflictPolicy: 'keep_both',
      files: [
        {
          fileId: 'f1',
          relativePath: 'video.mp4',
          sizeBytes: 1000,
          mimeType: 'video/mp4',
          bytesReceived: 450,
          status: 'TRANSFERRING',
        },
      ],
      totalBytes: 1000,
      bytesReceived: 450,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
    };
    const mock = createMockBridge({
      transfers: [activeUpload],
      media: {
        playing: true,
        title: 'Opera Video',
        artist: 'Creator',
        album: '',
        sourceApp: 'Opera',
        positionMs: 10_000,
        durationMs: 100_000,
        thumbnailDataUrl: null,
        canSeek: true,
        updatedAt: '2026-12-26T10:00:00.000Z',
      },
    });
    window.islandBridge = mock.bridge;

    const { container } = render(<IslandApp />);

    // Highest priority: Upload shown by default (45%), no overlapping floating badge.
    expect(await screen.findByText('45%')).toBeInTheDocument();
    expect(container.querySelector('.ib-edge-glow__badge')).toBeNull();

    const pill = screen.getByTestId('compact-pill');

    // Scroll wheel does not switch views on the closed pill.
    fireEvent.wheel(pill, { deltaY: 100 });
    expect(pill).toHaveAttribute('data-mode', 'upload');
    expect(screen.queryByText('Opera Video')).not.toBeInTheDocument();

    // Double-click resets dragged position.
    fireEvent.doubleClick(pill);
    expect(mock.bridge.resetWindowPosition).toHaveBeenCalledTimes(1);

    // Completing the upload drops priority to playing Media, with hover-only controls.
    mock.emitTransfer({
      type: 'completed',
      transfer: { ...activeUpload, status: 'COMPLETED', bytesReceived: 1000 },
    });
    expect(await screen.findByText('Opera Video')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    fireEvent.pointerEnter(pill);
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeInTheDocument();
    fireEvent.pointerLeave(pill);

    // Pausing media drops priority to connected Device.
    mock.emitMedia({
      playing: false,
      title: 'Opera Video',
      artist: 'Creator',
      album: '',
      sourceApp: 'Opera',
      positionMs: 10_000,
      durationMs: 100_000,
      thumbnailDataUrl: null,
      canSeek: true,
      updatedAt: '2026-12-26T10:00:01.000Z',
    });
    expect(await screen.findByText('Tab A9')).toBeInTheDocument();

    // A newly arriving upload preempts back to Upload.
    mock.emitTransfer({
      type: 'offer',
      transfer: {
        ...activeUpload,
        id: 'tx-pri-2',
        status: 'WAITING_DEST',
        bytesReceived: 0,
      },
    });
    expect(await screen.findByRole('button', { name: 'Review' })).toBeInTheDocument();
  });

  it('opens an enlarged QR popup that stays open past idle timeout until scanned and closes on paired event or Escape', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const mock = createMockBridge();
      window.islandBridge = mock.bridge;

      render(<IslandApp idleCollapseMs={2000} />);
      fireEvent.click(await screen.findByTestId('compact-pill'));
      fireEvent.click(await screen.findByRole('tab', { name: /Devices/i }));

      const enlargeBtn = await screen.findByRole('button', { name: /Enlarge pairing QR code/i });
      fireEvent.click(enlargeBtn);

      expect(await screen.findByRole('dialog', { name: /Pair device QR code/i })).toBeInTheDocument();
      expect(screen.getByAltText('Large pairing QR code')).toBeInTheDocument();

      // Stays open well past the idle collapse timeout while waiting for scan.
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByRole('dialog', { name: /Pair device QR code/i })).toBeInTheDocument();

      // Pressing Escape closes the popup without collapsing the island.
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: /Pair device QR code/i })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Devices/i })).toBeInTheDocument();

      // Reopen and simulate a device scanning and pairing -> shows confirmation then auto-closes.
      fireEvent.click(screen.getByRole('button', { name: /Enlarge pairing QR code/i }));
      expect(await screen.findByRole('dialog', { name: /Pair device QR code/i })).toBeInTheDocument();

      act(() => {
        mock.emitDevice({
          type: 'paired',
          device: {
            id: 'dev-sm-x115',
            name: 'Galaxy Tab A9',
            type: 'tablet',
            edge: 'left',
            pairedAt: '2026-12-26T18:00:00.000Z',
          },
        });
      });

      expect(await screen.findByText(/Paired with Galaxy Tab A9/i)).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      expect(screen.queryByRole('dialog', { name: /Pair device QR code/i })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
