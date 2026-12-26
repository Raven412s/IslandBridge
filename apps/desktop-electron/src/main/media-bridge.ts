import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import type { MediaCommand, MediaState } from '@islandbridge/shared';

const DEFAULT_RESTART_DELAYS_MS = [1000, 3000, 10000, 30000, 30000];
const STABLE_UPTIME_MS = 30_000;
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const IMAGE_DATA_URL_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*$/i;
const VALID_COMMANDS = new Set<MediaCommand>([
  'play',
  'pause',
  'toggle',
  'next',
  'prev',
  'seek',
]);

const DEFAULT_SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../resources/gsmtc-bridge.ps1',
);

export const IDLE_MEDIA_STATE: MediaState = Object.freeze({
  playing: false,
  title: '',
  artist: '',
  album: '',
  sourceApp: '',
  positionMs: 0,
  durationMs: 0,
  thumbnailDataUrl: null,
  canSeek: false,
  updatedAt: new Date(0).toISOString(),
});

export interface MediaBridgeOptions {
  scriptPath?: string;
  spawnFn?: typeof spawn;
  onState?: (state: MediaState) => void;
  restartDelaysMs?: number[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.round(value));
}

function normalizeThumbnailDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || !IMAGE_DATA_URL_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parseMediaStateLine(rawLine: string): MediaState | null {
  const cleaned = rawLine.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }

  if (!isPlainRecord(parsed) || typeof parsed.playing !== 'boolean') {
    return null;
  }

  const durationMs = normalizeNonNegativeInt(parsed.durationMs);
  const rawPositionMs = normalizeNonNegativeInt(parsed.positionMs);
  const positionMs =
    durationMs > 0 ? Math.min(rawPositionMs, durationMs) : rawPositionMs;

  const updatedAt =
    typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim().length > 0
      ? parsed.updatedAt
      : new Date().toISOString();

  return {
    playing: parsed.playing,
    title: normalizeString(parsed.title),
    artist: normalizeString(parsed.artist),
    album: normalizeString(parsed.album),
    sourceApp: normalizeString(parsed.sourceApp),
    positionMs,
    durationMs,
    thumbnailDataUrl: normalizeThumbnailDataUrl(parsed.thumbnailDataUrl),
    canSeek: typeof parsed.canSeek === 'boolean' ? parsed.canSeek : false,
    updatedAt,
  };
}

export class MediaBridge {
  private readonly scriptPath: string;
  private readonly spawnFn: typeof spawn;
  private readonly onState?: (state: MediaState) => void;
  private readonly restartDelaysMs: number[];

  private child: ChildProcess | null = null;
  private childStartedAt: number | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveCrashes = 0;
  private stopped = false;

  private state: MediaState = IDLE_MEDIA_STATE;
  private utf8Decoder = new StringDecoder('utf8');
  private lineBuffer = '';
  private discardingOversizedLine = false;

  constructor(options: MediaBridgeOptions = {}) {
    this.scriptPath = options.scriptPath ?? DEFAULT_SCRIPT_PATH;
    this.spawnFn = options.spawnFn ?? spawn;
    this.onState = options.onState;
    this.restartDelaysMs = options.restartDelaysMs
      ? [...options.restartDelaysMs]
      : [...DEFAULT_RESTART_DELAYS_MS];
  }

  start(): void {
    this.stopped = false;
    if (this.child !== null || this.restartTimer !== null) {
      return;
    }
    this.spawnChild();
  }

  getState(): MediaState {
    return this.state === IDLE_MEDIA_STATE ? IDLE_MEDIA_STATE : { ...this.state };
  }

  sendCommand(cmd: MediaCommand, positionMs?: number): void {
    if (this.stopped || !VALID_COMMANDS.has(cmd)) {
      return;
    }

    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      return;
    }

    let payload: Record<string, unknown>;
    if (cmd === 'seek') {
      if (typeof positionMs !== 'number' || !Number.isFinite(positionMs)) {
        return;
      }
      payload = { cmd: 'seek', positionMs: Math.max(0, Math.round(positionMs)) };
    } else {
      payload = { cmd };
    }

