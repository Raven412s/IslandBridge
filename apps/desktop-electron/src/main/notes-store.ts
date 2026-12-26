import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type NoteDocument,
  type NotesConfig,
  type NotesEvent,
  type NoteSummary,
  sanitizeRelativePath,
  SCHEMA_VERSION,
} from '@islandbridge/shared';
import { atomicWriteFile } from './atomic-file';
import {
  deriveTitleFromBody,
  extractExplicitNoteId,
  parseNoteFile,
  serializeNoteFile,
} from './frontmatter';

const ATTACHMENTS_DIR = 'attachments';
const TRASH_DIR = '.islandbridge-trash';
const SYNC_STATE_FILE = '.sync-state.json';
const WATCH_DEBOUNCE_MS = 250;
const CONFLICT_FILE_RE = /\.conflict-[^/\\]+\.md$/i;
const NOTE_ID_SAFE_RE = /^[a-zA-Z0-9_-]+$/;
const RENAME_RETRY_DELAYS_MS = [25, 50, 100] as const;

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'text/plain': 'txt',
  'application/pdf': 'pdf',
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  txt: 'text/plain',
  pdf: 'application/pdf',
};

interface SyncNoteRecord {
  fileName: string;
  externalFileName?: string;
  lastSyncedHash?: string;
  trashed?: boolean;
  purgePendingExternal?: boolean;
}

interface SyncStateFile {
  schemaVersion: number;
  lastSyncAt: string | null;
  lastExternalDir: string | null;
  notes: Record<string, SyncNoteRecord>;
  knownConflictFiles: Record<string, string>;
}

interface ScannedDirectory {
  notes: Map<string, ScannedNote>;
  duplicateNotes: ScannedNote[];
  conflictFiles: string[];
  conflictBases: Set<string>;
  allNames: Set<string>;
}

interface ScannedNote {
  id: string;
  fileName: string;
  raw: string;
  hash: string;
  birthtimeIso: string;
  mtimeIso: string;
}

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function normalizeWatchKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : 'note';
}

function makeShortId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return (cleaned.slice(0, 8) || sha256Hex(id).slice(0, 8));
}

function makeNoteFileName(title: string, id: string): string {
  return `${slugifyTitle(title)}-${makeShortId(id)}.md`;
}

