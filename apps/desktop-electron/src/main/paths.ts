import os from 'node:os';
import path from 'node:path';

export interface AppPaths {
  root: string;
  configPath: string;
  transfersPath: string;
  tlsDir: string;
  notesInternalDir: string;
}

export function resolveAppPaths(baseOverride?: string): AppPaths {
  const root =
    baseOverride ??
    path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'IslandBridge',
    );

  return {
    root,
    configPath: path.join(root, 'config.json'),
    transfersPath: path.join(root, 'transfers.json'),
    tlsDir: path.join(root, 'tls'),
    notesInternalDir: path.join(root, 'notes-internal'),
  };
}
