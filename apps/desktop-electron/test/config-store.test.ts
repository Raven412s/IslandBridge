import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../src/main/config-store';
import { resolveAppPaths } from '../src/main/paths';

describe('ConfigStore & AppPaths', () => {
  let tmpDir: string;
  let configPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-config-'));
    configPath = path.join(tmpDir, 'config.json');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('resolves app paths under an override root', () => {
    const paths = resolveAppPaths(tmpDir);
    expect(paths.root).toBe(tmpDir);
    expect(paths.configPath).toBe(path.join(tmpDir, 'config.json'));
    expect(paths.transfersPath).toBe(path.join(tmpDir, 'transfers.json'));
    expect(paths.tlsDir).toBe(path.join(tmpDir, 'tls'));
    expect(paths.notesInternalDir).toBe(path.join(tmpDir, 'notes-internal'));
  });

  it('persists only tokenHash and never writes plaintext tokens to config.json', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('Pixel 9', 'phone', 'left');
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(device.edge).toBe('left');

    const raw = await fs.readFile(configPath, 'utf8');
    expect(raw).not.toContain(token);
    expect(raw).toContain('tokenHash');

    const parsed = JSON.parse(raw) as { pairedDevices: Array<Record<string, unknown>> };
    expect(parsed.pairedDevices).toHaveLength(1);
    expect(parsed.pairedDevices[0]?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.pairedDevices[0]?.token).toBeUndefined();

    const publicCfg = store.getConfig();
    expect(JSON.stringify(publicCfg)).not.toContain(token);
    expect(JSON.stringify(publicCfg)).not.toContain('tokenHash');
  });

  it('verifies valid bearer tokens and rejects invalid tokens', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('iPad Air', 'tablet', 'top');

    const matched = store.verifyToken(token);
    expect(matched).not.toBeNull();
    expect(matched?.id).toBe(device.id);
    expect(matched?.lastSeenAt).toBeTruthy();

    expect(store.verifyToken(`${token}-wrong`)).toBeNull();
    expect(store.verifyToken('')).toBeNull();
    expect(store.verifyToken('not-a-valid-token')).toBeNull();
  });

  it('generates and rotates a 6-digit pairing PIN', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const initialPin = store.getPairingPin();
    expect(initialPin).toMatch(/^\d{6}$/);

    const rotatedPins = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      const next = await store.rotatePairingPin();
      expect(next).toMatch(/^\d{6}$/);
      rotatedPins.add(next);
    }
    expect(rotatedPins.size).toBeGreaterThanOrEqual(2);
  });

  it('updates device edge from left to right and persists across reload', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('Galaxy S25', 'phone', 'left');
    const updated = await store.updateDeviceEdge(device.id, 'right');
    expect(updated.edge).toBe('right');

    const reloaded = new ConfigStore(configPath);
    await reloaded.load();
    expect(reloaded.getConfig().pairedDevices[0]?.edge).toBe('right');
    expect(reloaded.verifyToken(token)?.edge).toBe('right');
  });

  it('unpairs a device and immediately revokes its token', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('Pixel 8', 'phone', 'bottom');
    expect(store.verifyToken(token)).not.toBeNull();

    expect(await store.unpairDevice(device.id)).toBe(true);
    expect(await store.unpairDevice(device.id)).toBe(false);
    expect(store.verifyToken(token)).toBeNull();
    expect(store.getConfig().pairedDevices).toHaveLength(0);
  });

  it('recovers from config.json.bak when primary config.json is truncated/corrupt', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('Backup Phone', 'phone', 'left');
    // Trigger a second save so config.json.bak contains the saved device.
    await store.setFullscreenHide(true);

    // Simulate a truncated/corrupt primary config file.
    await fs.writeFile(configPath, '{broken', 'utf8');

    const recovered = new ConfigStore(configPath);
    await recovered.load();

    expect(recovered.getConfig().pairedDevices).toHaveLength(1);
    expect(recovered.getConfig().pairedDevices[0]?.id).toBe(device.id);
    expect(recovered.verifyToken(token)).not.toBeNull();

    // Ensure saving after corruption does not destroy a valid backup with "{broken".
    const backupRaw = await fs.readFile(`${configPath}.bak`, 'utf8');
    expect(() => JSON.parse(backupRaw)).not.toThrow();
  });

  it('updates favorite folders, external notes folder, fullscreenHide, and port', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const folders = await store.setFavoriteFolders([
      'C:\\Downloads',
      'C:\\Downloads',
      '  D:\\Media  ',
      '',
    ]);
    expect(folders).toEqual(['C:\\Downloads', 'D:\\Media']);
    await store.setExternalNotesFolder('D:\\Notes');
    await store.setFullscreenHide(true);
    await store.setPort(48000);

    const reloaded = new ConfigStore(configPath);
    await reloaded.load();
    const cfg = reloaded.getConfig();
    expect(cfg.favoriteFolders).toEqual(['C:\\Downloads', 'D:\\Media']);
    expect(cfg.externalNotesFolder).toBe('D:\\Notes');
    expect(cfg.fullscreenHide).toBe(true);
    expect(cfg.port).toBe(48000);
  });

  it('leaves in-memory state unchanged when atomic save fails and does not leak failed writes into later saves', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const { device, token } = await store.addPairedDevice('Stable Phone', 'phone', 'left');
    const beforeSnapshot = store.getConfig();

    // Force atomicWriteFile rename to fail by replacing config.json with a directory.
    await fs.rm(configPath, { force: true });
    await fs.mkdir(configPath);

    await expect(store.addPairedDevice('Ghost Phone', 'phone', 'right')).rejects.toThrow();
    await expect(store.unpairDevice(device.id)).rejects.toThrow();
    await expect(store.updateDeviceEdge(device.id, 'top')).rejects.toThrow();
    await expect(store.setPort(49000)).rejects.toThrow();
    await expect(store.setFavoriteFolders(['C:\\Unsaved'])).rejects.toThrow();
    await expect(store.setExternalNotesFolder('C:\\UnsavedNotes')).rejects.toThrow();
    await expect(store.setFullscreenHide(true)).rejects.toThrow();

    expect(store.getConfig()).toEqual(beforeSnapshot);
    expect(store.verifyToken(token)?.id).toBe(device.id);

    // Clear the obstacle and confirm a subsequent save persists only valid state (no Ghost Phone).
    await fs.rmdir(configPath);
    await store.setPort(48001);

    const reloaded = new ConfigStore(configPath);
    await reloaded.load();
    expect(reloaded.getConfig().port).toBe(48001);
    expect(reloaded.getConfig().pairedDevices).toHaveLength(1);
    expect(reloaded.getConfig().pairedDevices[0]?.id).toBe(device.id);
    expect(reloaded.getConfig().pairedDevices[0]?.edge).toBe('left');
    expect(reloaded.getConfig().favoriteFolders).toEqual([]);
    expect(reloaded.getConfig().externalNotesFolder).toBeNull();
    expect(reloaded.getConfig().fullscreenHide).toBe(false);
    expect(reloaded.verifyToken(token)?.id).toBe(device.id);
  });

  it('replaces duplicate device name/type entries in place and rotates the token', async () => {
    const store = new ConfigStore(configPath);
    await store.load();

    const first = await store.addPairedDevice('Samsung SM-X115', 'tablet', 'left');
    const second = await store.addPairedDevice('samsung sm-x115', 'tablet', 'right');

    expect(store.getConfig().pairedDevices).toHaveLength(1);
    expect(second.device.id).toBe(first.device.id);
    expect(second.device.edge).toBe('left');
    expect(store.verifyToken(first.token)).toBeNull();
    expect(store.verifyToken(second.token)?.id).toBe(first.device.id);

    // A different device type or name still pairs separately.
    await store.addPairedDevice('Pixel 9', 'phone', 'right');
    expect(store.getConfig().pairedDevices).toHaveLength(2);
  });
});
