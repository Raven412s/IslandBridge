import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import vm from 'node:vm';
import { PROTOCOL_VERSION } from '@islandbridge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ConfigStore } from '../src/main/config-store';
import { DiscoveryService } from '../src/main/discovery';
import { sanitizeTransferEventForLan } from '../src/main/lan-events';
import { LanServer } from '../src/main/lan-server';
import { ensureTlsIdentity, type TlsIdentity } from '../src/main/tls-manager';
import { TransferManager } from '../src/main/transfer-manager';

interface HttpResult {
  statusCode: number;
  headers: https.RequestOptions['headers'] & Record<string, string | string[] | undefined>;
  body: string;
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function makeWrongPin(validPin: string, offset = 1): string {
  const numeric = (Number.parseInt(validPin, 10) + offset) % 1_000_000;
  return numeric.toString().padStart(6, '0');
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
    if (bodyBuf !== undefined && headers['Content-Length'] === undefined && headers['content-length'] === undefined) {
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

function connectWs(options: {
  url: string;
  ca: string;
  headers?: Record<string, string>;
}): Promise<
  | { kind: 'open'; ws: WebSocket }
  | { kind: 'rejected'; statusCode: number }
  | { kind: 'closed'; code: number }
> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(options.url, {
      ca: options.ca,
      headers: options.headers,
    });

    ws.once('open', () => {
      if (!settled) {
        settled = true;
        resolve({ kind: 'open', ws });
      }
    });

    ws.once('unexpected-response', (_req, res) => {
      if (!settled) {
        settled = true;
        res.resume();
        resolve({ kind: 'rejected', statusCode: res.statusCode ?? 0 });
      }
    });

    ws.once('close', (code) => {
      if (!settled) {
        settled = true;
        resolve({ kind: 'closed', code });
      }
    });

    ws.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

describe('LanServer & DiscoveryService', () => {
  let tmpDir: string;
  let destDir: string;
  let configStore: ConfigStore;
  let transferManager: TransferManager;
  let tlsIdentity: TlsIdentity;
  let server: LanServer;
  let port: number;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-lan-'));
    destDir = path.join(tmpDir, 'dest');
    await fs.mkdir(destDir, { recursive: true });

    configStore = new ConfigStore(path.join(tmpDir, 'config.json'));
    await configStore.load();

    tlsIdentity = await ensureTlsIdentity(path.join(tmpDir, 'tls'));

    transferManager = new TransferManager(
      path.join(tmpDir, 'transfers.json'),
      async () => 10 * 1024 * 1024 * 1024,
    );
    await transferManager.init();

    server = new LanServer({
      configStore,
      transferManager,
      tlsIdentity,
      laptopName: 'Test-Laptop',
    });

    const started = await server.start(0);
    port = started.port;
    expect(port).toBeGreaterThan(0);
    expect(server.getPort()).toBe(port);
    expect(started.fingerprintSha256).toBe(tlsIdentity.fingerprintSha256);
  });

  afterEach(async () => {
    await server.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function pairDevice(deviceName = 'Galaxy Tab A9', deviceType = 'tablet'): Promise<{
    deviceId: string;
    token: string;
    assignedEdge: string;
  }> {
    const res = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: configStore.getPairingPin(),
        deviceName,
        deviceType,
      }),
    });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body) as {
      deviceId: string;
      token: string;
      assignedEdge: string;
    };
  }

  it('POST /api/pair exchanges valid PIN for deviceId, token, assignedEdge, laptopName, protocolVersion', async () => {
    const res = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: configStore.getPairingPin(),
        deviceName: 'Tab A9',
        deviceType: 'tablet',
      }),
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Record<string, unknown>;
    expect(typeof body.deviceId).toBe('string');
    expect(typeof body.token).toBe('string');
    expect((body.token as string).length).toBeGreaterThanOrEqual(32);
    expect(['left', 'right', 'top', 'bottom']).toContain(body.assignedEdge);
    expect(body.laptopName).toBe('Test-Laptop');
    expect(body.protocolVersion).toBe(PROTOCOL_VERSION);

    const statusRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'GET',
      path: '/api/status',
      headers: { Authorization: `Bearer ${body.token as string}` },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(JSON.parse(statusRes.body)).toEqual({
      laptopName: 'Test-Laptop',
      assignedEdge: body.assignedEdge,
      protocolVersion: PROTOCOL_VERSION,
      serverPort: port,
    });
  });

  it('rejects missing or invalid Bearer tokens with 401 on HTTP routes and 401/4401 on WSS /ws', async () => {
    for (const authHeader of [undefined, 'Bearer invalid-token', 'Basic abc']) {
      const headers: Record<string, string> = {};
      if (authHeader !== undefined) {
        headers.Authorization = authHeader;
      }

      const statusRes = await httpsRequest({
        port,
        ca: tlsIdentity.certPem,
        method: 'GET',
        path: '/api/status',
        headers,
      });
      expect(statusRes.statusCode).toBe(401);

      const offerRes = await httpsRequest({
        port,
        ca: tlsIdentity.certPem,
        method: 'POST',
        path: '/api/transfers/offer',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transferId: 'unauth-tx',
          clientCreatedAt: new Date().toISOString(),
          files: [{ fileId: 'f1', relativePath: 'a.txt', sizeBytes: 1, mimeType: 'text/plain' }],
          totalBytes: 1,
        }),
      });
      expect(offerRes.statusCode).toBe(401);
    }

    const noTokenWs = await connectWs({
      url: `wss://127.0.0.1:${port}/ws`,
      ca: tlsIdentity.certPem,
    });
    if (noTokenWs.kind === 'rejected') {
      expect(noTokenWs.statusCode).toBe(401);
    } else if (noTokenWs.kind === 'closed') {
      expect(noTokenWs.code).toBe(4401);
    } else {
      noTokenWs.ws.close();
      expect.unreachable('Expected unauthorized WS connection to be rejected');
    }

    const badTokenWs = await connectWs({
      url: `wss://127.0.0.1:${port}/ws?token=definitely-wrong`,
      ca: tlsIdentity.certPem,
    });
    if (badTokenWs.kind === 'rejected') {
      expect(badTokenWs.statusCode).toBe(401);
    } else if (badTokenWs.kind === 'closed') {
      expect(badTokenWs.code).toBe(4401);
    } else {
      badTokenWs.ws.close();
      expect.unreachable('Expected invalid-token WS connection to be rejected');
    }
  });

  it('rate-limits 5 consecutive failed PIN attempts per remote IP with 429 on the 6th attempt', async () => {
    const validPin = configStore.getPairingPin();

    for (let i = 1; i <= 5; i += 1) {
      const res = await httpsRequest({
        port,
        ca: tlsIdentity.certPem,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: makeWrongPin(validPin, i),
          deviceName: `Intruder ${i}`,
          deviceType: 'phone',
        }),
      });
      expect(res.statusCode).toBe(401);
    }

    // Even with the right PIN, the 6th attempt during the 30s cooldown must be 429.
    const lockedRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: validPin,
        deviceName: 'Valid Attempt While Locked',
        deviceType: 'phone',
      }),
    });
    expect(lockedRes.statusCode).toBe(429);
    const retryAfter = Number.parseInt(String(lockedRes.headers['retry-after'] ?? '0'), 10);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(30);
  });

  it('completes full HTTPS streaming round-trip: offer -> accept -> PUT 2 chunks -> HEAD -> complete', async () => {
    const { token } = await pairDevice();
    const authHeaders = { Authorization: `Bearer ${token}` };

    const chunk1 = Buffer.from('Hello IslandBridge ');
    const chunk2 = Buffer.from('streaming over pinned TLS!');
    const fullContent = Buffer.concat([chunk1, chunk2]);
    const digest = sha256Hex(fullContent);
    const transferId = 'tx-roundtrip-1';
    const fileId = 'file-1';

    const offerRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/transfers/offer',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transferId,
        clientCreatedAt: new Date().toISOString(),
        files: [
          {
            fileId,
            relativePath: 'docs/hello.txt',
            sizeBytes: fullContent.length,
            mimeType: 'text/plain',
            sha256: digest,
          },
        ],
        totalBytes: fullContent.length,
      }),
    });
    expect(offerRes.statusCode).toBe(201);
    expect(JSON.parse(offerRes.body)).toEqual({
      transferId,
      status: 'WAITING_DEST',
    });

    await transferManager.acceptTransfer(transferId, destDir, 'keep_both');

    const put1 = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: {
        ...authHeaders,
        'Content-Range': `bytes 0-${chunk1.length - 1}/${fullContent.length}`,
        'Content-Type': 'application/octet-stream',
      },
      body: chunk1,
    });
    expect(put1.statusCode).toBe(200);
    expect(JSON.parse(put1.body)).toEqual({ bytesReceived: chunk1.length });

    const headRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'HEAD',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: authHeaders,
    });
    expect(headRes.statusCode).toBe(200);
    expect(headRes.headers['x-bytes-received']).toBe(String(chunk1.length));
    expect(headRes.headers['x-file-size']).toBe(String(fullContent.length));
    expect(headRes.body).toBe('');

    const put2 = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: {
        ...authHeaders,
        'Content-Range': `bytes ${chunk1.length}-${fullContent.length - 1}/${fullContent.length}`,
        'Content-Type': 'application/octet-stream',
      },
      body: chunk2,
    });
    expect(put2.statusCode).toBe(200);
    expect(JSON.parse(put2.body)).toEqual({ bytesReceived: fullContent.length });

    const completeRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: `/api/transfers/${transferId}/complete`,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [{ fileId, sha256: digest }],
      }),
    });
    expect(completeRes.statusCode).toBe(200);
    const completed = JSON.parse(completeRes.body) as {
      status: string;
      destDir?: string;
      files: Array<{ finalPath?: string }>;
    };
    expect(completed.status).toBe('COMPLETED');
    expect(completed.destDir).toBeUndefined();
    expect(completed.files[0]?.finalPath).toBeUndefined();

    const saved = await fs.readFile(path.join(destDir, 'docs', 'hello.txt'));
    expect(saved.equals(fullContent)).toBe(true);
  });

  it('supports X-Offset + Content-Length fallback and rejects malformed Content-Range or oversized JSON bodies', async () => {
    const { token } = await pairDevice('Device A', 'phone');
    const other = await pairDevice('Device B', 'phone');
    const authHeaders = { Authorization: `Bearer ${token}` };

    // Oversized JSON body (> 1 MB) returns 413 cleanly.
    const bigBody = JSON.stringify({ pad: 'x'.repeat(1024 * 1024 + 128) });
    const tooBigRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/transfers/offer',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: bigBody,
    });
    expect(tooBigRes.statusCode).toBe(413);

    const payload = Buffer.from('abcdef');
    const transferId = 'tx-xoffset';
    const fileId = 'f1';
    const offerRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/transfers/offer',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transferId,
        clientCreatedAt: new Date().toISOString(),
        files: [{ fileId, relativePath: 'offset.bin', sizeBytes: payload.length, mimeType: 'application/octet-stream' }],
        totalBytes: payload.length,
      }),
    });
    expect(offerRes.statusCode).toBe(201);
    await transferManager.acceptTransfer(transferId, destDir, 'keep_both');

    // Malformed Content-Range is rejected with 400.
    const badRange = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: { ...authHeaders, 'Content-Range': 'bytes bad-range' },
      body: payload,
    });
    expect(badRange.statusCode).toBe(400);

    // Device B cannot inspect or cancel Device A's transfer.
    const crossHead = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'HEAD',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: { Authorization: `Bearer ${other.token}` },
    });
    expect(crossHead.statusCode).toBe(404);

    // Valid X-Offset + Content-Length fallback streams cleanly.
    const putOffset = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: { ...authHeaders, 'X-Offset': '0', 'Content-Length': payload.length },
      body: payload,
    });
    expect(putOffset.statusCode).toBe(200);
    expect(JSON.parse(putOffset.body)).toEqual({ bytesReceived: payload.length });

    // Cancel returns { ok: true }.
    const cancelRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: `/api/transfers/${transferId}/cancel`,
      headers: authHeaders,
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(JSON.parse(cancelRes.body)).toEqual({ ok: true });
  });

  it('returns 201 ACCEPTED with resumeOffsets when re-offering a PAUSED transfer', async () => {
    const { token } = await pairDevice();
    const authHeaders = { Authorization: `Bearer ${token}` };
    const transferId = 'tx-paused-reoffer';
    const fileId = 'f1';
    const payload = Buffer.from('partial-data-bytes');

    const offerBody = JSON.stringify({
      transferId,
      clientCreatedAt: new Date().toISOString(),
      files: [{ fileId, relativePath: 'resume.bin', sizeBytes: payload.length, mimeType: 'application/octet-stream' }],
      totalBytes: payload.length,
    });

    const firstOffer = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/transfers/offer',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: offerBody,
    });
    expect(firstOffer.statusCode).toBe(201);
    await transferManager.acceptTransfer(transferId, destDir, 'keep_both');

    const firstPart = payload.subarray(0, 7);
    const putRes = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'PUT',
      path: `/api/transfers/${transferId}/files/${fileId}`,
      headers: {
        ...authHeaders,
        'Content-Range': `bytes 0-${firstPart.length - 1}/${payload.length}`,
      },
      body: firstPart,
    });
    expect(putRes.statusCode).toBe(200);

    await transferManager.pauseTransfer(transferId);

    const reoffer = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'POST',
      path: '/api/transfers/offer',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: offerBody,
    });
    expect(reoffer.statusCode).toBe(201);
    expect(JSON.parse(reoffer.body)).toEqual({
      transferId,
      status: 'ACCEPTED',
      resumeOffsets: { [fileId]: 7 },
    });
  });

  it('GET /send returns 200 text/html with file input and webkitdirectory', async () => {
    const res = await httpsRequest({
      port,
      ca: tlsIdentity.certPem,
      method: 'GET',
      path: '/send',
    });

    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/html');
    expect(res.body).toContain('type="file"');
    expect(res.body).toContain('webkitdirectory');
    expect(res.body).toContain('createSha256');
    expect(res.body).not.toContain('crypto.subtle.digest');
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(res.body);
    expect(scriptMatch).not.toBeNull();
    expect(() => new vm.Script(scriptMatch![1]!, { filename: 'send-page.js' })).not.toThrow();

    // Verify pure-JS streaming SHA-256 matches Node crypto across boundaries & multi-chunk input.
    const shaBlockMatch = /var SHA256_K = [\s\S]*?\n  \}\n\n  function delayMs/.exec(scriptMatch![1]!);
    expect(shaBlockMatch).not.toBeNull();
    const shaSource = shaBlockMatch![0].replace(/\n\n  function delayMs$/, '');
    const createSha256 = vm.runInNewContext(`${shaSource}\ncreateSha256;`, {
      Uint8Array,
      Uint32Array,
      Math,
    }) as () => { update: (bytes: Uint8Array) => void; digestHex: () => string };

    const samples = [
      Buffer.alloc(0),
      Buffer.from('a'),
      Buffer.from('abc'),
      Buffer.alloc(55, 0x61),
      Buffer.alloc(56, 0x62),
      Buffer.alloc(63, 0x63),
      Buffer.alloc(64, 0x64),
      Buffer.alloc(65, 0x65),
      Buffer.from('hello 🌍 islandbridge'),
      crypto.randomBytes(250 * 1024 + 17),
    ];
    for (const sample of samples) {
      const h = createSha256();
      // Feed in uneven chunks to verify cross-boundary buffering.
      for (let i = 0; i < sample.length; i += 1009) {
        h.update(sample.subarray(i, Math.min(sample.length, i + 1009)));
      }
      const expected = crypto.createHash('sha256').update(sample).digest('hex');
      expect(h.digestHex()).toBe(expected);
    }

    // Verify waitForAcceptance terminates polling and rejects on 401/403/404/409 and missing auth.
    const waitMatch = /function waitForAcceptance[\s\S]*?\n  \}\n\n  async function runTransfer/.exec(
      scriptMatch![1]!,
    );
    expect(waitMatch).not.toBeNull();
    const waitFnSource = waitMatch![0].replace(/\n\n  async function runTransfer$/, '');

    for (const status of [401, 403, 404, 409]) {
      let intervalCb: (() => Promise<void>) | null = null;
      const clearIntervalSpy = vi.fn();
      const closeWsSpy = vi.fn();

      const sandbox = {
        aborted: false,
        auth: { token: 'tok' } as { token: string } | null,
        activeWs: null,
        location: { protocol: 'https:', host: '127.0.0.1:47821' },
        WebSocket: class {
          onmessage: unknown = null;
        },
        closeWs: closeWsSpy,
        setInterval: (cb: () => Promise<void>) => {
          intervalCb = cb;
          return 123;
        },
        clearInterval: clearIntervalSpy,
        apiFetch: async () => {
          if (status === 401) {
            sandbox.auth = null;
            throw new Error('Unauthorized — please pair again.');
          }
          return {
            ok: false,
            status,
            json: async () => ({ error: `Terminal ${status}` }),
          };
        },
        parseError: async (r: { json: () => Promise<{ error: string }> }) => (await r.json()).error,
      };

      const waitForAcceptance = vm.runInNewContext(
        `${waitFnSource}\nwaitForAcceptance;`,
        sandbox,
      ) as (tid: string, payload: unknown) => Promise<unknown>;

      const promise = waitForAcceptance('tx-1', {});
      expect(intervalCb).not.toBeNull();
      await intervalCb!();
      await expect(promise).rejects.toThrow(
        status === 401 ? 'Unauthorized — please pair again.' : `Terminal ${status}`,
      );
      expect(clearIntervalSpy).toHaveBeenCalledWith(123);
      expect(closeWsSpy).toHaveBeenCalled();
    }
  });

  it('prevents concurrent POST /api/pair TOCTOU bypass once 5 failed attempts lock out an IP', async () => {
    const validPin = configStore.getPairingPin();
    const getPinSpy = vi.spyOn(configStore, 'getPairingPin');

    const totalRequests = 10;
    const pending: Array<{
      req: ReturnType<typeof https.request>;
      secondHalf: Buffer;
      result: Promise<HttpResult>;
    }> = [];

    for (let i = 0; i < totalRequests; i += 1) {
      const fullBody = Buffer.from(
        JSON.stringify({
          pin: makeWrongPin(validPin, i + 1),
          deviceName: `Race ${i}`,
          deviceType: 'phone',
        }),
        'utf8',
      );
      const splitAt = Math.floor(fullBody.length / 2);
      const firstHalf = fullBody.subarray(0, splitAt);
      const secondHalf = fullBody.subarray(splitAt);

      let resolveRes!: (value: HttpResult) => void;
      let rejectRes!: (reason: unknown) => void;
      const result = new Promise<HttpResult>((resolve, reject) => {
        resolveRes = resolve;
        rejectRes = reject;
      });

      const req = https.request(
        {
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/pair',
          ca: tlsIdentity.certPem,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': fullBody.length,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolveRes({
              statusCode: res.statusCode ?? 0,
              headers: res.headers as Record<string, string | string[] | undefined>,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('error', rejectRes);
      req.write(firstHalf);
      pending.push({ req, secondHalf, result });
    }

    // Allow all 10 handlers to pass the pre-body check and suspend in readJsonBody.
    await new Promise((resolve) => setTimeout(resolve, 40));

    for (const item of pending) {
      item.req.write(item.secondHalf);
      item.req.end();
    }

    const results = await Promise.all(pending.map((item) => item.result));
    const statuses = results.map((r) => r.statusCode);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(totalRequests - 5);
    expect(getPinSpy).toHaveBeenCalledTimes(5);
  });

  it('flushes complete HTTP/1.1 401 Unauthorized response on unauthenticated WSS /ws upgrade', async () => {
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = tls.connect(
        {
          host: '127.0.0.1',
          port,
          ca: tlsIdentity.certPem,
        },
        () => {
          socket.write(
            `GET /ws HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${port}\r\n` +
              `Upgrade: websocket\r\n` +
              `Connection: Upgrade\r\n` +
              `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
              `Sec-WebSocket-Version: 13\r\n\r\n`,
          );
        },
      );
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });

    expect(rawResponse).toContain('HTTP/1.1 401 Unauthorized');
    expect(rawResponse).toContain('WWW-Authenticate: Bearer');
    const bodyPart = rawResponse.split('\r\n\r\n')[1] ?? '';
    expect(JSON.parse(bodyPart)).toEqual({ error: 'Unauthorized' });
  });

  it('delivers broadcasted transfer events to authenticated WSS /ws clients', async () => {
    const { token } = await pairDevice();

    const byQuery = await connectWs({
      url: `wss://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`,
      ca: tlsIdentity.certPem,
    });
    expect(byQuery.kind).toBe('open');

    const byHeader = await connectWs({
      url: `wss://127.0.0.1:${port}/ws`,
      ca: tlsIdentity.certPem,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(byHeader.kind).toBe('open');

    if (byQuery.kind !== 'open' || byHeader.kind !== 'open') {
      return;
    }

    try {
      const receivedQuery: Array<Record<string, unknown>> = [];
      const receivedHeader: Array<Record<string, unknown>> = [];

      const waitForTwo = (ws: WebSocket, bucket: Array<Record<string, unknown>>): Promise<void> =>
        new Promise((resolve) => {
          ws.on('message', (data) => {
            bucket.push(JSON.parse(String(data)) as Record<string, unknown>);
            if (bucket.length === 2) {
              resolve();
            }
          });
        });

      const p1 = waitForTwo(byQuery.ws, receivedQuery);
      const p2 = waitForTwo(byHeader.ws, receivedHeader);

      server.broadcastEvent({ type: 'transfer:accepted', transferId: 'tx-ws-1' });
      server.broadcastEvent({ type: 'transfer:completed', transferId: 'tx-ws-1' });

      await Promise.all([p1, p2]);

      expect(receivedQuery).toEqual([
        { type: 'transfer:accepted', transferId: 'tx-ws-1' },
        { type: 'transfer:completed', transferId: 'tx-ws-1' },
      ]);
      expect(receivedHeader).toEqual(receivedQuery);
    } finally {
      byQuery.ws.close();
      byHeader.ws.close();
    }
  });

  it('DiscoveryService responds to ISLANDBRIDGE_DISCOVER_V1 UDP beacon', async () => {
    const udpPort = 47899;
    const discovery = new DiscoveryService({ udpPort, enableMdns: false });
    discovery.start({
      port,
      laptopName: 'Test-Laptop',
      fingerprintSha256: tlsIdentity.fingerprintSha256,
    });

    const client = dgram.createSocket('udp4');
    try {
      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('UDP beacon response timed out')), 2000);
        client.once('message', (msg) => {
          clearTimeout(timer);
          resolve(JSON.parse(msg.toString('utf8')) as Record<string, unknown>);
        });
        client.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        const probe = Buffer.from('ISLANDBRIDGE_DISCOVER_V1', 'utf8');
        client.send(probe, udpPort, '127.0.0.1');
      });

      expect(response).toEqual({
        type: 'ISLANDBRIDGE_BEACON_V1',
        laptopName: 'Test-Laptop',
        port,
        fingerprintSha256: tlsIdentity.fingerprintSha256,
        protocolVersion: PROTOCOL_VERSION,
      });
    } finally {
      client.close();
      discovery.stop();
    }
  });

  it('sendEventToDevice isolates WSS events per paired device and strips local paths', async () => {
    const devA = await pairDevice('Device A');
    const devB = await pairDevice('Device B');

    const connA = await connectWs({
      url: `wss://127.0.0.1:${port}/ws?token=${encodeURIComponent(devA.token)}`,
      ca: tlsIdentity.certPem,
    });
    const connB = await connectWs({
      url: `wss://127.0.0.1:${port}/ws?token=${encodeURIComponent(devB.token)}`,
      ca: tlsIdentity.certPem,
    });
    expect(connA.kind).toBe('open');
    expect(connB.kind).toBe('open');
    if (connA.kind !== 'open' || connB.kind !== 'open') {
      return;
    }

    try {
      const receivedA: Array<Record<string, unknown>> = [];
      const receivedB: Array<Record<string, unknown>> = [];
      const gotA = new Promise<void>((resolve) => {
        connA.ws.on('message', (data) => {
          receivedA.push(JSON.parse(String(data)) as Record<string, unknown>);
          resolve();
        });
      });
      connB.ws.on('message', (data) => {
        receivedB.push(JSON.parse(String(data)) as Record<string, unknown>);
      });

      const sanitized = sanitizeTransferEventForLan(
        {
          type: 'accepted',
          transfer: {
            id: 'tx-isolated-1',
            deviceId: devA.deviceId,
            deviceName: 'Device A',
            edge: 'left',
            status: 'ACCEPTED',
            destDir: 'D:\\Secret\\Folder',
            conflictPolicy: 'keep_both',
            files: [
              {
                fileId: 'f1',
                relativePath: 'photo.jpg',
                sizeBytes: 123,
                mimeType: 'image/jpeg',
                bytesReceived: 0,
                status: 'ACCEPTED',
                finalPath: 'D:\\Secret\\Folder\\photo.jpg',
              },
            ],
            totalBytes: 123,
            bytesReceived: 0,
            createdAt: '2026-12-26T00:00:00.000Z',
            updatedAt: '2026-12-26T00:00:00.000Z',
          },
        },
        () => undefined,
      );
      expect(sanitized).not.toBeNull();
      expect(sanitized?.deviceId).toBe(devA.deviceId);
      server.sendEventToDevice(sanitized!.deviceId, sanitized!.payload);

      await gotA;
      await new Promise((r) => setTimeout(r, 80));

      expect(receivedA).toHaveLength(1);
      expect(receivedB).toHaveLength(0);
      const txPayload = receivedA[0]?.transfer as Record<string, unknown>;
      expect(txPayload.destDir).toBeUndefined();
      const filesPayload = txPayload.files as Array<Record<string, unknown>>;
      expect(filesPayload[0]?.finalPath).toBeUndefined();

      expect(
        sanitizeTransferEventForLan({ type: 'dismissed', transferId: 'tx-isolated-1' }, () => devA.deviceId),
      ).toBeNull();

      const closedA = new Promise<number>((resolve) => {
        connA.ws.once('close', (code) => resolve(code));
      });
      server.disconnectDevice(devA.deviceId);
      expect(await closedA).toBeGreaterThan(0);
      expect(connB.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      connA.ws.close();
      connB.ws.close();
    }
  });

  it('invokes onDevicePaired callback with public device info on successful pairing', async () => {
    const paired: string[] = [];
    const customServer = new LanServer({
      configStore,
      transferManager,
      tlsIdentity,
      laptopName: 'Callback-Laptop',
      onDevicePaired: (device) => {
        paired.push(device.id);
      },
    });
    const started = await customServer.start(0);
    try {
      const res = await httpsRequest({
        port: started.port,
        ca: tlsIdentity.certPem,
        method: 'POST',
        path: '/api/pair',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: configStore.getPairingPin(),
          deviceName: 'Tab A9 Callback',
          deviceType: 'tablet',
        }),
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body) as { deviceId: string };
      expect(paired).toEqual([body.deviceId]);
    } finally {
      await customServer.stop();
    }
  });
});
