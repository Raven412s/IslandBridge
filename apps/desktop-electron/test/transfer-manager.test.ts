import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  MIN_FREE_SPACE_MARGIN_BYTES,
  type TransferEvent,
  type TransferOfferRequest,
} from '@islandbridge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as atomicFile from '../src/main/atomic-file';
import {
  linkOrExclusiveCopy,
  TransferError,
  TransferManager,
} from '../src/main/transfer-manager';

function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function bufferToStream(buf: Buffer, chunkSize = buf.length || 1): Readable {
  return Readable.from(
    (async function* () {
      if (buf.length === 0) {
        return;
      }
      for (let offset = 0; offset < buf.length; offset += chunkSize) {
        yield buf.subarray(offset, Math.min(offset + chunkSize, buf.length));
      }
    })(),
  );
}

function makeOffer(
  transferId: string,
  files: Array<{ fileId: string; relativePath: string; sizeBytes: number; mimeType?: string; sha256?: string }>,
  totalBytes?: number,
): TransferOfferRequest {
  const computedTotal = files.reduce((sum, f) => sum + f.sizeBytes, 0);
  return {
    transferId,
    clientCreatedAt: '2026-12-26T00:00:00.000Z',
    files: files.map((f) => ({
      fileId: f.fileId,
      relativePath: f.relativePath,
      sizeBytes: f.sizeBytes,
      mimeType: f.mimeType ?? 'application/octet-stream',
      ...(f.sha256 !== undefined ? { sha256: f.sha256 } : {}),
    })),
    totalBytes: totalBytes ?? computedTotal,
  };
}

