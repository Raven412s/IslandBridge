import type { IslandBridge, NoteDocument, NotesConfig, NoteSummary } from '@islandbridge/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatShortTime } from '../utils/format';
import { IconFolder, IconNote, IconPin, IconPlus, IconSearch, IconWarning } from './Icons';
import { MarkdownNoteEditor } from './MarkdownNoteEditor';

export interface NotesTabProps {
  bridge: IslandBridge | null;
  notes: NoteSummary[];
  notesConfig: NotesConfig | null;
  onNotesChange: (updater: (prev: NoteSummary[]) => NoteSummary[]) => void;
  onFocusChange: (focused: boolean) => void;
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

export function NotesTab({
  bridge,
  notes,
  notesConfig,
  onNotesChange,
  onFocusChange,
}: NotesTabProps) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(notes[0]?.id ?? null);
  const [activeDoc, setActiveDoc] = useState<NoteDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [undoNote, setUndoNote] = useState<{ id: string; title: string } | null>(null);

  const pendingPatchRef = useRef<{
    id: string;
    patch: { title?: string; body?: string; pinned?: boolean };
  } | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const flushPendingSave = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (!pending || !bridge) return;
    setSaving(true);
    try {
      const updated = await bridge.updateNote(pending.id, pending.patch);
      onNotesChange((prev) =>
        sortSummaries([docToSummary(updated), ...prev.filter((n) => n.id !== updated.id)]),
      );
    } finally {
      setSaving(false);
    }
  }, [bridge, onNotesChange]);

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

  useEffect(() => {
    if (!selectedId && notes.length > 0) {
      setSelectedId(notes[0]!.id);
    } else if (selectedId && !notes.some((n) => n.id === selectedId)) {
      setSelectedId(notes[0]?.id ?? null);
    }
  }, [notes, selectedId]);

  useEffect(() => {
    if (!selectedId || !bridge) {
      setActiveDoc(null);
      return;
    }
    if (activeDoc?.id === selectedId) return;
    let cancelled = false;
    void bridge.getNote(selectedId).then((doc) => {
      if (!cancelled) setActiveDoc(doc);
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
    const prevPending =
      pendingPatchRef.current && pendingPatchRef.current.id === id
        ? pendingPatchRef.current.patch
        : {};
    pendingPatchRef.current = { id, patch: { ...prevPending, ...patch } };

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    if (immediate) {
      void flushRef.current();
    } else {
      saveTimerRef.current = window.setTimeout(() => {
        void flushRef.current();
      }, 220);
    }
  };

  const handleSelectNote = async (id: string): Promise<void> => {
    if (id === selectedId) return;
    await flushPendingSave();
    setSelectedId(id);
    if (bridge) {
      const doc = await bridge.getNote(id);
      setActiveDoc(doc);
    }
  };

  const handleCreate = async (): Promise<void> => {
    if (!bridge) return;
    await flushPendingSave();
    const doc = await bridge.createNote({ title: 'Untitled note', body: '' });
    onNotesChange((prev) =>
      sortSummaries([docToSummary(doc), ...prev.filter((n) => n.id !== doc.id)]),
    );
    setSelectedId(doc.id);
    setActiveDoc(doc);
  };

  const handleTitleChange = (title: string): void => {
    if (!activeDoc) return;
    const next = { ...activeDoc, title };
    setActiveDoc(next);
    onNotesChange((prev) =>
      prev.map((n) => (n.id === next.id ? { ...n, title } : n)),
    );
    queuePatch(next.id, { title }, false);
  };

  const handleBodyChange = (body: string, immediate = false): void => {
    if (!activeDoc) return;
    const next = { ...activeDoc, body, excerpt: body.slice(0, 80) };
    setActiveDoc(next);
    onNotesChange((prev) =>
      prev.map((n) => (n.id === next.id ? { ...n, excerpt: next.excerpt } : n)),
    );
    queuePatch(next.id, { body }, immediate);
  };

  const handleTogglePin = (): void => {
    if (!activeDoc) return;
    const pinned = !activeDoc.pinned;
    const next = { ...activeDoc, pinned };
    setActiveDoc(next);
    onNotesChange((prev) =>
      sortSummaries(prev.map((n) => (n.id === next.id ? { ...n, pinned } : n))),
    );
    queuePatch(next.id, { pinned }, true);
  };

  const handleDelete = async (): Promise<void> => {
    if (!activeDoc || !bridge) return;
    await flushPendingSave();
    const target = activeDoc;
    await bridge.deleteNote(target.id);
    onNotesChange((prev) => prev.filter((n) => n.id !== target.id));
    setUndoNote({ id: target.id, title: target.title });
    setActiveDoc(null);
    setSelectedId(null);
  };

  const handleUndo = async (): Promise<void> => {
    if (!undoNote || !bridge) return;
    const restored = await bridge.restoreNote(undoNote.id);
    setUndoNote(null);
    if (restored) {
      onNotesChange((prev) =>
        sortSummaries([docToSummary(restored), ...prev.filter((n) => n.id !== restored.id)]),
      );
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
    async (mime: string, base64: string): Promise<string | null> => {
      if (!bridge || !activeDoc?.id) return null;
      const saved = await bridge.saveAttachment(activeDoc.id, mime, base64);
      return saved.relPath;
    },
    [bridge, activeDoc?.id],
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
      return (
        <span className="ib-chip ib-chip--warning">
          External offline
        </span>
      );
    }
    if (notesConfig.externalDir && notesConfig.externalAvailable) {
      return <span className="ib-chip ib-chip--success">Synced</span>;
    }
    return <span className="ib-chip">Internal only</span>;
  })();

  return (
    <div className="ib-stack" style={{ gap: 8 }}>
      <div className="ib-row ib-row--between">
        <div className="ib-row" style={{ gap: 6 }}>
          <button type="button" className="ib-btn ib-btn--sm ib-btn--primary" onClick={() => void handleCreate()}>
            <IconPlus size={12} />
            New note
          </button>
          {syncChip}
        </div>
        {bridge && (
          <button
            type="button"
            className="ib-btn ib-btn--sm"
            onClick={() => void bridge.openNotesFolder()}
          >
            <IconFolder size={12} />
            Open folder
          </button>
        )}
      </div>

      {undoNote && (
        <div className="ib-toast" role="status">
          <span>Deleted &ldquo;{undoNote.title}&rdquo;</span>
          <div className="ib-row" style={{ gap: 6 }}>
            <button type="button" className="ib-btn ib-btn--sm ib-btn--primary" onClick={() => void handleUndo()}>
              Undo
            </button>
            <button type="button" className="ib-btn ib-btn--sm" onClick={() => setUndoNote(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="ib-notes">
        <div className="ib-notes__sidebar">
          <div style={{ position: 'relative' }}>
            <IconSearch
              size={12}
              style={{
                position: 'absolute',
                left: 8,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--ib-text-subtle)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="search"
              className="ib-input"
              aria-label="Search notes"
              placeholder="Search…"
              value={search}
              style={{ paddingLeft: 26 }}
              onChange={(e) => setSearch(e.target.value)}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
            />
          </div>

          <div className="ib-notes__list">
            {filteredNotes.length === 0 ? (
              <span className="ib-subtle" style={{ padding: '6px 4px' }}>
                {notes.length === 0 ? 'No notes yet.' : 'No matches.'}
              </span>
            ) : (
              filteredNotes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="ib-note-item"
                  data-active={item.id === selectedId}
                  onClick={() => void handleSelectNote(item.id)}
                >
                  <span className="ib-note-item__title">
                    {item.pinned && <IconPin size={10} />}
                    {item.hasConflict && <span className="ib-dot ib-dot--warning" style={{ width: 6, height: 6 }} />}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.title || 'Untitled note'}
                    </span>
                  </span>
                  <span className="ib-note-item__excerpt">
                    {item.excerpt || formatShortTime(item.updatedAt)}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <div style={{ minWidth: 0 }}>
          {activeDoc ? (
            <MarkdownNoteEditor
              note={activeDoc}
              saving={saving}
              onChangeTitle={handleTitleChange}
              onChangeBody={handleBodyChange}
              onTogglePin={handleTogglePin}
              onDelete={() => void handleDelete()}
              onFocusChange={onFocusChange}
              onSaveAttachment={handleSaveAttachment}
              readAttachmentDataUrl={readAttachmentDataUrl}
            />
          ) : (
            <div className="ib-empty" style={{ padding: '38px 12px' }}>
              <IconNote size={22} style={{ opacity: 0.5 }} />
              <span>Select a note or create a new one.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
