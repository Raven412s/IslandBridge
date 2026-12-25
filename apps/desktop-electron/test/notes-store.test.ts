import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type NotesEvent,
  SCHEMA_VERSION,
} from '@islandbridge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseNoteFile, serializeNoteFile } from '../src/main/frontmatter';
import { NotesStore } from '../src/main/notes-store';

// 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SAMPLE_PNG_BYTES = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2500,
  intervalMs = 30,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
}

describe('frontmatter', () => {
  it('round-trips plain text, headings, checklists, code blocks, horizontal rules, and unknown YAML keys', () => {
    const meta = {
      id: 'note-1234-5678',
      title: 'Sprint Plan: Q1',
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T11:30:00.000Z',
      pinned: true,
      schemaVersion: SCHEMA_VERSION,
    };
    const body = [
      '# Sprint Goals',
      '',
      'Plain paragraph with emoji 🚀 and inline `code`.',
      '',
      '- [ ] Ship Task 3',
      '- [x] Keep notes portable',
      '',
      '---',
      '',
      '```ts',
      'const answer: number = 42;',
      'console.log(answer);',
      '```',
      '',
    ].join('\n');
    const extraFrontmatter = {
      tags: ['a', 'b'],
      aliases: ['Q1 Sprint'],
      obsidian: { cssClass: 'wide' },
    };

    const serialized = serializeNoteFile(meta, body, extraFrontmatter);
    expect(serialized).toContain('tags:');
    expect(serialized).toContain('- a');
    expect(serialized).toContain('- b');

    const parsed = parseNoteFile(serialized);
    expect(parsed.meta).toEqual(meta);
    expect(parsed.body).toBe(body);
    expect(parsed.extraFrontmatter).toEqual(extraFrontmatter);
  });

  it('normalizes unquoted YAML timestamps parsed as Date objects and omits undefined extras', () => {
    const raw = [
      '---',
      'id: unquoted-date-note',
      'title: Unquoted Dates',
      'createdAt: 2026-12-26T10:00:00.000Z',
      'updatedAt: 2026-12-26T12:00:00.000Z',
      'pinned: false',
      'schemaVersion: 1',
      'tags:',
      '  - personal',
      '---',
      'Hello world',
      '',
    ].join('\n');

    const parsed = parseNoteFile(raw);
    expect(parsed.meta.createdAt).toBe('2026-12-26T10:00:00.000Z');
    expect(parsed.meta.updatedAt).toBe('2026-12-26T12:00:00.000Z');
    expect(parsed.extraFrontmatter).toEqual({ tags: ['personal'] });

    const serialized = serializeNoteFile(
      parsed.meta,
      'Body',
      { id: 'spoofed', keep: 'yes', drop: undefined },
    );
    const reparsed = parseNoteFile(serialized);
    expect(reparsed.meta.id).toBe('unquoted-date-note');
    expect(reparsed.extraFrontmatter).toEqual({ keep: 'yes' });
  });

  it('handles Markdown files with no frontmatter and rejects JS frontmatter', () => {
    const plain = '# Quick Thought\n\nRemember milk.\n';
    const parsed = parseNoteFile(plain);
    expect(parsed.meta.id.length).toBeGreaterThan(0);
    expect(parsed.meta.title).toBe('Quick Thought');
    expect(parsed.meta.schemaVersion).toBe(SCHEMA_VERSION);
    expect(parsed.body).toBe(plain);
    expect(parsed.extraFrontmatter).toEqual({});

    const jsFrontmatter = '---js\n{ id: "pwned", x: process.exit(1) }\n---\nhello';
    expect(() => parseNoteFile(jsFrontmatter)).toThrow(/javascript/i);
  });
});

