import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

export type DeviceKeyAlgorithm = 'ed25519' | 'p256';

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
// ASN.1 SubjectPublicKeyInfo prefix for uncompressed ECDSA P-256 (65 bytes follow).
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');

export const CLASSICAL_SIGNATURE_SIZE = 64;

type ParsedKey =
  | { alg: 'ed25519'; ed25519: KeyObject }
  | { alg: 'p256'; p256: KeyObject };

function decodeCanonicalBase64(b64: string, expectedBytes: number, label: string): Buffer {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== expectedBytes || raw.toString('base64') !== b64) {
    throw Error(`${label} public key must be canonical base64 decoding to ${expectedBytes} bytes.`);
  }
  return raw;
}

function parseEd25519Part(b64: string): KeyObject {
  const raw = decodeCanonicalBase64(b64, 32, 'Ed25519');
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

function parseP256Part(b64: string): KeyObject {
  const raw = decodeCanonicalBase64(b64, 65, 'P-256');
  if (raw[0] !== 0x04) {
    throw Error('P-256 public key must be a 65-byte uncompressed SEC1 point.');
  }
  return createPublicKey({ key: Buffer.concat([P256_SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function parseDevicePublicKey(publicKey: string): ParsedKey {
  if (typeof publicKey !== 'string') {
    throw Error('Device publicKey must be a string.');
  }
  const sep = publicKey.indexOf(':');
  if (sep <= 0) {
    throw Error('Device publicKey must be algorithm-tagged (e.g. "ed25519:...").');
  }
  const alg = publicKey.slice(0, sep);
  const body = publicKey.slice(sep + 1);
  if (!body) throw Error('Device publicKey body is empty.');

  switch (alg) {
    case 'ed25519':
      return { alg, ed25519: parseEd25519Part(body) };
    case 'p256':
      return { alg, p256: parseP256Part(body) };
    default:
      throw Error(`Unsupported device publicKey algorithm "${alg}".`);
  }
}

export function validateDevicePublicKey(publicKey: string): void {
  parseDevicePublicKey(publicKey);
}

// Verifies a signature produced by any supported canonical algorithm-tagged device key.
export function verifyDeviceSignature(publicKey: string, message: Buffer, sig: Buffer): boolean {
  let parsed: ParsedKey;
  try {
    parsed = parseDevicePublicKey(publicKey);
  } catch {
    return false;
  }
  if (sig.length !== CLASSICAL_SIGNATURE_SIZE) return false;
  switch (parsed.alg) {
    case 'ed25519':
      return verify(null, message, parsed.ed25519, sig);
    case 'p256':
      return verify('sha256', message, { key: parsed.p256, dsaEncoding: 'ieee-p1363' }, sig);
  }
}

// Short 43-char SHA-256 base64url fingerprint of a validated canonical device public key.
export function publicKeyFingerprint(publicKey: string): string {
  validateDevicePublicKey(publicKey);
  return createHash('sha256').update(publicKey, 'utf8').digest('base64url');
}

export function formatEd25519PublicKey(publicKey: KeyObject): string {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return 'ed25519:' + der.subarray(ED25519_SPKI_PREFIX.length).toString('base64');
}

export function formatP256PublicKey(publicKey: KeyObject): string {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return 'p256:' + der.subarray(P256_SPKI_PREFIX.length).toString('base64');
}

export function signP256Raw(privateKey: KeyObject, message: Buffer): Buffer {
  return sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' });
}
