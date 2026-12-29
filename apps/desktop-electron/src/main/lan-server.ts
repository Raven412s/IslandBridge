import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import os from 'node:os';
import type { Duplex } from 'node:stream';
import {
  type PairedDevice,
  PairRequestSchema,
  PROTOCOL_VERSION,
  TransferCompleteRequestSchema,
  TransferOfferRequestSchema,
} from '@islandbridge/shared';
import type { ZodError } from 'zod';
import { WebSocket, WebSocketServer } from 'ws';
import type { ConfigStore } from './config-store';
import { stripTransferForLan } from './lan-events';
import { renderSendPageHtml } from './send-page';
import type { TlsIdentity } from './tls-manager';
import { TransferError, type TransferManager } from './transfer-manager';

const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_DRAIN_BYTES = 4 * MAX_JSON_BODY_BYTES;
const DRAIN_TIMEOUT_MS = 1500;
const PAIR_MAX_FAILURES = 5;
const PAIR_COOLDOWN_MS = 30_000;
const MAX_RATE_LIMIT_ENTRIES = 1024;

const TRANSFER_FILE_ROUTE_RE = /^\/api\/transfers\/([^/]+)\/files\/([^/]+)$/;
const TRANSFER_COMPLETE_ROUTE_RE = /^\/api\/transfers\/([^/]+)\/complete$/;
const TRANSFER_CANCEL_ROUTE_RE = /^\/api\/transfers\/([^/]+)\/cancel$/;
const CONTENT_RANGE_RE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/;
const CONTENT_RANGE_EMPTY_RE = /^bytes\s+\*\/0$/;
const NON_NEG_INT_RE = /^\d+$/;
const BEARER_RE = /^Bearer\s+(\S+)$/i;

export interface LanServerDeps {
  configStore: ConfigStore;
  transferManager: TransferManager;
  tlsIdentity: TlsIdentity;
  laptopName?: string;
  onDevicePaired?: (device: PairedDevice) => void;
}

interface PairAttemptState {
  failures: number;
  lockedUntil: number;
}

class HttpError extends Error {
  readonly statusCode: number;
  readonly closeConnection: boolean;

  constructor(statusCode: number, message: string, closeConnection = false) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.closeConnection = closeConnection;
  }
}

