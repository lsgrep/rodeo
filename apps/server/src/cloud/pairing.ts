import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CloudAccount } from './account.js';
import { publicKeyFingerprint, validateDevicePublicKey, verifyDeviceSignature } from './deviceCrypto.js';
import { DeviceKey } from './deviceKey.js';
import type { TrustedDevices } from './trustedDevices.js';

const PAIRING_TTL_MS = 5 * 60_000;
const MAX_ACTIVE_SESSIONS = 4;

export type PairingState = 'waiting' | 'pending_confirm' | 'completed' | 'cancelled' | 'expired';

export type PairingClaim = {
  deviceId: string;
  publicKey: string;
  deviceName: string;
  claimedAt: string;
  confirmCode: string;
  macSignature: string;
};

export type PairingSessionView = {
  sessionId: string;
  state: PairingState;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  expiresAt: string;
  uri?: string;
  claim?: {
    deviceId: string;
    publicKey: string;
    deviceName: string;
    claimedAt: string;
    confirmCode: string;
  };
};

type InternalSession = {
  sessionId: string;
  nonce: string;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  uri: string;
  expiresAtMs: number;
  state: PairingState;
  claim?: PairingClaim;
};

export type ClaimInput = {
  sessionId: string;
  nonce: string;
  deviceId: string;
  publicKey: string;
  deviceName?: string;
  signature: string;
};

// Canonical transcript signed by the phone's device key (e.g. p256+mldsa65) to prove
// possession of both the QR nonce + Mac key fingerprint and its own device key.
export function pairingClaimMessage(fields: {
  macId: string;
  macKeyFingerprint: string;
  sessionId: string;
  nonce: string;
  deviceId: string;
  publicKey: string;
  deviceName: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-pair-v2:claim',
      fields.macId,
      fields.macKeyFingerprint,
      fields.sessionId,
      fields.nonce,
      fields.deviceId,
      fields.publicKey,
      fields.deviceName,
    ].join('\n'),
    'utf8',
  );
}

// Canonical receipt signed by this Mac's hybrid PQ DeviceKey so the phone can verify
// that the remote host actually holds the private key matching the QR fingerprint.
export function pairingReceiptMessage(fields: {
  macId: string;
  macKeyFingerprint: string;
  sessionId: string;
  nonce: string;
  deviceId: string;
  publicKey: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-pair-v2:receipt',
      fields.macId,
      fields.macKeyFingerprint,
      fields.sessionId,
      fields.nonce,
      fields.deviceId,
      fields.publicKey,
    ].join('\n'),
    'utf8',
  );
}

// 6-digit Short Authentication String (SAS) derived from the full mutual
// transcript so the user can verify both devices see the same code.
export function pairingConfirmCode(claimTranscript: Buffer): string {
  const digest = createHash('sha256')
    .update('rodeo-pair-v2:sas:')
    .update(claimTranscript)
    .digest();
  const num = digest.readUInt32BE(0) % 1_000_000;
  return String(num).padStart(6, '0');
}

