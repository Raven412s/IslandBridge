import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = resolve(__dirname, '../src');

const FORBIDDEN_MODULES = [
  /^electron(?:\/|$)/,
  /^node:/,
  /^fs(?:\/|$)/,
  /^path(?:\/|$)/,
  /^crypto(?:\/|$)/,
  /^child_process(?:\/|$)/,
  /^http(?:\/|$)/,
  /^https(?:\/|$)/,
  /^os(?:\/|$)/,
  /^@tauri-apps(?:\/|$)/,
];

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractSpecifiers(code: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(code)) !== null) {
      if (match[1]) {
        specifiers.push(match[1]);
      }
    }
  }
  return specifiers;
}

describe('packages/ui runtime boundary', () => {
  it('contains zero Electron, Node, or Tauri imports inside packages/ui/src', () => {
    expect(existsSync(SRC_DIR)).toBe(true);
    const files = collectSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const spec of extractSpecifiers(source)) {
        if (FORBIDDEN_MODULES.some((re) => re.test(spec))) {
          violations.push(`${relative(SRC_DIR, file)} -> "${spec}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
