import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webRoot, '../..');
const outDir = path.join(webRoot, 'public', 'downloads');
const manifestPath = path.join(webRoot, 'lib', 'release-manifest.json');

fs.mkdirSync(outDir, { recursive: true });

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function findNsisInstaller() {
  const nsisDir = path.join(
    repoRoot,
    'apps',
    'desktop-tauri',
    'src-tauri',
    'target',
    'release',
    'bundle',
    'nsis',
  );
  if (!fs.existsSync(nsisDir)) return null;
  const setup = fs
    .readdirSync(nsisDir)
    .filter((f) => f.toLowerCase().endsWith('-setup.exe'))
    .sort()
    .at(-1);
  return setup ? path.join(nsisDir, setup) : null;
}

const artifacts = [];
const candidates = [
  {
    id: 'windows-installer',
    targetName: 'IslandBridge-Setup-x64.exe',
    label: 'Windows Installer (NSIS)',
    platform: 'windows',
    source: findNsisInstaller(),
  },
  {
    id: 'windows-portable',
    targetName: 'IslandBridge-x64.exe',
    label: 'Windows Standalone Binary',
    platform: 'windows',
    source: path.join(
      repoRoot,
      'apps',
      'desktop-tauri',
      'src-tauri',
      'target',
      'release',
      'islandbridge.exe',
    ),
  },
  {
    id: 'android-apk',
    targetName: 'IslandBridge-Android.apk',
    label: 'Android Companion APK',
    platform: 'android',
    source: path.join(
      repoRoot,
      'apps',
      'android',
      'app',
      'build',
      'outputs',
      'apk',
      'debug',
      'app-debug.apk',
    ),
  },
];

for (const item of candidates) {
  if (!item.source || !fs.existsSync(item.source)) {
    console.warn(`[sync-downloads] Missing source for ${item.id}: ${item.source ?? 'none'}`);
    continue;
  }
  const destPath = path.join(outDir, item.targetName);
  fs.copyFileSync(item.source, destPath);
  const stat = fs.statSync(destPath);
  const sha256 = sha256File(destPath);
  artifacts.push({
    id: item.id,
    label: item.label,
    platform: item.platform,
    fileName: item.targetName,
    url: `/downloads/${item.targetName}`,
    bytes: stat.size,
    sizeLabel: formatBytes(stat.size),
    sha256,
    updatedAt: stat.mtime.toISOString(),
  });
  console.log(`[sync-downloads] ${item.targetName}: ${formatBytes(stat.size)} (${sha256.slice(0, 12)}...)`);
}

const manifest = {
  version: '0.1.0',
  generatedAt: new Date().toISOString(),
  artifacts,
};

fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`[sync-downloads] Wrote ${manifestPath} with ${artifacts.length} artifact(s)`);
