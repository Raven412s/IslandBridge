import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type ConflictPolicy,
  detectCaseCollision,
  type DeviceEdge,
  MIN_FREE_SPACE_MARGIN_BYTES,
  PathValidationError,
  sanitizeRelativePath,
  SCHEMA_VERSION,
  toWindowsRelativePath,
  type TransferCompleteRequest,
  type TransferEvent,
  type TransferFileMeta,
  type TransferOfferRequest,
  type TransferOfferResponse,
  type TransferRecord,
  type TransferStatus,
} from '@islandbridge/shared';
import { atomicWriteFile } from './atomic-file';

const PART_DIR_PREFIX = '.islandbridge-part-';
const SHA256_HEX_RE = /^[a-fA-F0-9]{64}$/;
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const FS_RETRY_DELAYS_MS = [25, 50, 100] as const;
const PROGRESS_THROTTLE_MS = 64;
const VALID_CONFLICT_POLICIES = new Set<ConflictPolicy>(['keep_both', 'replace', 'skip']);

interface TransferManifestFile {
  schemaVersion: number;
  transfers: TransferRecord[];
}

export class TransferError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'TransferError';
    this.statusCode = statusCode;
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function isRetryableFsError(error: unknown): boolean {
  return isErrorCode(error, 'EPERM') || isErrorCode(error, 'EBUSY');
}

function isHardlinkFallbackError(error: unknown): boolean {
  return (
    isErrorCode(error, 'EXDEV') ||
    isErrorCode(error, 'EPERM') ||
    isErrorCode(error, 'ENOTSUP') ||
    isErrorCode(error, 'ENOSYS') ||
    isErrorCode(error, 'EINVAL')
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetry(src: string, dest: string): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (error) {
      const retryDelay = FS_RETRY_DELAYS_MS[attempt];
      if (!isRetryableFsError(error) || retryDelay === undefined) {
        throw error;
      }
      attempt += 1;
      await delay(retryDelay);
    }
  }
}

async function unlinkWithRetry(filePath: string): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await fs.unlink(filePath);
      return;
    } catch (error) {
      if (isErrorCode(error, 'ENOENT')) {
        return;
      }
      const retryDelay = FS_RETRY_DELAYS_MS[attempt];
      if (!isRetryableFsError(error) || retryDelay === undefined) {
        throw error;
      }
      attempt += 1;
      await delay(retryDelay);
    }
  }
}

function cloneFile(file: TransferFileMeta): TransferFileMeta {
  return { ...file };
}

function cloneRecord(record: TransferRecord): TransferRecord {
  return {
    ...record,
    files: record.files.map(cloneFile),
  };
}

function validateTransferId(transferId: string): string {
  if (typeof transferId !== 'string' || transferId.length === 0 || transferId.length > 128) {
    throw new TransferError(400, 'Invalid transferId');
  }
  try {
    const sanitized = sanitizeRelativePath(transferId);
    if (sanitized.includes('/')) {
      throw new TransferError(400, `transferId must be a single path segment: ${transferId}`);
    }
    return sanitized;
  } catch (error) {
    if (error instanceof TransferError) {
      throw error;
    }
    throw new TransferError(400, error instanceof Error ? error.message : 'Invalid transferId');
  }
}

function validateFileId(fileId: string): string {
  if (
    typeof fileId !== 'string' ||
    fileId.length === 0 ||
    fileId.length > 128 ||
    fileId.includes('\0')
  ) {
    throw new TransferError(400, 'Invalid fileId');
  }
  return fileId;
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const normalizedRoot = path.resolve(rootDir);
  const normalizedTarget = path.resolve(targetPath);
  const cmpRoot = process.platform === 'win32' ? normalizedRoot.toLowerCase() : normalizedRoot;
  const cmpTarget = process.platform === 'win32' ? normalizedTarget.toLowerCase() : normalizedTarget;
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : `${cmpRoot}${path.sep}`;
  return cmpTarget.startsWith(prefix);
}

async function resolveNearestExistingRealpath(targetPath: string): Promise<string> {
  let current = path.resolve(targetPath);
  while (true) {
    try {
      return await fs.realpath(current);
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) {
        throw error;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        throw error;
      }
      current = parent;
    }
  }
}

async function resolveSafeChildPath(baseDir: string, relativePath: string): Promise<string> {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relativePath);
  if (!isPathInsideDir(resolvedTarget, resolvedBase)) {
    throw new TransferError(400, `Resolved path escapes target directory: ${relativePath}`);
  }

  // Walk up to the nearest existing ancestor and verify its realpath stays strictly inside realpath(baseDir)
  // so pre-existing symlinks or NTFS junctions cannot escape baseDir during write or finalize.
  const missingSegments: string[] = [];
  let current = resolvedTarget;
  let ancestorReal: string | null = null;
  while (true) {
    try {
      ancestorReal = await fs.realpath(current);
      break;
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) {
        throw error;
      }
      const lstat = await fs.lstat(current).catch(() => null);
      if (lstat?.isSymbolicLink()) {
        throw new TransferError(
          400,
          `Resolved path traverses a dangling symlink: ${relativePath}`,
        );
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }

  let baseReal: string | null = null;
  try {
    baseReal = await fs.realpath(resolvedBase);
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) {
      throw error;
    }
    baseReal = await resolveNearestExistingRealpath(resolvedBase).catch(() => null);
  }

  if (ancestorReal !== null && baseReal !== null) {
    const reconstructed =
      missingSegments.length > 0
        ? path.resolve(ancestorReal, ...missingSegments.reverse())
        : ancestorReal;
    if (!isPathInsideDir(reconstructed, baseReal)) {
      throw new TransferError(400, `Resolved path escapes target directory: ${relativePath}`);
    }
  }

  return resolvedTarget;
}

function detectFileVsDirectoryCollision(sanitizedPaths: string[]): string | null {
  const lowerFiles = new Set<string>();
  const lowerDirs = new Set<string>();

  for (const rel of sanitizedPaths) {
    const lower = rel.toLowerCase();
    const parts = lower.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      lowerDirs.add(parts.slice(0, i).join('/'));
    }
    lowerFiles.add(lower);
  }

  for (const filePath of lowerFiles) {
    if (lowerDirs.has(filePath)) {
      return filePath;
    }
  }
  return null;
}

function computeTotalBytes(files: ReadonlyArray<{ sizeBytes: number }>): number {
  let total = 0;
  for (const file of files) {
    if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0) {
      throw new TransferError(400, `Invalid file sizeBytes: ${String(file.sizeBytes)}`);
    }
    total += file.sizeBytes;
    if (!Number.isSafeInteger(total)) {
      throw new TransferError(400, 'Total transfer size exceeds safe integer range');
    }
  }
  return total;
}

function sumBytesReceived(files: ReadonlyArray<{ bytesReceived: number }>): number {
  let total = 0;
  for (const file of files) {
    total += file.bytesReceived;
  }
  return total;
}

