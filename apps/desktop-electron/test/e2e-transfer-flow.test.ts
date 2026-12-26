import crypto from 'node:crypto';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { PROTOCOL_VERSION, type TransferEvent } from '@islandbridge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ConfigStore } from '../src/main/config-store';
import { sanitizeTransferEventForLan } from '../src/main/lan-events';
import { LanServer } from '../src/main/lan-server';
import { NotesStore } from '../src/main/notes-store';
import { ensureTlsIdentity, type TlsIdentity } from '../src/main/tls-manager';
import { TransferManager } from '../src/main/transfer-manager';

interface HttpResult {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const TEN_MB = 10 * 1024 * 1024;
const ONE_PX_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64',
);

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeSyntheticBuffer(byteLength: number): Buffer {
  const buf = Buffer.allocUnsafe(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    buf[i] = (i * 131 + (i >>> 8) * 17 + (i >>> 16) * 53 + 7) & 0xff;
  }
  return buf;
}

function httpsRequest(options: {
  port: number;
  ca: string;
  method: string;
  path: string;
  headers?: Record<string, string | number>;
  body?: string | Buffer;
}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const bodyBuf =
      options.body === undefined
        ? undefined
        : Buffer.isBuffer(options.body)
          ? options.body
          : Buffer.from(options.body, 'utf8');

    const headers: Record<string, string | number> = {
      ...(options.headers ?? {}),
    };
    if (
      bodyBuf !== undefined &&
      headers['Content-Length'] === undefined &&
      headers['content-length'] === undefined
    ) {
      headers['Content-Length'] = bodyBuf.length;
    }

    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        ca: options.ca,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.on('error', reject);
    if (bodyBuf !== undefined) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

async function listEntriesRecursive(
  rootDir: string,
  baseDir = rootDir,
): Promise<{ files: string[]; allNames: string[] }> {
  const entries: Dirent[] = await fs.readdir(rootDir, { withFileTypes: true });
  const files: string[] = [];
  const allNames: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
    allNames.push(rel);
    if (entry.isDirectory()) {
      const nested = await listEntriesRecursive(fullPath, baseDir);
      files.push(...nested.files);
      allNames.push(...nested.allNames);
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }

  return {
    files: files.sort((a, b) => a.localeCompare(b)),
    allNames: allNames.sort((a, b) => a.localeCompare(b)),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('End-to-end transfer flow and Notes uninstall recovery', () => {
  let tmpDir: string;
  let stateDir: string;
  let destDir: string;
  let internalNotesDir: string;
  let externalNotesDir: string;
  let reinstalledInternalNotesDir: string;
  let configStore: ConfigStore;
  let transferManager: TransferManager;
  let lanServer: LanServer;
  let notesStore: NotesStore;
  let reinstalledNotesStore: NotesStore | null = null;
  let tlsIdentity: TlsIdentity;
  let port: number;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-e2e-'));
    stateDir = path.join(tmpDir, 'state');
    destDir = path.join(tmpDir, 'dest');
    internalNotesDir = path.join(tmpDir, 'notes-internal');
    externalNotesDir = path.join(tmpDir, 'notes-external');
    reinstalledInternalNotesDir = path.join(tmpDir, 'notes-internal-reinstalled');

    await Promise.all([
      fs.mkdir(stateDir, { recursive: true }),
      fs.mkdir(destDir, { recursive: true }),
      fs.mkdir(externalNotesDir, { recursive: true }),
    ]);

    configStore = new ConfigStore(path.join(stateDir, 'config.json'));
    await configStore.load();

    tlsIdentity = await ensureTlsIdentity(path.join(stateDir, 'tls'));

    const transferOwners = new Map<string, string>();
    transferManager = new TransferManager(
      path.join(stateDir, 'transfers.json'),
      undefined,
      (event: TransferEvent) => {
        if ('transfer' in event && event.transfer) {
          transferOwners.set(event.transfer.id, event.transfer.deviceId);
        }
        const sanitized = sanitizeTransferEventForLan(event, (id) => transferOwners.get(id));
        if (sanitized && lanServer) {
          lanServer.sendEventToDevice(sanitized.deviceId, sanitized.payload);
        }
        if (event.type === 'dismissed') {
          transferOwners.delete(event.transferId);
        }
      },
    );
    await transferManager.init();

    lanServer = new LanServer({
      configStore,
      transferManager,
      tlsIdentity,
      laptopName: 'E2E-Laptop',
    });

    const started = await lanServer.start(0);
    port = started.port;
    expect(port).toBeGreaterThan(0);

    notesStore = new NotesStore(
      internalNotesDir,
      () => configStore.getConfig().externalNotesFolder,
      (dir) => configStore.setExternalNotesFolder(dir),
    );
    await notesStore.init();
  });

  afterEach(async () => {
    reinstalledNotesStore?.dispose();
    reinstalledNotesStore = null;
    notesStore.dispose();
    await lanServer.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function headBytesReceived(
    transferId: string,
    fileId: string,
    token: string,
  ): Promise<number> {
    const res = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'HEAD',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    return Number.parseInt(String(res.headers['x-bytes-received'] ?? '-1'), 10);
  }

  async function putRange(options: {
    transferId: string;
    fileId: string;
    token: string;
    start: number;
    totalSize: number;
    chunk: Buffer;
  }): Promise<number> {
    const end = options.start + options.chunk.length - 1;
    const res = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${options.transferId}/files/${options.fileId}`,
      headers: {
        Authorization: `Bearer ${options.token}`,
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${options.start}-${end}/${options.totalSize}`,
      },
      body: options.chunk,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { bytesReceived: number };
    return body.bytesReceived;
  }

  it(
    'pairs with rotating PIN, resumes a disconnected 10 MB nested folder upload with overlapping retry, verifies SHA-256, removes part files, and recovers Notes + PNG after uninstall',
    async () => {
      // 1. Rotate PIN and verify old PIN is rejected while new PIN succeeds over pinned HTTPS.
      const oldPin = configStore.getPairingPin();
      const newPin = await configStore.rotatePairingPin();
      expect(newPin).not.toBe(oldPin);
      expect(newPin).toMatch(/^\d{6}$/);

      const oldPinRes = await httpsRequest({
        port,
        ca: tlsIdentity.certPem,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: oldPin,
          deviceName: 'Galaxy Tab A9',
          deviceType: 'tablet',
        }),
      });
      expect(oldPinRes.statusCode).toBe(401);

      const pairRes = await httpsRequest({
        port,
        ca: tlsIdentity.certPem,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: newPin,
          deviceName: 'Galaxy Tab A9',
          deviceType: 'tablet',
        }),
      });
      expect(pairRes.statusCode).toBe(200);
      const paired = JSON.parse(pairRes.body) as {
        deviceId: string;
        token: string;
        assignedEdge: string;
        protocolVersion: number;
      };
      expect(paired.protocolVersion).toBe(PROTOCOL_VERSION);
      const authHeaders = { Authorization: `Bearer ${paired.token}` };

      // Connect WSS /ws to assert sanitized transfer lifecycle events arrive for the paired device.
      const wsEvents: Array<Record<string, unknown>> = [];
      const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, {
        ca: tlsIdentity.certPem,
        headers: authHeaders,
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.on('message', (raw) => {
        wsEvents.push(JSON.parse(String(raw)) as Record<string, unknown>);
      });

      try {
        // 2. Offer a nested 3-file folder including 10 MB synthetic binary and Unicode/emoji filename.
        const fileABuf = Buffer.from('Trip packing list:\n- Charger\n- Passport\n', 'utf8');
        const fileBBuf = makeSyntheticBuffer(TEN_MB);
        const fileEmojiBuf = Buffer.from('Playlist notes: synthwave + lo-fi 🎧🎵\n', 'utf8');

        const files = [
          {
            fileId: 'file-a',
            relativePath: 'Trip/a.txt',
            data: fileABuf,
            mimeType: 'text/plain',
            sha256: sha256Hex(fileABuf),
          },
          {
            fileId: 'file-b',
            relativePath: 'Trip/sub/b.bin',
            data: fileBBuf,
            mimeType: 'application/octet-stream',
            sha256: sha256Hex(fileBBuf),
          },
          {
            fileId: 'file-emoji',
            relativePath: 'Trip/emoji 🎵.txt',
            data: fileEmojiBuf,
            mimeType: 'text/plain',
            sha256: sha256Hex(fileEmojiBuf),
          },
        ] as const;

        const transferId = 'tx-e2e-trip-folder';
        const totalBytes = files.reduce((sum, f) => sum + f.data.length, 0);

        const offerRes = await httpsRequest({
          port,
          ca: tlsIdentity.certPem,
          method: 'POST',
          path: '/api/transfers/offer',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transferId,
            clientCreatedAt: new Date().toISOString(),
            files: files.map((f) => ({
              fileId: f.fileId,
              relativePath: f.relativePath,
              sizeBytes: f.data.length,
              mimeType: f.mimeType,
              sha256: f.sha256,
            })),
            totalBytes,
          }),
        });
        expect(offerRes.statusCode).toBe(201);
        expect(JSON.parse(offerRes.body)).toEqual({
          transferId,
          status: 'WAITING_DEST',
        });

        // 3. Accept transfer to temp destination directory with keep_both conflict policy.
        const accepted = await transferManager.acceptTransfer(transferId, destDir, 'keep_both');
        expect(accepted.status).toBe('ACCEPTED');
        expect(accepted.conflictPolicy).toBe('keep_both');

        // 4. Upload small text file and Unicode/emoji file cleanly.
        const aBytes = await putRange({
          transferId,
          fileId: 'file-a',
          token: paired.token,
          start: 0,
          totalSize: fileABuf.length,
          chunk: fileABuf,
        });
        expect(aBytes).toBe(fileABuf.length);

        const emojiBytes = await putRange({
          transferId,
          fileId: 'file-emoji',
          token: paired.token,
          start: 0,
          totalSize: fileEmojiBuf.length,
          chunk: fileEmojiBuf,
        });
        expect(emojiBytes).toBe(fileEmojiBuf.length);

        // 5. Upload 10 MB Trip/sub/b.bin with simulated disconnect, HEAD offset check, and overlapping retry.
        const firstChunkEnd = 3 * 1024 * 1024;
        const afterFirstChunk = await putRange({
          transferId,
          fileId: 'file-b',
          token: paired.token,
          start: 0,
          totalSize: fileBBuf.length,
          chunk: fileBBuf.subarray(0, firstChunkEnd),
        });
        expect(afterFirstChunk).toBe(firstChunkEnd);

        const abortedEnd = 7 * 1024 * 1024;
        const declaredPartialLength = abortedEnd - firstChunkEnd;
        const sentBeforeDrop = 1.5 * 1024 * 1024;
        const partialPayload = fileBBuf.subarray(firstChunkEnd, firstChunkEnd + sentBeforeDrop);

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (): void => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          const fail = (err: unknown): void => {
            if (!settled) {
              settled = true;
              req.destroy();
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          };

          const req = https.request({
            hostname: '127.0.0.1',
            port,
            method: 'PUT',
            path: `/api/transfers/${transferId}/files/file-b`,
            ca: tlsIdentity.certPem,
            headers: {
              ...authHeaders,
              'Content-Type': 'application/octet-stream',
              'Content-Range': `bytes ${firstChunkEnd}-${abortedEnd - 1}/${fileBBuf.length}`,
              'Content-Length': declaredPartialLength,
            },
          });

          req.on('error', finish);
          req.on('close', finish);

          // Write in 64 KiB frames so chunks flush over TLS before the abrupt drop.
          let cursor = 0;
          const frameSize = 64 * 1024;
          const writeNext = (): void => {
            while (cursor < partialPayload.length) {
              const slice = partialPayload.subarray(cursor, cursor + frameSize);
              cursor += slice.length;
              if (!req.write(slice)) {
                req.once('drain', writeNext);
                return;
              }
            }
            // Wait until the server writes at least part of the second chunk to disk before tearing down.
            const waitForFlush = async (): Promise<void> => {
              const deadline = Date.now() + 2500;
              while (Date.now() < deadline) {
                const observed = await headBytesReceived(transferId, 'file-b', paired.token);
                if (observed > firstChunkEnd) {
                  break;
                }
                await delay(15);
              }
              req.destroy(new Error('Simulated network disconnect'));
            };
            waitForFlush().catch(fail);
          };
          writeNext();
        });

        // Wait until HEAD reports a settled offset after server cleanup.
        let resumeOffset = await headBytesReceived(transferId, 'file-b', paired.token);
        for (let attempt = 0; attempt < 20; attempt += 1) {
          await delay(40);
          const nextOffset = await headBytesReceived(transferId, 'file-b', paired.token);
          if (nextOffset === resumeOffset) {
            break;
          }
          resumeOffset = nextOffset;
        }
        expect(resumeOffset).toBeGreaterThan(firstChunkEnd);
        expect(resumeOffset).toBeLessThan(abortedEnd);

        // Overlapping chunk retry: rewind 512 KiB behind the flushed offset and advance 1 MiB past it.
        const overlapBackBytes = 512 * 1024;
        const overlapStart = Math.max(0, resumeOffset - overlapBackBytes);
        const overlapEndExclusive = Math.min(fileBBuf.length, resumeOffset + 1024 * 1024);
        const afterOverlap = await putRange({
          transferId,
          fileId: 'file-b',
          token: paired.token,
          start: overlapStart,
          totalSize: fileBBuf.length,
          chunk: fileBBuf.subarray(overlapStart, overlapEndExclusive),
        });
        expect(afterOverlap).toBe(overlapEndExclusive);

        const offsetAfterOverlap = await headBytesReceived(transferId, 'file-b', paired.token);
        expect(offsetAfterOverlap).toBe(overlapEndExclusive);

        // Stream remaining bytes to reach 10 MB.
        const finalBytesReceived = await putRange({
          transferId,
          fileId: 'file-b',
          token: paired.token,
          start: offsetAfterOverlap,
          totalSize: fileBBuf.length,
          chunk: fileBBuf.subarray(offsetAfterOverlap),
        });
        expect(finalBytesReceived).toBe(fileBBuf.length);

        // 6. Complete transfer with real SHA-256 digests.
        const completeRes = await httpsRequest({
          port,
          ca: tlsIdentity.certPem,
          method: 'POST',
          path: `/api/transfers/${transferId}/complete`,
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: files.map((f) => ({
              fileId: f.fileId,
              sha256: f.sha256,
            })),
          }),
        });
        expect(completeRes.statusCode).toBe(200);
        const completedPayload = JSON.parse(completeRes.body) as {
          status: string;
          destDir?: string;
          files: Array<{ status: string; sha256?: string; finalPath?: string }>;
        };
        expect(completedPayload.status).toBe('COMPLETED');
        expect(completedPayload.destDir).toBeUndefined();
        for (const meta of completedPayload.files) {
          expect(meta.status).toBe('COMPLETED');
          expect(meta.finalPath).toBeUndefined();
        }

        // 7. Verify final folder structure, byte-for-byte contents, SHA-256 digests, and no .islandbridge-part-*.
        const tree = await listEntriesRecursive(destDir);
        expect(tree.files).toEqual(['Trip/a.txt', 'Trip/emoji 🎵.txt', 'Trip/sub/b.bin']);
        expect(tree.allNames.some((name) => name.includes('.islandbridge-part-'))).toBe(false);

        for (const f of files) {
          const diskPath = path.join(destDir, ...f.relativePath.split('/'));
          const diskBytes = await fs.readFile(diskPath);
          expect(diskBytes.equals(f.data)).toBe(true);
          expect(sha256Hex(diskBytes)).toBe(f.sha256);
        }

        // Verify WSS received sanitized transfer events (no host filesystem path leak).
        await delay(50);
        expect(wsEvents.some((ev) => ev.type === 'accepted')).toBe(true);
        expect(wsEvents.some((ev) => ev.type === 'completed')).toBe(true);
        const serializedWsEvents = JSON.stringify(wsEvents);
        expect(serializedWsEvents).not.toContain(destDir);
        expect(serializedWsEvents).not.toContain('"finalPath"');
        expect(serializedWsEvents).not.toContain('"destDir"');
      } finally {
        ws.close();
      }

      // 8. Verify NotesStore dual-write (Markdown + PNG attachment) and fresh-install recovery.
      const configured = await notesStore.chooseExternalFolder(externalNotesDir);
      expect(configured.externalAvailable).toBe(true);
      expect(configured.externalDir).toBe(path.resolve(externalNotesDir));

      const createdNote = await notesStore.createNote({
        title: 'Packing & Setup',
        body: '# Trip Plan\n- [x] Verify transfers\n```powershell\nGet-Date\n```\n',
        pinned: true,
      });

      const { relPath } = await notesStore.saveAttachment(
        createdNote.id,
        'image/png',
        ONE_PX_PNG_BYTES.toString('base64'),
      );
      expect(relPath).toMatch(/^attachments\/.+\.png$/);

      const finalBody = `${createdNote.body}![snapshot](${relPath})\n`;
      const updatedNote = await notesStore.updateNote(createdNote.id, { body: finalBody });

      const internalNotePath = path.join(internalNotesDir, updatedNote.fileName);
      const externalNotePath = path.join(externalNotesDir, updatedNote.fileName);
      const attachmentSegments = relPath.split('/');
      const internalAttachmentPath = path.join(internalNotesDir, ...attachmentSegments);
      const externalAttachmentPath = path.join(externalNotesDir, ...attachmentSegments);

      const [intMd, extMd, intPng, extPng] = await Promise.all([
        fs.readFile(internalNotePath, 'utf8'),
        fs.readFile(externalNotePath, 'utf8'),
        fs.readFile(internalAttachmentPath),
        fs.readFile(externalAttachmentPath),
      ]);
      expect(intMd).toBe(extMd);
      expect(intMd).toContain(`![snapshot](${relPath})`);
      expect(intPng.equals(ONE_PX_PNG_BYTES)).toBe(true);
      expect(extPng.equals(ONE_PX_PNG_BYTES)).toBe(true);

      // Simulate uninstall: dispose store and wipe internal notes directory completely.
      notesStore.dispose();
      await fs.rm(internalNotesDir, { recursive: true, force: true });

      const freshExternal = externalNotesDir;
      reinstalledNotesStore = new NotesStore(
        reinstalledInternalNotesDir,
        () => freshExternal,
        async () => {},
      );
      await reinstalledNotesStore.init();

      const recoveredList = await reinstalledNotesStore.listNotes();
      expect(recoveredList).toHaveLength(1);
      expect(recoveredList[0]?.id).toBe(createdNote.id);
      expect(recoveredList[0]?.title).toBe('Packing & Setup');
      expect(recoveredList[0]?.pinned).toBe(true);

      const recoveredDoc = await reinstalledNotesStore.getNote(createdNote.id);
      expect(recoveredDoc).not.toBeNull();
      expect(recoveredDoc?.body).toBe(finalBody);

      const recoveredDataUrl = await reinstalledNotesStore.readAttachmentDataUrl(relPath);
      expect(recoveredDataUrl).not.toBeNull();
      const base64Part = recoveredDataUrl!.replace(/^data:image\/png;base64,/, '');
      expect(Buffer.from(base64Part, 'base64').equals(ONE_PX_PNG_BYTES)).toBe(true);

      const syncedInternalPng = await fs.readFile(
        path.join(reinstalledInternalNotesDir, ...attachmentSegments),
      );
      expect(syncedInternalPng.equals(ONE_PX_PNG_BYTES)).toBe(true);
    },
    30_000,
  );
});
