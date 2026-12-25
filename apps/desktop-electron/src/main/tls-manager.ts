import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BasicConstraintsExtension,
  cryptoProvider,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  PemConverter,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
} from '@peculiar/x509';
import { atomicWriteFile } from './atomic-file';

export interface TlsIdentity {
  keyPem: string;
  certPem: string;
  fingerprintSha256: string;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function computeFingerprintSha256(certPem: string): string {
  const x509Cert = new crypto.X509Certificate(certPem);
  return x509Cert.fingerprint256.replaceAll(':', '').toLowerCase();
}

function randomSerialHex(): string {
  const bytes = crypto.randomBytes(16);
  // Ensure ASN.1 INTEGER is strictly positive and non-zero.
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  if (bytes[0] === 0) {
    bytes[0] = 0x01;
  }
  return bytes.toString('hex');
}

async function tryReadExisting(
  keyPath: string,
  certPath: string,
): Promise<TlsIdentity | null> {
  let keyPem: string;
  let certPem: string;
  try {
    [keyPem, certPem] = await Promise.all([
      fs.readFile(keyPath, 'utf8'),
      fs.readFile(certPath, 'utf8'),
    ]);
  } catch (error) {
    if (isEnoent(error)) {
      return null;
    }
    throw error;
  }

  const parsedCert = new crypto.X509Certificate(certPem);
  const parsedKey = crypto.createPrivateKey(keyPem);
  if (!parsedCert.checkPrivateKey(parsedKey)) {
    throw new Error('Existing TLS certificate and private key do not match');
  }

  return {
    keyPem,
    certPem,
    fingerprintSha256: parsedCert.fingerprint256.replaceAll(':', '').toLowerCase(),
  };
}

export async function ensureTlsIdentity(tlsDir: string): Promise<TlsIdentity> {
  const keyPath = path.join(tlsDir, 'key.pem');
  const certPath = path.join(tlsDir, 'cert.pem');

  const existing = await tryReadExisting(keyPath, certPath);
  if (existing !== null) {
    return existing;
  }

  const subtleCrypto = crypto.webcrypto;
  cryptoProvider.set(subtleCrypto);

  const keys = await subtleCrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );

  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 10);

  const cert = await X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: randomSerialHex(),
      name: 'CN=IslandBridge',
      notBefore,
      notAfter,
      signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
      keys,
      extensions: [
        new BasicConstraintsExtension(false, undefined, true),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
        new SubjectAlternativeNameExtension([
          { type: 'dns', value: 'localhost' },
          { type: 'ip', value: '127.0.0.1' },
        ]),
      ],
    },
    subtleCrypto,
  );

  const pkcs8 = await subtleCrypto.subtle.exportKey('pkcs8', keys.privateKey);
  const keyPem = `${PemConverter.encode(pkcs8, PemConverter.PrivateKeyTag)}\n`;
  const certPem = `${cert.toString('pem')}\n`;

  await atomicWriteFile(keyPath, keyPem);
  await atomicWriteFile(certPath, certPem);

  return {
    keyPem,
    certPem,
    fingerprintSha256: computeFingerprintSha256(certPem),
  };
}