function hashFileStream(
  filePath: string,
  onStreamCreated?: (stream: fsSync.ReadStream) => () => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fsSync.createReadStream(filePath);
    const unregister = onStreamCreated?.(stream);
    const cleanup = (): void => {
      unregister?.();
    };
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', (err) => {
      cleanup();
      reject(err);
    });
    stream.on('end', () => {
      cleanup();
      resolve(hash.digest('hex'));
    });
  });
}

async function copyFileExclusive(src: string, dest: string): Promise<'placed' | 'exists'> {
  let destHandle: fs.FileHandle;
  try {
    destHandle = await fs.open(dest, 'wx');
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      return 'exists';
    }
    throw error;
  }

  try {
    const srcStream = fsSync.createReadStream(src);
    for await (const rawChunk of srcStream) {
      const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      let bufOffset = 0;
      while (bufOffset < buf.length) {
        const { bytesWritten } = await destHandle.write(buf, bufOffset, buf.length - bufOffset);
        if (bytesWritten === 0) {
          throw new Error('Zero bytes written during fallback copy');
        }
        bufOffset += bytesWritten;
      }
    }
    await destHandle.sync();
    await destHandle.close();
    return 'placed';
  } catch (error) {
    await destHandle.close().catch(() => {});
    await unlinkWithRetry(dest).catch(() => {});
    throw error;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}

export interface LinkOrCopyOptions {
  fileSize?: number;
  getFreeSpaceBytes?: (dir: string) => Promise<number>;
  linkFn?: (existingPath: string, newPath: string) => Promise<void>;
}

/**
 * Atomically places `src` at `dest` without ever overwriting an existing file.
 * Uses zero-copy `fs.link` first; when hardlinks are unsupported (e.g. exFAT/FAT32),
 * verifies free space before falling back to an exclusive (`wx`) streaming copy.
 */
export async function linkOrExclusiveCopy(
  src: string,
  dest: string,
  options?: LinkOrCopyOptions,
): Promise<'placed' | 'exists'> {
  const linkImpl = options?.linkFn ?? fs.link;
  try {
    await linkImpl(src, dest);
    return 'placed';
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      return 'exists';
    }
    if (isHardlinkFallbackError(error)) {
      if (await pathExists(dest)) {
        return 'exists';
      }
      if (options?.getFreeSpaceBytes !== undefined) {
        const requiredBytes = options.fileSize ?? (await fs.stat(src)).size;
        const destDir = path.dirname(dest);
        const freeBytes = await options.getFreeSpaceBytes(destDir);
        if (freeBytes < requiredBytes) {
          throw new TransferError(
            507,
            `Insufficient disk space for non-hardlink copy on filesystem without hardlink support (need ${requiredBytes} bytes, available ${freeBytes} bytes). Retry with conflict policy "replace" for a zero-copy rename.`,
          );
        }
      }
      return copyFileExclusive(src, dest);
    }
    throw error;
  }
}

async function createEmptyFileExclusive(dest: string): Promise<'placed' | 'exists'> {
  try {
    const handle = await fs.open(dest, 'wx');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    return 'placed';
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      return 'exists';
    }
    throw error;
  }
}

async function removeEmptyDirTree(dirPath: string): Promise<boolean> {
  let entries: fsSync.Dirent[];
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return true;
    }
    throw error;
  }

  let empty = true;
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      empty = false;
      continue;
    }
    const childEmpty = await removeEmptyDirTree(path.join(dirPath, entry.name));
    if (!childEmpty) {
      empty = false;
    }
  }

  if (empty) {
    try {
      await fs.rmdir(dirPath);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

async function statSizeOrZero(filePath: string): Promise<number | null> {
  try {
    const stat = await fs.stat(filePath);
    return stat.size;
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return null;
    }
    throw error;
  }
}

function getPartDir(destDir: string, transferId: string): string {
  return path.join(path.resolve(destDir), `${PART_DIR_PREFIX}${transferId}`);
}

async function getPartFilePath(
  destDir: string,
  transferId: string,
  sanitizedRel: string,
): Promise<string> {
  const partDirName = `${PART_DIR_PREFIX}${transferId}`;
  const partDir = getPartDir(destDir, transferId);
  const winRel = toWindowsRelativePath(sanitizedRel);
  const resolved = await resolveSafeChildPath(destDir, path.join(partDirName, `${winRel}.part`));
  if (!isPathInsideDir(resolved, partDir)) {
    throw new TransferError(400, `Resolved path escapes target directory: ${sanitizedRel}`);
  }
  return resolved;
}

async function getFinalFilePath(destDir: string, sanitizedRel: string): Promise<string> {
  const winRel = toWindowsRelativePath(sanitizedRel);
  return resolveSafeChildPath(destDir, winRel);
}

function buildKeepBothCandidate(targetPath: string, index: number): string {
  if (index === 0) {
    return targetPath;
  }
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const stem = path.basename(targetPath, ext);
  return path.join(dir, `${stem} (${index})${ext}`);
}

function manifestsMatch(
  existing: TransferRecord,
  offerFiles: ReadonlyArray<{
    fileId: string;
    relativePath: string;
    sizeBytes: number;
    sha256?: string;
  }>,
): boolean {
  if (existing.files.length !== offerFiles.length) {
    return false;
  }
  for (let i = 0; i < existing.files.length; i += 1) {
    const a = existing.files[i]!;
    const b = offerFiles[i]!;
    if (
      a.fileId !== b.fileId ||
      a.relativePath !== b.relativePath ||
      a.sizeBytes !== b.sizeBytes ||
      (b.sha256 !== undefined && a.sha256 !== undefined && a.sha256 !== b.sha256)
    ) {
      return false;
    }
  }
  return true;
}

function toChunkBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (typeof chunk === 'string') {
    return Buffer.from(chunk, 'utf8');
  }
  throw new TransferError(400, 'Unsupported stream chunk type');
}

export class TransferManager {
  private readonly manifestPath: string;
  private readonly getFreeSpaceBytes?: (dir: string) => Promise<number>;
  private readonly onEvent?: (e: TransferEvent) => void;
  private readonly transfers = new Map<string, TransferRecord>();
  private readonly fileLocks = new Map<string, Promise<void>>();
  private readonly transferWritePromises = new Map<string, Set<Promise<void>>>();
  private readonly activeStreams = new Map<string, Set<NodeJS.ReadableStream>>();
  private readonly activeCompletions = new Map<
    string,
    { promise: Promise<void>; phase: 'VERIFYING' | 'FINALIZING' }
  >();
  private manifestChain: Promise<void> = Promise.resolve();

  constructor(
    manifestPath: string,
    getFreeSpaceBytes?: (dir: string) => Promise<number>,
    onEvent?: (e: TransferEvent) => void,
  ) {
    this.manifestPath = path.resolve(manifestPath);
    this.getFreeSpaceBytes = getFreeSpaceBytes;
    this.onEvent = onEvent;
  }

