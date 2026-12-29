import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureTlsIdentity } from '../src/main/tls-manager';

describe('ensureTlsIdentity', () => {
  let tlsDir: string;

  beforeEach(async () => {
    tlsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'islandbridge-tls-'));
  });

  afterEach(async () => {
    await fs.rm(tlsDir, { recursive: true, force: true });
  });

  it('generates a valid ECDSA P-256 self-signed cert and persists stable identity', async () => {
    const first = await ensureTlsIdentity(tlsDir);

    expect(first.fingerprintSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.fingerprintSha256).not.toContain(':');

    const cert = new crypto.X509Certificate(first.certPem);
    expect(cert.subject).toContain('CN=IslandBridge');
    expect(cert.publicKey.asymmetricKeyType).toBe('ec');
    expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    expect(cert.checkPrivateKey(crypto.createPrivateKey(first.keyPem))).toBe(true);
    expect(cert.subjectAltName).toContain('DNS:localhost');
    expect(cert.subjectAltName).toContain('IP Address:127.0.0.1');

    const expectedFp = cert.fingerprint256.replaceAll(':', '').toLowerCase();
    expect(first.fingerprintSha256).toBe(expectedFp);

    const savedKey = await fs.readFile(path.join(tlsDir, 'key.pem'), 'utf8');
    const savedCert = await fs.readFile(path.join(tlsDir, 'cert.pem'), 'utf8');
    expect(savedKey).toBe(first.keyPem);
    expect(savedCert).toBe(first.certPem);

    const second = await ensureTlsIdentity(tlsDir);
    expect(second.certPem).toBe(first.certPem);
    expect(second.keyPem).toBe(first.keyPem);
    expect(second.fingerprintSha256).toBe(first.fingerprintSha256);
  });
});