function equalStrings(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// Manages short-lived, single-use direct admin pairing sessions (RIP-0022 Phase 1 Step 2).
// Works identically for iOS and Android admin clients.
export class DevicePairing {
  private readonly sessions = new Map<string, InternalSession>();

  constructor(
    private readonly home: string,
    private readonly account: CloudAccount,
    private readonly trustedDevices: TrustedDevices,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async start(): Promise<PairingSessionView> {
    this.prune();
    const status = await this.account.status();
    if (!status.signedIn || !status.device) {
      throw Error('Register this Mac first with `rodeo login`.');
    }
    const key = DeviceKey.load(this.home);
    const macPublicKey = key.publicKey;
    const macKeyFingerprint = publicKeyFingerprint(macPublicKey);
    const sessionId = randomBytes(16).toString('hex');
    const nonce = randomBytes(32).toString('base64url');
    const expiresAtMs = this.now() + PAIRING_TTL_MS;
    const expiresUnix = Math.floor(expiresAtMs / 1000);
    const params = new URLSearchParams({
      v: '2',
      m: status.device.id,
      fp: macKeyFingerprint,
      n: nonce,
      s: sessionId,
      e: String(expiresUnix),
    });
    const uri = `rodeo://pair?${params.toString()}`;

    // Cap concurrent active sessions, preferring finished/waiting sessions over pending confirmations.
    if (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
      const victim =
        [...this.sessions.values()].find(
          (s) => s.state === 'completed' || s.state === 'cancelled' || s.state === 'expired',
        ) ??
        [...this.sessions.values()].find((s) => s.state === 'waiting') ??
        this.sessions.values().next().value;
      if (victim) this.sessions.delete(victim.sessionId);
    }

    const session: InternalSession = {
      sessionId,
      nonce,
      macId: status.device.id,
      macName: status.device.name,
      macPublicKey,
      macKeyFingerprint,
      uri,
      expiresAtMs,
      state: 'waiting',
    };
    this.sessions.set(sessionId, session);
    return this.toView(session, true);
  }

  get(sessionId: string, includeUri = false): PairingSessionView | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    this.refreshExpiry(session);
    return this.toView(session, includeUri);
  }

  // Called by the admin phone after scanning the QR code.
  // Never adds the device to trusted-devices.json directly — waits for Mac confirmation.
  claim(input: ClaimInput): {
    sessionId: string;
    state: PairingState;
    macId: string;
    macName: string;
    macPublicKey: string;
    confirmCode: string;
    macSignature: string;
    expiresAt: string;
  } {
    const sessionId = input.sessionId?.trim();
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!session) throw Error('Pairing session not found.');
    this.refreshExpiry(session);
    if (session.state === 'expired') throw Error('Pairing session has expired. Start a new one with `rodeo pair`.');
    if (session.state !== 'waiting' && session.state !== 'pending_confirm') {
      throw Error('Pairing session is no longer accepting claims.');
    }

    const nonce = input.nonce?.trim() ?? '';
    if (!equalStrings(nonce, session.nonce)) {
      throw Error('Invalid pairing nonce.');
    }

    const deviceId = input.deviceId?.trim();
    if (!deviceId) throw Error('deviceId is required.');
    const deviceName = (input.deviceName?.trim() || 'Admin device').slice(0, 100);
    validateDevicePublicKey(input.publicKey);

    const sigBytes = Buffer.from(input.signature ?? '', 'base64');
    if (sigBytes.length === 0) {
      throw Error('Invalid device signature.');
    }

    const transcript = pairingClaimMessage({
      macId: session.macId,
      macKeyFingerprint: session.macKeyFingerprint,
      sessionId: session.sessionId,
      nonce: session.nonce,
      deviceId,
      publicKey: input.publicKey,
      deviceName,
    });
    if (!verifyDeviceSignature(input.publicKey, transcript, sigBytes)) {
      throw Error('Device signature verification failed.');
    }

    // The phone repeats its claim when the response got lost. Any other device is too late.
    if (session.claim) {
      const { claim } = session;
      if (claim.deviceId !== deviceId || claim.publicKey !== input.publicKey || claim.deviceName !== deviceName) {
        throw Error('Pairing session is no longer accepting claims.');
      }
      return this.claimReceipt(session, claim);
    }

    const macKey = DeviceKey.load(this.home);
    const receipt = pairingReceiptMessage({
      macId: session.macId,
      macKeyFingerprint: session.macKeyFingerprint,
      sessionId: session.sessionId,
      nonce: session.nonce,
      deviceId,
      publicKey: input.publicKey,
    });
    const macSignature = macKey.sign(receipt).toString('base64');
    const confirmCode = pairingConfirmCode(transcript);

    session.state = 'pending_confirm';
    session.claim = {
      deviceId,
      publicKey: input.publicKey,
      deviceName,
      claimedAt: new Date(this.now()).toISOString(),
      confirmCode,
      macSignature,
    };
    return this.claimReceipt(session, session.claim);
  }

  private claimReceipt(session: InternalSession, claim: PairingClaim) {
    return {
      sessionId: session.sessionId,
      state: session.state,
      macId: session.macId,
      macName: session.macName,
      macPublicKey: session.macPublicKey,
      confirmCode: claim.confirmCode,
      macSignature: claim.macSignature,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    };
  }

  // Local-only confirmation on the Mac. Adds the claimed admin device to
  // TrustedDevices while keeping opt-in enforcement unchanged.
  confirm(sessionId: string): PairingSessionView {
    const session = this.sessions.get(sessionId);
    if (!session) throw Error('Pairing session not found.');
    this.refreshExpiry(session);
    if (session.state === 'expired') throw Error('Pairing session has expired.');
    if (session.state !== 'pending_confirm' || !session.claim) {
      throw Error('No device has scanned this pairing code yet.');
    }

    this.trustedDevices.add(
      {
        deviceId: session.claim.deviceId,
        publicKey: session.claim.publicKey,
        role: 'admin',
        name: session.claim.deviceName,
      },
      new Date(this.now()),
    );
    session.state = 'completed';
    return this.toView(session, false);
  }

  cancel(sessionId: string): PairingSessionView {
    const session = this.sessions.get(sessionId);
    if (!session) throw Error('Pairing session not found.');
    if (session.state === 'waiting' || session.state === 'pending_confirm') {
      session.state = 'cancelled';
    }
    return this.toView(session, false);
  }

  private refreshExpiry(session: InternalSession): void {
    if ((session.state === 'waiting' || session.state === 'pending_confirm') && this.now() >= session.expiresAtMs) {
      session.state = 'expired';
    }
  }

  private prune(): void {
    const cutoff = this.now() - PAIRING_TTL_MS;
    for (const [id, session] of this.sessions) {
      this.refreshExpiry(session);
      if (session.expiresAtMs < cutoff) {
        this.sessions.delete(id);
      }
    }
  }

  private toView(session: InternalSession, includeUri: boolean): PairingSessionView {
    return {
      sessionId: session.sessionId,
      state: session.state,
      macId: session.macId,
      macName: session.macName,
      macPublicKey: session.macPublicKey,
      macKeyFingerprint: session.macKeyFingerprint,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      ...(includeUri ? { uri: session.uri } : {}),
      ...(session.claim
        ? {
            claim: {
              deviceId: session.claim.deviceId,
              publicKey: session.claim.publicKey,
              deviceName: session.claim.deviceName,
              claimedAt: session.claim.claimedAt,
              confirmCode: session.claim.confirmCode,
            },
          }
        : {}),
    };
  }
}
