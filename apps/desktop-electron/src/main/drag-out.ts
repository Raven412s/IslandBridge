import fs from 'node:fs';

export interface DragStartTarget {
  startDrag: (opts: { file: string; icon: string }) => void;
}

export interface DragOutResult {
  ok: boolean;
  error?: string;
}

/**
 * Initiates a copy-safe native drag-out via Electron's `webContents.startDrag`.
 *
 * On Windows, Electron's `webContents.startDrag({ file, icon })` creates an OLE
 * data object with copy semantics (`DROPEFFECT_COPY`) and exposes no move/delete
 * callback. IslandBridge never removes or mutates tracked transfer files on drag
 * completion so async drop targets (Explorer, Chrome, Discord) always read intact data.
 */
export function startCopySafeDragOut(
  webContents: DragStartTarget,
  filePath: string,
  iconPath: string,
  existsFn: (p: string) => boolean = (p) => fs.existsSync(p),
): DragOutResult {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    return { ok: false, error: 'File path must not be empty' };
  }

  let exists: boolean;
  try {
    exists = existsFn(filePath);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (!exists) {
    return { ok: false, error: `File does not exist: ${filePath}` };
  }

  try {
    webContents.startDrag({ file: filePath, icon: iconPath });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