    try {
      stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
    } catch {
      // Ignore write failures if the sidecar is exiting concurrently.
    }
  }

  stop(): void {
    this.stopped = true;
    this.consecutiveCrashes = 0;
    this.clearRestartTimer();
    this.resetParser();

    const proc = this.child;
    this.child = null;
    this.childStartedAt = null;

    if (proc !== null) {
      try {
        if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
          proc.stdin.write('{"cmd":"quit"}\n', 'utf8');
          proc.stdin.end();
        }
      } catch {
        // Ignore broken pipe while shutting down.
      }

      try {
        proc.kill();
      } catch {
        // Process already exited.
      }
    }

    this.resetToIdle();
  }

  private spawnChild(): void {
    if (this.stopped || this.child !== null) {
      return;
    }

    this.resetParser();

    let proc: ChildProcess;
    try {
      proc = this.spawnFn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          this.scriptPath,
        ],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
    } catch {
      this.handleUnexpectedExit(null);
      return;
    }

    this.child = proc;
    this.childStartedAt = Date.now();

    proc.stdin?.on('error', () => {
      // Swallow EPIPE if sidecar exits while a command write is in flight.
    });

    proc.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.stopped || this.child !== proc) {
        return;
      }
      this.handleStdoutChunk(chunk);
    });

    proc.stdout?.on('error', () => {
      // Ignore stream read errors; exit/error handler manages recovery.
    });

    proc.stderr?.on('error', () => {
      // Ignore stderr stream errors.
    });
    // Drain stderr so PowerShell never blocks on a full pipe buffer.
    proc.stderr?.resume();

    proc.on('error', () => {
      this.handleUnexpectedExit(proc);
    });

    proc.on('exit', () => {
      this.handleUnexpectedExit(proc);
    });
  }

  private handleUnexpectedExit(proc: ChildProcess | null): void {
    if (this.stopped) {
      return;
    }
    if (proc !== null && this.child !== proc) {
      return;
    }

    const startedAt = this.childStartedAt;
    this.child = null;
    this.childStartedAt = null;
    this.resetParser();
    this.resetToIdle();

    if (startedAt !== null && Date.now() - startedAt > STABLE_UPTIME_MS) {
      this.consecutiveCrashes = 0;
    }

    const delayMs = this.restartDelaysMs[this.consecutiveCrashes];
    if (delayMs === undefined) {
      return;
    }

    this.consecutiveCrashes += 1;
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopped) {
        this.spawnChild();
      }
    }, delayMs);
    this.restartTimer.unref?.();
  }

  private handleStdoutChunk(chunk: Buffer | string): void {
    const text =
      typeof chunk === 'string'
        ? chunk
        : this.utf8Decoder.write(chunk);

    let start = 0;
    while (start < text.length) {
      const newlineIndex = text.indexOf('\n', start);
      if (newlineIndex === -1) {
        if (!this.discardingOversizedLine) {
          const remainder = text.slice(start);
          if (this.lineBuffer.length + remainder.length > MAX_LINE_CHARS) {
            this.lineBuffer = '';
            this.discardingOversizedLine = true;
          } else {
            this.lineBuffer += remainder;
          }
        }
        break;
      }

      if (this.discardingOversizedLine) {
        this.discardingOversizedLine = false;
        this.lineBuffer = '';
        start = newlineIndex + 1;
        continue;
      }

      const segment = text.slice(start, newlineIndex);
      start = newlineIndex + 1;

      if (this.lineBuffer.length + segment.length > MAX_LINE_CHARS) {
        this.lineBuffer = '';
        continue;
      }

      const fullLine = this.lineBuffer + segment;
      this.lineBuffer = '';
      this.handleStdoutLine(fullLine);
    }
  }

  private handleStdoutLine(line: string): void {
    const nextState = parseMediaStateLine(line);
    if (nextState === null) {
      return;
    }
    this.state = nextState;
    this.onState?.({ ...nextState });
  }

  private resetToIdle(): void {
    if (this.state === IDLE_MEDIA_STATE) {
      return;
    }
    this.state = IDLE_MEDIA_STATE;
    this.onState?.(IDLE_MEDIA_STATE);
  }

  private resetParser(): void {
    this.utf8Decoder = new StringDecoder('utf8');
    this.lineBuffer = '';
    this.discardingOversizedLine = false;
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }
}
