import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const RENAME_RETRY_DELAYS_MS = [25, 50, 100] as const;

function isRetryableRenameError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 'EPERM' || code === 'EBUSY';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function atomicWriteFile(
  filePath: string,
  data: string | Uint8Array,
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tmpPath, 'w');
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = null;

    let attempt = 0;
    while (true) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (error) {
        const retryDelay = RENAME_RETRY_DELAYS_MS[attempt];
        if (!isRetryableRenameError(error) || retryDelay === undefined) {
          throw error;
        }
        attempt += 1;
        await delay(retryDelay);
      }
    }
  } catch (error) {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}
