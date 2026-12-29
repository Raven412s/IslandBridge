import crypto from 'node:crypto';
import matter from 'gray-matter';
import {
  type NoteFrontmatter,
  NoteFrontmatterSchema,
  SCHEMA_VERSION,
} from '@islandbridge/shared';

const KNOWN_KEYS = new Set([
  'id',
  'title',
  'createdAt',
  'updatedAt',
  'pinned',
  'schemaVersion',
]);

const DISABLE_JS_ENGINE = (): object => {
  throw new Error('JavaScript frontmatter is disabled for security');
};

const SAFE_MATTER_OPTIONS = {
  engines: {
    javascript: DISABLE_JS_ENGINE,
    js: DISABLE_JS_ENGINE,
  },
};

export interface NoteParseDefaults {
  id?: string;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ParsedNoteFile {
  meta: NoteFrontmatter;
  body: string;
  extraFrontmatter: Record<string, unknown>;
}

function normalizeIsoTimestamp(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

export function deriveTitleFromBody(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const stripped = trimmed.replace(/^#{1,6}\s+/, '').trim();
    if (stripped.length > 0) {
      return stripped.slice(0, 80);
    }
  }
  return '';
}

function extractExtraFrontmatter(data: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!KNOWN_KEYS.has(key) && value !== undefined) {
      extra[key] = value;
    }
  }
  return extra;
}

function sanitizeForYaml(obj: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return clean;
}

export function extractExplicitNoteId(raw: string): string | null {
  const parsed = matter(raw, SAFE_MATTER_OPTIONS);
  const rawId = parsed.data['id'];
  if (typeof rawId === 'string' && rawId.trim().length > 0) {
    return rawId.trim();
  }
  return null;
}

export function parseNoteFile(raw: string, defaults?: NoteParseDefaults): ParsedNoteFile {
  const parsed = matter(raw, SAFE_MATTER_OPTIONS);
  const data = (parsed.data ?? {}) as Record<string, unknown>;
  const body = parsed.content;

  const fallbackNow = new Date().toISOString();
  const id =
    typeof data['id'] === 'string' && data['id'].trim().length > 0
      ? data['id'].trim()
      : defaults?.id ?? crypto.randomUUID();
  const title =
    typeof data['title'] === 'string'
      ? data['title']
      : data['title'] !== undefined && data['title'] !== null
        ? String(data['title'])
        : deriveTitleFromBody(body) || defaults?.title || '';
  const createdAt =
    normalizeIsoTimestamp(data['createdAt']) ?? defaults?.createdAt ?? fallbackNow;
  const updatedAt =
    normalizeIsoTimestamp(data['updatedAt']) ?? defaults?.updatedAt ?? createdAt;
  const pinned = typeof data['pinned'] === 'boolean' ? data['pinned'] : false;
  const schemaVersion =
    typeof data['schemaVersion'] === 'number' &&
    Number.isInteger(data['schemaVersion']) &&
    data['schemaVersion'] > 0
      ? data['schemaVersion']
      : SCHEMA_VERSION;

  const meta = NoteFrontmatterSchema.parse({
    id,
    title,
    createdAt,
    updatedAt,
    pinned,
    schemaVersion,
  });

  return {
    meta,
    body,
    extraFrontmatter: extractExtraFrontmatter(data),
  };
}

export function serializeNoteFile(
  meta: NoteFrontmatter,
  body: string,
  extraFrontmatter: Record<string, unknown> = {},
): string {
  const validated = NoteFrontmatterSchema.parse(meta);
  const merged: Record<string, unknown> = {
    ...sanitizeForYaml(extraFrontmatter),
    id: validated.id,
    title: validated.title,
    createdAt: validated.createdAt,
    updatedAt: validated.updatedAt,
    pinned: validated.pinned,
    schemaVersion: validated.schemaVersion,
  };

  // gray-matter.stringify always appends '\n' even for ''; strip that single extra
  // newline so body round-trips byte-for-byte whether or not it ends with '\n'.
  const rendered = matter.stringify('', merged);
  const header = rendered.endsWith('\n\n') ? rendered.slice(0, -1) : rendered;
  return `${header}${body}`;
}
