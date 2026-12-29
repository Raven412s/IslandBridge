import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  type ConfigFile,
  ConfigFileSchema,
  type DeviceEdge,
  DeviceEdgeSchema,
  type DeviceType,
  DeviceTypeSchema,
  type PairedDevice,
  type StoredPairedDevice,
} from '@islandbridge/shared';
import { atomicWriteFile } from './atomic-file';

export interface PublicConfig {
  schemaVersion: number;
  port: number;
  pairedDevices: PairedDevice[];
  favoriteFolders: string[];
  externalNotesFolder: string | null;
  fullscreenHide: boolean;
}

function generatePin(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

function hashToken(token: string): Buffer {
  return crypto.createHash('sha256').update(token, 'utf8').digest();
}

function toPublicDevice(stored: StoredPairedDevice): PairedDevice {
  const pub: PairedDevice = {
    id: stored.id,
    name: stored.name,
    type: stored.type,
    edge: stored.edge,
    pairedAt: stored.pairedAt,
  };
  if (stored.lastSeenAt !== undefined) {
    pub.lastSeenAt = stored.lastSeenAt;
  }
  return pub;
}

function cloneConfig(data: ConfigFile): ConfigFile {
  return {
    schemaVersion: data.schemaVersion,
    port: data.port,
    pairedDevices: data.pairedDevices.map((d) => ({ ...d })),
    favoriteFolders: [...data.favoriteFolders],
    externalNotesFolder: data.externalNotesFolder,
    fullscreenHide: data.fullscreenHide,
  };
}

function preserveNewerLastSeen(
  currentDevices: StoredPairedDevice[],
  nextDevices: StoredPairedDevice[],
): void {
  const lastSeenById = new Map<string, string>();
  for (const device of currentDevices) {
    if (device.lastSeenAt !== undefined) {
      lastSeenById.set(device.id, device.lastSeenAt);
    }
  }
  for (const device of nextDevices) {
    const currentLastSeen = lastSeenById.get(device.id);
    if (
      currentLastSeen !== undefined &&
      (device.lastSeenAt === undefined || currentLastSeen > device.lastSeenAt)
    ) {
      device.lastSeenAt = currentLastSeen;
    }
  }
}

async function readValidConfig(
  filePath: string,
): Promise<{ config: ConfigFile; raw: string } | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const json: unknown = JSON.parse(raw);
    const parsed = ConfigFileSchema.safeParse(json);
    if (!parsed.success) {
      return null;
    }
    return { config: parsed.data, raw };
  } catch {
    return null;
  }
}

export class ConfigStore {
  private readonly configPath: string;
  private readonly backupPath: string;
  private data: ConfigFile;
  private pairingPin: string;
  private saveChain: Promise<void> = Promise.resolve();

  constructor(configPath: string) {
    this.configPath = configPath;
    this.backupPath = `${configPath}.bak`;
    this.data = ConfigFileSchema.parse({});
    this.pairingPin = generatePin();
  }

  async load(): Promise<void> {
    this.pairingPin = generatePin();

    const primary = await readValidConfig(this.configPath);
    if (primary !== null) {
      this.data = primary.config;
      return;
    }

    const backup = await readValidConfig(this.backupPath);
    if (backup !== null) {
      // Restore primary from valid backup without overwriting config.json.bak.
      await atomicWriteFile(
        this.configPath,
        `${JSON.stringify(backup.config, null, 2)}\n`,
      );
      this.data = backup.config;
      return;
    }

    const defaults = ConfigFileSchema.parse({});
    await atomicWriteFile(
      this.configPath,
      `${JSON.stringify(defaults, null, 2)}\n`,
    );
    this.data = defaults;
  }

  getConfig(): PublicConfig {
    return {
      schemaVersion: this.data.schemaVersion,
      port: this.data.port,
      pairedDevices: this.data.pairedDevices.map(toPublicDevice),
      favoriteFolders: [...this.data.favoriteFolders],
      externalNotesFolder: this.data.externalNotesFolder,
      fullscreenHide: this.data.fullscreenHide,
    };
  }

  getPairingPin(): string {
    return this.pairingPin;
  }

  async rotatePairingPin(): Promise<string> {
    let next = generatePin();
    while (next === this.pairingPin) {
      next = generatePin();
    }
    this.pairingPin = next;
    return next;
  }

