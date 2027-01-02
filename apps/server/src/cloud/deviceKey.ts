import { randomUUID, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows it.
const ED25519_SPKI_PREFIX = 12;

// This Mac's identity on Rodeo cloud and the direct device mesh.
export class DeviceKey {
  private constructor(
    private readonly home: string,
    private readonly file: string,
    private readonly privateKey: KeyObject,
  ) {}

  static load(home: string): DeviceKey {
    const file = join(home, 'device.key');
    try {
      return new DeviceKey(home, file, createPrivateKey(readFileSync(file)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return DeviceKey.create(home, file);
    }
  }

  private static create(home: string, file: string): DeviceKey {
    const { privateKey } = generateKeyPairSync('ed25519');
    const temp = file + '.' + randomUUID();
    writeFileSync(temp, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
    return new DeviceKey(home, file, privateKey);
  }

  get publicKey(): string {
    const der = createPublicKey(this.privateKey).export({ format: 'der', type: 'spki' });
    return 'ed25519:' + der.subarray(ED25519_SPKI_PREFIX).toString('base64');
  }

  sign(message: Buffer): Buffer {
    return sign(null, message, this.privateKey);
  }

  // Only replace a key after the owner explicitly revoked the pairing.
  rotate(): DeviceKey {
    return DeviceKey.create(this.home, this.file);
  }
}