describe('NotesStore', () => {
  let tmpDir: string;
  let internalDir: string;
  let externalDir: string;
  let activeStores: NotesStore[];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-notes-'));
    internalDir = path.join(tmpDir, 'internal');
    externalDir = path.join(tmpDir, 'external');
    await fs.mkdir(externalDir, { recursive: true });
    activeStores = [];
  });

  afterEach(async () => {
    for (const store of activeStores) {
      store.dispose();
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function createStore(opts: {
    internal?: string;
    getExternal?: () => string | null;
    setExternal?: (dir: string | null) => Promise<void>;
    onEvent?: (e: NotesEvent) => void;
  }): NotesStore {
    const store = new NotesStore(
      opts.internal ?? internalDir,
      opts.getExternal ?? (() => externalDir),
      opts.setExternal ?? (async () => {}),
      opts.onEvent,
    );
    activeStores.push(store);
    return store;
  }

  it('writes atomically to both internalDir and externalDir with <slug>-<shortId>.md filenames', async () => {
    let currentExt: string | null = externalDir;
    const events: NotesEvent[] = [];
    const store = createStore({
      getExternal: () => currentExt,
      setExternal: async (dir) => {
        currentExt = dir;
      },
      onEvent: (e) => events.push(e),
    });
    await store.init();

    const created = await store.createNote({
      title: 'Meeting Notes: Q1!',
      body: '- [ ] Review budget\n- [x] Book room\n',
    });

    const shortId = created.id.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8);
    expect(created.fileName).toBe(`meeting-notes-q1-${shortId}.md`);
    expect(events.some((e) => e.type === 'updated' && e.note.id === created.id)).toBe(true);

    const internalRaw = await fs.readFile(path.join(internalDir, created.fileName), 'utf8');
    const externalRaw = await fs.readFile(path.join(externalDir, created.fileName), 'utf8');
    expect(externalRaw).toBe(internalRaw);

    const internalFiles = await fs.readdir(internalDir);
    const externalFiles = await fs.readdir(externalDir);
    expect(internalFiles.some((f) => f.includes('.tmp-'))).toBe(false);
    expect(externalFiles.some((f) => f.includes('.tmp-'))).toBe(false);

    // Inject unknown Obsidian frontmatter externally, reconcile, then update and verify preservation.
    const parsed = parseNoteFile(externalRaw);
    const tagged = serializeNoteFile(parsed.meta, parsed.body, { tags: ['work', 'q1'] });
    await fs.writeFile(path.join(externalDir, created.fileName), tagged, 'utf8');
    await store.reconcileExternal();

    const updated = await store.updateNote(created.id, {
      body: `${parsed.body}\nAdded follow-up.\n`,
      pinned: true,
    });
    expect(updated.pinned).toBe(true);
    expect(updated.fileName).toBe(created.fileName);
    expect(updated.extraFrontmatter).toEqual({ tags: ['work', 'q1'] });

    const externalAfter = await fs.readFile(path.join(externalDir, created.fileName), 'utf8');
    expect(parseNoteFile(externalAfter).extraFrontmatter).toEqual({ tags: ['work', 'q1'] });

    // Ordering: pinned first, then updatedAt desc.
    const second = await store.createNote({ title: 'Later Unpinned', body: 'newer' });
    const list = await store.listNotes();
    expect(list.map((n) => n.id)).toEqual([created.id, second.id]);
  });

  it('stores PNG attachments in both dirs and rejects path traversal in readAttachmentDataUrl', async () => {
    const store = createStore({});
    await store.init();

    // Plant a sensitive sibling file outside attachments/.
    await fs.writeFile(path.join(tmpDir, 'config.json'), '{"secret":true}', 'utf8');
    await fs.writeFile(path.join(internalDir, 'config.json'), '{"secret":true}', 'utf8');

    const note = await store.createNote({ title: 'Screenshots', body: '' });
    const { relPath } = await store.saveAttachment(note.id, 'image/png', SAMPLE_PNG_BASE64);

    const hash12 = crypto
      .createHash('sha256')
      .update(SAMPLE_PNG_BYTES)
      .digest('hex')
      .slice(0, 12);
    expect(relPath).toBe(`attachments/${note.id}-${hash12}.png`);

    const internalBytes = await fs.readFile(path.join(internalDir, relPath));
    const externalBytes = await fs.readFile(path.join(externalDir, relPath));
    expect(internalBytes.equals(SAMPLE_PNG_BYTES)).toBe(true);
    expect(externalBytes.equals(SAMPLE_PNG_BYTES)).toBe(true);

    const dataUrl = await store.readAttachmentDataUrl(relPath);
    expect(dataUrl).toBe(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);

    expect(await store.readAttachmentDataUrl('../config.json')).toBeNull();
    expect(await store.readAttachmentDataUrl('attachments/../config.json')).toBeNull();
    expect(await store.readAttachmentDataUrl('attachments\\..\\config.json')).toBeNull();
    expect(await store.readAttachmentDataUrl('C:\\Windows\\win.ini')).toBeNull();
    expect(await store.readAttachmentDataUrl('/etc/passwd')).toBeNull();
    expect(await store.readAttachmentDataUrl('attachments/does-not-exist.png')).toBeNull();
  });

  it('soft-deletes to .islandbridge-trash/, restores intact, and empties trash permanently', async () => {
    const events: NotesEvent[] = [];
    const store = createStore({ onEvent: (e) => events.push(e) });
    await store.init();

    const note = await store.createNote({
      title: 'Trash Me',
      body: 'Recoverable body content',
      pinned: true,
    });

    await store.deleteNote(note.id);
    expect(await store.getNote(note.id)).toBeNull();
    expect(await store.listNotes()).toHaveLength(0);
    expect(store.getConfig().trashCount).toBe(1);
    expect(events.some((e) => e.type === 'deleted' && e.noteId === note.id)).toBe(true);

    const internalTrash = await fs.readdir(path.join(internalDir, '.islandbridge-trash'));
    const externalTrash = await fs.readdir(path.join(externalDir, '.islandbridge-trash'));
    expect(internalTrash).toContain(note.fileName);
    expect(externalTrash).toContain(note.fileName);

    const restored = await store.restoreNote(note.id);
    expect(restored).not.toBeNull();
    expect(restored?.body).toBe('Recoverable body content');
    expect(restored?.pinned).toBe(true);
    expect(store.getConfig().trashCount).toBe(0);
    expect(events.some((e) => e.type === 'restored' && e.note.id === note.id)).toBe(true);

    const activeList = await store.listNotes();
    expect(activeList.map((n) => n.id)).toEqual([note.id]);

    // Delete again and empty trash permanently.
    await store.deleteNote(note.id);
    expect(store.getConfig().trashCount).toBe(1);
    await store.emptyTrash();
    expect(store.getConfig().trashCount).toBe(0);
    expect(await store.restoreNote(note.id)).toBeNull();
    expect(await fs.readdir(path.join(internalDir, '.islandbridge-trash'))).toHaveLength(0);
    expect(await fs.readdir(path.join(externalDir, '.islandbridge-trash'))).toHaveLength(0);
  });

  it('recovers all notes and attachments from externalDir on fresh internalDir (reinstall simulation)', async () => {
    const store1 = createStore({});
    await store1.init();

    const note1 = await store1.createNote({
      title: 'Architecture Notes',
      body: '```rust\nfn main() {}\n```\n',
      pinned: true,
    });
    const { relPath } = await store1.saveAttachment(note1.id, 'image/png', SAMPLE_PNG_BASE64);
    await store1.updateNote(note1.id, {
      body: `![diagram](${relPath})\n\n${note1.body}`,
    });

    // Add a plain Obsidian-style markdown note with no IslandBridge id directly into externalDir.
    const obsidianRaw = '---\ntags: [obsidian, imported]\n---\n# Imported Thought\n\nStill intact.\n';
    await fs.writeFile(path.join(externalDir, 'obsidian-thought.md'), obsidianRaw, 'utf8');
    store1.dispose();

    // Brand-new store with empty internalDir2 simulating uninstall/reinstall.
    const internalDir2 = path.join(tmpDir, 'internal-reinstalled');
    let boundExternal: string | null = null;
    const store2 = createStore({
      internal: internalDir2,
      getExternal: () => boundExternal,
      setExternal: async (dir) => {
        boundExternal = dir;
      },
    });
    await store2.init();
    expect(await store2.listNotes()).toHaveLength(0);

    const cfg = await store2.chooseExternalFolder(externalDir);
    expect(cfg.externalDir).toBe(externalDir);
    expect(cfg.externalAvailable).toBe(true);

    const notes = await store2.listNotes();
    expect(notes).toHaveLength(2);

    const recovered = await store2.getNote(note1.id);
    expect(recovered?.body).toContain(`![diagram](${relPath})`);
    expect(recovered?.pinned).toBe(true);

    const recoveredImg = await store2.readAttachmentDataUrl(relPath);
    expect(recoveredImg).toBe(`data:image/png;base64,${SAMPLE_PNG_BASE64}`);

    const obsidianSummary = notes.find((n) => n.fileName === 'obsidian-thought.md');
    expect(obsidianSummary).toBeDefined();
    const obsidianDoc = obsidianSummary ? await store2.getNote(obsidianSummary.id) : null;
    expect(obsidianDoc?.extraFrontmatter).toEqual({ tags: ['obsidian', 'imported'] });

    // Reconciling again must not duplicate the imported plain file.
    const secondReconcile = await store2.reconcileExternal();
    expect(secondReconcile.imported).toHaveLength(0);
    expect(secondReconcile.conflicts).toHaveLength(0);
    expect(await store2.listNotes()).toHaveLength(2);
  });

  it('creates a conflict copy preserving both versions and emits a conflict event on concurrent offline edit', async () => {
    let currentExt: string | null = externalDir;
    const offlineExt = path.join(tmpDir, 'unmounted-external');
    const events: NotesEvent[] = [];

    const store = createStore({
      getExternal: () => currentExt,
      setExternal: async (dir) => {
        currentExt = dir;
      },
      onEvent: (e) => events.push(e),
    });
    await store.init();

    const created = await store.createNote({
      title: 'Shared Draft',
      body: 'Initial shared version',
    });

    // Simulate external folder going temporarily missing/offline.
    currentExt = offlineExt;
    const offlineInternal = await store.updateNote(created.id, {
      body: 'Internal offline edit — keep me!',
    });
    expect(offlineInternal.body).toBe('Internal offline edit — keep me!');
    expect(store.getConfig().externalAvailable).toBe(false);
    expect(events.some((e) => e.type === 'external-status' && !e.externalAvailable)).toBe(true);

    // Concurrently modify the external .md file directly with a different body and timestamp.
    const extFilePath = path.join(externalDir, created.fileName);
    const extOriginal = parseNoteFile(await fs.readFile(extFilePath, 'utf8'));
    const extEditedRaw = serializeNoteFile(
      {
        ...extOriginal.meta,
        updatedAt: '2026-12-26T23:59:59.000Z',
      },
      'External direct edit — keep me too!\n',
      extOriginal.extraFrontmatter,
    );
    await fs.writeFile(extFilePath, extEditedRaw, 'utf8');

    // Reconnect external folder and reconcile.
    currentExt = externalDir;
    const result = await store.reconcileExternal();
    expect(store.getConfig().externalAvailable).toBe(true);
    expect(result.conflicts).toHaveLength(1);

    const conflictFileName = result.conflicts[0]!;
    const baseName = created.fileName.replace(/\.md$/i, '');
    expect(conflictFileName).toMatch(new RegExp(`^${baseName}\\.conflict-.+\\.md$`));

    expect(
      events.some(
        (e) =>
          e.type === 'conflict' &&
          e.noteId === created.id &&
          e.conflictFileName === conflictFileName,
      ),
    ).toBe(true);

    // Both versions must be preserved in both directories.
    const intMain = await fs.readFile(path.join(internalDir, created.fileName), 'utf8');
    const extMain = await fs.readFile(path.join(externalDir, created.fileName), 'utf8');
    const intConflict = await fs.readFile(path.join(internalDir, conflictFileName), 'utf8');
    const extConflict = await fs.readFile(path.join(externalDir, conflictFileName), 'utf8');

    const allInternal = `${intMain}\n${intConflict}`;
    const allExternal = `${extMain}\n${extConflict}`;
    expect(allInternal).toContain('Internal offline edit — keep me!');
    expect(allInternal).toContain('External direct edit — keep me too!');
    expect(allExternal).toContain('Internal offline edit — keep me!');
    expect(allExternal).toContain('External direct edit — keep me too!');

    const loaded = await store.getNote(created.id);
    expect(loaded?.hasConflict).toBe(true);
    expect(store.getConfig().conflictCount).toBe(1);

    // Re-running reconcile must be idempotent (no duplicate conflict files).
    const repeat = await store.reconcileExternal();
    expect(repeat.conflicts).toHaveLength(0);
    expect(store.getConfig().conflictCount).toBe(1);
  });

  it('pushes internal-only offline edit cleanly without creating a conflict', async () => {
    let currentExt: string | null = externalDir;
    const store = createStore({
      getExternal: () => currentExt,
      setExternal: async (dir) => {
        currentExt = dir;
      },
    });
    await store.init();

    const note = await store.createNote({ title: 'Solo Edit', body: 'v1' });

    currentExt = path.join(tmpDir, 'offline-dir');
    await store.updateNote(note.id, { body: 'v2-internal' });

    currentExt = externalDir;
    const result = await store.reconcileExternal();
    expect(result.conflicts).toHaveLength(0);

    const extContent = await fs.readFile(path.join(externalDir, note.fileName), 'utf8');
    expect(parseNoteFile(extContent).body).toContain('v2-internal');
  });

  it('watches externalDir with debounce and reloads external-only edits', async () => {
    const events: NotesEvent[] = [];
    const store = createStore({ onEvent: (e) => events.push(e) });
    await store.init();

    const note = await store.createNote({ title: 'Watched Note', body: 'initial' });
    events.length = 0;

    const extFilePath = path.join(externalDir, note.fileName);
    const parsed = parseNoteFile(await fs.readFile(extFilePath, 'utf8'));
    const nextRaw = serializeNoteFile(
      { ...parsed.meta, updatedAt: '2026-12-27T01:00:00.000Z' },
      'edited externally via obsidian\n',
      parsed.extraFrontmatter,
    );
    await fs.writeFile(extFilePath, nextRaw, 'utf8');

    await waitFor(
      () => events.some((e) => e.type === 'updated' && e.note.id === note.id),
      2500,
    );

    const reloaded = await store.getNote(note.id);
    expect(reloaded?.body).toBe('edited externally via obsidian\n');
  });
});
