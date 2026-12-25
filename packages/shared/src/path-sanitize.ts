const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const ILLEGAL_CHARS_RE = /[<>:"|?*\x00-\x1f]/;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const TRAILING_DOT_OR_SPACE_RE = /[ .]$/;

export class PathValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathValidationError';
  }
}

/**
 * Validates and normalizes a relative file path to forward slashes for wire
 * manifests and cross-platform storage, throwing PathValidationError on unsafe
 * or Windows-incompatible segments.
 */
export function sanitizeRelativePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new PathValidationError('Relative path must be a non-empty string');
  }

  if (ILLEGAL_CHARS_RE.test(input)) {
    throw new PathValidationError(`Relative path contains illegal characters: ${input}`);
  }

  if (input.startsWith('/') || input.startsWith('\\')) {
    throw new PathValidationError(`Absolute paths are not allowed: ${input}`);
  }

  if (DRIVE_PREFIX_RE.test(input)) {
    throw new PathValidationError(`Drive-prefixed paths are not allowed: ${input}`);
  }

  const normalized = input.replace(/\\/g, '/');
  const segments = normalized.split('/');

  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new PathValidationError(`Invalid path segment "${segment}" in: ${input}`);
    }

    if (TRAILING_DOT_OR_SPACE_RE.test(segment)) {
      throw new PathValidationError(`Segment cannot end with a dot or space: "${segment}"`);
    }

    // Reject trailing whitespace before the extension (e.g. "dir/name .txt") to avoid ambiguous Windows filenames.
    const lastDot = segment.lastIndexOf('.');
    if (lastDot > 0 && / $/.test(segment.slice(0, lastDot))) {
      throw new PathValidationError(`Segment stem cannot end with a space: "${segment}"`);
    }

    const firstDot = segment.indexOf('.');
    const reservedCandidate = (firstDot === -1 ? segment : segment.slice(0, firstDot)).trimEnd();
    if (WINDOWS_RESERVED_NAME_RE.test(reservedCandidate)) {
      throw new PathValidationError(`Windows reserved device name is not allowed: "${segment}"`);
    }
  }

  return segments.join('/');
}

/** Converts a sanitized forward-slash relative path to Windows backslash separators. */
export function toWindowsRelativePath(sanitizedRel: string): string {
  return sanitizeRelativePath(sanitizedRel).replace(/\//g, '\\');
}

/** Returns paths that collide case-insensitively with an earlier path (Windows NTFS semantics). */
export function detectCaseCollision(paths: string[]): string[] {
  const seen = new Set<string>();
  const collisions: string[] = [];

  for (const entry of paths) {
    const key = entry.toLowerCase();
    if (seen.has(key)) {
      collisions.push(entry);
    } else {
      seen.add(key);
    }
  }

  return collisions;
}