function makeTimestampToken(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function makeConflictFileName(
  fileName: string,
  existingNames: Set<string>,
  now = new Date(),
): string {
  const base = fileName.replace(/\.md$/i, '');
  const stamp = makeTimestampToken(now);
  let candidate = `${base}.conflict-${stamp}.md`;
  let counter = 2;
  while (existingNames.has(candidate.toLowerCase())) {
    candidate = `${base}.conflict-${stamp}-${counter}.md`;
    counter += 1;
  }
  return candidate;
}

function makeUniqueFileName(fileName: string, existingNames: Set<string>): string {
  if (!existingNames.has(fileName.toLowerCase())) {
    return fileName;
  }
  const base = fileName.replace(/\.md$/i, '');
  let counter = 2;
  let candidate = `${base}-${counter}.md`;
  while (existingNames.has(candidate.toLowerCase())) {
    counter += 1;
    candidate = `${base}-${counter}.md`;
  }
  return candidate;
}

function deriveExternalFallbackId(fileName: string): string {
  return `ext-${sha256Hex(fileName.toLowerCase()).slice(0, 12)}`;
}

function deriveTitleFromFileName(fileName: string): string {
  return fileName.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim();
}

function makeExcerpt(body: string): string {
  const collapsed = body
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= 140) {
    return collapsed;
  }
  return `${collapsed.slice(0, 137).trimEnd()}...`;
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function isRetryableRenameError(error: unknown): boolean {
  return isErrnoCode(error, 'EPERM') || isErrnoCode(error, 'EBUSY');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isDirectory(dirPath: string | null): Promise<boolean> {
  if (!dirPath) {
    return false;
  }
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const normalizedRoot = path.resolve(rootDir);
  const normalizedTarget = path.resolve(targetPath);
  if (process.platform === 'win32') {
    const lowerRoot = normalizedRoot.toLowerCase();
    const lowerTarget = normalizedTarget.toLowerCase();
    return lowerTarget.startsWith(lowerRoot.endsWith(path.sep) ? lowerRoot : `${lowerRoot}${path.sep}`);
  }
  return normalizedTarget.startsWith(
    normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`,
  );
}

function isSameOrInsideDir(candidatePath: string, rootDir: string): boolean {
  const cmpRoot =
    process.platform === 'win32'
      ? path.resolve(rootDir).toLowerCase()
      : path.resolve(rootDir);
  const cmpCandidate =
    process.platform === 'win32'
      ? path.resolve(candidatePath).toLowerCase()
      : path.resolve(candidatePath);
  const rel = path.relative(cmpRoot, cmpCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function resolveRealpathOrNearestAncestor(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let current = resolved;

  while (true) {
    try {
      const real = await fs.realpath(current);
      return missingSegments.length > 0
        ? path.resolve(real, ...missingSegments.reverse())
        : real;
    } catch (error) {
      if (!isErrnoCode(error, 'ENOENT')) {
        throw error;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function buildNoteDocument(
  scanned: ScannedNote,
  conflictBases: Set<string>,
  trashed = false,
): NoteDocument {
  const fallbackTitle = deriveTitleFromFileName(scanned.fileName);
  const parsed = parseNoteFile(scanned.raw, {
    id: scanned.id,
    title: fallbackTitle,
    createdAt: scanned.birthtimeIso,
    updatedAt: scanned.mtimeIso,
  });
  const baseLower = scanned.fileName.replace(/\.md$/i, '').toLowerCase();
  const hasConflict = conflictBases.has(baseLower);

  return {
    id: parsed.meta.id,
    title: parsed.meta.title,
    excerpt: makeExcerpt(parsed.body),
    pinned: parsed.meta.pinned,
    createdAt: parsed.meta.createdAt,
    updatedAt: parsed.meta.updatedAt,
    fileName: scanned.fileName,
    body: parsed.body,
    extraFrontmatter: parsed.extraFrontmatter,
    ...(trashed ? { trashed: true } : {}),
    ...(hasConflict ? { hasConflict: true } : {}),
  };
}

function toSummary(doc: NoteDocument): NoteSummary {
  return {
    id: doc.id,
    title: doc.title,
    excerpt: doc.excerpt,
    pinned: doc.pinned,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    fileName: doc.fileName,
    ...(doc.trashed ? { trashed: true } : {}),
    ...(doc.hasConflict ? { hasConflict: true } : {}),
  };
}

export class NotesStore {
  private readonly internalDir: string;
  private readonly syncStatePath: string;
  private readonly getExternalDir: () => string | null;
  private readonly setExternalDir: (dir: string | null) => Promise<void>;
  private readonly onEvent?: (e: NotesEvent) => void;

  private syncState: SyncStateFile = {
    schemaVersion: SCHEMA_VERSION,
    lastSyncAt: null,
    lastExternalDir: null,
    notes: {},
    knownConflictFiles: {},
  };
  private externalAvailable = false;
  private conflictCount = 0;
  private trashCount = 0;

  private opChain: Promise<void> = Promise.resolve();
  private watcher: fsSync.FSWatcher | null = null;
  private watchedExternalDir: string | null = null;
  private watchDebounceTimer: NodeJS.Timeout | null = null;
  private readonly activeWrites = new Map<string, number>();
  private readonly lastWrittenHashes = new Map<string, string>();
  private readonly pendingWatchPaths = new Set<string>();
  private watchSawUnknownPath = false;
  private disposed = false;

  constructor(
    internalDir: string,
    getExternalDir: () => string | null,
    setExternalDir: (dir: string | null) => Promise<void>,
    onEvent?: (e: NotesEvent) => void,
  ) {
    this.internalDir = path.resolve(internalDir);
    this.syncStatePath = path.join(this.internalDir, SYNC_STATE_FILE);
    this.getExternalDir = getExternalDir;
    this.setExternalDir = setExternalDir;
    this.onEvent = onEvent;
  }

  async init(): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureInternalDirs();
      await this.loadSyncState();
      await this.reconcileExternalInternal();
    });
  }

  async listNotes(): Promise<NoteSummary[]> {
    await this.ensureInternalDirs();
    const { notes, conflictBases } = await this.scanNoteDirectory(this.internalDir);
    const summaries: NoteSummary[] = [];

    for (const scanned of notes.values()) {
      summaries.push(toSummary(buildNoteDocument(scanned, conflictBases)));
    }

    summaries.sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) {
        return timeDiff;
      }
      const isoCmp = b.updatedAt.localeCompare(a.updatedAt);
      if (isoCmp !== 0) {
        return isoCmp;
      }
      return a.fileName.localeCompare(b.fileName);
    });

    return summaries;
  }

  async getNote(id: string): Promise<NoteDocument | null> {
    await this.ensureInternalDirs();
    const { notes, conflictBases } = await this.scanNoteDirectory(this.internalDir);
    const scanned = notes.get(id);
    if (!scanned) {
      return null;
    }
    return buildNoteDocument(scanned, conflictBases);
  }

  async createNote(draft: {
    title?: string;
    body: string;
    pinned?: boolean;
  }): Promise<NoteDocument> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      const { notes: existingNotes, allNames } = await this.scanNoteDirectory(this.internalDir);

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const title =
        draft.title !== undefined ? draft.title.trim() : deriveTitleFromBody(draft.body);
      const fileName = makeUniqueFileName(
        makeNoteFileName(title, id),
        new Set([...allNames, ...[...existingNotes.values()].map((n) => n.fileName.toLowerCase())]),
      );

      const raw = serializeNoteFile(
        {
          id,
          title,
          createdAt: now,
          updatedAt: now,
          pinned: Boolean(draft.pinned),
          schemaVersion: SCHEMA_VERSION,
        },
        draft.body,
        {},
      );
      const hash = sha256Hex(raw);

      await this.writeTrackedFile(path.join(this.internalDir, fileName), raw);

      const externalSynced = await this.tryWriteExternalFile(fileName, raw);
      if (externalSynced) {
        this.syncState.notes[id] = {
          fileName,
          externalFileName: fileName,
          lastSyncedHash: hash,
        };
        this.syncState.lastSyncAt = new Date().toISOString();
      }
      await this.saveSyncState();
      await this.refreshCounts();

      const doc = buildNoteDocument(
        {
          id,
          fileName,
          raw,
          hash,
          birthtimeIso: now,
          mtimeIso: now,
        },
        await this.getConflictBases(this.internalDir),
      );
      this.emit({ type: 'updated', note: toSummary(doc) });
      return doc;
    });
  }

  async updateNote(
    id: string,
    patch: { title?: string; body?: string; pinned?: boolean },
  ): Promise<NoteDocument> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      const { notes, conflictBases } = await this.scanNoteDirectory(this.internalDir);
      const existing = notes.get(id);
      if (!existing) {
        throw new Error(`Note not found: ${id}`);
      }

      const parsed = parseNoteFile(existing.raw, {
        id: existing.id,
        title: deriveTitleFromFileName(existing.fileName),
        createdAt: existing.birthtimeIso,
        updatedAt: existing.mtimeIso,
      });

      const prevTimeMs = Date.parse(parsed.meta.updatedAt);
      const nextTimeMs = Number.isFinite(prevTimeMs)
        ? Math.max(Date.now(), prevTimeMs + 1)
        : Date.now();
      const updatedAt = new Date(nextTimeMs).toISOString();

      const nextMeta = {
        ...parsed.meta,
        title: patch.title !== undefined ? patch.title.trim() : parsed.meta.title,
        pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : parsed.meta.pinned,
        updatedAt,
        schemaVersion: SCHEMA_VERSION,
      };
      const nextBody = patch.body !== undefined ? patch.body : parsed.body;
      const nextRaw = serializeNoteFile(nextMeta, nextBody, parsed.extraFrontmatter);
      const nextHash = sha256Hex(nextRaw);

      await this.writeTrackedFile(path.join(this.internalDir, existing.fileName), nextRaw);

      const extDir = this.getExternalDir();
      const extReady = await this.updateExternalAvailability(extDir);
      if (extReady && extDir) {
        const resolvedExt = await this.resolveExternalNoteFile(
          path.resolve(extDir),
          id,
          existing.fileName,
        );
        const targetExtFileName = resolvedExt.fileName;
        const extFilePath = path.join(extDir, targetExtFileName);
        let skipExternalOverwrite = false;

        // Guard against clobbering an un-reconciled external edit before the watch debounce fires.
        if (resolvedExt.exists) {
          try {
            const extRaw = await fs.readFile(extFilePath, 'utf8');
            const extHash = sha256Hex(extRaw);
            const lastSyncedHash = this.syncState.notes[id]?.lastSyncedHash;
            const externalDiverged =
              extHash !== existing.hash &&
              extHash !== nextHash &&
              (lastSyncedHash === undefined || extHash !== lastSyncedHash);
            if (externalDiverged) {
              const { conflictFileName, externalWritten } = await this.preserveConflictCopy(
                extDir,
                existing.fileName,
                extRaw,
              );
              conflictBases.add(existing.fileName.replace(/\.md$/i, '').toLowerCase());
              this.emit({ type: 'conflict', noteId: id, conflictFileName });
              if (!externalWritten) {
                skipExternalOverwrite = true;
              }
            }
          } catch {
            // Never overwrite an external file we failed to inspect.
            skipExternalOverwrite = true;
            this.setExternalAvailable(false, extDir);
          }
        }

        if (!skipExternalOverwrite) {
          const externalSynced = await this.tryWriteExternalFile(targetExtFileName, nextRaw);
          if (externalSynced) {
            this.syncState.notes[id] = {
              fileName: existing.fileName,
              externalFileName: targetExtFileName,
              lastSyncedHash: nextHash,
            };
            this.syncState.lastSyncAt = new Date().toISOString();
          }
        }
      }

      await this.saveSyncState();
      await this.refreshCounts();

      const doc = buildNoteDocument(
        {
          id,
          fileName: existing.fileName,
          raw: nextRaw,
          hash: nextHash,
          birthtimeIso: existing.birthtimeIso,
          mtimeIso: updatedAt,
        },
        conflictBases,
      );
      this.emit({ type: 'updated', note: toSummary(doc) });
      return doc;
    });
  }

  async deleteNote(id: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureInternalDirs();
      const { notes } = await this.scanNoteDirectory(this.internalDir);
      const existing = notes.get(id);
      if (!existing) {
        return;
      }

      const internalSrc = path.join(this.internalDir, existing.fileName);
      const internalTrashDest = path.join(this.internalDir, TRASH_DIR, existing.fileName);
      await this.moveTrackedFile(internalSrc, internalTrashDest);

      const extDir = this.getExternalDir();
      const extReady = await this.updateExternalAvailability(extDir);
      let externalTrashed = false;
      let trashedExternalFileName = this.syncState.notes[id]?.externalFileName;
      if (extReady && extDir) {
        const resolvedExt = await this.resolveExternalNoteFile(
          path.resolve(extDir),
          id,
          existing.fileName,
        );
        if (resolvedExt.exists) {
          trashedExternalFileName = resolvedExt.fileName;
          const extSrc = path.join(extDir, resolvedExt.fileName);
          try {
            await this.moveTrackedFile(
              extSrc,
              path.join(extDir, TRASH_DIR, resolvedExt.fileName),
            );
            externalTrashed = true;
          } catch {
            this.setExternalAvailable(false, extDir);
          }
        } else {
          externalTrashed = true;
        }
      }

      const prevRecord = this.syncState.notes[id];
      this.syncState.notes[id] = {
        fileName: existing.fileName,
        ...(trashedExternalFileName !== undefined
          ? { externalFileName: trashedExternalFileName }
          : {}),
        lastSyncedHash: externalTrashed
          ? existing.hash
          : prevRecord?.lastSyncedHash ?? existing.hash,
        trashed: true,
      };
      await this.saveSyncState();
      await this.refreshCounts();
      this.emit({ type: 'deleted', noteId: id });
    });
  }

  async restoreNote(id: string): Promise<NoteDocument | null> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      const internalTrashDir = path.join(this.internalDir, TRASH_DIR);
      const { notes: trashedInternal } = await this.scanNoteDirectory(internalTrashDir);
      let trashed = trashedInternal.get(id);
      let sourceDir = internalTrashDir;

      const extDir = this.getExternalDir();
      const extReady = await this.updateExternalAvailability(extDir);
      if (!trashed && extReady && extDir) {
        const extTrashDir = path.join(extDir, TRASH_DIR);
        const { notes: trashedExternal } = await this.scanNoteDirectory(extTrashDir);
        trashed = trashedExternal.get(id);
        sourceDir = extTrashDir;
      }

      if (!trashed) {
        return null;
      }

      const { allNames: activeInternalNames, conflictBases } = await this.scanNoteDirectory(
        this.internalDir,
      );
      const targetFileName = makeUniqueFileName(trashed.fileName, activeInternalNames);
      const internalDest = path.join(this.internalDir, targetFileName);

      if (sourceDir === internalTrashDir) {
        await this.moveTrackedFile(path.join(internalTrashDir, trashed.fileName), internalDest);
      } else {
        await this.writeTrackedFile(internalDest, trashed.raw);
        try {
          await this.unlinkTrackedFile(path.join(sourceDir, trashed.fileName));
        } catch {
          // Non-fatal if external trash entry disappears during restore.
        }
      }

      let externalSynced = false;
      let restoredExternalFileName: string | undefined;
      if (extReady && extDir) {
        const extDirResolved = path.resolve(extDir);
        const extTrashDir = path.join(extDirResolved, TRASH_DIR);
        const [{ notes: trashedExtNotes }, { allNames: activeExtNames }] = await Promise.all([
          this.scanNoteDirectory(extTrashDir, this.getPreferredExternalFileNames()),
          this.scanNoteDirectory(extDirResolved, this.getPreferredExternalFileNames()),
        ]);
        const trashedExt = trashedExtNotes.get(id);
        const preferredExtName =
          trashedExt?.fileName ??
          this.syncState.notes[id]?.externalFileName ??
          targetFileName;
        restoredExternalFileName = makeUniqueFileName(preferredExtName, activeExtNames);

        if (trashedExt) {
          try {
            await this.moveTrackedFile(
              path.join(extTrashDir, trashedExt.fileName),
              path.join(extDirResolved, restoredExternalFileName),
            );
            externalSynced = true;
          } catch {
            externalSynced = await this.tryWriteExternalFile(restoredExternalFileName, trashed.raw);
          }
        } else {
          externalSynced = await this.tryWriteExternalFile(restoredExternalFileName, trashed.raw);
        }
      }

      if (externalSynced && restoredExternalFileName !== undefined) {
        this.syncState.notes[id] = {
          fileName: targetFileName,
          externalFileName: restoredExternalFileName,
          lastSyncedHash: trashed.hash,
        };
        this.syncState.lastSyncAt = new Date().toISOString();
      } else {
        delete this.syncState.notes[id];
      }

      await this.saveSyncState();
      await this.refreshCounts();

      const doc = buildNoteDocument(
        {
          ...trashed,
          fileName: targetFileName,
        },
        conflictBases,
      );
      this.emit({ type: 'restored', note: toSummary(doc) });
      return doc;
    });
  }

  async emptyTrash(): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureInternalDirs();
      await this.clearDirectoryFiles(path.join(this.internalDir, TRASH_DIR));

      const extDir = this.getExternalDir();
      const extReady = await this.updateExternalAvailability(extDir);
      let externalCleared = false;
      let activeExtIds: Set<string> | null = null;
      if (extReady && extDir) {
        try {
          externalCleared = await this.clearDirectoryFiles(path.join(extDir, TRASH_DIR));
          const activeScan = await this.scanNoteDirectory(
            path.resolve(extDir),
            this.getPreferredExternalFileNames(),
          );
          activeExtIds = new Set(activeScan.notes.keys());
        } catch {
          externalCleared = false;
          this.setExternalAvailable(false, extDir);
        }
      }

      for (const [id, rec] of Object.entries(this.syncState.notes)) {
        if (!rec.trashed) {
          continue;
        }
        const canDropRecord =
          !extDir || (externalCleared && !(activeExtIds?.has(id) ?? false));
        if (canDropRecord) {
          delete this.syncState.notes[id];
        } else {
          this.syncState.notes[id] = {
            ...rec,
            purgePendingExternal: true,
          };
        }
      }

      await this.saveSyncState();
      await this.refreshCounts();
    });
  }

  async saveAttachment(
    noteId: string,
    mimeType: string,
    bytesBase64: string,
  ): Promise<{ relPath: string }> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      if (typeof noteId !== 'string' || !NOTE_ID_SAFE_RE.test(noteId)) {
        throw new Error(`Invalid noteId for attachment: ${noteId}`);
      }
      const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
      const ext = MIME_TO_EXT[normalizedMime] ?? 'bin';
      const bytes = Buffer.from(bytesBase64, 'base64');
      const hash12 = sha256Hex(bytes).slice(0, 12);
      const fileName = `${noteId}-${hash12}.${ext}`;
      const relPath = `${ATTACHMENTS_DIR}/${fileName}`;

      await this.writeTrackedFile(
        path.join(this.internalDir, ATTACHMENTS_DIR, fileName),
        bytes,
      );

      const extDir = this.getExternalDir();
      const extReady = await this.updateExternalAvailability(extDir);
      if (extReady && extDir) {
        await this.tryWriteExternalFile(path.join(ATTACHMENTS_DIR, fileName), bytes);
      }

      return { relPath };
    });
  }

  async readAttachmentDataUrl(relPath: string): Promise<string | null> {
    if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
      return null;
    }

    let sanitized: string;
    try {
      sanitized = sanitizeRelativePath(relPath);
    } catch {
      return null;
    }

    const segments = sanitized.split('/');
    if (segments.length < 2 || segments[0] !== ATTACHMENTS_DIR) {
      return null;
    }

    const subSegments = segments.slice(1);
    const candidates = [this.internalDir];
    const extDir = this.getExternalDir();
    if (extDir && (await isDirectory(extDir))) {
      candidates.push(path.resolve(extDir));
    }

    for (const root of candidates) {
      const attachmentsRoot = path.resolve(root, ATTACHMENTS_DIR);
      const targetPath = path.resolve(attachmentsRoot, ...subSegments);
      if (!isPathInsideDir(targetPath, attachmentsRoot)) {
        continue;
      }

      try {
        const [realRoot, realTarget] = await Promise.all([
          fs.realpath(attachmentsRoot),
          fs.realpath(targetPath),
        ]);
        if (!isPathInsideDir(realTarget, realRoot)) {
          return null;
        }
        const stat = await fs.stat(realTarget);
        if (!stat.isFile()) {
          continue;
        }
        const bytes = await fs.readFile(realTarget);
        const ext = path.extname(realTarget).slice(1).toLowerCase();
        const mimeType = EXT_TO_MIME[ext] ?? 'application/octet-stream';
        return `data:${mimeType};base64,${bytes.toString('base64')}`;
      } catch {
        continue;
      }
    }

    return null;
  }

  async chooseExternalFolder(dir: string): Promise<NotesConfig> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      const trimmed = dir.trim();
      if (!trimmed) {
        throw new Error('External notes folder path must not be empty');
      }
      const resolved = path.resolve(trimmed);
      if (
        isSameOrInsideDir(resolved, this.internalDir) ||
        isSameOrInsideDir(this.internalDir, resolved)
      ) {
        throw new Error(
          'External notes folder must not be the same as, inside, or contain the internal notes folder',
        );
      }
      const [realExternal, realInternal] = await Promise.all([
        resolveRealpathOrNearestAncestor(resolved),
        resolveRealpathOrNearestAncestor(this.internalDir),
      ]);
      if (
        isSameOrInsideDir(realExternal, realInternal) ||
        isSameOrInsideDir(realInternal, realExternal)
      ) {
        throw new Error(
          'External notes folder must not be the same as, inside, or contain the internal notes folder',
        );
      }
      await fs.mkdir(resolved, { recursive: true });
      const prevExternal = this.syncState.lastExternalDir;
      await this.setExternalDir(resolved);
      if (
        prevExternal !== null &&
        normalizeWatchKey(prevExternal) !== normalizeWatchKey(resolved)
      ) {
        this.resetExternalSyncBaselines();
      }
      this.closeWatcher();
      await this.reconcileExternalInternal();
      return this.getConfig();
    });
  }

  async reconcileExternal(): Promise<{ imported: string[]; conflicts: string[] }> {
    return this.enqueue(async () => {
      await this.ensureInternalDirs();
      return this.reconcileExternalInternal();
    });
  }

  getConfig(): NotesConfig {
    return {
      internalDir: this.internalDir,
      externalDir: this.getExternalDir(),
      externalAvailable: this.externalAvailable,
      lastSyncAt: this.syncState.lastSyncAt,
      conflictCount: this.conflictCount,
      trashCount: this.trashCount,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.watchDebounceTimer !== null) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    this.pendingWatchPaths.clear();
    this.lastWrittenHashes.clear();
    this.closeWatcher();
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private emit(event: NotesEvent): void {
    this.onEvent?.(event);
  }

  private async ensureInternalDirs(): Promise<void> {
    await fs.mkdir(this.internalDir, { recursive: true });
    await fs.mkdir(path.join(this.internalDir, ATTACHMENTS_DIR), { recursive: true });
    await fs.mkdir(path.join(this.internalDir, TRASH_DIR), { recursive: true });
  }

  private async loadSyncState(): Promise<void> {
    try {
      const raw = await fs.readFile(this.syncStatePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SyncStateFile>;
      if (parsed && typeof parsed === 'object' && parsed.notes && typeof parsed.notes === 'object') {
        this.syncState = {
          schemaVersion:
            typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : SCHEMA_VERSION,
          lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
          lastExternalDir:
            typeof parsed.lastExternalDir === 'string' ? parsed.lastExternalDir : null,
          notes: { ...parsed.notes },
          knownConflictFiles:
            parsed.knownConflictFiles && typeof parsed.knownConflictFiles === 'object'
              ? { ...parsed.knownConflictFiles }
              : {},
        };
      }
    } catch {
      this.syncState = {
        schemaVersion: SCHEMA_VERSION,
        lastSyncAt: null,
        lastExternalDir: null,
        notes: {},
        knownConflictFiles: {},
      };
    }
  }

  private resetExternalSyncBaselines(): void {
    for (const rec of Object.values(this.syncState.notes)) {
      delete rec.lastSyncedHash;
      delete rec.externalFileName;
      delete rec.purgePendingExternal;
    }
    this.syncState.knownConflictFiles = {};
  }

  private getPreferredExternalFileNames(): Map<string, string> {
    const preferred = new Map<string, string>();
    for (const [id, rec] of Object.entries(this.syncState.notes)) {
      if (rec.externalFileName) {
        preferred.set(id, rec.externalFileName);
      }
    }
    return preferred;
  }

  private async resolveExternalNoteFile(
    extDir: string,
    id: string,
    fallbackFileName: string,
  ): Promise<{ fileName: string; exists: boolean }> {
    const recorded = this.syncState.notes[id]?.externalFileName;
    if (recorded) {
      const recordedPath = path.join(extDir, recorded);
      if (await fileExists(recordedPath)) {
        try {
          const raw = await fs.readFile(recordedPath, 'utf8');
          const resolvedId = extractExplicitNoteId(raw) ?? deriveExternalFallbackId(recorded);
          if (resolvedId === id) {
            return { fileName: recorded, exists: true };
          }
        } catch {
          // Fall through to full scan so unreadable/racy files are resolved safely.
        }
      }
    }

    const scan = await this.scanNoteDirectory(extDir, this.getPreferredExternalFileNames());
    const found = scan.notes.get(id);
    if (found) {
      return { fileName: found.fileName, exists: true };
    }

    const candidate = recorded ?? fallbackFileName;
    return { fileName: makeUniqueFileName(candidate, scan.allNames), exists: false };
  }

  private async saveSyncState(): Promise<void> {
    const serialized = `${JSON.stringify(this.syncState, null, 2)}\n`;
    await this.writeTrackedFile(this.syncStatePath, serialized);
  }

  private setExternalAvailable(available: boolean, externalDir: string | null): void {
    if (this.externalAvailable !== available) {
      this.externalAvailable = available;
      this.emit({ type: 'external-status', externalAvailable: available, externalDir });
    }
  }

  private async updateExternalAvailability(externalDir: string | null): Promise<boolean> {
    const available = await isDirectory(externalDir);
    this.setExternalAvailable(available, externalDir);
    if (!available) {
      this.closeWatcher();
    }
    return available;
  }

  private async tryWriteExternalFile(
    relativePath: string,
    data: string | Uint8Array,
  ): Promise<boolean> {
    const extDir = this.getExternalDir();
    if (!(await this.updateExternalAvailability(extDir)) || !extDir) {
      return false;
    }
    try {
      await this.writeTrackedFile(path.join(extDir, relativePath), data);
      return true;
    } catch {
      this.setExternalAvailable(false, extDir);
      return false;
    }
  }

  private markActiveWrite(filePath: string, writtenHash?: string): () => void {
    const key = normalizeWatchKey(filePath);
    this.activeWrites.set(key, (this.activeWrites.get(key) ?? 0) + 1);
    if (writtenHash !== undefined) {
      this.lastWrittenHashes.set(key, writtenHash);
    }
    return () => {
      const remaining = (this.activeWrites.get(key) ?? 1) - 1;
      if (remaining <= 0) {
        this.activeWrites.delete(key);
      } else {
        this.activeWrites.set(key, remaining);
      }
    };
  }

  private async writeTrackedFile(
    filePath: string,
    data: string | Uint8Array,
  ): Promise<void> {
    const release = this.markActiveWrite(filePath, sha256Hex(data));
    try {
      await atomicWriteFile(filePath, data);
    } finally {
      release();
    }
  }

  private async unlinkTrackedFile(filePath: string): Promise<void> {
    const release = this.markActiveWrite(filePath);
    try {
      await fs.unlink(filePath);
    } finally {
      release();
    }
  }

  private async moveTrackedFile(srcPath: string, destPath: string): Promise<void> {
    const releaseSrc = this.markActiveWrite(srcPath);
    const releaseDest = this.markActiveWrite(destPath);
    try {
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      let attempt = 0;
      while (true) {
        try {
          await fs.rename(srcPath, destPath);
          return;
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? (error as { code?: unknown }).code
              : undefined;
          if (code === 'EXDEV') {
            const bytes = await fs.readFile(srcPath);
            await atomicWriteFile(destPath, bytes);
            await fs.unlink(srcPath);
            return;
          }
          const retryDelay = RENAME_RETRY_DELAYS_MS[attempt];
          if (!isRetryableRenameError(error) || retryDelay === undefined) {
            throw error;
          }
          attempt += 1;
          await delay(retryDelay);
        }
      }
    } finally {
      releaseSrc();
      releaseDest();
    }
  }

  private async clearDirectoryFiles(dirPath: string): Promise<boolean> {
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      return isErrnoCode(error, 'ENOENT');
    }
    let allRemoved = true;
    for (const entry of entries) {
      if (entry.isFile()) {
        try {
          await this.unlinkTrackedFile(path.join(dirPath, entry.name));
        } catch {
          allRemoved = false;
        }
      }
    }
    return allRemoved;
  }

  private async scanNoteDirectory(
    dirPath: string,
    preferredFileNames?: Map<string, string>,
  ): Promise<ScannedDirectory> {
    const notes = new Map<string, ScannedNote>();
    const duplicateNotes: ScannedNote[] = [];
    const conflictFiles: string[] = [];
    const conflictBases = new Set<string>();
    const allNames = new Set<string>();

    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch {
      return { notes, duplicateNotes, conflictFiles, conflictBases, allNames };
    }

    const mdNames = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of mdNames) {
      allNames.add(fileName.toLowerCase());
      if (CONFLICT_FILE_RE.test(fileName)) {
        conflictFiles.push(fileName);
        const match = fileName.match(/^(.+)\.conflict-[^/\\]+\.md$/i);
        if (match?.[1]) {
          conflictBases.add(match[1].toLowerCase());
        }
        continue;
      }

      const filePath = path.join(dirPath, fileName);
      try {
        const [raw, stat] = await Promise.all([
          fs.readFile(filePath, 'utf8'),
          fs.stat(filePath),
        ]);
        const explicitId = extractExplicitNoteId(raw);
        const id = explicitId ?? deriveExternalFallbackId(fileName);
        const birthtimeIso =
          !Number.isNaN(stat.birthtimeMs) && stat.birthtimeMs > 0
            ? stat.birthtime.toISOString()
            : stat.mtime.toISOString();
        const mtimeIso = stat.mtime.toISOString();
        const scanned: ScannedNote = {
          id,
          fileName,
          raw,
          hash: sha256Hex(raw),
          birthtimeIso,
          mtimeIso,
        };

        const existing = notes.get(id);
        if (!existing) {
          notes.set(id, scanned);
        } else {
          const preferred = preferredFileNames?.get(id)?.toLowerCase();
          if (preferred && fileName.toLowerCase() === preferred) {
            duplicateNotes.push(existing);
            notes.set(id, scanned);
          } else {
            duplicateNotes.push(scanned);
          }
        }
      } catch {
        // Skip unreadable or transiently replaced files; next reconcile will retry.
      }
    }

    return { notes, duplicateNotes, conflictFiles, conflictBases, allNames };
  }

  private async getConflictBases(dirPath: string): Promise<Set<string>> {
    const { conflictBases } = await this.scanNoteDirectory(dirPath);
    return conflictBases;
  }

  private async refreshCounts(): Promise<void> {
    const { conflictFiles } = await this.scanNoteDirectory(this.internalDir);
    this.conflictCount = conflictFiles.length;

    let trash = 0;
    try {
      const entries = await fs.readdir(path.join(this.internalDir, TRASH_DIR), {
        withFileTypes: true,
      });
      trash = entries.filter(
        (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'),
      ).length;
    } catch {
      trash = 0;
    }
    this.trashCount = trash;
  }

  private async preserveConflictCopy(
    externalDir: string,
    preferredFileName: string,
    externalRaw: string,
  ): Promise<{ conflictFileName: string; externalWritten: boolean }> {
    const [intScan, extScan] = await Promise.all([
      this.scanNoteDirectory(this.internalDir),
      this.scanNoteDirectory(externalDir, this.getPreferredExternalFileNames()),
    ]);
    const existingNames = new Set([...intScan.allNames, ...extScan.allNames]);
    const conflictFileName = makeConflictFileName(preferredFileName, existingNames);

    // Always write the conflict copy to both dirs FIRST so a crash never loses the external edit.
    await this.writeTrackedFile(path.join(this.internalDir, conflictFileName), externalRaw);
    const externalWritten = await this.tryWriteExternalFile(conflictFileName, externalRaw);
    if (externalWritten) {
      this.syncState.knownConflictFiles[conflictFileName.toLowerCase()] = sha256Hex(externalRaw);
    }
    return { conflictFileName, externalWritten };
  }

  private async reconcileExternalInternal(): Promise<{
    imported: string[];
    conflicts: string[];
  }> {
    const imported: string[] = [];
    const conflicts: string[] = [];
    const extDirRaw = this.getExternalDir();
    const extReady = await this.updateExternalAvailability(extDirRaw);

    if (!extReady || !extDirRaw) {
      await this.refreshCounts();
      return { imported, conflicts };
    }

    const extDir = path.resolve(extDirRaw);
    if (
      this.syncState.lastExternalDir !== null &&
      normalizeWatchKey(this.syncState.lastExternalDir) !== normalizeWatchKey(extDir)
    ) {
      this.resetExternalSyncBaselines();
      this.closeWatcher();
    }
    this.syncState.lastExternalDir = extDir;

    await fs.mkdir(path.join(extDir, ATTACHMENTS_DIR), { recursive: true }).catch(() => {});
    this.ensureWatcher(extDir);

    const preferredExtNames = this.getPreferredExternalFileNames();
    const [intScan, extScan, intTrashScan, extTrashScan] = await Promise.all([
      this.scanNoteDirectory(this.internalDir),
      this.scanNoteDirectory(extDir, preferredExtNames),
      this.scanNoteDirectory(path.join(this.internalDir, TRASH_DIR)),
      this.scanNoteDirectory(path.join(extDir, TRASH_DIR), preferredExtNames),
    ]);

    const usedIntNames = new Set(intScan.allNames);
    const usedExtNames = new Set(extScan.allNames);
    const createdConflictKeys = new Set<string>();
    const pendingPurgeIds = Object.entries(this.syncState.notes)
      .filter(([, rec]) => rec.purgePendingExternal)
      .map(([id]) => id);
    const allIds = new Set<string>([
      ...intScan.notes.keys(),
      ...extScan.notes.keys(),
      ...pendingPurgeIds,
    ]);

    for (const id of allIds) {
      const intNote = intScan.notes.get(id);
      const extNote = extScan.notes.get(id);
      const syncRec = this.syncState.notes[id];

      if (intNote && extNote) {
        if (intNote.hash === extNote.hash) {
          this.syncState.notes[id] = {
            fileName: intNote.fileName,
            externalFileName: extNote.fileName,
            lastSyncedHash: intNote.hash,
          };
          continue;
        }

        const hasBaseline =
          syncRec !== undefined &&
          !syncRec.trashed &&
          syncRec.lastSyncedHash !== undefined;
        const intChanged = !hasBaseline || intNote.hash !== syncRec.lastSyncedHash;
        const extChanged = !hasBaseline || extNote.hash !== syncRec.lastSyncedHash;

        if (extChanged && !intChanged) {
          // External-only edit: reload into internal.
          await this.writeTrackedFile(
            path.join(this.internalDir, intNote.fileName),
            extNote.raw,
          );
          this.syncState.notes[id] = {
            fileName: intNote.fileName,
            externalFileName: extNote.fileName,
            lastSyncedHash: extNote.hash,
          };
          imported.push(id);
          const doc = buildNoteDocument(
            { ...extNote, fileName: intNote.fileName },
            intScan.conflictBases,
          );
          this.emit({ type: 'updated', note: toSummary(doc) });
        } else if (intChanged && !extChanged) {
          // Internal-only edit: push to external.
          const synced = await this.tryWriteExternalFile(extNote.fileName, intNote.raw);
          if (synced) {
            this.syncState.notes[id] = {
              fileName: intNote.fileName,
              externalFileName: extNote.fileName,
              lastSyncedHash: intNote.hash,
            };
          }
        } else {
          // Both sides changed (or merging colliding IDs without a baseline): preserve BOTH.
          const { conflictFileName, externalWritten } = await this.preserveConflictCopy(
            extDir,
            intNote.fileName,
            extNote.raw,
          );
          createdConflictKeys.add(conflictFileName.toLowerCase());
          usedIntNames.add(conflictFileName.toLowerCase());
          intScan.conflictBases.add(intNote.fileName.replace(/\.md$/i, '').toLowerCase());
          conflicts.push(conflictFileName);

          if (externalWritten) {
            usedExtNames.add(conflictFileName.toLowerCase());
            const synced = await this.tryWriteExternalFile(extNote.fileName, intNote.raw);
            if (synced) {
              this.syncState.notes[id] = {
                fileName: intNote.fileName,
                externalFileName: extNote.fileName,
                lastSyncedHash: intNote.hash,
              };
            }
          }
          this.emit({ type: 'conflict', noteId: id, conflictFileName });
        }
      } else if (!intNote && extNote) {
        const trashedInt = intTrashScan.notes.get(id);
        const trashedExt = extTrashScan.notes.get(id);
        if (syncRec?.purgePendingExternal) {
          if (
            syncRec.lastSyncedHash !== undefined &&
            extNote.hash === syncRec.lastSyncedHash
          ) {
            // Note was permanently deleted offline and external copy is unchanged: purge instead of resurrecting.
            try {
              await this.unlinkTrackedFile(path.join(extDir, extNote.fileName));
              if (trashedExt && trashedExt.hash === syncRec.lastSyncedHash) {
                await this.unlinkTrackedFile(path.join(extDir, TRASH_DIR, trashedExt.fileName));
              }
              delete this.syncState.notes[id];
            } catch {
              // Keep pending purge record so next reconcile retries cleanly.
            }
            continue;
          }
          // External copy was edited after offline delete/empty-trash; fall through to import safely.
        } else if (
          syncRec?.trashed &&
          syncRec.lastSyncedHash !== undefined &&
          trashedInt &&
          extNote.hash === syncRec.lastSyncedHash
        ) {
          // Deferred trash from when external was offline and external copy wasn't modified.
          await this.moveTrackedFile(
            path.join(extDir, extNote.fileName),
            path.join(extDir, TRASH_DIR, extNote.fileName),
          ).catch(() => {});
          this.syncState.notes[id] = {
            ...syncRec,
            externalFileName: extNote.fileName,
          };
          continue;
        }

        // Import note from external into internal without overwriting any existing filename.
        const targetFileName = makeUniqueFileName(extNote.fileName, usedIntNames);
        usedIntNames.add(targetFileName.toLowerCase());
        await this.writeTrackedFile(
          path.join(this.internalDir, targetFileName),
          extNote.raw,
        );
        this.syncState.notes[id] = {
          fileName: targetFileName,
          externalFileName: extNote.fileName,
          lastSyncedHash: extNote.hash,
        };
        imported.push(id);
        const doc = buildNoteDocument(
          { ...extNote, fileName: targetFileName },
          intScan.conflictBases,
        );
        this.emit({ type: 'updated', note: toSummary(doc) });
      } else if (!intNote && !extNote && syncRec?.purgePendingExternal) {
        const trashedExt = extTrashScan.notes.get(id);
        if (trashedExt) {
          if (
            syncRec.lastSyncedHash !== undefined &&
            trashedExt.hash === syncRec.lastSyncedHash
          ) {
            try {
              await this.unlinkTrackedFile(path.join(extDir, TRASH_DIR, trashedExt.fileName));
              delete this.syncState.notes[id];
            } catch {
              // Keep pending purge record so next reconcile retries cleanly.
            }
          } else {
            // External trash copy was modified; keep it in external trash and drop the sync record.
            delete this.syncState.notes[id];
          }
        } else {
          delete this.syncState.notes[id];
        }
        continue;
      } else if (intNote && !extNote) {
        const trashedExt = extTrashScan.notes.get(id);
        if (
          syncRec &&
          !syncRec.trashed &&
          syncRec.lastSyncedHash !== undefined &&
          trashedExt &&
          intNote.hash === syncRec.lastSyncedHash
        ) {
          // Note was soft-deleted externally and internal wasn't modified.
          await this.moveTrackedFile(
            path.join(this.internalDir, intNote.fileName),
            path.join(this.internalDir, TRASH_DIR, intNote.fileName),
          );
          this.syncState.notes[id] = {
            fileName: intNote.fileName,
            externalFileName: trashedExt.fileName,
            lastSyncedHash: intNote.hash,
            trashed: true,
          };
          this.emit({ type: 'deleted', noteId: id });
          continue;
        }

        // Internal-only note (or deleted unexpectedly outside trash): push to external so notes are never lost.
        const preferredExtTarget = syncRec?.externalFileName ?? intNote.fileName;
        const targetFileName = makeUniqueFileName(preferredExtTarget, usedExtNames);
        usedExtNames.add(targetFileName.toLowerCase());
        const synced = await this.tryWriteExternalFile(targetFileName, intNote.raw);
        if (synced) {
          this.syncState.notes[id] = {
            fileName: intNote.fileName,
            externalFileName: targetFileName,
            lastSyncedHash: intNote.hash,
          };
        }
      }
    }

    await this.reconcileConflictFiles(
      extDir,
      intScan.conflictFiles,
      extScan.conflictFiles,
      createdConflictKeys,
    );
    await this.syncAttachments(extDir);

    if (this.externalAvailable) {
      this.syncState.lastSyncAt = new Date().toISOString();
    }
    await this.saveSyncState();
    await this.refreshCounts();

    return { imported, conflicts };
  }

  private async reconcileConflictFiles(
    extDir: string,
    intConflictFiles: string[],
    extConflictFiles: string[],
    skipKeys: Set<string>,
  ): Promise<void> {
    const intConflictMap = new Map<string, string>();
    for (const fileName of intConflictFiles) {
      intConflictMap.set(fileName.toLowerCase(), fileName);
    }
    const extConflictMap = new Map<string, string>();
    for (const fileName of extConflictFiles) {
      extConflictMap.set(fileName.toLowerCase(), fileName);
    }

    const allKeys = new Set<string>([
      ...intConflictMap.keys(),
      ...extConflictMap.keys(),
      ...Object.keys(this.syncState.knownConflictFiles),
    ]);

    for (const key of allKeys) {
      if (skipKeys.has(key)) {
        continue;
      }
      const intName = intConflictMap.get(key);
      const extName = extConflictMap.get(key);
      const wasSynced = key in this.syncState.knownConflictFiles;

      if (intName && extName) {
        try {
          const raw = await fs.readFile(path.join(this.internalDir, intName));
          this.syncState.knownConflictFiles[key] = sha256Hex(raw);
        } catch {
          // Leave existing entry untouched on transient read error.
        }
      } else if (!intName && extName) {
        if (wasSynced) {
          // Previously synced conflict file was deleted internally; propagate deletion only if unchanged.
          try {
            const raw = await fs.readFile(path.join(extDir, extName));
            const currentHash = sha256Hex(raw);
            if (currentHash === this.syncState.knownConflictFiles[key]) {
              await this.unlinkTrackedFile(path.join(extDir, extName));
              delete this.syncState.knownConflictFiles[key];
            } else {
              // Surviving external conflict copy was modified since last sync; re-mirror instead of deleting.
              await this.writeTrackedFile(path.join(this.internalDir, extName), raw);
              this.syncState.knownConflictFiles[key] = currentHash;
            }
          } catch {
            // Keep entry so deletion/sync retries if external is temporarily busy.
          }
        } else {
          try {
            const raw = await fs.readFile(path.join(extDir, extName), 'utf8');
            await this.writeTrackedFile(path.join(this.internalDir, extName), raw);
            this.syncState.knownConflictFiles[key] = sha256Hex(raw);
          } catch {
            // Ignore transient read errors.
          }
        }
      } else if (intName && !extName) {
        if (wasSynced) {
          // Previously synced conflict file was deleted externally; propagate deletion only if unchanged.
          try {
            const raw = await fs.readFile(path.join(this.internalDir, intName));
            const currentHash = sha256Hex(raw);
            if (currentHash === this.syncState.knownConflictFiles[key]) {
              await this.unlinkTrackedFile(path.join(this.internalDir, intName));
              delete this.syncState.knownConflictFiles[key];
            } else {
              // Surviving internal conflict copy was modified since last sync; re-mirror instead of deleting.
              const synced = await this.tryWriteExternalFile(intName, raw);
              if (synced) {
                this.syncState.knownConflictFiles[key] = currentHash;
              }
            }
          } catch {
            // Keep entry so deletion/sync retries on next reconcile.
          }
        } else {
          try {
            const raw = await fs.readFile(path.join(this.internalDir, intName), 'utf8');
            const synced = await this.tryWriteExternalFile(intName, raw);
            if (synced) {
              this.syncState.knownConflictFiles[key] = sha256Hex(raw);
            }
          } catch {
            // Ignore transient read errors.
          }
        }
      } else {
        delete this.syncState.knownConflictFiles[key];
      }
    }
  }

  private async syncAttachments(extDir: string): Promise<void> {
    const intAttDir = path.join(this.internalDir, ATTACHMENTS_DIR);
    const extAttDir = path.join(extDir, ATTACHMENTS_DIR);
    await fs.mkdir(intAttDir, { recursive: true });
    await fs.mkdir(extAttDir, { recursive: true }).catch(() => {});

    const [intEntries, extEntries] = await Promise.all([
      fs.readdir(intAttDir, { withFileTypes: true }).catch(() => []),
      fs.readdir(extAttDir, { withFileTypes: true }).catch(() => []),
    ]);

    const intFiles = new Map<string, string>();
    for (const entry of intEntries) {
      if (entry.isFile()) {
        intFiles.set(entry.name.toLowerCase(), entry.name);
      }
    }

    const extFiles = new Map<string, string>();
    for (const entry of extEntries) {
      if (entry.isFile()) {
        extFiles.set(entry.name.toLowerCase(), entry.name);
      }
    }

    for (const [key, name] of extFiles) {
      if (!intFiles.has(key)) {
        try {
          const bytes = await fs.readFile(path.join(extAttDir, name));
          await this.writeTrackedFile(path.join(intAttDir, name), bytes);
        } catch {
          // Ignore transient read failure.
        }
      }
    }

    for (const [key, name] of intFiles) {
      if (!extFiles.has(key)) {
        try {
          const bytes = await fs.readFile(path.join(intAttDir, name));
          await this.tryWriteExternalFile(path.join(ATTACHMENTS_DIR, name), bytes);
        } catch {
          // Ignore transient read failure.
        }
      }
    }
  }

  private ensureWatcher(extDir: string): void {
    if (this.disposed) {
      return;
    }
    const normalized = path.resolve(extDir);
    if (
      this.watcher !== null &&
      this.watchedExternalDir !== null &&
      normalizeWatchKey(this.watchedExternalDir) === normalizeWatchKey(normalized)
    ) {
      return;
    }

    this.closeWatcher();
    try {
      const watcher = fsSync.watch(normalized, { persistent: false }, (_event, rawFilename) => {
        if (this.disposed) {
          return;
        }
        if (rawFilename === null || rawFilename === undefined) {
          this.watchSawUnknownPath = true;
          this.scheduleReconcile();
          return;
        }
        const fileName = rawFilename.toString();
        const base = path.basename(fileName);
        if (base.includes('.tmp-') || base === SYNC_STATE_FILE) {
          return;
        }
        const fullPath = path.join(normalized, fileName);
        const fullKey = normalizeWatchKey(fullPath);
        if (this.activeWrites.has(fullKey)) {
          return;
        }
        this.pendingWatchPaths.add(fullPath);
        this.scheduleReconcile();
      });

      watcher.on('error', () => {
        if (this.watcher === watcher) {
          this.closeWatcher();
          this.setExternalAvailable(false, this.getExternalDir());
        }
      });

      this.watcher = watcher;
      this.watchedExternalDir = normalized;
    } catch {
      this.watcher = null;
      this.watchedExternalDir = null;
    }
  }

  private scheduleReconcile(): void {
    if (this.disposed) {
      return;
    }
    if (this.watchDebounceTimer !== null) {
      clearTimeout(this.watchDebounceTimer);
    }
    this.watchDebounceTimer = setTimeout(() => {
      this.watchDebounceTimer = null;
      if (this.disposed) {
        return;
      }
      const changedPaths = [...this.pendingWatchPaths];
      const unknownPath = this.watchSawUnknownPath;
      this.pendingWatchPaths.clear();
      this.watchSawUnknownPath = false;
      void this.reconcileIfChanged(changedPaths, unknownPath).catch(() => {});
    }, WATCH_DEBOUNCE_MS);
  }

  private async reconcileIfChanged(
    changedPaths: string[],
    unknownPath: boolean,
  ): Promise<void> {
    if (!unknownPath && changedPaths.length > 0) {
      let allMatchSelfWrite = true;
      for (const filePath of changedPaths) {
        const expectedHash = this.lastWrittenHashes.get(normalizeWatchKey(filePath));
        if (!expectedHash) {
          allMatchSelfWrite = false;
          break;
        }
        try {
          const bytes = await fs.readFile(filePath);
          if (sha256Hex(bytes) !== expectedHash) {
            allMatchSelfWrite = false;
            break;
          }
        } catch {
          allMatchSelfWrite = false;
          break;
        }
      }
      if (allMatchSelfWrite) {
        return;
      }
    }
    await this.reconcileExternal();
  }

  private closeWatcher(): void {
    if (this.watcher !== null) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close errors.
      }
      this.watcher = null;
      this.watchedExternalDir = null;
    }
  }
}
