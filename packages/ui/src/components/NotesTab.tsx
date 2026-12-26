import type { IslandBridge, NoteDocument, NotesConfig, NoteSummary } from '@islandbridge/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatShortTime } from '../utils/format';
import {
  IconCheck,
  IconFolder,
  IconNote,
  IconPin,
  IconPlus,
  IconSearch,
  IconTrash,
  IconWarning,
} from './Icons';
import { MarkdownNoteEditor, NOTE_COLORS, type NoteColorId } from './MarkdownNoteEditor';

export interface NotesTabProps {
  bridge: IslandBridge | null;
  notes: NoteSummary[];
  notesConfig: NotesConfig | null;
  onNotesChange: (updater: (prev: NoteSummary[]) => NoteSummary[]) => void;
  onFocusChange: (focused: boolean) => void;
}

const NOTE_COLORS_STORAGE_KEY = 'islandbridge:note-colors:v1';

function loadNoteColors(): Record<string, NoteColorId> {
  try {
    const raw = window.localStorage.getItem(NOTE_COLORS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: Record<string, NoteColorId> = {};
    const allowed = new Set<string>(NOTE_COLORS.map((c) => c.id));
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && allowed.has(v)) {
        out[k] = v as NoteColorId;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveNoteColors(map: Record<string, NoteColorId>): void {
  try {
    window.localStorage.setItem(NOTE_COLORS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in restricted contexts.
  }
}

function sortSummaries(list: NoteSummary[]): NoteSummary[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function docToSummary(doc: NoteDocument): NoteSummary {
  return {
    id: doc.id,
    title: doc.title,
    excerpt: doc.excerpt,
    pinned: doc.pinned,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    fileName: doc.fileName,
    trashed: doc.trashed,
    hasConflict: doc.hasConflict,
  };
}

interface PreviewLine {
  kind: 'check' | 'text';
  text: string;
  checked?: boolean;
}

function parseCardPreviewLines(excerpt: string): PreviewLine[] {
  if (!excerpt.trim()) return [];
  const rawLines = excerpt.split(/\r?\n/).slice(0, 5);
  const out: PreviewLine[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const checkMatch = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
    if (checkMatch) {
      out.push({
        kind: 'check',
        checked: checkMatch[1]!.toLowerCase() === 'x',
        text: checkMatch[2] ?? '',
      });
    } else if (!trimmed.startsWith('![')) {
      out.push({
        kind: 'text',
        text: trimmed.replace(/^#{1,6}\s+/, ''),
      });
    }
  }
  return out;
}

export function NotesTab({
  bridge,
  notes,
  notesConfig,
  onNotesChange,
  onFocusChange,
}: NotesTabProps) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<NoteDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [undoNote, setUndoNote] = useState<{ id: string; title: string } | null>(null);
  const [noteColors, setNoteColors] = useState<Record<string, NoteColorId>>(() =>
    typeof window !== 'undefined' ? loadNoteColors() : {},
  );
  const [colorPickerNoteId, setColorPickerNoteId] = useState<string | null>(null);

  const pendingPatchesRef = useRef<
    Map<string, { title?: string; body?: string; pinned?: boolean }>
  >(new Map());
  const latestBodiesRef = useRef<Map<string, string>>(new Map());
  const activeDocRef = useRef<NoteDocument | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const setNoteColor = useCallback((id: string, color: NoteColorId): void => {
    setNoteColors((prev) => {
      const next = { ...prev, [id]: color };
      if (typeof window !== 'undefined') saveNoteColors(next);
      return next;
    });
    setColorPickerNoteId(null);
  }, []);

  const flushNotePatch = useCallback(
    async (id: string): Promise<void> => {
      const patch = pendingPatchesRef.current.get(id);
      if (!patch || !bridge) return;
      pendingPatchesRef.current.delete(id);
      setSaving(true);
      try {
        const updated = await bridge.updateNote(id, patch);
        onNotesChange((prev) =>
          sortSummaries([docToSummary(updated), ...prev.filter((n) => n.id !== updated.id)]),
        );
      } finally {
        setSaving(false);
      }
    },
    [bridge, onNotesChange],
  );

  const flushPendingSave = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const ids = Array.from(pendingPatchesRef.current.keys());
    await Promise.all(ids.map((id) => flushNotePatch(id)));
  }, [flushNotePatch]);

  const flushRef = useRef<() => Promise<void>>(flushPendingSave);
  flushRef.current = flushPendingSave;

  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);

  const filteredNotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.excerpt.toLowerCase().includes(q),
    );
  }, [notes, search]);

  const pinnedNotes = useMemo(() => filteredNotes.filter((n) => n.pinned), [filteredNotes]);
  const otherNotes = useMemo(() => filteredNotes.filter((n) => !n.pinned), [filteredNotes]);

  useEffect(() => {
    if (selectedId && !notes.some((n) => n.id === selectedId)) {
      activeDocRef.current = null;
      setActiveDoc(null);
      setSelectedId(null);
    }
  }, [notes, selectedId]);

  useEffect(() => {
    if (!selectedId || !bridge) {
      activeDocRef.current = null;
      setActiveDoc(null);
      return;
    }
    if (activeDoc?.id === selectedId) return;
    let cancelled = false;
    void bridge.getNote(selectedId).then((doc) => {
      if (!cancelled) {
        activeDocRef.current = doc;
        if (doc) {
          latestBodiesRef.current.set(doc.id, doc.body);
        }
        setActiveDoc(doc);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, bridge, activeDoc?.id]);

  const queuePatch = (
    id: string,
    patch: { title?: string; body?: string; pinned?: boolean },
    immediate: boolean,
  ): void => {
    const prevPending = pendingPatchesRef.current.get(id) ?? {};
    pendingPatchesRef.current.set(id, { ...prevPending, ...patch });

    if (immediate) {
      if (pendingPatchesRef.current.size === 1 && saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      void flushNotePatch(id);
    } else {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveTimerRef.current = window.setTimeout(() => {
        void flushRef.current();
      }, 220);
    }
  };

  const handleSelectNote = async (id: string): Promise<void> => {
    if (id === selectedId) return;
    await flushPendingSave();
    setColorPickerNoteId(null);
    setSelectedId(id);
    if (bridge) {
      const doc = await bridge.getNote(id);
      activeDocRef.current = doc;
      if (doc) {
        latestBodiesRef.current.set(doc.id, doc.body);
      }
      setActiveDoc(doc);
    }
  };

  const handleBackToBoard = async (): Promise<void> => {
    await flushPendingSave();
    activeDocRef.current = null;
    setActiveDoc(null);
    setSelectedId(null);
    setColorPickerNoteId(null);
  };

  const handleCreate = async (initialBody = '', initialTitle = ''): Promise<void> => {
    if (!bridge) return;
    await flushPendingSave();
    const doc = await bridge.createNote({
      title: initialTitle || 'Untitled note',
      body: initialBody,
    });
    onNotesChange((prev) =>
      sortSummaries([docToSummary(doc), ...prev.filter((n) => n.id !== doc.id)]),
    );
    activeDocRef.current = doc;
    latestBodiesRef.current.set(doc.id, doc.body);
    setSelectedId(doc.id);
    setActiveDoc(doc);
  };

  const handleTitleChange = (noteId: string, title: string): void => {
    if (activeDocRef.current?.id === noteId) {
      const next = { ...activeDocRef.current, title };
      activeDocRef.current = next;
      setActiveDoc(next);
    }
    onNotesChange((prev) =>
      prev.map((n) => (n.id === noteId ? { ...n, title } : n)),
    );
    queuePatch(noteId, { title }, false);
  };

  const handleBodyChange = (
    noteId: string,
    bodyOrUpdater: string | ((prev: string) => string),
    immediate = false,
  ): void => {
    const prevBody =
      pendingPatchesRef.current.get(noteId)?.body ??
      (activeDocRef.current?.id === noteId
        ? activeDocRef.current.body
        : latestBodiesRef.current.get(noteId));
    if (prevBody === undefined) {
      return;
    }
    const body =
      typeof bodyOrUpdater === 'function' ? bodyOrUpdater(prevBody) : bodyOrUpdater;
    const excerpt = body.slice(0, 140);
    latestBodiesRef.current.set(noteId, body);
    if (activeDocRef.current?.id === noteId) {
      const next = { ...activeDocRef.current, body, excerpt };
      activeDocRef.current = next;
      setActiveDoc(next);
    }
    onNotesChange((prev) =>
      prev.map((n) => (n.id === noteId ? { ...n, excerpt } : n)),
    );
    queuePatch(noteId, { body }, immediate);
  };

  const handleTogglePinById = (note: NoteSummary): void => {
    const pinned = !note.pinned;
    if (activeDocRef.current?.id === note.id) {
      const next = { ...activeDocRef.current, pinned };
      activeDocRef.current = next;
      setActiveDoc(next);
    }
    onNotesChange((prev) =>
      sortSummaries(prev.map((n) => (n.id === note.id ? { ...n, pinned } : n))),
    );
    queuePatch(note.id, { pinned }, true);
  };

  const handleTogglePin = (): void => {
    if (!activeDocRef.current) return;
    handleTogglePinById(activeDocRef.current);
  };

  const handleDeleteById = async (target: { id: string; title: string }): Promise<void> => {
    if (!bridge) return;
    await flushPendingSave();
    pendingPatchesRef.current.delete(target.id);
    latestBodiesRef.current.delete(target.id);
    await bridge.deleteNote(target.id);
    onNotesChange((prev) => prev.filter((n) => n.id !== target.id));
    setUndoNote({ id: target.id, title: target.title });
    if (activeDocRef.current?.id === target.id || selectedId === target.id) {
      activeDocRef.current = null;
      setActiveDoc(null);
      setSelectedId(null);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!activeDocRef.current) return;
    await handleDeleteById({
      id: activeDocRef.current.id,
      title: activeDocRef.current.title,
    });
  };

  const handleUndo = async (): Promise<void> => {
    if (!undoNote || !bridge) return;
    const restored = await bridge.restoreNote(undoNote.id);
    setUndoNote(null);
    if (restored) {
      onNotesChange((prev) =>
        sortSummaries([docToSummary(restored), ...prev.filter((n) => n.id !== restored.id)]),
      );
      activeDocRef.current = restored;
      latestBodiesRef.current.set(restored.id, restored.body);
      setSelectedId(restored.id);
      setActiveDoc(restored);
    }
  };

  const readAttachmentDataUrl = useCallback(
    async (relPath: string): Promise<string | null> => {
      if (!bridge) return null;
      return bridge.readAttachmentDataUrl(relPath);
    },
    [bridge],
  );

  const handleSaveAttachment = useCallback(
    async (noteId: string, mime: string, base64: string): Promise<string | null> => {
      if (!bridge) return null;
      const saved = await bridge.saveAttachment(noteId, mime, base64);
      return saved.relPath;
    },
    [bridge],
  );

  const syncChip = (() => {
    if (!notesConfig) return null;
    if (notesConfig.conflictCount > 0) {
      return (
        <span className="ib-chip ib-chip--warning">
          <IconWarning size={11} />
          {notesConfig.conflictCount} conflict{notesConfig.conflictCount === 1 ? '' : 's'}
        </span>
      );
    }
    if (notesConfig.externalDir && !notesConfig.externalAvailable) {
      return <span className="ib-chip ib-chip--warning">Offline</span>;
    }
    if (notesConfig.externalDir && notesConfig.externalAvailable) {
      return <span className="ib-chip ib-chip--success">Synced</span>;
    }
    return <span className="ib-chip">Local</span>;
  })();

  const renderKeepCard = (item: NoteSummary) => {
    const colorId = noteColors[item.id] ?? 'default';
    const previewLines = parseCardPreviewLines(item.excerpt);
    const showPalette = colorPickerNoteId === item.id;

    return (
      <div
        key={item.id}
        className="ib-keep-card"
        data-color={colorId}
      >
        <button
          type="button"
          className="ib-keep-card__body"
          aria-label={`Open note ${item.title || 'Untitled note'}`}
          onClick={() => void handleSelectNote(item.id)}
        >
          <div className="ib-keep-card__title-row">
            <span className="ib-keep-card__title">
              {item.hasConflict && (
                <span className="ib-dot ib-dot--warning" style={{ width: 6, height: 6 }} />
              )}
              {item.title || 'Untitled note'}
            </span>
          </div>

          {previewLines.length > 0 ? (
            <div className="ib-keep-card__preview">
              {previewLines.map((line, idx) =>
                line.kind === 'check' ? (
                  <div
                    key={idx}
                    className={`ib-keep-card__check ${line.checked ? 'ib-keep-card__check--done' : ''}`}
                  >
                    <span className="ib-keep-card__box">{line.checked ? '✓' : ''}</span>
                    <span className="ib-keep-card__line-text">{line.text || 'Item'}</span>
                  </div>
                ) : (
                  <div key={idx} className="ib-keep-card__line">
                    {line.text}
                  </div>
                ),
              )}
            </div>
          ) : (
            <span className="ib-keep-card__empty">Empty note</span>
          )}
        </button>

        <div className="ib-keep-card__footer">
          <span className="ib-subtle">{formatShortTime(item.updatedAt)}</span>
          <div className="ib-keep-card__actions">
            <button
              type="button"
              className="ib-keep-swatch-trigger"
              aria-label={`Color for ${item.title || 'note'}`}
              title="Change color"
              data-color={colorId}
              onClick={(e) => {
                e.stopPropagation();
                setColorPickerNoteId(showPalette ? null : item.id);
              }}
            />
            <button
              type="button"
              className={`ib-icon-btn ib-icon-btn--sm ${item.pinned ? 'ib-icon-btn--active' : ''}`}
              aria-label={item.pinned ? `Unpin ${item.title || 'note'}` : `Pin ${item.title || 'note'}`}
              title={item.pinned ? 'Unpin' : 'Pin'}
              onClick={(e) => {
                e.stopPropagation();
                handleTogglePinById(item);
              }}
            >
              <IconPin size={12} />
            </button>
            <button
              type="button"
              className="ib-icon-btn ib-icon-btn--sm"
              aria-label={`Delete ${item.title || 'note'}`}
              title="Delete"
              onClick={(e) => {
                e.stopPropagation();
                void handleDeleteById({ id: item.id, title: item.title });
              }}
            >
              <IconTrash size={12} />
            </button>
          </div>
        </div>

        {showPalette && (
          <div className="ib-keep-palette" role="group" aria-label="Note colors">
            {NOTE_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className="ib-keep-swatch"
                data-color={c.id}
                data-active={colorId === c.id}
                title={c.label}
                aria-label={c.label}
                onClick={(e) => {
                  e.stopPropagation();
                  setNoteColor(item.id, c.id);
                }}
              />
            ))}
          </div>
        )}
      </div>
    );
  };

  if (activeDoc) {
    const activeColor = noteColors[activeDoc.id] ?? 'default';
    return (
      <div className="ib-stack" style={{ gap: 8 }}>
        {undoNote && (
          <div className="ib-toast" role="status">
            <span>Deleted &ldquo;{undoNote.title}&rdquo;</span>
            <div className="ib-row" style={{ gap: 6 }}>
              <button
                type="button"
                className="ib-btn ib-btn--sm ib-btn--primary"
                onClick={() => void handleUndo()}
              >
                Undo
              </button>
              <button type="button" className="ib-btn ib-btn--sm" onClick={() => setUndoNote(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        <MarkdownNoteEditor
          note={activeDoc}
          saving={saving}
          color={activeColor}
          onChangeColor={(c) => setNoteColor(activeDoc.id, c)}
          onBack={() => void handleBackToBoard()}
          onChangeTitle={handleTitleChange}
          onChangeBody={handleBodyChange}
          onTogglePin={handleTogglePin}
          onDelete={() => void handleDelete()}
          onFocusChange={onFocusChange}
          onSaveAttachment={handleSaveAttachment}
          readAttachmentDataUrl={readAttachmentDataUrl}
        />
      </div>
    );
  }

  return (
    <div className="ib-stack" style={{ gap: 10 }}>
      {/* Google Keep quick-capture bar */}
      <div className="ib-keep-capture">
        <button
          type="button"
          className="ib-keep-capture__trigger"
          onClick={() => void handleCreate('')}
        >
          <IconPlus size={14} />
          <span>New note — take a note…</span>
        </button>
        <div className="ib-row" style={{ gap: 4 }}>
          <button
            type="button"
            className="ib-icon-btn"
            aria-label="New checklist"
            title="New checklist"
            onClick={() => void handleCreate('- [ ] ', 'Checklist')}
          >
            <IconCheck size={14} />
          </button>
          {bridge && (
            <button
              type="button"
              className="ib-icon-btn"
              aria-label="Open notes folder"
              title="Open notes folder"
              onClick={() => void bridge.openNotesFolder()}
            >
              <IconFolder size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="ib-row ib-row--between" style={{ gap: 8 }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <IconSearch
            size={12}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--ib-text-subtle)',
              pointerEvents: 'none',
            }}
          />
          <input
            type="search"
            className="ib-input ib-input--pill"
            aria-label="Search notes"
            placeholder="Search your notes…"
            value={search}
            style={{ paddingLeft: 28 }}
            onChange={(e) => setSearch(e.target.value)}
            onFocus={() => onFocusChange(true)}
            onBlur={() => onFocusChange(false)}
          />
        </div>
        {syncChip}
      </div>

      {undoNote && (
        <div className="ib-toast" role="status">
          <span>Deleted &ldquo;{undoNote.title}&rdquo;</span>
          <div className="ib-row" style={{ gap: 6 }}>
            <button
              type="button"
              className="ib-btn ib-btn--sm ib-btn--primary"
              onClick={() => void handleUndo()}
            >
              Undo
            </button>
            <button type="button" className="ib-btn ib-btn--sm" onClick={() => setUndoNote(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {filteredNotes.length === 0 ? (
        <div className="ib-empty" style={{ padding: '28px 16px' }}>
          <IconNote size={26} style={{ opacity: 0.45 }} />
          <strong style={{ color: 'var(--ib-text)' }}>
            {notes.length === 0 ? 'Notes you add appear here' : 'No matching notes'}
          </strong>
          <span>
            {notes.length === 0
              ? 'Save ideas, checklists, code snippets, and screenshots — they stay forever until deleted.'
              : 'Try a different search term.'}
          </span>
        </div>
      ) : (
        <div className="ib-keep-board">
          {pinnedNotes.length > 0 && (
            <div className="ib-keep-section">
              <div className="ib-keep-label">Pinned</div>
              <div className="ib-keep-grid">{pinnedNotes.map(renderKeepCard)}</div>
            </div>
          )}

          {otherNotes.length > 0 && (
            <div className="ib-keep-section">
              {pinnedNotes.length > 0 && <div className="ib-keep-label">Others</div>}
              <div className="ib-keep-grid">{otherNotes.map(renderKeepCard)}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