function normalizeRemoteIp(remoteAddress: string | undefined): string {
  const raw = remoteAddress ?? 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function pinsEqual(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function parseNonNegativeSafeInt(raw: string): number | null {
  if (!NON_NEG_INT_RE.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function getSingleHeader(
  headers: IncomingMessage['headers'],
  name: string,
): string | undefined {
  const value = headers[name];
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && value.length === 1) {
    return value[0];
  }
  return undefined;
}

function formatZodError(error: ZodError): string {
  const first = error.issues[0];
  if (!first) {
    return 'Validation failed';
  }
  const field = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${field}${first.message}`;
}

function safeDecodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'Malformed URL path segment');
  }
}

function parseRequestUrl(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', 'https://localhost');
  } catch {
    throw new HttpError(400, 'Malformed request URL');
  }
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = getSingleHeader(req.headers, 'authorization');
  if (header === undefined) {
    return null;
  }
  const match = BEARER_RE.exec(header.trim());
  return match?.[1] ?? null;
}

function drainRequestStream(req: IncomingMessage): Promise<void> {
  if (req.readableEnded || req.destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let drained = 0;
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', finish);
      req.off('close', finish);
      req.off('error', finish);
      resolve();
    };
    const onData = (chunk: Buffer | string): void => {
      drained += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      if (drained >= MAX_DRAIN_BYTES) {
        finish();
      }
    };
    const timer = setTimeout(finish, DRAIN_TIMEOUT_MS);
    timer.unref();
    req.on('data', onData);
    req.once('end', finish);
    req.once('close', finish);
    req.once('error', finish);
    req.resume();
  });
}

async function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
  closeAfter = false,
): Promise<void> {
  if (res.headersSent || res.writableEnded || res.destroyed) {
    return;
  }
  if (closeAfter && !req.readableEnded && !req.destroyed) {
    // Drain bounded unread bytes before replying with Connection: close so Windows TLS
    // does not emit TCP RST before the client finishes reading the error response.
    await drainRequestStream(req);
  }
  if (res.headersSent || res.writableEnded || res.destroyed) {
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(closeAfter ? { Connection: 'close' } : {}),
    ...(extraHeaders ?? {}),
  };
  res.writeHead(statusCode, headers);
  if (closeAfter && !req.readableEnded && !req.destroyed) {
    res.once('finish', () => {
      if (!req.destroyed) {
        req.destroy();
      }
    });
  }
  res.end(body);
}

function sendEmpty(
  res: ServerResponse,
  statusCode: number,
  extraHeaders?: Record<string, string>,
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) {
    return;
  }
  res.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': '0',
    ...(extraHeaders ?? {}),
  });
  res.end();
}

function sendMethodNotAllowed(
  req: IncomingMessage,
  res: ServerResponse,
  allowed: string,
): Promise<void> {
  return sendJson(req, res, 405, { error: 'Method not allowed' }, { Allow: allowed });
}

function rejectUpgrade(socket: Duplex, statusCode: number, message: string): void {
  if (socket.destroyed) {
    return;
  }
  const body = JSON.stringify({ error: message });
  const statusText = statusCode === 401 ? 'Unauthorized' : statusCode === 404 ? 'Not Found' : 'Bad Request';
  const authHeader = statusCode === 401 ? 'WWW-Authenticate: Bearer\r\n' : '';
  const payload =
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
    `Connection: close\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n` +
    `X-Content-Type-Options: nosniff\r\n` +
    authHeader +
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n` +
    body;
  const destroyTimer = setTimeout(() => {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }, 500);
  destroyTimer.unref();
  socket.once('close', () => {
    clearTimeout(destroyTimer);
  });
  socket.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentLengthHeader = getSingleHeader(req.headers, 'content-length');
  if (contentLengthHeader !== undefined) {
    const declaredLength = parseNonNegativeSafeInt(contentLengthHeader.trim());
    if (declaredLength === null) {
      throw new HttpError(400, 'Invalid Content-Length header', true);
    }
    if (declaredLength > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'Request body exceeds 1 MB limit', true);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, 'Request body exceeds 1 MB limit', true);
    }
    chunks.push(buf);
  }

  if (totalBytes === 0) {
    throw new HttpError(400, 'Request body is required');
  }

  const rawText = Buffer.concat(chunks, totalBytes).toString('utf8');
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

interface ParsedRange {
  offset: number;
  totalSize: number;
}

function parseContentRangeHeader(
  contentRange: string,
  contentLengthHeader: string | undefined,
): ParsedRange {
  const trimmed = contentRange.trim();
  if (CONTENT_RANGE_EMPTY_RE.test(trimmed)) {
    if (contentLengthHeader !== undefined) {
      const len = parseNonNegativeSafeInt(contentLengthHeader.trim());
      if (len !== 0) {
        throw new HttpError(400, 'Content-Length must be 0 for empty Content-Range', true);
      }
    }
    return { offset: 0, totalSize: 0 };
  }

  const match = CONTENT_RANGE_RE.exec(trimmed);
  if (match === null) {
    throw new HttpError(400, 'Invalid Content-Range header', true);
  }

  const start = parseNonNegativeSafeInt(match[1]!);
  const end = parseNonNegativeSafeInt(match[2]!);
  const total = parseNonNegativeSafeInt(match[3]!);
  if (start === null || end === null || total === null) {
    throw new HttpError(400, 'Invalid Content-Range values', true);
  }

  let expectedLength: number;
  if (total === 0) {
    if (start !== 0 || end !== 0) {
      throw new HttpError(400, 'Invalid Content-Range for zero-byte file', true);
    }
    expectedLength = 0;
  } else {
    if (start > end || end >= total) {
      throw new HttpError(400, 'Content-Range bounds are out of range', true);
    }
    expectedLength = end - start + 1;
  }

  if (contentLengthHeader !== undefined) {
    const len = parseNonNegativeSafeInt(contentLengthHeader.trim());
    if (len === null || len !== expectedLength) {
      throw new HttpError(400, 'Content-Length does not match Content-Range', true);
    }
  }

  return { offset: start, totalSize: total };
}

export class LanServer {
  private readonly configStore: ConfigStore;
  private readonly transferManager: TransferManager;
  private readonly tlsIdentity: TlsIdentity;
  private readonly laptopName: string;
  private readonly onDevicePaired?: (device: PairedDevice) => void;
  private readonly pairAttempts = new Map<string, PairAttemptState>();
  private readonly wsClients = new Map<WebSocket, string>();
  private server: https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private boundPort = 0;

  constructor(deps: LanServerDeps) {
    this.configStore = deps.configStore;
    this.transferManager = deps.transferManager;
    this.tlsIdentity = deps.tlsIdentity;
    this.laptopName = deps.laptopName?.trim() || os.hostname() || 'IslandBridge PC';
    this.onDevicePaired = deps.onDevicePaired;
  }

  getPort(): number {
    return this.boundPort;
  }

  broadcastEvent(event: Record<string, unknown>): void {
    if (this.wsClients.size === 0) {
      return;
    }
    const serialized = JSON.stringify(event);
    for (const ws of this.wsClients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(serialized);
        } catch {
          // Ignore send failures on closing sockets.
        }
      }
    }
  }

  sendEventToDevice(deviceId: string, event: Record<string, unknown>): void {
    if (this.wsClients.size === 0) {
      return;
    }
    const serialized = JSON.stringify(event);
    for (const [ws, clientDeviceId] of this.wsClients) {
      if (clientDeviceId !== deviceId || ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      try {
        ws.send(serialized);
      } catch {
        // Ignore send failures on closing sockets.
      }
    }
  }

  disconnectDevice(deviceId: string): void {
    for (const [ws, clientDeviceId] of Array.from(this.wsClients.entries())) {
      if (clientDeviceId !== deviceId) {
        continue;
      }
      this.wsClients.delete(ws);
      try {
        ws.close(1008, 'Device unpaired');
        ws.terminate();
      } catch {
        // Ignore close errors.
      }
    }
  }

  async start(port?: number): Promise<{ port: number; fingerprintSha256: string }> {
    if (this.server !== null) {
      throw new Error('LanServer is already running');
    }

    const listenPort = port !== undefined ? port : this.configStore.getConfig().port;
    const server = https.createServer(
      {
        key: this.tlsIdentity.keyPem,
        cert: this.tlsIdentity.certPem,
      },
      (req, res) => {
        void this.handleRequest(req, res);
      },
    );

    // Disable total request timeout so multi-GB streaming uploads do not abort after 5 minutes.
    server.requestTimeout = 0;
    server.headersTimeout = 60_000;

    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_JSON_BODY_BYTES,
    });
    wss.on('error', () => {
      // Keep HTTP server alive on WebSocket server errors.
    });

    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(listenPort, '0.0.0.0');
    });

    const address = server.address();
    if (address === null || typeof address === 'string') {
      server.close();
      throw new Error('Unable to determine bound LAN server port');
    }

    this.server = server;
    this.wss = wss;
    this.boundPort = address.port;

    return {
      port: this.boundPort,
      fingerprintSha256: this.tlsIdentity.fingerprintSha256,
    };
  }

  async stop(): Promise<void> {
    const server = this.server;
    const wss = this.wss;
    this.server = null;
    this.wss = null;
    this.boundPort = 0;

    for (const ws of Array.from(this.wsClients.keys())) {
      this.wsClients.delete(ws);
      try {
        ws.close(1001, 'Server shutting down');
        ws.terminate();
      } catch {
        // Ignore close errors.
      }
    }

    if (wss !== null) {
      await new Promise<void>((resolve) => {
        try {
          wss.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }

    if (server !== null) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {
      // Prevent unhandled socket errors during abrupt disconnects.
    });

    let url: URL;
    try {
      url = parseRequestUrl(req);
    } catch {
      rejectUpgrade(socket, 400, 'Malformed request URL');
      return;
    }

    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not found');
      return;
    }

    const token = extractBearerToken(req) ?? url.searchParams.get('token');
    const device =
      token === null || token.length === 0 ? null : this.configStore.verifyToken(token);
    if (device === null) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    const wss = this.wss;
    if (wss === null) {
      rejectUpgrade(socket, 503, 'Server unavailable');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      this.wsClients.set(ws, device.id);
      const remove = (): void => {
        this.wsClients.delete(ws);
      };
      ws.on('close', remove);
      ws.on('error', remove);
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.on('error', () => {
      // Prevent unhandled request stream errors on abrupt client disconnects.
    });
    res.on('error', () => {
      // Prevent unhandled response stream errors on abrupt client disconnects.
    });
    try {
      const url = parseRequestUrl(req);
      const method = (req.method ?? 'GET').toUpperCase();
      const pathname = url.pathname;

      if (pathname === '/send') {
        if (method !== 'GET' && method !== 'HEAD') {
          await sendMethodNotAllowed(req, res, 'GET, HEAD');
          return;
        }
        const html = Buffer.from(renderSendPageHtml(), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': String(html.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' wss:; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        res.end(method === 'HEAD' ? undefined : html);
        return;
      }

      if (pathname === '/api/pair') {
        if (method !== 'POST') {
          await sendMethodNotAllowed(req, res, 'POST');
          return;
        }
        await this.handlePair(req, res);
        return;
      }

      if (pathname === '/api/status') {
        if (method !== 'GET') {
          await sendMethodNotAllowed(req, res, 'GET');
          return;
        }
        const device = await this.authenticate(req, res);
        if (device === null) {
          return;
        }
        await sendJson(req, res, 200, {
          laptopName: this.laptopName,
          assignedEdge: device.edge,
          protocolVersion: PROTOCOL_VERSION,
          serverPort: this.boundPort,
        });
        return;
      }

      if (pathname === '/api/transfers/offer') {
        if (method !== 'POST') {
          await sendMethodNotAllowed(req, res, 'POST');
          return;
        }
        const device = await this.authenticate(req, res);
        if (device === null) {
          return;
        }
        const rawBody = await readJsonBody(req);
        const parsed = TransferOfferRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const offerResult = await this.transferManager.createOffer(
          device.id,
          device.name,
          device.edge,
          parsed.data,
        );
        await sendJson(req, res, 201, offerResult);
        return;
      }

      const fileMatch = TRANSFER_FILE_ROUTE_RE.exec(pathname);
      if (fileMatch !== null) {
        if (method !== 'HEAD' && method !== 'PUT') {
          await sendMethodNotAllowed(req, res, 'HEAD, PUT');
          return;
        }
        const device = await this.authenticate(req, res, method === 'PUT');
        if (device === null) {
          return;
        }
        const transferId = safeDecodeParam(fileMatch[1]!);
        const fileId = safeDecodeParam(fileMatch[2]!);
        if (!this.isTransferOwnedBy(transferId, device.id)) {
          if (method === 'HEAD') {
            sendEmpty(res, 404);
          } else {
            await sendJson(req, res, 404, { error: 'Transfer not found' }, undefined, true);
          }
          return;
        }

        if (method === 'HEAD') {
          const status = await this.transferManager.getFileStatus(transferId, fileId);
          if (status === null) {
            sendEmpty(res, 404);
            return;
          }
          sendEmpty(res, 200, {
            'X-Bytes-Received': String(status.bytesReceived),
            'X-File-Size': String(status.sizeBytes),
          });
          return;
        }

        await this.handlePutChunk(req, res, transferId, fileId);
        return;
      }

      const completeMatch = TRANSFER_COMPLETE_ROUTE_RE.exec(pathname);
      if (completeMatch !== null) {
        if (method !== 'POST') {
          await sendMethodNotAllowed(req, res, 'POST');
          return;
        }
        const device = await this.authenticate(req, res);
        if (device === null) {
          return;
        }
        const transferId = safeDecodeParam(completeMatch[1]!);
        if (!this.isTransferOwnedBy(transferId, device.id)) {
          await sendJson(req, res, 404, { error: 'Transfer not found' });
          return;
        }
        const rawBody = await readJsonBody(req);
        const parsed = TransferCompleteRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const record = await this.transferManager.completeTransfer(transferId, parsed.data);
        await sendJson(req, res, 200, stripTransferForLan(record));
        return;
      }

      const cancelMatch = TRANSFER_CANCEL_ROUTE_RE.exec(pathname);
      if (cancelMatch !== null) {
        if (method !== 'POST') {
          await sendMethodNotAllowed(req, res, 'POST');
          return;
        }
        const device = await this.authenticate(req, res);
        if (device === null) {
          return;
        }
        const transferId = safeDecodeParam(cancelMatch[1]!);
        if (!this.isTransferOwnedBy(transferId, device.id)) {
          await sendJson(req, res, 404, { error: 'Transfer not found' });
          return;
        }
        await this.transferManager.cancelTransfer(transferId);
        await sendJson(req, res, 200, { ok: true });
        return;
      }

      await sendJson(req, res, 404, { error: 'Not found' });
    } catch (error) {
      const closeAfter =
        (error instanceof HttpError && error.closeConnection) ||
        (req.method ?? '').toUpperCase() === 'PUT';

      if (error instanceof TransferError) {
        await sendJson(req, res, error.statusCode, { error: error.message }, undefined, closeAfter);
        return;
      }
      if (error instanceof HttpError) {
        await sendJson(req, res, error.statusCode, { error: error.message }, undefined, closeAfter);
        return;
      }
      await sendJson(req, res, 500, { error: 'Internal server error' }, undefined, closeAfter);
    }
  }

  private async authenticate(
    req: IncomingMessage,
    res: ServerResponse,
    closeOnFail = false,
  ): Promise<PairedDevice | null> {
    const token = extractBearerToken(req);
    if (token === null) {
      await sendJson(
        req,
        res,
        401,
        { error: 'Unauthorized' },
        { 'WWW-Authenticate': 'Bearer' },
        closeOnFail,
      );
      return null;
    }
    const device = this.configStore.verifyToken(token);
    if (device === null) {
      await sendJson(
        req,
        res,
        401,
        { error: 'Unauthorized' },
        { 'WWW-Authenticate': 'Bearer' },
        closeOnFail,
      );
      return null;
    }
    return device;
  }

  private isTransferOwnedBy(transferId: string, deviceId: string): boolean {
    const record = this.transferManager.listTransfers().find((t) => t.id === transferId);
    return record !== undefined && record.deviceId === deviceId;
  }

  private pruneRateLimits(now: number): void {
    if (this.pairAttempts.size < MAX_RATE_LIMIT_ENTRIES) {
      return;
    }
    for (const [ip, state] of this.pairAttempts) {
      if (state.lockedUntil > 0 && state.lockedUntil <= now) {
        this.pairAttempts.delete(ip);
      }
    }
  }

  private getPairRetryAfterSeconds(ip: string, now: number): number | null {
    const existing = this.pairAttempts.get(ip);
    if (existing !== undefined && existing.lockedUntil > now) {
      return Math.max(1, Math.ceil((existing.lockedUntil - now) / 1000));
    }
    if (existing !== undefined && existing.lockedUntil > 0 && existing.lockedUntil <= now) {
      this.pairAttempts.delete(ip);
    }
    return null;
  }

  private async handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = normalizeRemoteIp(req.socket.remoteAddress);
    const initialRetryAfter = this.getPairRetryAfterSeconds(ip, Date.now());

    if (initialRetryAfter !== null) {
      await sendJson(
        req,
        res,
        429,
        { error: 'Too many failed pairing attempts. Please try again later.' },
        { 'Retry-After': String(initialRetryAfter) },
        true,
      );
      return;
    }

    const rawBody = await readJsonBody(req);
    const parsed = PairRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HttpError(400, formatZodError(parsed.error));
    }

    const now = Date.now();
    const lockedRetryAfter = this.getPairRetryAfterSeconds(ip, now);
    if (lockedRetryAfter !== null) {
      await sendJson(
        req,
        res,
        429,
        { error: 'Too many failed pairing attempts. Please try again later.' },
        { 'Retry-After': String(lockedRetryAfter) },
        true,
      );
      return;
    }

    if (!pinsEqual(parsed.data.pin, this.configStore.getPairingPin())) {
      this.pruneRateLimits(now);
      const current = this.pairAttempts.get(ip) ?? { failures: 0, lockedUntil: 0 };
      const failures = current.failures + 1;
      if (failures >= PAIR_MAX_FAILURES) {
        this.pairAttempts.set(ip, {
          failures: 0,
          lockedUntil: now + PAIR_COOLDOWN_MS,
        });
      } else {
        this.pairAttempts.set(ip, { failures, lockedUntil: 0 });
      }
      await sendJson(req, res, 401, { error: 'Invalid pairing PIN' });
      return;
    }

    this.pairAttempts.delete(ip);
    const { device, token } = await this.configStore.addPairedDevice(
      parsed.data.deviceName,
      parsed.data.deviceType,
      'right',
    );
    // Revoke any stale WebSocket session if this device re-paired in place.
    this.disconnectDevice(device.id);
    this.onDevicePaired?.(device);

    await sendJson(req, res, 200, {
      deviceId: device.id,
      token,
      assignedEdge: device.edge,
      laptopName: this.laptopName,
      protocolVersion: PROTOCOL_VERSION,
    });
  }

  private async handlePutChunk(
    req: IncomingMessage,
    res: ServerResponse,
    transferId: string,
    fileId: string,
  ): Promise<void> {
    const contentRange = getSingleHeader(req.headers, 'content-range');
    const contentLengthHeader = getSingleHeader(req.headers, 'content-length');

    let offset: number;
    let totalSize: number;

    if (contentRange !== undefined) {
      const parsed = parseContentRangeHeader(contentRange, contentLengthHeader);
      offset = parsed.offset;
      totalSize = parsed.totalSize;
    } else {
      const xOffsetHeader = getSingleHeader(req.headers, 'x-offset');
      if (xOffsetHeader === undefined || contentLengthHeader === undefined) {
        throw new HttpError(
          400,
          'Missing Content-Range or X-Offset/Content-Length headers',
          true,
        );
      }
      const parsedOffset = parseNonNegativeSafeInt(xOffsetHeader.trim());
      const parsedLength = parseNonNegativeSafeInt(contentLengthHeader.trim());
      if (parsedOffset === null || parsedLength === null) {
        throw new HttpError(400, 'Invalid X-Offset or Content-Length header', true);
      }
      const status = await this.transferManager.getFileStatus(transferId, fileId);
      if (status === null) {
        throw new HttpError(404, 'File not found in transfer', true);
      }
      if (parsedOffset + parsedLength > status.sizeBytes) {
        throw new HttpError(400, 'Chunk range exceeds declared file size', true);
      }
      offset = parsedOffset;
      totalSize = status.sizeBytes;
    }

    const result = await this.transferManager.writeFileChunk(
      transferId,
      fileId,
      offset,
      totalSize,
      req,
    );
    await sendJson(req, res, 200, result);
  }
}
