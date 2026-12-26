import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { InteractiveRect } from '@islandbridge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCopySafeDragOut } from '../src/main/drag-out';
import { isPointInInteractiveRects } from '../src/main/window-manager';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-dragout-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('isPointInInteractiveRects', () => {
  const singleRect: InteractiveRect[] = [{ x: 100, y: 10, width: 200, height: 48 }];

  it('returns true when point is strictly inside a rect', () => {
    expect(isPointInInteractiveRects(150, 30, singleRect)).toBe(true);
  });

  it('uses inclusive left/top and exclusive right/bottom boundaries', () => {
    expect(isPointInInteractiveRects(100, 10, singleRect)).toBe(true);
    expect(isPointInInteractiveRects(299, 57, singleRect)).toBe(true);
    expect(isPointInInteractiveRects(300, 30, singleRect)).toBe(false);
    expect(isPointInInteractiveRects(150, 58, singleRect)).toBe(false);
  });

  it('returns false when point is outside a rect', () => {
    expect(isPointInInteractiveRects(99, 30, singleRect)).toBe(false);
    expect(isPointInInteractiveRects(150, 9, singleRect)).toBe(false);
    expect(isPointInInteractiveRects(500, 500, singleRect)).toBe(false);
  });

  it('checks multiple rects and ignores gaps between them', () => {
    const rects: InteractiveRect[] = [
      { x: 20, y: 8, width: 120, height: 40 },
      { x: 200, y: 80, width: 320, height: 180 },
    ];
    expect(isPointInInteractiveRects(80, 20, rects)).toBe(true);
    expect(isPointInInteractiveRects(170, 60, rects)).toBe(false);
    expect(isPointInInteractiveRects(420, 200, rects)).toBe(true);
  });

  it('returns false for an empty rect list', () => {
    expect(isPointInInteractiveRects(100, 100, [])).toBe(false);
  });

  it('handles negative coordinates cleanly', () => {
    expect(isPointInInteractiveRects(-1, -1, singleRect)).toBe(false);
    expect(isPointInInteractiveRects(-10, 20, singleRect)).toBe(false);
    expect(isPointInInteractiveRects(-50, -20, [{ x: -100, y: -40, width: 80, height: 40 }])).toBe(
      true,
    );
  });

  it('returns false for non-positive width or height rects', () => {
    expect(isPointInInteractiveRects(10, 10, [{ x: 10, y: 10, width: 0, height: 20 }])).toBe(false);
    expect(isPointInInteractiveRects(10, 10, [{ x: 10, y: 10, width: 20, height: -5 }])).toBe(
      false,
    );
  });
});

describe('startCopySafeDragOut', () => {
  it('rejects empty or whitespace-only file paths without calling startDrag', () => {
    const startDrag = vi.fn();
    expect(startCopySafeDragOut({ startDrag }, '', 'C:\\icon.png')).toMatchObject({
      ok: false,
    });
    expect(startCopySafeDragOut({ startDrag }, '   ', 'C:\\icon.png')).toMatchObject({
      ok: false,
    });
    expect(startDrag).not.toHaveBeenCalled();
  });

  it('rejects missing files without calling startDrag', () => {
    const startDrag = vi.fn();
    const existsFn = vi.fn(() => false);
    const result = startCopySafeDragOut(
      { startDrag },
      'C:\\does-not-exist\\file.txt',
      'C:\\icon.png',
      existsFn,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(existsFn).toHaveBeenCalledWith('C:\\does-not-exist\\file.txt');
    expect(startDrag).not.toHaveBeenCalled();
  });

  it('calls startDrag with exact { file, icon } and leaves file intact on disk', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'sample.txt');
    const iconPath = path.join(dir, 'icon.png');
    const originalContent = 'islandbridge copy-safe drag payload\n';
    await fs.writeFile(filePath, originalContent, 'utf8');
    await fs.writeFile(iconPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const startDrag = vi.fn();
    const result = startCopySafeDragOut({ startDrag }, filePath, iconPath);

    expect(result).toEqual({ ok: true });
    expect(startDrag).toHaveBeenCalledTimes(1);
    expect(startDrag).toHaveBeenCalledWith({ file: filePath, icon: iconPath });

    const contentAfter = await fs.readFile(filePath, 'utf8');
    expect(contentAfter).toBe(originalContent);
  });

  it('catches errors thrown by startDrag and returns { ok: false, error }', () => {
    const startDrag = vi.fn(() => {
      throw new Error('OLE drag failed');
    });
    const result = startCopySafeDragOut(
      { startDrag },
      'C:\\tracked\\photo.jpg',
      'C:\\icon.png',
      () => true,
    );
    expect(result).toEqual({ ok: false, error: 'OLE drag failed' });
  });

  it('catches non-Error thrown values cleanly', () => {
    const startDrag = vi.fn(() => {
      throw 'unexpected failure';
    });
    const result = startCopySafeDragOut(
      { startDrag },
      'C:\\tracked\\photo.jpg',
      'C:\\icon.png',
      () => true,
    );
    expect(result).toEqual({ ok: false, error: 'unexpected failure' });
  });
});