  async init(): Promise<void> {
    this.transfers.clear();
    let loaded: TransferRecord[] = [];

    try {
      const raw = await fs.readFile(this.manifestPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'transfers' in parsed &&
        Array.isArray((parsed as { transfers: unknown }).transfers)
      ) {
        loaded = (parsed as TransferManifestFile).transfers;
      } else if (Array.isArray(parsed)) {
        loaded = parsed as TransferRecord[];
      }
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = `${this.manifestPath}.corrupt-${stamp}`;
        try {
          await fs.rename(this.manifestPath, backupPath);
          console.warn(
            `[TransferManager] Failed to load manifest "${this.manifestPath}"; backed up to "${backupPath}":`,
            error,
          );
        } catch (backupError) {
          console.warn(
            `[TransferManager] Failed to load manifest "${this.manifestPath}" (and failed to back up to "${backupPath}"):`,
            error,
            backupError,
          );
        }
        loaded = [];
      }
    }

    let changed = false;
    const now = new Date().toISOString();

    for (const rawRecord of loaded) {
      const record = cloneRecord(rawRecord);
      record.totalBytes = computeTotalBytes(record.files);

      const needsRecovery =
        record.status === 'TRANSFERRING' || record.status === 'VERIFYING';

      if (needsRecovery || record.status === 'PAUSED') {
        if (record.destDir) {
          for (const file of record.files) {
            if (file.status === 'COMPLETED') {
              continue;
            }
            const partPath = await getPartFilePath(record.destDir, record.id, file.relativePath);
            const diskSize = (await statSizeOrZero(partPath)) ?? 0;
            if (file.bytesReceived !== diskSize) {
              file.bytesReceived = diskSize;
              changed = true;
            }
            if (needsRecovery && (file.status === 'TRANSFERRING' || file.status === 'VERIFYING')) {
              file.status = 'PAUSED';
              changed = true;
            }
          }
        }
        const totalReceived = sumBytesReceived(record.files);
        if (record.bytesReceived !== totalReceived) {
          record.bytesReceived = totalReceived;
          changed = true;
        }
        if (needsRecovery) {
          record.status = 'PAUSED';
          record.updatedAt = now;
          changed = true;
        }
      }

      this.transfers.set(record.id, record);
    }

