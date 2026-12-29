import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { MediaState } from '@islandbridge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE_MEDIA_STATE, MediaBridge } from '../src/main/media-bridge';

interface FakeChildProcess extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
  killed: boolean;
}

function createFakeChild(): FakeChildProcess {
  const proc = new EventEmitter() as FakeChildProcess;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = vi.fn(() => {
    proc.killed = true;
    return true;
  });
  return proc;
}

function createFakeSpawn(children: FakeChildProcess[]): {
  spawnFn: typeof spawn;
  spawnSpy: ReturnType<typeof vi.fn>;
} {
  const spawnSpy = vi.fn(() => {
    const child = createFakeChild();
    children.push(child);
    return child as unknown as ChildProcess;
  });
  return { spawnFn: spawnSpy as unknown as typeof spawn, spawnSpy };
}

describe('MediaBridge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts in IDLE_MEDIA_STATE and spawns PowerShell with expected flags', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn, spawnSpy } = createFakeSpawn(children);
    const bridge = new MediaBridge({
      scriptPath: 'C:\\IslandBridge\\gsmtc-bridge.ps1',
      spawnFn,
    });

    expect(bridge.getState()).toEqual(IDLE_MEDIA_STATE);

    bridge.start();
    // Calling start() twice is idempotent.
    bridge.start();

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        'C:\\IslandBridge\\gsmtc-bridge.ps1',
      ],
      expect.objectContaining({
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
    );

    bridge.stop();
  });

  it('parses valid JSON line with Unicode track title and album art data URL', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn } = createFakeSpawn(children);
    const onState = vi.fn<(state: MediaState) => void>();

    const bridge = new MediaBridge({ spawnFn, onState });
    bridge.start();

    const payload: MediaState = {
      playing: true,
      title: 'Gaana — 🎵 Night Drive',
      artist: 'Kavinsky',
      album: 'OutRun',
      sourceApp: 'Spotify.exe',
      positionMs: 12345,
      durationMs: 258000,
      thumbnailDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      canSeek: true,
      updatedAt: '2026-12-26T00:00:01.000Z',
    };

    children[0]!.stdout.write(`${JSON.stringify(payload)}\n`, 'utf8');

    expect(bridge.getState()).toEqual(payload);
    expect(onState).toHaveBeenCalledTimes(1);
    expect(onState).toHaveBeenCalledWith(payload);

    // Returned state must not allow external mutation of internal state.
    const snapshot = bridge.getState();
    snapshot.title = 'mutated';
    expect(bridge.getState().title).toBe('Gaana — 🎵 Night Drive');

    bridge.stop();
  });

  it('handles partial and mid-character split UTF-8 chunks, CRLF, BOM, and batched lines', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn } = createFakeSpawn(children);
    const states: MediaState[] = [];

    const bridge = new MediaBridge({
      spawnFn,
      onState: (state) => states.push(state),
    });
    bridge.start();

    const first = {
      playing: true,
      title: 'Gaana — 🎵 Night Drive',
      artist: 'A',
      album: 'B',
      sourceApp: 'Chrome',
      positionMs: 1000,
      durationMs: 60000,
      thumbnailDataUrl: null,
      canSeek: false,
      updatedAt: '2026-12-26T00:00:02.000Z',
    };
    const second = {
      ...first,
      playing: false,
      positionMs: 2000,
      updatedAt: '2026-12-26T00:00:03.000Z',
    };

    const fullBuf = Buffer.from(
      `\uFEFF${JSON.stringify(first)}\r\n${JSON.stringify(second)}\n`,
      'utf8',
    );
    const emDashOffset = fullBuf.indexOf(Buffer.from('—', 'utf8'));
    const emojiOffset = fullBuf.indexOf(Buffer.from('🎵', 'utf8'));

    expect(emDashOffset).toBeGreaterThan(0);
    expect(emojiOffset).toBeGreaterThan(emDashOffset);

    // Split right through the 3-byte em dash and the 4-byte emoji.
    children[0]!.stdout.write(fullBuf.subarray(0, emDashOffset + 1));
    expect(states).toHaveLength(0);
    children[0]!.stdout.write(fullBuf.subarray(emDashOffset + 1, emojiOffset + 2));
    expect(states).toHaveLength(0);
    children[0]!.stdout.write(fullBuf.subarray(emojiOffset + 2));

    expect(states).toHaveLength(2);
    expect(states[0]?.title).toBe('Gaana — 🎵 Night Drive');
    expect(states[0]?.playing).toBe(true);
    expect(states[1]?.playing).toBe(false);
    expect(states[1]?.positionMs).toBe(2000);
    expect(bridge.getState()).toEqual(second);

    bridge.stop();
  });

  it('sends newline-delimited JSON commands to sidecar stdin', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn } = createFakeSpawn(children);
    const bridge = new MediaBridge({ spawnFn });
    bridge.start();

    let received = '';
    children[0]!.stdin.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8');
    });

    bridge.sendCommand('toggle');
    bridge.sendCommand('seek', 42000);
    bridge.sendCommand('play');
    bridge.sendCommand('pause');
    bridge.sendCommand('next');
    bridge.sendCommand('prev');
    // Invalid seek position should be ignored safely.
    bridge.sendCommand('seek', Number.NaN);
    bridge.sendCommand('seek');

    expect(received).toBe(
      '{"cmd":"toggle"}\n' +
        '{"cmd":"seek","positionMs":42000}\n' +
        '{"cmd":"play"}\n' +
        '{"cmd":"pause"}\n' +
        '{"cmd":"next"}\n' +
        '{"cmd":"prev"}\n',
    );

    bridge.stop();
  });

  it('ignores malformed stdout lines and missing/invalid thumbnailDataUrl without throwing', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn } = createFakeSpawn(children);
    const states: MediaState[] = [];

    const bridge = new MediaBridge({
      spawnFn,
      onState: (state) => states.push(state),
    });
    bridge.start();

    const stdout = children[0]!.stdout;
    stdout.write('not json at all\n');
    stdout.write('{broken\n');
    stdout.write('\n   \r\n');
    stdout.write('null\n');
    stdout.write('[1,2,3]\n');
    stdout.write('{"foo":"bar"}\n');
    stdout.write('{"playing":"yes","title":"bad"}\n');
    expect(states).toHaveLength(0);
    expect(bridge.getState()).toEqual(IDLE_MEDIA_STATE);

    // Valid line with missing thumbnailDataUrl.
    stdout.write(
      JSON.stringify({
        playing: true,
        title: 'No Art Track',
        artist: 'Artist',
        album: 'Album',
        sourceApp: 'vlc.exe',
        positionMs: 5000,
        durationMs: 10000,
        canSeek: true,
        updatedAt: '2026-12-26T00:00:04.000Z',
      }) + '\n',
    );
    expect(states).toHaveLength(1);
    expect(states[0]?.thumbnailDataUrl).toBeNull();
    expect(states[0]?.title).toBe('No Art Track');

    // Invalid thumbnailDataUrl falls back to null; malformed line afterwards leaves state intact.
    stdout.write(
      JSON.stringify({
        playing: true,
        title: 'Bad Art URL',
        artist: 'Artist',
        album: 'Album',
        sourceApp: 'vlc.exe',
        positionMs: 15000, // clamped to durationMs
        durationMs: 10000,
        thumbnailDataUrl: 'javascript:alert(1)',
        canSeek: true,
        updatedAt: '2026-12-26T00:00:05.000Z',
      }) + '\n',
    );
    stdout.write('garbage after valid\n');

    expect(states).toHaveLength(2);
    expect(states[1]?.thumbnailDataUrl).toBeNull();
    expect(states[1]?.positionMs).toBe(10000);
    expect(bridge.getState().title).toBe('Bad Art URL');

    bridge.stop();
  });

  it('resets to IDLE_MEDIA_STATE on unexpected exit and enforces bounded exponential restarts (max 5)', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn, spawnSpy } = createFakeSpawn(children);
    const onState = vi.fn<(state: MediaState) => void>();

    const bridge = new MediaBridge({ spawnFn, onState });
    bridge.start();
    expect(spawnSpy).toHaveBeenCalledTimes(1);

    // Emit playing state on child 0.
    children[0]!.stdout.write(
      JSON.stringify({
        playing: true,
        title: 'Playing Now',
        artist: 'A',
        album: 'B',
        sourceApp: 'Spotify.exe',
        positionMs: 100,
        durationMs: 1000,
        thumbnailDataUrl: null,
        canSeek: true,
        updatedAt: '2026-12-26T00:00:01.000Z',
      }) + '\n',
    );
    expect(bridge.getState().playing).toBe(true);

    const expectedDelays = [1000, 3000, 10000, 30000, 30000];
    for (let i = 0; i < expectedDelays.length; i++) {
      const delay = expectedDelays[i]!;
      children[i]!.emit('exit', 1, null);

      if (i === 0) {
        expect(bridge.getState()).toEqual(IDLE_MEDIA_STATE);
        expect(onState).toHaveBeenLastCalledWith(IDLE_MEDIA_STATE);
      }

      vi.advanceTimersByTime(delay - 1);
      expect(spawnSpy).toHaveBeenCalledTimes(i + 1);

      vi.advanceTimersByTime(1);
      expect(spawnSpy).toHaveBeenCalledTimes(i + 2);
    }

    // 6th consecutive crash stops restarting.
    children[5]!.emit('exit', 1, null);
    vi.advanceTimersByTime(120_000);
    expect(spawnSpy).toHaveBeenCalledTimes(6);

    bridge.stop();
  });

  it('resets crash counter when child stayed alive longer than 30 seconds', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn, spawnSpy } = createFakeSpawn(children);

    const bridge = new MediaBridge({
      spawnFn,
      restartDelaysMs: [1000, 3000],
    });
    bridge.start();

    // Crash 1 -> schedules 1000ms.
    children[0]!.emit('exit', 1, null);
    vi.advanceTimersByTime(1000);
    expect(spawnSpy).toHaveBeenCalledTimes(2);

    // Stay alive > 30s, then crash -> crash counter resets, so delay is 1000ms again (not 3000ms).
    vi.advanceTimersByTime(31_000);
    children[1]!.emit('exit', 1, null);

    vi.advanceTimersByTime(999);
    expect(spawnSpy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(spawnSpy).toHaveBeenCalledTimes(3);

    bridge.stop();
  });

  it('handles spawn error + exit without double-scheduling restart', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn, spawnSpy } = createFakeSpawn(children);

    const bridge = new MediaBridge({
      spawnFn,
      restartDelaysMs: [500, 1500],
    });
    bridge.start();

    children[0]!.emit('error', new Error('ENOENT'));
    children[0]!.emit('exit', null, null);

    vi.advanceTimersByTime(500);
    expect(spawnSpy).toHaveBeenCalledTimes(2);

    bridge.stop();
  });

  it('stop() sends quit, kills child, cancels pending restart timer, and prevents restarts permanently', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn, spawnSpy } = createFakeSpawn(children);

    const bridge = new MediaBridge({
      spawnFn,
      restartDelaysMs: [500, 1000],
    });
    bridge.start();

    let stdinText = '';
    children[0]!.stdin.on('data', (chunk: Buffer) => {
      stdinText += chunk.toString('utf8');
    });

    bridge.stop();
    expect(stdinText).toContain('{"cmd":"quit"}\n');
    expect(children[0]!.kill).toHaveBeenCalledTimes(1);

    // Late exit after stop must not schedule a restart.
    children[0]!.emit('exit', 0, null);
    vi.advanceTimersByTime(60_000);
    expect(spawnSpy).toHaveBeenCalledTimes(1);

    // Also test stop() while a restart timer is pending.
    const children2: FakeChildProcess[] = [];
    const { spawnFn: spawnFn2, spawnSpy: spawnSpy2 } = createFakeSpawn(children2);
    const bridge2 = new MediaBridge({
      spawnFn: spawnFn2,
      restartDelaysMs: [500, 1000],
    });
    bridge2.start();
    children2[0]!.emit('exit', 1, null);
    bridge2.stop();

    vi.advanceTimersByTime(60_000);
    expect(spawnSpy2).toHaveBeenCalledTimes(1);
  });

  it('recovers from an oversized unterminated line and continues parsing subsequent lines', () => {
    const children: FakeChildProcess[] = [];
    const { spawnFn } = createFakeSpawn(children);
    const states: MediaState[] = [];

    const bridge = new MediaBridge({
      spawnFn,
      onState: (state) => states.push(state),
    });
    bridge.start();

    const hugeChunk = Buffer.alloc(9 * 1024 * 1024, 0x61); // 9 MB of 'a'
    children[0]!.stdout.write(hugeChunk);
    children[0]!.stdout.write('\n');
    children[0]!.stdout.write(
      JSON.stringify({
        playing: true,
        title: 'Recovered Track',
        artist: 'Artist',
        album: 'Album',
        sourceApp: 'Spotify.exe',
        positionMs: 10,
        durationMs: 100,
        thumbnailDataUrl: null,
        canSeek: false,
        updatedAt: '2026-12-26T00:00:09.000Z',
      }) + '\n',
    );

    expect(states).toHaveLength(1);
    expect(states[0]?.title).toBe('Recovered Track');

    bridge.stop();
  });

  it('gsmtc-bridge.ps1 parses cleanly in PowerShell 5.1, scans GetSessions() for playing apps, and recognizes Opera', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const scriptPath = path.resolve(import.meta.dirname, '../resources/gsmtc-bridge.ps1');
    const source = await fs.readFile(scriptPath, 'utf8');

    expect(source).toContain('GetSessions()');
    expect(source).toContain('Select-ActiveMediaSession');
    expect(source).toContain('Get-ImageMimeFromBytes');
    expect(source).toContain('ReleaseComObject');
    expect(source).not.toContain('if ($null -ne $winStream) { $winStream.Dispose() }');
    expect(source).toMatch(/opera/i);

    if (process.platform === 'win32') {
      const checkCmd =
        `$tokens = $null; $errors = $null; ` +
        `[void][System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replaceAll("'", "''")}', [ref]$tokens, [ref]$errors); ` +
        `if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }`;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', checkCmd], {
        stdio: 'pipe',
      });
    }
  });
});