  async addPairedDevice(
    name: string,
    type: DeviceType,
    edge: DeviceEdge = 'right',
  ): Promise<{ device: PairedDevice; token: string }> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error('Device name must not be empty');
    }
    const validatedType = DeviceTypeSchema.parse(type);
    const validatedEdge = DeviceEdgeSchema.parse(edge);

    return this.mutate((draft) => {
      const token = crypto.randomBytes(32).toString('base64url');
      const nowIso = new Date().toISOString();
      const tokenHash = hashToken(token).toString('hex');
      const existing = draft.pairedDevices.find(
        (d) =>
          d.type === validatedType &&
          d.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      );

      if (existing !== undefined) {
        existing.name = trimmedName;
        existing.pairedAt = nowIso;
        existing.tokenHash = tokenHash;
        return {
          result: { device: toPublicDevice(existing), token },
          changed: true,
        };
      }

      const stored: StoredPairedDevice = {
        id: crypto.randomUUID(),
        name: trimmedName,
        type: validatedType,
        edge: validatedEdge,
        pairedAt: nowIso,
        tokenHash,
      };

      draft.pairedDevices.push(stored);
      return {
        result: { device: toPublicDevice(stored), token },
        changed: true,
      };
    });
  }

  verifyToken(token: string): PairedDevice | null {
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }
    const candidateDigest = hashToken(token);
    let matched: StoredPairedDevice | null = null;

    for (const stored of this.data.pairedDevices) {
      const storedDigest = Buffer.from(stored.tokenHash, 'hex');
      if (
        storedDigest.length === candidateDigest.length &&
        crypto.timingSafeEqual(storedDigest, candidateDigest)
      ) {
        matched = stored;
      }
    }

    if (matched === null) {
      return null;
    }

    matched.lastSeenAt = new Date().toISOString();
    return toPublicDevice(matched);
  }

  async updateDeviceEdge(
    deviceId: string,
    edge: DeviceEdge,
  ): Promise<PairedDevice> {
    const validatedEdge = DeviceEdgeSchema.parse(edge);
    return this.mutate((draft) => {
      const target = draft.pairedDevices.find((d) => d.id === deviceId);
      if (target === undefined) {
        throw new Error(`Paired device not found: ${deviceId}`);
      }
      target.edge = validatedEdge;
      return { result: toPublicDevice(target), changed: true };
    });
  }

  async unpairDevice(deviceId: string): Promise<boolean> {
    return this.mutate((draft) => {
      const index = draft.pairedDevices.findIndex((d) => d.id === deviceId);
      if (index === -1) {
        return { result: false, changed: false };
      }
      draft.pairedDevices.splice(index, 1);
      return { result: true, changed: true };
    });
  }

  async setFavoriteFolders(dirs: string[]): Promise<string[]> {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const dir of dirs) {
      const trimmed = dir.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
    return this.mutate((draft) => {
      draft.favoriteFolders = cleaned;
      return { result: [...draft.favoriteFolders], changed: true };
    });
  }

  async setExternalNotesFolder(dir: string | null): Promise<void> {
    const normalized = dir === null ? null : dir.trim() || null;
    await this.mutate((draft) => {
      draft.externalNotesFolder = normalized;
      return { result: undefined, changed: true };
    });
  }

  async setFullscreenHide(enabled: boolean): Promise<void> {
    const normalized = Boolean(enabled);
    await this.mutate((draft) => {
      draft.fullscreenHide = normalized;
      return { result: undefined, changed: true };
    });
  }

  async setPort(port: number): Promise<void> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RangeError(`Port must be an integer between 1 and 65535, got ${port}`);
    }
    await this.mutate((draft) => {
      draft.port = port;
      return { result: undefined, changed: true };
    });
  }

  private mutate<T>(
    updater: (draft: ConfigFile) => { result: T; changed: boolean },
  ): Promise<T> {
    const next = this.saveChain.then(async () => {
      const draft = cloneConfig(this.data);
      const { result, changed } = updater(draft);
      if (!changed) {
        return result;
      }

      const snapshot = `${JSON.stringify(draft, null, 2)}\n`;
      const existing = await readValidConfig(this.configPath);
      if (existing !== null) {
        await atomicWriteFile(this.backupPath, existing.raw);
      }
      await atomicWriteFile(this.configPath, snapshot);

      preserveNewerLastSeen(this.data.pairedDevices, draft.pairedDevices);
      this.data = draft;
      return result;
    });

    this.saveChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }
}