    if (changed) {
      await this.saveManifest();
    }
  }

  async createOffer(
    deviceId: string,
    deviceName: string,
    edge: DeviceEdge,
    offer: TransferOfferRequest,
  ): Promise<TransferOfferResponse> {
    const transferId = validateTransferId(offer.transferId);

    if (!Array.isArray(offer.files) || offer.files.length === 0) {
      throw new TransferError(400, 'Transfer offer must contain at least one file');
    }

    const seenFileIds = new Set<string>();
    const normalizedFiles: Array<{
      fileId: string;
      relativePath: string;
      sizeBytes: number;
      mimeType: string;
      sha256?: string;
    }> = [];
    const sanitizedPaths: string[] = [];

    for (const entry of offer.files) {
      const fileId = validateFileId(entry.fileId);
      if (seenFileIds.has(fileId)) {
        throw new TransferError(400, `Duplicate fileId in offer: ${fileId}`);
      }
      seenFileIds.add(fileId);

      let sanitizedRel: string;
      try {
        sanitizedRel = sanitizeRelativePath(entry.relativePath);
      } catch (error) {
        if (error instanceof PathValidationError) {
          throw new TransferError(400, error.message);
        }
        throw error;
      }

      if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
        throw new TransferError(400, `Invalid sizeBytes for file ${fileId}`);
      }

      let normalizedSha: string | undefined;
      if (entry.sha256 !== undefined) {
        if (!SHA256_HEX_RE.test(entry.sha256)) {
          throw new TransferError(400, `Invalid SHA-256 digest for file ${fileId}`);
        }
        normalizedSha = entry.sha256.toLowerCase();
      }

      sanitizedPaths.push(sanitizedRel);
      normalizedFiles.push({
        fileId,
        relativePath: sanitizedRel,
        sizeBytes: entry.sizeBytes,
        mimeType: entry.mimeType || 'application/octet-stream',
        ...(normalizedSha !== undefined ? { sha256: normalizedSha } : {}),
      });
    }

    const collisions = detectCaseCollision(sanitizedPaths);
    if (collisions.length > 0) {
      throw new TransferError(
        400,
        `Case-insensitive path collision detected: ${collisions.join(', ')}`,
      );
    }

    const dirFileCollision = detectFileVsDirectoryCollision(sanitizedPaths);
    if (dirFileCollision !== null) {
      throw new TransferError(
        400,
        `Path conflicts between file and directory: ${dirFileCollision}`,
      );
    }

    const computedTotalBytes = computeTotalBytes(normalizedFiles);
    if (offer.totalBytes !== computedTotalBytes) {
      throw new TransferError(
        400,
        `Offer totalBytes (${offer.totalBytes}) does not match sum of file sizes (${computedTotalBytes})`,
      );
    }

    const existing = this.transfers.get(transferId);
    if (existing !== undefined) {
      if (existing.deviceId !== deviceId) {
        throw new TransferError(409, `Transfer ID already exists: ${transferId}`);
      }
      if (!manifestsMatch(existing, normalizedFiles)) {
        throw new TransferError(409, `Transfer ID already exists with different files: ${transferId}`);
      }
      if (existing.status === 'WAITING_DEST') {
        return { transferId, status: 'WAITING_DEST' };
      }
      if (
        existing.status === 'ACCEPTED' ||
        existing.status === 'TRANSFERRING' ||
        existing.status === 'PAUSED'
      ) {
        const resumeOffsets: Record<string, number> = {};
        for (const file of existing.files) {
          if (file.status === 'COMPLETED') {
            resumeOffsets[file.fileId] = file.sizeBytes;
          } else if (existing.destDir) {
            const partPath = await getPartFilePath(existing.destDir, existing.id, file.relativePath);
            resumeOffsets[file.fileId] = (await statSizeOrZero(partPath)) ?? 0;
          } else {
            resumeOffsets[file.fileId] = 0;
          }
        }
        return { transferId, status: 'ACCEPTED', resumeOffsets };
      }
      throw new TransferError(409, `Transfer ID already exists in terminal state: ${existing.status}`);
    }

    const now = new Date().toISOString();
    const record: TransferRecord = {
      id: transferId,
      deviceId,
      deviceName,
      edge,
      status: 'WAITING_DEST',
      conflictPolicy: 'keep_both',
      files: normalizedFiles.map((f) => ({
        fileId: f.fileId,
        relativePath: f.relativePath,
        sizeBytes: f.sizeBytes,
        mimeType: f.mimeType,
        bytesReceived: 0,
        ...(f.sha256 !== undefined ? { sha256: f.sha256 } : {}),
        status: 'WAITING_DEST' as TransferStatus,
      })),
      totalBytes: computedTotalBytes,
      bytesReceived: 0,
      createdAt: offer.clientCreatedAt || now,
      updatedAt: now,
    };

    await this.saveManifest(
      () => {
        if (this.transfers.has(transferId)) {
          throw new TransferError(409, `Transfer ID already exists: ${transferId}`);
        }
        this.transfers.set(transferId, record);
      },
      () => {
        if (this.transfers.get(transferId) === record) {
          this.transfers.delete(transferId);
        }
      },
    );

    this.emit({ type: 'offer', transfer: cloneRecord(record) });
    return { transferId: record.id, status: 'WAITING_DEST' };
  }

  async acceptTransfer(
    transferId: string,
    destDir: string,
    conflictPolicy: ConflictPolicy,
  ): Promise<TransferRecord> {
    const record = this.requireTransfer(transferId);
    if (record.status !== 'WAITING_DEST') {
      throw new TransferError(409, `Transfer cannot be accepted in state: ${record.status}`);
    }

    if (typeof destDir !== 'string' || destDir.trim().length === 0) {
      throw new TransferError(400, 'Destination directory must not be empty');
    }
    if (!VALID_CONFLICT_POLICIES.has(conflictPolicy)) {
      throw new TransferError(400, `Unsupported conflict policy: ${String(conflictPolicy)}`);
    }

    const resolvedDestDir = path.resolve(destDir.trim());
    const authoritativeTotal = computeTotalBytes(record.files);
    const requiredBytes = authoritativeTotal + MIN_FREE_SPACE_MARGIN_BYTES;
    const freeBytes = await this.getFreeSpace(resolvedDestDir);

    if (freeBytes < requiredBytes) {
      throw new TransferError(
        507,
        `Insufficient disk space: need ${requiredBytes} bytes (including ${MIN_FREE_SPACE_MARGIN_BYTES} byte safety margin), available ${freeBytes} bytes`,
      );
    }

    if (record.status !== 'WAITING_DEST') {
      throw new TransferError(409, `Transfer cannot be accepted in state: ${record.status}`);
    }

    let prevSnapshot: TransferRecord | null = null;
    await this.saveManifest(
      () => {
        if (this.getLiveStatus(record) !== 'WAITING_DEST') {
          throw new TransferError(409, `Transfer cannot be accepted in state: ${record.status}`);
        }
        prevSnapshot = cloneRecord(record);
        record.destDir = resolvedDestDir;
        record.conflictPolicy = conflictPolicy;
        record.totalBytes = authoritativeTotal;
        record.status = 'ACCEPTED';
        record.updatedAt = new Date().toISOString();
        for (const file of record.files) {
          file.status = 'ACCEPTED';
        }
      },
      () => {
        if (
          prevSnapshot !== null &&
          this.transfers.get(transferId) === record &&
          this.getLiveStatus(record) === 'ACCEPTED'
        ) {
          this.transfers.set(transferId, prevSnapshot);
        }
      },
    );

    if (this.getLiveStatus(record) === 'ACCEPTED') {
      this.emit({ type: 'accepted', transfer: cloneRecord(record) });
    }
    return cloneRecord(record);
  }

  async writeFileChunk(
    transferId: string,
    fileId: string,
    offset: number,
    totalSize: number,
    stream: NodeJS.ReadableStream,
  ): Promise<{ bytesReceived: number }> {
    const record = this.requireTransfer(transferId);
    const file = this.requireFile(record, fileId);

    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new TransferError(400, `Invalid offset: ${String(offset)}`);
    }
    if (!Number.isSafeInteger(totalSize) || totalSize !== file.sizeBytes) {
      throw new TransferError(
        400,
        `Declared totalSize (${totalSize}) does not match file size (${file.sizeBytes})`,
      );
    }
    if (offset > file.sizeBytes) {
      throw new TransferError(
        409,
        `Offset ${offset} exceeds file size ${file.sizeBytes}`,
      );
    }

    return this.withFileLock(transferId, fileId, async () => {
      const currentRecord = this.requireTransfer(transferId);
      const currentFile = this.requireFile(currentRecord, fileId);

      if (
        !currentRecord.destDir ||
        (currentRecord.status !== 'ACCEPTED' && currentRecord.status !== 'TRANSFERRING')
      ) {
        throw new TransferError(
          409,
          `Cannot write chunk while transfer is in state: ${currentRecord.status}`,
        );
      }

      const partFilePath = await getPartFilePath(
        currentRecord.destDir,
        currentRecord.id,
        currentFile.relativePath,
      );

      let handle: fs.FileHandle | null = null;
      let unregisterStream: (() => void) | null = null;
      let currentSize = 0;
      let position = offset;
      let lastProgressEmitAt = 0;

      try {
        currentSize = (await statSizeOrZero(partFilePath)) ?? 0;
        if (offset > currentSize) {
          throw new TransferError(
            409,
            `Offset ${offset} exceeds current received size ${currentSize}`,
          );
        }

        if (currentRecord.status === 'ACCEPTED' || currentFile.status === 'ACCEPTED') {
          let prevStatus: TransferStatus | null = null;
          let prevFileStatus: TransferStatus | null = null;
          let prevUpdatedAt: string | null = null;
          await this.saveManifest(
            () => {
              const live = this.getLiveStatus(currentRecord);
              if (live !== 'ACCEPTED' && live !== 'TRANSFERRING') {
                throw new TransferError(
                  409,
                  `Cannot write chunk while transfer is in state: ${live}`,
                );
              }
              prevStatus = currentRecord.status;
              prevFileStatus = currentFile.status;
              prevUpdatedAt = currentRecord.updatedAt;
              currentRecord.status = 'TRANSFERRING';
              currentFile.status = 'TRANSFERRING';
              currentRecord.updatedAt = new Date().toISOString();
            },
            () => {
              if (prevStatus !== null && this.getLiveStatus(currentRecord) === 'TRANSFERRING') {
                currentRecord.status = prevStatus;
              }
              if (prevFileStatus !== null && currentFile.status === 'TRANSFERRING') {
                currentFile.status = prevFileStatus;
              }
              if (
                prevUpdatedAt !== null &&
                prevStatus !== null &&
                this.getLiveStatus(currentRecord) === prevStatus
              ) {
                currentRecord.updatedAt = prevUpdatedAt;
              }
            },
          );
        }

        await fs.mkdir(path.dirname(partFilePath), { recursive: true });

        const statusBeforeOpen = this.getLiveStatus(currentRecord);
        if (statusBeforeOpen !== 'TRANSFERRING') {
          throw new TransferError(
            409,
            `Cannot write chunk while transfer is in state: ${statusBeforeOpen}`,
          );
        }

        try {
          handle = await fs.open(partFilePath, 'r+');
        } catch (error) {
          if (!isErrorCode(error, 'ENOENT')) {
            throw error;
          }
          handle = await fs.open(partFilePath, 'w+');
        }

        const statusBeforeRead = this.getLiveStatus(currentRecord);
        if (statusBeforeRead !== 'TRANSFERRING') {
          await handle.close().catch(() => {});
          handle = null;
          throw new TransferError(
            409,
            `Cannot write chunk while transfer is in state: ${statusBeforeRead}`,
          );
        }

        // Register synchronously immediately before `for await` attaches error listeners.
        unregisterStream = this.registerActiveStream(currentRecord.id, stream);

        for await (const rawChunk of stream) {
          const liveStatus = this.getLiveStatus(currentRecord);
          if (liveStatus === 'CANCELLED') {
            await handle.close().catch(() => {});
            handle = null;
            throw new TransferError(409, 'Transfer cancelled');
          }
          if (liveStatus === 'PAUSED') {
            await handle.sync();
            await handle.close();
            handle = null;
            const syncedSize = Math.max(currentSize, position);
            currentFile.bytesReceived = syncedSize;
            currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
            currentRecord.updatedAt = new Date().toISOString();
            await this.saveManifest();
            throw new TransferError(409, 'Transfer paused');
          }
          if (liveStatus !== 'TRANSFERRING') {
            await handle.close().catch(() => {});
            handle = null;
            throw new TransferError(
              409,
              `Cannot write chunk while transfer is in state: ${liveStatus}`,
            );
          }

          const buf = toChunkBuffer(rawChunk);
          if (buf.length === 0) {
            continue;
          }

          if (position + buf.length > currentFile.sizeBytes) {
            if (position > currentSize) {
              await handle.truncate(currentSize);
            }
            await handle.close();
            handle = null;
            throw new TransferError(
              400,
              `Chunk write exceeds declared file size ${currentFile.sizeBytes}`,
            );
          }

          let bufOffset = 0;
          while (bufOffset < buf.length) {
            const { bytesWritten } = await handle.write(
              buf,
              bufOffset,
              buf.length - bufOffset,
              position,
            );
            if (bytesWritten === 0) {
              throw new Error('Zero bytes written to destination file');
            }
            bufOffset += bytesWritten;
            position += bytesWritten;
          }

          const nowMs = Date.now();
          if (nowMs - lastProgressEmitAt >= PROGRESS_THROTTLE_MS) {
            lastProgressEmitAt = nowMs;
            const provisionalBytes = Math.max(currentSize, position);
            currentFile.bytesReceived = provisionalBytes;
            currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
            this.emit({
              type: 'progress',
              transferId: currentRecord.id,
              fileId: currentFile.fileId,
              fileBytesReceived: provisionalBytes,
              totalBytesReceived: currentRecord.bytesReceived,
              totalBytes: currentRecord.totalBytes,
            });
          }
        }

        await handle.sync();
        await handle.close();
        handle = null;

        const postWriteStatus = this.getLiveStatus(currentRecord);
        const newBytesReceived = Math.max(currentSize, position);
        if (postWriteStatus === 'CANCELLED') {
          throw new TransferError(409, 'Transfer cancelled');
        }
        if (postWriteStatus !== 'TRANSFERRING') {
          currentFile.bytesReceived = newBytesReceived;
          currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
          currentRecord.updatedAt = new Date().toISOString();
          await this.saveManifest();
          throw new TransferError(
            409,
            `Cannot finish chunk while transfer is in state: ${postWriteStatus}`,
          );
        }

        currentFile.bytesReceived = newBytesReceived;
        currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
        currentRecord.updatedAt = new Date().toISOString();
        await this.saveManifest();

        this.emit({
          type: 'progress',
          transferId: currentRecord.id,
          fileId: currentFile.fileId,
          fileBytesReceived: newBytesReceived,
          totalBytesReceived: currentRecord.bytesReceived,
          totalBytes: currentRecord.totalBytes,
        });

        return { bytesReceived: newBytesReceived };
      } catch (error) {
        const liveStatusOnError = this.getLiveStatus(currentRecord);
        if (handle !== null) {
          if (liveStatusOnError === 'PAUSED') {
            await handle.sync().catch(() => {});
          }
          await handle.close().catch(() => {});
          handle = null;
        }

        if (liveStatusOnError === 'CANCELLED') {
          throw new TransferError(409, 'Transfer cancelled');
        }

        if (liveStatusOnError === 'PAUSED') {
          const diskSize = await statSizeOrZero(partFilePath).catch(() => null);
          if (diskSize !== null && this.getLiveStatus(currentRecord) === 'PAUSED') {
            currentFile.bytesReceived = diskSize;
            currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
          }
          throw error instanceof TransferError && error.statusCode === 409
            ? error
            : new TransferError(409, 'Transfer paused');
        }

        if (isErrorCode(error, 'ENOSPC')) {
          const diskSize = (await statSizeOrZero(partFilePath).catch(() => null)) ?? currentSize;
          let markedFailed = false;
          await this.saveManifest(() => {
            if (this.getLiveStatus(currentRecord) === 'CANCELLED') {
              return;
            }
            currentFile.bytesReceived = diskSize;
            currentFile.status = 'FAILED';
            currentFile.error = 'Out of disk space';
            currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
            currentRecord.status = 'FAILED';
            currentRecord.error = 'Out of disk space';
            currentRecord.updatedAt = new Date().toISOString();
            markedFailed = true;
          }).catch(() => {});
          if (this.getLiveStatus(currentRecord) === 'CANCELLED') {
            throw new TransferError(409, 'Transfer cancelled');
          }
          if (markedFailed || this.getLiveStatus(currentRecord) === 'FAILED') {
            this.emit({
              type: 'failed',
              transferId: currentRecord.id,
              error: 'Out of disk space',
              transfer: cloneRecord(currentRecord),
            });
          }
          throw new TransferError(507, 'Out of disk space');
        }

        if (this.getLiveStatus(currentRecord) === 'TRANSFERRING') {
          const diskSize = await statSizeOrZero(partFilePath).catch(() => null);
          if (diskSize !== null && this.getLiveStatus(currentRecord) === 'TRANSFERRING') {
            currentFile.bytesReceived = diskSize;
            currentRecord.bytesReceived = sumBytesReceived(currentRecord.files);
            currentRecord.updatedAt = new Date().toISOString();
            await this.saveManifest().catch(() => {});
          }
        }

        throw error;
      } finally {
        unregisterStream?.();
      }
    });
  }

  async getFileStatus(
    transferId: string,
    fileId: string,
  ): Promise<{ bytesReceived: number; sizeBytes: number } | null> {
    const record = this.transfers.get(transferId);
    if (!record) {
      return null;
    }
    const file = record.files.find((f) => f.fileId === fileId);
    if (!file) {
      return null;
    }
    if (file.status === 'COMPLETED') {
      return { bytesReceived: file.sizeBytes, sizeBytes: file.sizeBytes };
    }
    if (!record.destDir) {
      return { bytesReceived: 0, sizeBytes: file.sizeBytes };
    }
    const partPath = await getPartFilePath(record.destDir, record.id, file.relativePath);
    const diskSize = (await statSizeOrZero(partPath)) ?? 0;
    return { bytesReceived: diskSize, sizeBytes: file.sizeBytes };
  }

  async completeTransfer(
    transferId: string,
    req: TransferCompleteRequest,
  ): Promise<TransferRecord> {
    const record = this.requireTransfer(transferId);
    if (
      !record.destDir ||
      (record.status !== 'ACCEPTED' && record.status !== 'TRANSFERRING')
    ) {
      throw new TransferError(
        409,
        `Transfer cannot be completed in state: ${record.status}`,
      );
    }

    if (!Array.isArray(req.files) || req.files.length === 0) {
      throw new TransferError(400, 'Completion request must include file checksums');
    }

    const providedDigests = new Map<string, string>();
    for (const entry of req.files) {
      const fileId = validateFileId(entry.fileId);
      if (providedDigests.has(fileId)) {
        throw new TransferError(400, `Duplicate fileId in completion request: ${fileId}`);
      }
      if (!SHA256_HEX_RE.test(entry.sha256)) {
        throw new TransferError(400, `Invalid SHA-256 digest for file ${fileId}`);
      }
      this.requireFile(record, fileId);
      providedDigests.set(fileId, entry.sha256.toLowerCase());
    }

    for (const file of record.files) {
      if (!providedDigests.has(file.fileId)) {
        throw new TransferError(
          400,
          `Missing SHA-256 checksum for file ${file.fileId}`,
        );
      }
    }

    const destDir = record.destDir;
    const partDir = getPartDir(destDir, record.id);

    let resolveCompletion!: () => void;
    const completionEntry: { promise: Promise<void>; phase: 'VERIFYING' | 'FINALIZING' } = {
      promise: new Promise<void>((resolve) => {
        resolveCompletion = resolve;
      }),
      phase: 'VERIFYING',
    };

    let prevStatus: TransferStatus | null = null;
    let prevUpdatedAt: string | null = null;
    await this.saveManifest(
      () => {
        const live = this.getLiveStatus(record);
        if (live !== 'ACCEPTED' && live !== 'TRANSFERRING') {
          throw new TransferError(409, `Transfer cannot be completed in state: ${live}`);
        }
        prevStatus = record.status;
        prevUpdatedAt = record.updatedAt;
        record.status = 'VERIFYING';
        record.updatedAt = new Date().toISOString();
        this.activeCompletions.set(record.id, completionEntry);
      },
      () => {
        if (this.activeCompletions.get(record.id) === completionEntry) {
          this.activeCompletions.delete(record.id);
        }
        if (prevStatus !== null && this.getLiveStatus(record) === 'VERIFYING') {
          record.status = prevStatus;
        }
        if (
          prevUpdatedAt !== null &&
          prevStatus !== null &&
          this.getLiveStatus(record) === prevStatus
        ) {
          record.updatedAt = prevUpdatedAt;
        }
        resolveCompletion();
      },
    );

    try {
      if (this.getLiveStatus(record) === 'VERIFYING') {
        this.emit({
          type: 'status',
          transferId: record.id,
          status: 'VERIFYING',
          transfer: cloneRecord(record),
        });
      }

      await this.waitForTransferWrites(record.id);

      // Phase A: verify every file from disk before moving any file into destDir.
      const verifiedFiles: Array<{
        file: TransferFileMeta;
        partPath: string;
        hasPartFile: boolean;
        digest: string;
      }> = [];

      for (const file of record.files) {
        if (this.getLiveStatus(record) !== 'VERIFYING') {
          throw new TransferError(
            409,
            `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
          );
        }
        const expectedDigest = providedDigests.get(file.fileId)!;
        if (file.sha256 !== undefined && file.sha256.toLowerCase() !== expectedDigest) {
          return await this.failTransfer(
            record,
            file,
            `SHA-256 mismatch against offer for "${file.relativePath}"`,
            422,
          );
        }

        const partPath = await getPartFilePath(destDir, record.id, file.relativePath);
        const diskSize = await statSizeOrZero(partPath);
        if (this.getLiveStatus(record) !== 'VERIFYING') {
          throw new TransferError(
            409,
            `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
          );
        }
        const hasPartFile = diskSize !== null;
        const actualSize = diskSize ?? 0;

        if (!hasPartFile && file.sizeBytes === 0) {
          // Empty files may be finalized without an explicit zero-byte chunk upload.
        } else if (!hasPartFile || actualSize !== file.sizeBytes) {
          return await this.failTransfer(
            record,
            file,
            `Incomplete file "${file.relativePath}": expected ${file.sizeBytes} bytes, got ${actualSize}`,
            422,
          );
        }

        let actualDigest: string;
        try {
          actualDigest = hasPartFile
            ? await hashFileStream(partPath, (stream) =>
                this.registerActiveStream(record.id, stream),
              )
            : EMPTY_SHA256;
        } catch (error) {
          if (this.getLiveStatus(record) !== 'VERIFYING') {
            throw new TransferError(
              409,
              `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
            );
          }
          return await this.failTransfer(
            record,
            file,
            `Failed to read "${file.relativePath}" for verification: ${error instanceof Error ? error.message : String(error)}`,
            422,
          );
        }

        if (this.getLiveStatus(record) !== 'VERIFYING') {
          throw new TransferError(
            409,
            `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
          );
        }

        if (actualDigest !== expectedDigest) {
          return await this.failTransfer(
            record,
            file,
            `SHA-256 mismatch for "${file.relativePath}"`,
            422,
          );
        }

        verifiedFiles.push({ file, partPath, hasPartFile, digest: actualDigest });
      }

      if (this.getLiveStatus(record) !== 'VERIFYING') {
        throw new TransferError(
          409,
          `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
        );
      }

      // Flip synchronously with zero await after status check so cancelTransfer is mutually exclusive with Phase B.
      completionEntry.phase = 'FINALIZING';

      // Phase B: finalize verified files into destDir respecting conflictPolicy.
      try {
        const freeSpaceCheck = (dir: string): Promise<number> => this.getFreeSpace(dir);
        for (const item of verifiedFiles) {
          if (this.getLiveStatus(record) !== 'VERIFYING') {
            throw new TransferError(
              409,
              `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
            );
          }

          const targetPath = await getFinalFilePath(destDir, item.file.relativePath);
          await fs.mkdir(path.dirname(targetPath), { recursive: true });

          let finalPath: string;
          let skippedExisting = false;
          if (record.conflictPolicy === 'replace') {
            if (item.hasPartFile) {
              await renameWithRetry(item.partPath, targetPath);
            } else {
              await atomicWriteFile(targetPath, Buffer.alloc(0));
            }
            finalPath = targetPath;
          } else if (record.conflictPolicy === 'skip') {
            const outcome = item.hasPartFile
              ? await linkOrExclusiveCopy(item.partPath, targetPath, {
                  fileSize: item.file.sizeBytes,
                  getFreeSpaceBytes: freeSpaceCheck,
                })
              : await createEmptyFileExclusive(targetPath);
            if (item.hasPartFile) {
              await unlinkWithRetry(item.partPath);
            }
            if (outcome === 'exists') {
              skippedExisting = true;
            }
            finalPath = targetPath;
          } else {
            // keep_both: atomically claim targetPath or <stem> (n)<ext> without ever overwriting.
            let candidateIndex = 0;
            while (true) {
              const candidate = buildKeepBothCandidate(targetPath, candidateIndex);
              const outcome = item.hasPartFile
                ? await linkOrExclusiveCopy(item.partPath, candidate, {
                    fileSize: item.file.sizeBytes,
                    getFreeSpaceBytes: freeSpaceCheck,
                  })
                : await createEmptyFileExclusive(candidate);
              if (outcome === 'placed') {
                if (item.hasPartFile) {
                  await unlinkWithRetry(item.partPath);
                }
                finalPath = candidate;
                break;
              }
              candidateIndex += 1;
            }
          }

          // Persist each finalized file immediately so a crash mid-Phase B never leaves moved files stuck in VERIFYING.
          await this.saveManifest(() => {
            item.file.finalPath = finalPath;
            if (!skippedExisting) {
              item.file.sha256 = item.digest;
            }
            item.file.bytesReceived = item.file.sizeBytes;
            item.file.status = 'COMPLETED';
            delete item.file.error;
          });
        }

        await removeEmptyDirTree(partDir);
      } catch (error) {
        if (this.getLiveStatus(record) !== 'VERIFYING') {
          throw new TransferError(
            409,
            `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
          );
        }
        if (error instanceof TransferError) {
          return await this.failTransfer(record, undefined, error.message, error.statusCode);
        }
        if (isErrorCode(error, 'ENOSPC')) {
          return await this.failTransfer(record, undefined, 'Out of disk space', 507);
        }
        const message = error instanceof Error ? error.message : 'Failed to finalize transfer';
        return await this.failTransfer(record, undefined, message, 500);
      }

      if (this.getLiveStatus(record) !== 'VERIFYING') {
        throw new TransferError(
          409,
          `Transfer interrupted in state: ${this.getLiveStatus(record)}`,
        );
      }

      let prevSnapshot: TransferRecord | null = null;
      await this.saveManifest(
        () => {
          const live = this.getLiveStatus(record);
          if (live !== 'VERIFYING') {
            throw new TransferError(409, `Transfer interrupted in state: ${live}`);
          }
          prevSnapshot = cloneRecord(record);
          record.status = 'COMPLETED';
          record.bytesReceived = record.totalBytes;
          record.updatedAt = new Date().toISOString();
          delete record.error;
        },
        () => {
          if (
            prevSnapshot !== null &&
            this.transfers.get(record.id) === record &&
            this.getLiveStatus(record) === 'COMPLETED'
          ) {
            this.transfers.set(record.id, prevSnapshot);
          }
        },
      );

      if (this.getLiveStatus(record) === 'COMPLETED') {
        this.emit({ type: 'completed', transfer: cloneRecord(record) });
      }
      return cloneRecord(record);
    } finally {
      if (this.activeCompletions.get(record.id) === completionEntry) {
        this.activeCompletions.delete(record.id);
      }
      resolveCompletion();
    }
  }

  async cancelTransfer(transferId: string): Promise<void> {
    const record = this.requireTransfer(transferId);
    const activeCompletion = this.activeCompletions.get(record.id);
    if (activeCompletion?.phase === 'FINALIZING') {
      throw new TransferError(
        409,
        'Cannot cancel transfer while files are being finalized',
      );
    }
    if (record.status === 'COMPLETED') {
      throw new TransferError(409, 'Cannot cancel a completed transfer');
    }

    record.status = 'CANCELLED';
    record.updatedAt = new Date().toISOString();
    this.destroyActiveStreams(record.id, 'Transfer cancelled');

    if (activeCompletion !== undefined) {
      await activeCompletion.promise;
    }
    await this.waitForTransferWrites(record.id);

    if (record.destDir) {
      await fs.rm(getPartDir(record.destDir, record.id), {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
    }

    await this.saveManifest(() => {
      record.status = 'CANCELLED';
      record.updatedAt = new Date().toISOString();
      for (const file of record.files) {
        if (file.status !== 'COMPLETED') {
          file.status = 'CANCELLED';
        }
      }
    });
    this.emit({
      type: 'status',
      transferId: record.id,
      status: 'CANCELLED',
      transfer: cloneRecord(record),
    });
  }

  async pauseTransfer(transferId: string): Promise<void> {
    const record = this.requireTransfer(transferId);
    const initialStatus = this.getLiveStatus(record);
    if (
      initialStatus === 'COMPLETED' ||
      initialStatus === 'CANCELLED' ||
      initialStatus === 'FAILED' ||
      initialStatus === 'VERIFYING'
    ) {
      throw new TransferError(409, `Cannot pause transfer in state: ${initialStatus}`);
    }
    if (initialStatus === 'PAUSED') {
      return;
    }

    record.status = 'PAUSED';
    record.updatedAt = new Date().toISOString();
    this.destroyActiveStreams(record.id, 'Transfer paused');
    await this.waitForTransferWrites(record.id);

    if (this.getLiveStatus(record) !== 'PAUSED') {
      throw new TransferError(
        409,
        `Cannot pause transfer in state: ${this.getLiveStatus(record)}`,
      );
    }

    const diskSizes = new Map<string, number>();
    if (record.destDir) {
      for (const file of record.files) {
        if (file.status === 'COMPLETED') {
          continue;
        }
        const partPath = await getPartFilePath(record.destDir, record.id, file.relativePath);
        diskSizes.set(file.fileId, (await statSizeOrZero(partPath)) ?? 0);
      }
    }

    let prevSnapshot: TransferRecord | null = null;
    await this.saveManifest(
      () => {
        const live = this.getLiveStatus(record);
        if (live !== 'PAUSED') {
          throw new TransferError(409, `Cannot pause transfer in state: ${live}`);
        }
        prevSnapshot = cloneRecord(record);
        if (record.destDir) {
          for (const file of record.files) {
            if (file.status === 'COMPLETED') {
              continue;
            }
            const diskSize = diskSizes.get(file.fileId);
            if (diskSize !== undefined) {
              file.bytesReceived = diskSize;
            }
            file.status = 'PAUSED';
          }
          record.bytesReceived = sumBytesReceived(record.files);
        } else {
          for (const file of record.files) {
            file.status = 'PAUSED';
          }
        }
        record.updatedAt = new Date().toISOString();
      },
      () => {
        if (
          prevSnapshot !== null &&
          this.transfers.get(record.id) === record &&
          this.getLiveStatus(record) === 'PAUSED'
        ) {
          this.transfers.set(record.id, prevSnapshot);
        }
      },
    );

    if (this.getLiveStatus(record) === 'PAUSED') {
      this.emit({
        type: 'status',
        transferId: record.id,
        status: 'PAUSED',
        transfer: cloneRecord(record),
      });
    }
  }

  async resumeTransfer(transferId: string): Promise<TransferRecord> {
    const record = this.requireTransfer(transferId);
    if (this.getLiveStatus(record) !== 'PAUSED') {
      throw new TransferError(
        409,
        `Cannot resume transfer in state: ${this.getLiveStatus(record)}`,
      );
    }

    const diskSizes = new Map<string, number>();
    if (record.destDir) {
      for (const file of record.files) {
        if (file.status === 'COMPLETED') {
          continue;
        }
        const partPath = await getPartFilePath(record.destDir, record.id, file.relativePath);
        diskSizes.set(file.fileId, (await statSizeOrZero(partPath)) ?? 0);
      }
    }

    let nextStatus: TransferStatus = 'WAITING_DEST';
    let prevSnapshot: TransferRecord | null = null;
    await this.saveManifest(
      () => {
        const live = this.getLiveStatus(record);
        if (live !== 'PAUSED') {
          throw new TransferError(409, `Cannot resume transfer in state: ${live}`);
        }
        prevSnapshot = cloneRecord(record);
        if (record.destDir) {
          for (const file of record.files) {
            if (file.status === 'COMPLETED') {
              continue;
            }
            const diskSize = diskSizes.get(file.fileId);
            if (diskSize !== undefined) {
              file.bytesReceived = diskSize;
            }
          }
          record.bytesReceived = sumBytesReceived(record.files);
        }

        nextStatus = record.destDir
          ? record.bytesReceived > 0
            ? 'TRANSFERRING'
            : 'ACCEPTED'
          : 'WAITING_DEST';

        record.status = nextStatus;
        record.updatedAt = new Date().toISOString();
        delete record.error;

        for (const file of record.files) {
          if (file.status !== 'COMPLETED') {
            file.status = nextStatus;
            delete file.error;
          }
        }
      },
      () => {
        if (
          prevSnapshot !== null &&
          this.transfers.get(record.id) === record &&
          this.getLiveStatus(record) === nextStatus
        ) {
          this.transfers.set(record.id, prevSnapshot);
        }
      },
    );

    if (this.getLiveStatus(record) === nextStatus) {
      this.emit({
        type: 'status',
        transferId: record.id,
        status: nextStatus,
        transfer: cloneRecord(record),
      });
    }
    return cloneRecord(record);
  }

  async dismissTransfer(transferId: string): Promise<void> {
    const record = this.requireTransfer(transferId);
    if (
      record.status !== 'COMPLETED' &&
      record.status !== 'FAILED' &&
      record.status !== 'CANCELLED'
    ) {
      throw new TransferError(
        409,
        `Cannot dismiss transfer in state: ${record.status}; cancel it first`,
      );
    }

    await this.saveManifest(
      () => {
        const current = this.transfers.get(transferId);
        if (!current) {
          throw new TransferError(404, `Transfer not found: ${transferId}`);
        }
        if (
          current.status !== 'COMPLETED' &&
          current.status !== 'FAILED' &&
          current.status !== 'CANCELLED'
        ) {
          throw new TransferError(
            409,
            `Cannot dismiss transfer in state: ${current.status}; cancel it first`,
          );
        }
        this.transfers.delete(transferId);
      },
      () => {
        if (!this.transfers.has(transferId)) {
          this.transfers.set(transferId, record);
        }
      },
    );

    this.emit({ type: 'dismissed', transferId });
  }

  listTransfers(): TransferRecord[] {
    return Array.from(this.transfers.values())
      .map(cloneRecord)
      .sort((a, b) => {
        const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
        if (Number.isFinite(diff) && diff !== 0) {
          return diff;
        }
        return b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
      });
  }

  async getFreeSpace(dir: string): Promise<number> {
    if (this.getFreeSpaceBytes !== undefined) {
      return this.getFreeSpaceBytes(dir);
    }

    let current = path.resolve(dir);
    while (true) {
      try {
        const stats = await fs.statfs(current);
        return Number(stats.bavail) * Number(stats.bsize);
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) {
          throw error;
        }
        const parent = path.dirname(current);
        if (parent === current) {
          throw error;
        }
        current = parent;
      }
    }
  }

  private getLiveStatus(record: TransferRecord): TransferStatus {
    return record.status;
  }

  private requireTransfer(transferId: string): TransferRecord {
    const record = this.transfers.get(transferId);
    if (!record) {
      throw new TransferError(404, `Transfer not found: ${transferId}`);
    }
    return record;
  }

  private requireFile(record: TransferRecord, fileId: string): TransferFileMeta {
    const file = record.files.find((f) => f.fileId === fileId);
    if (!file) {
      throw new TransferError(404, `File not found in transfer ${record.id}: ${fileId}`);
    }
    return file;
  }

  private async failTransfer(
    record: TransferRecord,
    file: TransferFileMeta | undefined,
    message: string,
    statusCode: number,
  ): Promise<never> {
    if (this.getLiveStatus(record) === 'CANCELLED') {
      throw new TransferError(409, 'Transfer cancelled');
    }
    let markedFailed = false;
    await this.saveManifest(() => {
      if (this.getLiveStatus(record) === 'CANCELLED') {
        return;
      }
      record.status = 'FAILED';
      record.error = message;
      record.updatedAt = new Date().toISOString();
      if (file !== undefined) {
        file.status = 'FAILED';
        file.error = message;
      }
      markedFailed = true;
    }).catch(() => {});
    if (this.getLiveStatus(record) === 'CANCELLED') {
      throw new TransferError(409, 'Transfer cancelled');
    }
    if (markedFailed || this.getLiveStatus(record) === 'FAILED') {
      this.emit({
        type: 'failed',
        transferId: record.id,
        error: message,
        transfer: cloneRecord(record),
      });
    }
    throw new TransferError(statusCode, message);
  }

  private registerActiveStream(
    transferId: string,
    stream: NodeJS.ReadableStream,
  ): () => void {
    let streams = this.activeStreams.get(transferId);
    if (!streams) {
      streams = new Set<NodeJS.ReadableStream>();
      this.activeStreams.set(transferId, streams);
    }
    streams.add(stream);
    return () => {
      const set = this.activeStreams.get(transferId);
      if (set) {
        set.delete(stream);
        if (set.size === 0) {
          this.activeStreams.delete(transferId);
        }
      }
    };
  }

  private destroyActiveStreams(transferId: string, reason: string): void {
    const streams = this.activeStreams.get(transferId);
    if (!streams) {
      return;
    }
    for (const stream of Array.from(streams)) {
      if ('destroy' in stream && typeof stream.destroy === 'function') {
        (stream as { destroy: (err?: Error) => void }).destroy(
          new TransferError(409, reason),
        );
      }
    }
  }

  private emit(event: TransferEvent): void {
    this.onEvent?.(event);
  }

  private saveManifest(
    applyBeforeSave?: () => void,
    rollbackOnError?: () => void,
  ): Promise<void> {
    const next = this.manifestChain.then(async () => {
      applyBeforeSave?.();
      try {
        const payload: TransferManifestFile = {
          schemaVersion: SCHEMA_VERSION,
          transfers: Array.from(this.transfers.values()).map(cloneRecord),
        };
        await atomicWriteFile(this.manifestPath, `${JSON.stringify(payload, null, 2)}\n`);
      } catch (error) {
        rollbackOnError?.();
        throw error;
      }
    });

    this.manifestChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private withFileLock<T>(
    transferId: string,
    fileId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const key = `${transferId}\0${fileId}`;
    const previous = this.fileLocks.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);

    const settled = run.then(
      () => {},
      () => {},
    );
    this.fileLocks.set(key, settled);

    let perTransfer = this.transferWritePromises.get(transferId);
    if (!perTransfer) {
      perTransfer = new Set<Promise<void>>();
      this.transferWritePromises.set(transferId, perTransfer);
    }
    perTransfer.add(settled);

    void settled.finally(() => {
      if (this.fileLocks.get(key) === settled) {
        this.fileLocks.delete(key);
      }
      const set = this.transferWritePromises.get(transferId);
      if (set) {
        set.delete(settled);
        if (set.size === 0) {
          this.transferWritePromises.delete(transferId);
        }
      }
    });

    return run;
  }

  private async waitForTransferWrites(transferId: string): Promise<void> {
    while (true) {
      const active = this.transferWritePromises.get(transferId);
      if (!active || active.size === 0) {
        return;
      }
      await Promise.all(Array.from(active));
    }
  }
}
