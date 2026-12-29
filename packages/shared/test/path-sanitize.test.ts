import { describe, it, expect } from 'vitest';
import {
  sanitizeRelativePath,
  toWindowsRelativePath,
  detectCaseCollision,
  PathValidationError,
} from '../src/path-sanitize';

describe('sanitizeRelativePath', () => {
  it('accepts normal nested paths, unicode, and emoji', () => {
    expect(sanitizeRelativePath('Trip 2026/beach 🏖️/IMG_001.jpg'))
      .toBe('Trip 2026/beach 🏖️/IMG_001.jpg');
    expect(sanitizeRelativePath('sub\\nested\\video.mp4'))
      .toBe('sub/nested/video.mp4');
  });

  it('rejects traversal, absolute paths, drive letters, and empty segments', () => {
    for (const bad of ['', '..', '../secret.txt', 'a/../../b', '/etc/passwd', '\\root\\a', 'C:\\win\\a.txt', 'D:foo.txt', 'a//b', './a.txt']) {
      expect(() => sanitizeRelativePath(bad)).toThrow(PathValidationError);
    }
  });

  it('rejects Windows reserved names, illegal chars, control chars, and trailing dots/spaces', () => {
    for (const bad of ['CON', 'con.txt', 'CON .a.txt', 'dir/nul.jpg', 'nul   .tar.gz', 'COM1/a.txt', 'COM1 .foo.bar', 'LPT9.log', 'a<b>c.txt', 'file?.mp4', 'dir/name .txt', 'dir/name.', 'a\0b.txt']) {
      expect(() => sanitizeRelativePath(bad)).toThrow(PathValidationError);
    }
  });

  it('converts sanitized path to Windows separators', () => {
    expect(toWindowsRelativePath('Trip/day1/a.jpg')).toBe('Trip\\day1\\a.jpg');
  });

  it('detects case-insensitive collisions on Windows', () => {
    expect(detectCaseCollision(['Trip/Photo.jpg', 'trip/photo.JPG', 'other.png']))
      .toEqual(['trip/photo.JPG']);
  });
});