describe('TransferManager', () => {
  let tmpDir: string;
  let manifestPath: string;
  let destDir: string;
  let events: TransferEvent[];
  let freeSpaceMock: ReturnType<typeof vi.fn<(dir: string) => Promise<number>>>;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-transfer-'));
    manifestPath = path.join(tmpDir, 'transfers.json');
    destDir = path.join(tmpDir, 'dest');
    await fs.mkdir(destDir, { recursive: true });
    events = [];
    freeSpaceMock = vi.fn(async () => 10 * 1024 * 1024 * 1024);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function createManager(
    getFreeSpace?: (dir: string) => Promise<number>,
  ): TransferManager {
    return new TransferManager(
      manifestPath,
      getFreeSpace ?? freeSpaceMock,
      (e) => events.push(e),
    );
  }

  it('rejects traversal paths, reserved names, case collisions, duplicate fileIds, unsafe transferId, and mismatched totalBytes', async () => {
    const mgr = createManager();
    await mgr.init();

    // Traversal path
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-trav', [
        { fileId: 'f1', relativePath: '../evil.txt', sizeBytes: 10 },
      ])),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    // Windows reserved device name
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-res', [
        { fileId: 'f1', relativePath: 'dir/CON.txt', sizeBytes: 10 },
      ])),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    // Case-insensitive collision
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-case', [
        { fileId: 'f1', relativePath: 'Trip/Photo.jpg', sizeBytes: 10 },
        { fileId: 'f2', relativePath: 'trip/photo.JPG', sizeBytes: 20 },
      ])),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    // Duplicate fileId
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-dup', [
        { fileId: 'f1', relativePath: 'a.txt', sizeBytes: 10 },
        { fileId: 'f1', relativePath: 'b.txt', sizeBytes: 20 },
      ])),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    // Lying totalBytes (client under-reports totalBytes)
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-lie', [
        { fileId: 'f1', relativePath: 'big1.bin', sizeBytes: 1000 },
        { fileId: 'f2', relativePath: 'big2.bin', sizeBytes: 2000 },
      ], 100)),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    // Unsafe transferId
    await expect(
      mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('../escape', [
        { fileId: 'f1', relativePath: 'a.txt', sizeBytes: 10 },
      ])),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    expect(mgr.listTransfers()).toHaveLength(0);
  });

  it('rejects duplicate transferId from a different device with 409 and returns resumeOffsets for same device', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = crypto.randomBytes(1024);
    const offer = makeOffer('t-reoffer', [
      { fileId: 'f1', relativePath: 'doc.bin', sizeBytes: data.length },
    ]);

    await mgr.createOffer('dev-1', 'Tab A9', 'left', offer);
    await expect(mgr.createOffer('dev-2', 'Other', 'right', offer)).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });

    await mgr.acceptTransfer('t-reoffer', destDir, 'keep_both');
    await mgr.writeFileChunk('t-reoffer', 'f1', 0, data.length, bufferToStream(data.subarray(0, 400)));

    const resumedOffer = await mgr.createOffer('dev-1', 'Tab A9', 'left', offer);
    expect(resumedOffer.status).toBe('ACCEPTED');
    expect(resumedOffer.resumeOffsets).toEqual({ f1: 400 });
  });

  it('rejects acceptTransfer with 507 when free space is below totalBytes + 64 MB without creating temp dir or destDir', async () => {
    const targetSubdir = path.join(tmpDir, 'nonexistent-dest');
    const fileSize = 1024;
    const mgr = createManager(async () => fileSize + MIN_FREE_SPACE_MARGIN_BYTES - 1);
    await mgr.init();

    await mgr.createOffer('dev-1', 'Tab A9', 'right', makeOffer('t-space', [
      { fileId: 'f1', relativePath: 'video.mp4', sizeBytes: fileSize },
    ]));

    await expect(
      mgr.acceptTransfer('t-space', targetSubdir, 'keep_both'),
    ).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 507,
    });

    await expect(fs.access(targetSubdir)).rejects.toThrow();
    await expect(
      fs.access(path.join(targetSubdir, '.islandbridge-part-t-space')),
    ).rejects.toThrow();

    // Transfer stays WAITING_DEST so user can pick another drive
    expect(mgr.listTransfers()[0]?.status).toBe('WAITING_DEST');
  });

  it('uses real fs.promises.statfs for getFreeSpace when no custom injector is provided', async () => {
    const mgr = new TransferManager(manifestPath);
    await mgr.init();
    const nonExistentChild = path.join(tmpDir, 'does', 'not', 'exist');
    const bytes = await mgr.getFreeSpace(nonExistentChild);
    expect(bytes).toBeGreaterThan(0);
    await expect(fs.access(nonExistentChild)).rejects.toThrow();
  });

  it('streams multi-file nested folder directly into .islandbridge-part-<tid>, verifies SHA-256, moves to final path, removes temp dir, and emits events', async () => {
    const mgr = createManager();
    await mgr.init();

    const file1 = crypto.randomBytes(4096);
    const file2 = Buffer.from('hello islandbridge nested note 🏖️', 'utf8');
    const file3 = Buffer.alloc(0);

    const offerRes = await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-multi', [
      { fileId: 'f1', relativePath: 'Trip 2026/day1/photo.jpg', sizeBytes: file1.length, mimeType: 'image/jpeg' },
      { fileId: 'f2', relativePath: 'Trip 2026/day2/notes.txt', sizeBytes: file2.length, mimeType: 'text/plain' },
      { fileId: 'f3', relativePath: 'Trip 2026/empty.marker', sizeBytes: file3.length },
    ]));
    expect(offerRes).toEqual({ transferId: 't-multi', status: 'WAITING_DEST' });

    const accepted = await mgr.acceptTransfer('t-multi', destDir, 'keep_both');
    expect(accepted.status).toBe('ACCEPTED');
    expect(accepted.destDir).toBe(path.resolve(destDir));

    const partDir = path.join(destDir, '.islandbridge-part-t-multi');
    const write1 = await mgr.writeFileChunk('t-multi', 'f1', 0, file1.length, bufferToStream(file1, 1024));
    expect(write1).toEqual({ bytesReceived: file1.length });

    // Partial file is on destination drive, final file is not created yet
    const partStat1 = await fs.stat(path.join(partDir, 'Trip 2026', 'day1', 'photo.jpg.part'));
    expect(partStat1.size).toBe(file1.length);
    await expect(fs.access(path.join(destDir, 'Trip 2026', 'day1', 'photo.jpg'))).rejects.toThrow();

    expect(await mgr.getFileStatus('t-multi', 'f1')).toEqual({
      bytesReceived: file1.length,
      sizeBytes: file1.length,
    });
    expect(await mgr.getFileStatus('t-multi', 'missing')).toBeNull();
    expect(await mgr.getFileStatus('missing', 'f1')).toBeNull();

    await mgr.writeFileChunk('t-multi', 'f2', 0, file2.length, bufferToStream(file2));

    const completed = await mgr.completeTransfer('t-multi', {
      files: [
        { fileId: 'f1', sha256: sha256Hex(file1) },
        { fileId: 'f2', sha256: sha256Hex(file2) },
        { fileId: 'f3', sha256: sha256Hex(file3) },
      ],
    });

    expect(completed.status).toBe('COMPLETED');
    expect(completed.bytesReceived).toBe(file1.length + file2.length);

    expect(await fs.readFile(path.join(destDir, 'Trip 2026', 'day1', 'photo.jpg'))).toEqual(file1);
    expect(await fs.readFile(path.join(destDir, 'Trip 2026', 'day2', 'notes.txt'))).toEqual(file2);
    expect(await fs.readFile(path.join(destDir, 'Trip 2026', 'empty.marker'))).toEqual(file3);

    // Temp folder removed
    await expect(fs.access(partDir)).rejects.toThrow();

    expect(events.some((e) => e.type === 'offer')).toBe(true);
    expect(events.some((e) => e.type === 'accepted')).toBe(true);
    expect(events.some((e) => e.type === 'progress')).toBe(true);
    expect(events.some((e) => e.type === 'completed')).toBe(true);
  });

  it('handles overlapping chunk retry safely (0..1024 then 512..2048 -> 2048 bytes, valid SHA-256)', async () => {
    const mgr = createManager();
    await mgr.init();

    const fullData = crypto.randomBytes(2048);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-overlap', [
      { fileId: 'f1', relativePath: 'movie.bin', sizeBytes: fullData.length },
    ]));
    await mgr.acceptTransfer('t-overlap', destDir, 'keep_both');

    // First chunk writes 0..1024
    const res1 = await mgr.writeFileChunk(
      't-overlap',
      'f1',
      0,
      fullData.length,
      bufferToStream(fullData.subarray(0, 1024), 256),
    );
    expect(res1.bytesReceived).toBe(1024);

    // Shorter overlapping retry (0..512) must NOT truncate past 1024
    const resShort = await mgr.writeFileChunk(
      't-overlap',
      'f1',
      0,
      fullData.length,
      bufferToStream(fullData.subarray(0, 512)),
    );
    expect(resShort.bytesReceived).toBe(1024);

    // Overlapping retry (512..2048) simulating dropped ACK must produce exactly 2048 bytes
    const res2 = await mgr.writeFileChunk(
      't-overlap',
      'f1',
      512,
      fullData.length,
      bufferToStream(fullData.subarray(512, 2048), 300),
    );
    expect(res2.bytesReceived).toBe(2048);

    const partPath = path.join(destDir, '.islandbridge-part-t-overlap', 'movie.bin.part');
    expect((await fs.stat(partPath)).size).toBe(2048);

    const completed = await mgr.completeTransfer('t-overlap', {
      files: [{ fileId: 'f1', sha256: sha256Hex(fullData) }],
    });
    expect(completed.status).toBe('COMPLETED');
    const finalBytes = await fs.readFile(path.join(destDir, 'movie.bin'));
    expect(finalBytes.length).toBe(2048);
    expect(finalBytes).toEqual(fullData);
  });

  it('serializes concurrent chunk writes on the same (transferId, fileId)', async () => {
    const mgr = createManager();
    await mgr.init();

    const fullData = crypto.randomBytes(2048);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-conc', [
      { fileId: 'f1', relativePath: 'conc.bin', sizeBytes: fullData.length },
    ]));
    await mgr.acceptTransfer('t-conc', destDir, 'keep_both');

    const p1 = mgr.writeFileChunk(
      't-conc',
      'f1',
      0,
      fullData.length,
      bufferToStream(fullData.subarray(0, 1024), 128),
    );
    const p2 = mgr.writeFileChunk(
      't-conc',
      'f1',
      512,
      fullData.length,
      bufferToStream(fullData.subarray(512, 2048), 128),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.bytesReceived).toBe(1024);
    expect(r2.bytesReceived).toBe(2048);

    const completed = await mgr.completeTransfer('t-conc', {
      files: [{ fileId: 'f1', sha256: sha256Hex(fullData) }],
    });
    expect(completed.status).toBe('COMPLETED');
    expect(await fs.readFile(path.join(destDir, 'conc.bin'))).toEqual(fullData);
  });

  it('rejects offset > currentSize with 409 and rejects oversized chunk with 400 without corrupting .part', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = crypto.randomBytes(1024);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-offset', [
      { fileId: 'f1', relativePath: 'file.bin', sizeBytes: data.length },
    ]));
    await mgr.acceptTransfer('t-offset', destDir, 'keep_both');

    await mgr.writeFileChunk('t-offset', 'f1', 0, data.length, bufferToStream(data.subarray(0, 512)));

    await expect(
      mgr.writeFileChunk('t-offset', 'f1', 600, data.length, bufferToStream(data.subarray(600))),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 409 });

    await expect(
      mgr.writeFileChunk(
        't-offset',
        'f1',
        512,
        data.length,
        bufferToStream(Buffer.alloc(600, 0xaa)),
      ),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });

    const status = await mgr.getFileStatus('t-offset', 'f1');
    expect(status?.bytesReceived).toBe(512);
  });

  it('applies keep_both, skip, and replace conflict policies without silent overwrite', async () => {
    const mgr = createManager();
    await mgr.init();

    const original = Buffer.from('original-file-content');
    const targetPath = path.join(destDir, 'photo.jpg');
    await fs.writeFile(targetPath, original);

    const payload1 = Buffer.from('incoming-keep-both-1');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-kb1', [
      { fileId: 'f1', relativePath: 'photo.jpg', sizeBytes: payload1.length },
    ]));
    await mgr.acceptTransfer('t-kb1', destDir, 'keep_both');
    await mgr.writeFileChunk('t-kb1', 'f1', 0, payload1.length, bufferToStream(payload1));
    const kb1 = await mgr.completeTransfer('t-kb1', {
      files: [{ fileId: 'f1', sha256: sha256Hex(payload1) }],
    });
    expect(kb1.files[0]?.finalPath).toBe(path.join(destDir, 'photo (1).jpg'));
    expect(await fs.readFile(targetPath)).toEqual(original);
    expect(await fs.readFile(path.join(destDir, 'photo (1).jpg'))).toEqual(payload1);

    const payload2 = Buffer.from('incoming-keep-both-2');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-kb2', [
      { fileId: 'f1', relativePath: 'photo.jpg', sizeBytes: payload2.length },
    ]));
    await mgr.acceptTransfer('t-kb2', destDir, 'keep_both');
    await mgr.writeFileChunk('t-kb2', 'f1', 0, payload2.length, bufferToStream(payload2));
    const kb2 = await mgr.completeTransfer('t-kb2', {
      files: [{ fileId: 'f1', sha256: sha256Hex(payload2) }],
    });
    expect(kb2.files[0]?.finalPath).toBe(path.join(destDir, 'photo (2).jpg'));
    expect(await fs.readFile(path.join(destDir, 'photo (2).jpg'))).toEqual(payload2);

    const skipPayload = Buffer.from('incoming-skip');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-skip', [
      { fileId: 'f1', relativePath: 'photo.jpg', sizeBytes: skipPayload.length },
    ]));
    await mgr.acceptTransfer('t-skip', destDir, 'skip');
    await mgr.writeFileChunk('t-skip', 'f1', 0, skipPayload.length, bufferToStream(skipPayload));
    await mgr.completeTransfer('t-skip', {
      files: [{ fileId: 'f1', sha256: sha256Hex(skipPayload) }],
    });
    expect(await fs.readFile(targetPath)).toEqual(original);
    await expect(
      fs.access(path.join(destDir, '.islandbridge-part-t-skip')),
    ).rejects.toThrow();

    const replacePayload = Buffer.from('incoming-replace-content');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-rep', [
      { fileId: 'f1', relativePath: 'photo.jpg', sizeBytes: replacePayload.length },
    ]));
    await mgr.acceptTransfer('t-rep', destDir, 'replace');
    await mgr.writeFileChunk('t-rep', 'f1', 0, replacePayload.length, bufferToStream(replacePayload));
    await mgr.completeTransfer('t-rep', {
      files: [{ fileId: 'f1', sha256: sha256Hex(replacePayload) }],
    });
    expect(await fs.readFile(targetPath)).toEqual(replacePayload);
  });

  it('fails cleanly on SHA-256 mismatch and leaves destination folder untouched', async () => {
    const mgr = createManager();
    await mgr.init();

    const goodFile = Buffer.from('valid-sibling-file');
    const badFile = Buffer.from('corrupt-target-file');
    const wrongHash = '0'.repeat(64);

    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-sha', [
      { fileId: 'f1', relativePath: 'good.txt', sizeBytes: goodFile.length },
      { fileId: 'f2', relativePath: 'bad.txt', sizeBytes: badFile.length },
    ]));
    await mgr.acceptTransfer('t-sha', destDir, 'keep_both');
    await mgr.writeFileChunk('t-sha', 'f1', 0, goodFile.length, bufferToStream(goodFile));
    await mgr.writeFileChunk('t-sha', 'f2', 0, badFile.length, bufferToStream(badFile));

    await expect(
      mgr.completeTransfer('t-sha', {
        files: [
          { fileId: 'f1', sha256: sha256Hex(goodFile) },
          { fileId: 'f2', sha256: wrongHash },
        ],
      }),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 422 });

    const rec = mgr.listTransfers().find((t) => t.id === 't-sha');
    expect(rec?.status).toBe('FAILED');
    await expect(fs.access(path.join(destDir, 'good.txt'))).rejects.toThrow();
    await expect(fs.access(path.join(destDir, 'bad.txt'))).rejects.toThrow();
    expect(events.some((e) => e.type === 'failed' && e.transferId === 't-sha')).toBe(true);
  });

  it('catches ENOSPC mid-stream and marks transfer FAILED with "Out of disk space"', async () => {
    const mgr = createManager();
    await mgr.init();

    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-enospc', [
      { fileId: 'f1', relativePath: 'huge.iso', sizeBytes: 4096 },
    ]));
    await mgr.acceptTransfer('t-enospc', destDir, 'keep_both');

    const failingStream = Readable.from(
      (async function* () {
        yield Buffer.alloc(512, 0x01);
        const err = Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
        throw err;
      })(),
    );

    await expect(
      mgr.writeFileChunk('t-enospc', 'f1', 0, 4096, failingStream),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof TransferError &&
        err.statusCode === 507 &&
        err.message === 'Out of disk space'
      );
    });

    const rec = mgr.listTransfers().find((t) => t.id === 't-enospc');
    expect(rec?.status).toBe('FAILED');
    expect(rec?.error).toBe('Out of disk space');
    expect(
      events.some(
        (e) => e.type === 'failed' && e.transferId === 't-enospc' && e.error === 'Out of disk space',
      ),
    ).toBe(true);
  });

  it('recovers interrupted TRANSFERRING records as PAUSED on init() with bytesReceived verified against .part file size', async () => {
    const mgr = createManager();
    await mgr.init();

    const fullData = crypto.randomBytes(2048);
    await mgr.createOffer('dev-1', 'Tab A9', 'top', makeOffer('t-recover', [
      { fileId: 'f1', relativePath: 'sub/archive.bin', sizeBytes: fullData.length },
    ]));
    await mgr.acceptTransfer('t-recover', destDir, 'keep_both');
    await mgr.writeFileChunk(
      't-recover',
      'f1',
      0,
      fullData.length,
      bufferToStream(fullData.subarray(0, 1024)),
    );

    // Simulate a crash where disk actually flushed only 768 bytes while manifest had 1024
    const partPath = path.join(destDir, '.islandbridge-part-t-recover', 'sub', 'archive.bin.part');
    await fs.truncate(partPath, 768);

    const restarted = createManager();
    await restarted.init();

    const recovered = restarted.listTransfers().find((t) => t.id === 't-recover');
    expect(recovered?.status).toBe('PAUSED');
    expect(recovered?.bytesReceived).toBe(768);
    expect(recovered?.files[0]?.bytesReceived).toBe(768);

    const resumed = await restarted.resumeTransfer('t-recover');
    expect(resumed.status).toBe('TRANSFERRING');

    await restarted.writeFileChunk(
      't-recover',
      'f1',
      768,
      fullData.length,
      bufferToStream(fullData.subarray(768)),
    );
    const done = await restarted.completeTransfer('t-recover', {
      files: [{ fileId: 'f1', sha256: sha256Hex(fullData) }],
    });
    expect(done.status).toBe('COMPLETED');
    expect(await fs.readFile(path.join(destDir, 'sub', 'archive.bin'))).toEqual(fullData);
  });

  it('supports pause, resume, cancel (removes temp dir), and dismiss', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = crypto.randomBytes(1024);
    await mgr.createOffer('dev-1', 'Tab A9', 'bottom', makeOffer('t-life', [
      { fileId: 'f1', relativePath: 'clip.mp4', sizeBytes: data.length },
    ]));
    await mgr.acceptTransfer('t-life', destDir, 'keep_both');
    await mgr.writeFileChunk('t-life', 'f1', 0, data.length, bufferToStream(data.subarray(0, 256)));

    await mgr.pauseTransfer('t-life');
    expect(mgr.listTransfers().find((t) => t.id === 't-life')?.status).toBe('PAUSED');

    // Cannot write while paused
    await expect(
      mgr.writeFileChunk('t-life', 'f1', 256, data.length, bufferToStream(data.subarray(256))),
    ).rejects.toMatchObject({ name: 'TransferError', statusCode: 409 });

    // Cannot dismiss while paused/active
    await expect(mgr.dismissTransfer('t-life')).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });

    const partDir = path.join(destDir, '.islandbridge-part-t-life');
    await expect(fs.access(partDir)).resolves.toBeUndefined();

    await mgr.cancelTransfer('t-life');
    expect(mgr.listTransfers().find((t) => t.id === 't-life')?.status).toBe('CANCELLED');
    await expect(fs.access(partDir)).rejects.toThrow();

    await mgr.dismissTransfer('t-life');
    expect(mgr.listTransfers()).toHaveLength(0);
    expect(events.some((e) => e.type === 'dismissed' && e.transferId === 't-life')).toBe(true);
  });

  it('cancels cleanly while completeTransfer is hashing without corrupting state or overwriting CANCELLED', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = crypto.randomBytes(1024);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-cancel-verify', [
      { fileId: 'f1', relativePath: 'video.bin', sizeBytes: data.length },
    ]));
    await mgr.acceptTransfer('t-cancel-verify', destDir, 'keep_both');
    await mgr.writeFileChunk('t-cancel-verify', 'f1', 0, data.length, bufferToStream(data));

    let resolveStarted!: () => void;
    const hashStreamStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    const fakeReadStream = Object.assign(
      new Readable({
        read() {
          // Intentionally stall until destroyed by cancelTransfer.
        },
      }),
      { path: '', bytesRead: 0, pending: true },
    ) as unknown as fsSync.ReadStream;

    vi.spyOn(fsSync, 'createReadStream').mockImplementationOnce(() => {
      resolveStarted();
      return fakeReadStream;
    });

    const completePromise = mgr.completeTransfer('t-cancel-verify', {
      files: [{ fileId: 'f1', sha256: sha256Hex(data) }],
    });
    const completeAssertion = expect(completePromise).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });

    await hashStreamStarted;
    await mgr.cancelTransfer('t-cancel-verify');
    await completeAssertion;

    const rec = mgr.listTransfers().find((t) => t.id === 't-cancel-verify');
    expect(rec?.status).toBe('CANCELLED');
    await expect(fs.access(path.join(destDir, 'video.bin'))).rejects.toThrow();
    await expect(
      fs.access(path.join(destDir, '.islandbridge-part-t-cancel-verify')),
    ).rejects.toThrow();
    expect(events.some((e) => e.type === 'failed' && e.transferId === 't-cancel-verify')).toBe(false);
    expect(events.some((e) => e.type === 'completed' && e.transfer.id === 't-cancel-verify')).toBe(false);
  });

  it('never resurrects a cancelled transfer when resumeTransfer races with cancelTransfer', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = crypto.randomBytes(1024);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-race-resume', [
      { fileId: 'f1', relativePath: 'doc.bin', sizeBytes: data.length },
    ]));
    await mgr.acceptTransfer('t-race-resume', destDir, 'keep_both');
    await mgr.writeFileChunk('t-race-resume', 'f1', 0, data.length, bufferToStream(data.subarray(0, 256)));
    await mgr.pauseTransfer('t-race-resume');

    const realStat = fs.stat.bind(fs);
    let resolveStatStarted!: () => void;
    let releaseStat!: () => void;
    const statStarted = new Promise<void>((resolve) => {
      resolveStatStarted = resolve;
    });
    const statGate = new Promise<void>((resolve) => {
      releaseStat = resolve;
    });

    vi.spyOn(fs, 'stat').mockImplementationOnce(async (targetPath, opts) => {
      resolveStatStarted();
      await statGate;
      return realStat(targetPath, opts as Parameters<typeof fs.stat>[1]);
    });

    const resumePromise = mgr.resumeTransfer('t-race-resume');
    const resumeAssertion = expect(resumePromise).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });
    await statStarted;

    // Cancel completes while resumeTransfer is awaiting stat on the .part file.
    await mgr.cancelTransfer('t-race-resume');
    releaseStat();
    await resumeAssertion;

    const rec = mgr.listTransfers().find((t) => t.id === 't-race-resume');
    expect(rec?.status).toBe('CANCELLED');
    const cancelledIndex = events.findIndex(
      (e) => e.type === 'status' && e.transferId === 't-race-resume' && e.status === 'CANCELLED',
    );
    expect(cancelledIndex).toBeGreaterThanOrEqual(0);
    const resurrectedAfterCancel = events
      .slice(cancelledIndex + 1)
      .some((e) => e.type === 'status' && e.transferId === 't-race-resume' && e.status !== 'CANCELLED');
    expect(resurrectedAfterCancel).toBe(false);
  });

  it('does not roll back a sibling write TRANSFERRING status when another concurrent save fails', async () => {
    const mgr = createManager();
    await mgr.init();

    const data1 = crypto.randomBytes(256);
    const data2 = crypto.randomBytes(256);
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-rollback', [
      { fileId: 'f1', relativePath: 'a.bin', sizeBytes: data1.length },
      { fileId: 'f2', relativePath: 'b.bin', sizeBytes: data2.length },
    ]));
    await mgr.acceptTransfer('t-rollback', destDir, 'keep_both');

    const realAtomicWrite = atomicFile.atomicWriteFile;
    let firstFileId: 'f1' | 'f2' | null = null;
    let failedSecondOnce = false;
    const writeSpy = vi.spyOn(atomicFile, 'atomicWriteFile').mockImplementation(
      async (filePath, content) => {
        if (!failedSecondOnce && typeof content === 'string') {
          const parsed = JSON.parse(content) as {
            transfers: Array<{
              id: string;
              status: string;
              files: Array<{ fileId: string; status: string }>;
            }>;
          };
          const target = parsed.transfers.find((t) => t.id === 't-rollback');
          const f1Status = target?.files.find((f) => f.fileId === 'f1')?.status;
          const f2Status = target?.files.find((f) => f.fileId === 'f2')?.status;
          if (firstFileId === null) {
            if (f1Status === 'TRANSFERRING' && f2Status === 'ACCEPTED') {
              firstFileId = 'f1';
            } else if (f2Status === 'TRANSFERRING' && f1Status === 'ACCEPTED') {
              firstFileId = 'f2';
            }
          } else if (f1Status === 'TRANSFERRING' && f2Status === 'TRANSFERRING') {
            failedSecondOnce = true;
            throw new Error('simulated transient manifest write failure');
          }
        }
        return realAtomicWrite(filePath, content);
      },
    );

    const [res1, res2] = await Promise.allSettled([
      mgr.writeFileChunk('t-rollback', 'f1', 0, data1.length, bufferToStream(data1)),
      mgr.writeFileChunk('t-rollback', 'f2', 0, data2.length, bufferToStream(data2)),
    ]);

    writeSpy.mockRestore();

    expect(failedSecondOnce).toBe(true);
    expect(firstFileId).not.toBeNull();
    const firstRes = firstFileId === 'f1' ? res1 : res2;
    const secondRes = firstFileId === 'f1' ? res2 : res1;
    const secondFileId = firstFileId === 'f1' ? 'f2' : 'f1';
    expect(firstRes.status).toBe('fulfilled');
    expect(secondRes.status).toBe('rejected');

    const rec = mgr.listTransfers().find((t) => t.id === 't-rollback');
    expect(rec?.status).toBe('TRANSFERRING');
    expect(rec?.files.find((f) => f.fileId === firstFileId)?.status).toBe('TRANSFERRING');
    expect(rec?.files.find((f) => f.fileId === secondFileId)?.status).toBe('ACCEPTED');
  });

  it('destroys stalled upload streams promptly on pauseTransfer and cancelTransfer without setting FAILED', async () => {
    const mgr = createManager();
    await mgr.init();

    await mgr.createOffer('dev-1', 'Tab A9', 'right', makeOffer('t-stalled', [
      { fileId: 'f1', relativePath: 'slow.bin', sizeBytes: 4096 },
    ]));
    await mgr.acceptTransfer('t-stalled', destDir, 'keep_both');

    const makeStalledStream = (chunk: Buffer): Readable => {
      let pushed = false;
      return new Readable({
        read() {
          if (!pushed) {
            pushed = true;
            this.push(chunk);
          }
          // Never push null; simulates a stalled slow upload stream.
        },
      });
    };

    const firstProgress = new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (events.some((e) => e.type === 'progress' && e.transferId === 't-stalled')) {
          clearInterval(check);
          resolve();
        }
      }, 5);
    });

    const upload1 = mgr.writeFileChunk('t-stalled', 'f1', 0, 4096, makeStalledStream(Buffer.alloc(512, 1)));
    const upload1Assertion = expect(upload1).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });
    await firstProgress;
    await mgr.pauseTransfer('t-stalled');
    await upload1Assertion;
    const pausedRec = mgr.listTransfers().find((t) => t.id === 't-stalled');
    expect(pausedRec?.status).toBe('PAUSED');
    expect(pausedRec?.bytesReceived).toBe(512);

    await mgr.resumeTransfer('t-stalled');

    const progressCountBefore = events.filter(
      (e) => e.type === 'progress' && e.transferId === 't-stalled',
    ).length;
    const secondProgress = new Promise<void>((resolve) => {
      const check = setInterval(() => {
        const count = events.filter(
          (e) => e.type === 'progress' && e.transferId === 't-stalled',
        ).length;
        if (count > progressCountBefore) {
          clearInterval(check);
          resolve();
        }
      }, 5);
    });

    // Wait > PROGRESS_THROTTLE_MS so the next chunk emits progress immediately.
    await new Promise((r) => setTimeout(r, 80));
    const upload2 = mgr.writeFileChunk('t-stalled', 'f1', 512, 4096, makeStalledStream(Buffer.alloc(256, 2)));
    const upload2Assertion = expect(upload2).rejects.toMatchObject({
      name: 'TransferError',
      statusCode: 409,
    });
    await secondProgress;
    await mgr.cancelTransfer('t-stalled');
    await upload2Assertion;
    const cancelledRec = mgr.listTransfers().find((t) => t.id === 't-stalled');
    expect(cancelledRec?.status).toBe('CANCELLED');
    expect(events.some((e) => e.type === 'failed' && e.transferId === 't-stalled')).toBe(false);
    await expect(
      fs.access(path.join(destDir, '.islandbridge-part-t-stalled')),
    ).rejects.toThrow();
  });

  it('checks free space before exclusive copy fallback when hardlinks are unsupported', async () => {
    const srcPath = path.join(tmpDir, 'src-fallback.bin');
    const destPath = path.join(destDir, 'dst-fallback.bin');
    const payload = crypto.randomBytes(1024);
    await fs.writeFile(srcPath, payload);

    for (const code of ['ENOTSUP', 'EXDEV', 'EINVAL'] as const) {
      const failingLink = async (): Promise<void> => {
        throw Object.assign(new Error(`hardlink unsupported: ${code}`), { code });
      };

      await expect(
        linkOrExclusiveCopy(srcPath, destPath, {
          fileSize: payload.length,
          getFreeSpaceBytes: async () => payload.length - 1,
          linkFn: failingLink,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof TransferError &&
          err.statusCode === 507 &&
          err.message.includes('replace'),
      );
      await expect(fs.access(destPath)).rejects.toThrow();
    }

    // When sufficient space is available, fallback copies cleanly without overwriting.
    const outcome = await linkOrExclusiveCopy(srcPath, destPath, {
      fileSize: payload.length,
      getFreeSpaceBytes: async () => payload.length,
      linkFn: async () => {
        throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
      },
    });
    expect(outcome).toBe('placed');
    expect(await fs.readFile(destPath)).toEqual(payload);

    // If destination already exists, returns 'exists' without failing 507 even on 0 free bytes.
    const existsOutcome = await linkOrExclusiveCopy(srcPath, destPath, {
      fileSize: payload.length,
      getFreeSpaceBytes: async () => 0,
      linkFn: async () => {
        throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
      },
    });
    expect(existsOutcome).toBe('exists');
  });

  it('rejects pre-existing junction/symlink inside destDir that escapes destDir during write or finalize', async () => {
    const outsideDir = path.join(tmpDir, 'outside-escape');
    await fs.mkdir(outsideDir, { recursive: true });

    const mgr = createManager();
    await mgr.init();

    // Case 1: .islandbridge-part-<id> itself resolves outside destDir (real junction, or realpath spy if sandbox returns EPERM).
    const partJunction = path.join(destDir, '.islandbridge-part-t-junc-part');
    const subJunction = path.join(destDir, 'linked-sub');
    let usedRealJunctions = false;
    let realpathSpy: { mockRestore: () => void } | null = null;
    try {
      await fs.symlink(outsideDir, partJunction, 'junction');
      await fs.symlink(outsideDir, subJunction, 'junction');
      usedRealJunctions = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
        throw error;
      }
      await fs.mkdir(partJunction, { recursive: true });
      await fs.mkdir(subJunction, { recursive: true });
      const realRealpath = fs.realpath.bind(fs);
      const cmpPart = path.resolve(partJunction).toLowerCase();
      const cmpSub = path.resolve(subJunction).toLowerCase();
      realpathSpy = vi.spyOn(fs, 'realpath').mockImplementation(async (targetPath, opts) => {
        const cmpTarget = path.resolve(String(targetPath)).toLowerCase();
        if (cmpTarget === cmpPart || cmpTarget === cmpSub) {
          return realRealpath(outsideDir, opts as Parameters<typeof fs.realpath>[1]);
        }
        return realRealpath(targetPath, opts as Parameters<typeof fs.realpath>[1]);
      });
    }

    try {
      const payload = Buffer.from('escape attempt');
      await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-junc-part', [
        { fileId: 'f1', relativePath: 'evil.txt', sizeBytes: payload.length },
      ]));
      await mgr.acceptTransfer('t-junc-part', destDir, 'keep_both');
      await expect(
        mgr.writeFileChunk('t-junc-part', 'f1', 0, payload.length, bufferToStream(payload)),
      ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });
      await expect(fs.access(path.join(outsideDir, 'evil.txt.part'))).rejects.toThrow();

      // Case 2: nested subdirectory inside destDir resolves outside destDir during finalize.
      await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-junc-final', [
        { fileId: 'f1', relativePath: 'linked-sub/final.txt', sizeBytes: payload.length },
      ]));
      await mgr.acceptTransfer('t-junc-final', destDir, 'keep_both');
      await mgr.writeFileChunk('t-junc-final', 'f1', 0, payload.length, bufferToStream(payload));
      await expect(
        mgr.completeTransfer('t-junc-final', {
          files: [{ fileId: 'f1', sha256: sha256Hex(payload) }],
        }),
      ).rejects.toMatchObject({ name: 'TransferError', statusCode: 400 });
      await expect(fs.access(path.join(outsideDir, 'final.txt'))).rejects.toThrow();
    } finally {
      realpathSpy?.mockRestore();
      if (usedRealJunctions) {
        await fs.unlink(partJunction);
        await fs.unlink(subJunction);
      }
    }
  });

  it('backs up corrupt transfers.json and logs a warning on init()', async () => {
    const corruptRaw = '{not valid json!!!';
    await fs.writeFile(manifestPath, corruptRaw, 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const mgr = createManager();
    await mgr.init();

    expect(mgr.listTransfers()).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const entries = await fs.readdir(tmpDir);
    const backup = entries.find((f) => f.startsWith('transfers.json.corrupt-'));
    expect(backup).toBeDefined();
    expect(await fs.readFile(path.join(tmpDir, backup!), 'utf8')).toBe(corruptRaw);
  });

  it('does not overwrite sha256 when skip encounters an existing file, and persists COMPLETED per file in Phase B', async () => {
    const mgr = createManager();
    await mgr.init();

    const original = Buffer.from('pre-existing-content');
    await fs.writeFile(path.join(destDir, 'existing.txt'), original);

    const incomingSkip = Buffer.from('different-incoming-content');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-skip-sha', [
      { fileId: 'f1', relativePath: 'existing.txt', sizeBytes: incomingSkip.length },
    ]));
    await mgr.acceptTransfer('t-skip-sha', destDir, 'skip');
    await mgr.writeFileChunk('t-skip-sha', 'f1', 0, incomingSkip.length, bufferToStream(incomingSkip));
    const skipped = await mgr.completeTransfer('t-skip-sha', {
      files: [{ fileId: 'f1', sha256: sha256Hex(incomingSkip) }],
    });
    expect(skipped.files[0]?.status).toBe('COMPLETED');
    expect(skipped.files[0]?.sha256).toBeUndefined();
    expect(await fs.readFile(path.join(destDir, 'existing.txt'))).toEqual(original);

    // Multi-file Phase B: verify first file is persisted COMPLETED on disk before final transfer COMPLETED save.
    const f1Data = Buffer.from('phase-b-one');
    const f2Data = Buffer.from('phase-b-two');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-phase-b', [
      { fileId: 'f1', relativePath: 'one.txt', sizeBytes: f1Data.length },
      { fileId: 'f2', relativePath: 'two.txt', sizeBytes: f2Data.length },
    ]));
    await mgr.acceptTransfer('t-phase-b', destDir, 'keep_both');
    await mgr.writeFileChunk('t-phase-b', 'f1', 0, f1Data.length, bufferToStream(f1Data));
    await mgr.writeFileChunk('t-phase-b', 'f2', 0, f2Data.length, bufferToStream(f2Data));

    const realAtomicWrite = atomicFile.atomicWriteFile;
    const snapshots: Array<{ status: string; f1: string; f2: string }> = [];
    const writeSpy = vi
      .spyOn(atomicFile, 'atomicWriteFile')
      .mockImplementation(async (filePath, content) => {
        if (filePath === manifestPath && typeof content === 'string') {
          const parsed = JSON.parse(content) as {
            transfers: Array<{
              id: string;
              status: string;
              files: Array<{ fileId: string; status: string }>;
            }>;
          };
          const rec = parsed.transfers.find((t) => t.id === 't-phase-b');
          if (rec && rec.status === 'VERIFYING') {
            snapshots.push({
              status: rec.status,
              f1: rec.files.find((f) => f.fileId === 'f1')!.status,
              f2: rec.files.find((f) => f.fileId === 'f2')!.status,
            });
          }
        }
        return realAtomicWrite(filePath, content);
      });

    await mgr.completeTransfer('t-phase-b', {
      files: [
        { fileId: 'f1', sha256: sha256Hex(f1Data) },
        { fileId: 'f2', sha256: sha256Hex(f2Data) },
      ],
    });
    writeSpy.mockRestore();

    expect(snapshots).toContainEqual({
      status: 'VERIFYING',
      f1: 'COMPLETED',
      f2: 'TRANSFERRING',
    });
    expect(snapshots).toContainEqual({
      status: 'VERIFYING',
      f1: 'COMPLETED',
      f2: 'COMPLETED',
    });
  });

  it('passes retry options to fs.rm in cancelTransfer', async () => {
    const mgr = createManager();
    await mgr.init();

    const data = Buffer.from('cancel-me');
    await mgr.createOffer('dev-1', 'Tab A9', 'left', makeOffer('t-rm-retry', [
      { fileId: 'f1', relativePath: 'file.bin', sizeBytes: data.length },
    ]));
    await mgr.acceptTransfer('t-rm-retry', destDir, 'keep_both');
    await mgr.writeFileChunk('t-rm-retry', 'f1', 0, data.length, bufferToStream(data));

    const rmSpy = vi.spyOn(fs, 'rm');
    await mgr.cancelTransfer('t-rm-retry');

    expect(rmSpy).toHaveBeenCalledWith(
      path.join(destDir, '.islandbridge-part-t-rm-retry'),
      { recursive: true, force: true, maxRetries: 3, retryDelay: 50 },
    );
  });
});
