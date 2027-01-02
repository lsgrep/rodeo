import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { meshSockets, untrustedSockets, withInternalE2eRemote } from '../runtime/access.js';
import type { CloudAccount } from './account.js';
import { publicKeyFingerprint, validateDevicePublicKey, verifyDeviceSignature } from './deviceCrypto.js';
import { DeviceKey } from './deviceKey.js';
import { localOrigin } from './routes.js';
import type { TrustedDevices } from './trustedDevices.js';

const APPROVAL_TTL_MS = 5 * 60_000;
const INFO_NONCE_TTL_MS = 2 * 60_000;
const ALLOW_ONCE_TTL_MS = 12 * 60 * 60_000;
const REMEMBER_30D_TTL_MS = 30 * 24 * 60 * 60_000;
const E2E_SESSION_IDLE_MS = 2 * 60 * 60_000;
const ADMIN_CLOCK_SKEW_MS = 2 * 60_000;
const MAX_PENDING_APPROVALS = 16;
const MAX_ACTIVE_E2E_SESSIONS = 64;
const HTTP_REPLAY_WINDOW = 64n;

export type BrowserApprovalDecision = 'allow_once' | 'remember_30d' | 'deny';
export type BrowserApprovalState = 'pending' | 'approved' | 'redeemed' | 'denied' | 'expired';

export type PendingBrowserApprovalView = {
  challengeId: string;
  challengeNonce: string;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  browserDeviceId: string;
  browserPublicKey: string;
  browserKeyFingerprint: string;
  browserName: string;
  state: BrowserApprovalState;
  requestedAt: string;
  expiresAt: string;
};

export type ActiveBrowserSessionView = {
  sessionId: string;
  browserDeviceId: string;
  browserName: string;
  mode: 'allow_once' | 'remember_30d';
  approvedByDeviceId?: string;
  createdAt: string;
  expiresAt: string;
};

type InternalChallenge = {
  challengeId: string;
  challengeNonce: string;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  browserDeviceId: string;
  browserPublicKey: string;
  browserKeyFingerprint: string;
  browserName: string;
  confirmCode: string;
  requestedAtMs: number;
  expiresAtMs: number;
  state: BrowserApprovalState;
  grant?: {
    adminDeviceId: string;
    decision: 'allow_once' | 'remember_30d';
    grantExpiresAt: string;
    grantSignature: string;
  };
};

type DerivedSessionKeys = {
  c2sKey: Buffer;
  s2cKey: Buffer;
  wsRoot: Buffer;
  c2sIvPrefix: Buffer;
  s2cIvPrefix: Buffer;
  wsC2sIvPrefix: Buffer;
  wsS2cIvPrefix: Buffer;
};

type InternalE2eSession = {
  sessionId: string;
  sessionIdBytes: Buffer;
  macId: string;
  macName: string;
  browserDeviceId: string;
  browserPublicKey: string;
  browserName: string;
  mode: 'allow_once' | 'remember_30d';
  approvedByDeviceId?: string;
  createdAtMs: number;
  expiresAtMs: number;
  lastActiveMs: number;
  keys: DerivedSessionKeys;
  httpHighestSeq: bigint;
  httpBitmap: bigint;
  sockets: Set<WebSocket>;
};

export function browserInfoMessage(fields: {
  macId: string;
  macPublicKey: string;
  enforced: boolean;
  hasAdminDevice: boolean;
  timestamp: number;
  nonce: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-browser-e2e-v1:info',
      fields.macId,
      fields.macPublicKey,
      fields.enforced ? '1' : '0',
      fields.hasAdminDevice ? '1' : '0',
      String(fields.timestamp),
      fields.nonce,
    ].join('\n'),
    'utf8',
  );
}

export function browserApprovalRequestMessage(fields: {
  macId: string;
  macKeyFingerprint: string;
  nonce: string;
  browserDeviceId: string;
  browserPublicKey: string;
  browserName: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-browser-approve-v1:request',
      fields.macId,
      fields.macKeyFingerprint,
      fields.nonce,
      fields.browserDeviceId,
      fields.browserPublicKey,
      fields.browserName,
    ].join('\n'),
    'utf8',
  );
}

export function browserApprovalSasCode(fields: {
  macId: string;
  macKeyFingerprint: string;
  challengeId: string;
  challengeNonce: string;
  browserDeviceId: string;
  browserPublicKey: string;
}): string {
  const digest = createHash('sha256')
    .update(
      [
        'rodeo-browser-approve-v1:sas',
        fields.macId,
        fields.macKeyFingerprint,
        fields.challengeId,
        fields.challengeNonce,
        fields.browserDeviceId,
        fields.browserPublicKey,
      ].join('\n'),
      'utf8',
    )
    .digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

export function browserApprovalGrantMessage(fields: {
  macId: string;
  macKeyFingerprint: string;
  challengeId: string;
  challengeNonce: string;
  browserDeviceId: string;
  browserPublicKey: string;
  decision: 'allow_once' | 'remember_30d';
  grantExpiresAt: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-browser-grant-v1',
      fields.macId,
      fields.macKeyFingerprint,
      fields.challengeId,
      fields.challengeNonce,
      fields.browserDeviceId,
      fields.browserPublicKey,
      fields.decision,
      fields.grantExpiresAt,
    ].join('\n'),
    'utf8',
  );
}

export function e2eSessionInitMessage(fields: {
  macId: string;
  macKeyFingerprint: string;
  browserDeviceId: string;
  browserPublicKey: string;
  browserEphPub: string;
  clientNonce: string;
  challengeId: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-e2e-session-v1:init',
      fields.macId,
      fields.macKeyFingerprint,
      fields.browserDeviceId,
      fields.browserPublicKey,
      fields.browserEphPub,
      fields.clientNonce,
      fields.challengeId,
    ].join('\n'),
    'utf8',
  );
}

export function e2eSessionAckMessage(fields: {
  macId: string;
  macPublicKey: string;
  browserDeviceId: string;
  browserPublicKey: string;
  sessionId: string;
  clientNonce: string;
  browserEphPub: string;
  macEphPub: string;
  mode: 'allow_once' | 'remember_30d';
  expiresAt: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-e2e-session-v1:ack',
      fields.macId,
      fields.macPublicKey,
      fields.browserDeviceId,
      fields.browserPublicKey,
      fields.sessionId,
      fields.clientNonce,
      fields.browserEphPub,
      fields.macEphPub,
      fields.mode,
      fields.expiresAt,
    ].join('\n'),
    'utf8',
  );
}

export function adminRpcMessage(fields: {
  macId: string;
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  bodySha256: string;
}): Buffer {
  return Buffer.from(
    [
      'rodeo-admin-rpc-v1',
      fields.macId,
      fields.method.toUpperCase(),
      fields.path,
      fields.timestamp,
      fields.nonce,
      fields.bodySha256,
    ].join('\n'),
    'utf8',
  );
}

export function deriveE2eSessionKeys(params: {
  sharedSecret: Buffer;
  macId: string;
  browserDeviceId: string;
  sessionId: string;
  clientNonce: string;
}): DerivedSessionKeys {
  const salt = createHash('sha256')
    .update(
      ['rodeo-e2e-v1:salt', params.macId, params.browserDeviceId, params.sessionId, params.clientNonce].join('\n'),
      'utf8',
    )
    .digest();
  const derive = (info: string, len: number) => Buffer.from(hkdfSync('sha256', params.sharedSecret, salt, info, len));
  return {
    c2sKey: derive('rodeo-e2e-v1:c2s:key', 32),
    s2cKey: derive('rodeo-e2e-v1:s2c:key', 32),
    wsRoot: derive('rodeo-e2e-v1:ws-root', 32),
    c2sIvPrefix: derive('rodeo-e2e-v1:c2s:iv', 4),
    s2cIvPrefix: derive('rodeo-e2e-v1:s2c:iv', 4),
    wsC2sIvPrefix: derive('rodeo-e2e-v1:ws-c2s:iv', 4),
    wsS2cIvPrefix: derive('rodeo-e2e-v1:ws-s2c:iv', 4),
  };
}

// Each socket starts its counters at one. Both endpoints contribute fresh
// randomness so neither can be made to reuse keys by a repeated peer nonce.
export function deriveSocketKeys(root: Buffer, serverNonce: Buffer, clientNonce: Buffer) {
  const salt = Buffer.concat([serverNonce, clientNonce]);
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', root, salt, info, 32));
  return { c2s: derive('rodeo-e2e-v1:ws-c2s:key'), s2c: derive('rodeo-e2e-v1:ws-s2c:key') };
}

export function buildSeqIv(prefix4: Buffer, seq: bigint): Buffer {
  const iv = Buffer.allocUnsafe(12);
  prefix4.copy(iv, 0, 0, 4);
  iv.writeBigUInt64BE(seq, 4);
  return iv;
}

export function sealAesGcm(key: Buffer, iv: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const enc = cipher.update(plaintext);
  const fin = cipher.final();
  const tag = cipher.getAuthTag();
  return Buffer.concat([enc, fin, tag]);
}

export function openAesGcm(key: Buffer, iv: Buffer, ciphertextAndTag: Buffer, aad: Buffer): Buffer {
  if (ciphertextAndTag.length < 16) {
    throw Error('Ciphertext too short.');
  }
  const ct = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);
  const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function encodeEnvelopePayload(header: Record<string, unknown>, body: Buffer): Buffer {
  const headBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const out = Buffer.allocUnsafe(4 + headBytes.length + body.length);
  out.writeUInt32BE(headBytes.length, 0);
  headBytes.copy(out, 4);
  body.copy(out, 4 + headBytes.length);
  return out;
}

export function decodeEnvelopePayload<T>(raw: Buffer): { header: T; body: Buffer } {
  if (raw.length < 4) throw Error('Malformed E2E payload.');
  const headLen = raw.readUInt32BE(0);
  if (headLen > 64 * 1024 || 4 + headLen > raw.length) {
    throw Error('Malformed E2E header length.');
  }
  const header = JSON.parse(raw.subarray(4, 4 + headLen).toString('utf8')) as T;
  const body = raw.subarray(4 + headLen);
  return { header, body };
}

function parseUncompressedP256PublicKey(b64: string): Buffer {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 65 || raw[0] !== 0x04 || raw.toString('base64') !== b64) {
    throw Error('Ephemeral ECDH public key must be canonical base64 of a 65-byte uncompressed P-256 point.');
  }
  return raw;
}

export type BrowserE2eHooks = {
  onApprovalRequested?: (challengeId: string) => void;
  onStateChanged?: () => void;
};

export class BrowserE2eManager {
  private readonly challenges = new Map<string, InternalChallenge>();
  private readonly infoNonces = new Map<string, number>();
  private readonly sessions = new Map<string, InternalE2eSession>();
  private readonly adminNonces = new Map<string, number>();
  private readonly fallbackMacId: string;
  private readonly unsubTrust: () => void;

  constructor(
    private readonly home: string,
    private readonly account: CloudAccount,
    private readonly trustedDevices: TrustedDevices,
    private readonly hooks: BrowserE2eHooks = {},
    private readonly now: () => number = () => Date.now(),
  ) {
    const key = DeviceKey.load(home);
    const hash = createHash('sha256').update(key.publicKey, 'utf8').digest('hex');
    this.fallbackMacId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    this.unsubTrust = this.trustedDevices.onChange(() => this.reconcileTrust());
  }

  close(): void {
    this.unsubTrust();
    for (const s of this.sessions.values()) {
      this.terminateSession(s, 'Server shutting down');
    }
    this.sessions.clear();
  }

  private async macIdentity(): Promise<{ macId: string; macName: string; key: DeviceKey; macPublicKey: string; macKeyFingerprint: string }> {
    const key = DeviceKey.load(this.home);
    const macPublicKey = key.publicKey;
    const macKeyFingerprint = publicKeyFingerprint(macPublicKey);
    const status = await this.account.status().catch(() => ({ signedIn: false as const }));
    const macId = (status.signedIn && status.device?.id ? status.device.id : this.fallbackMacId).toLowerCase();
    const macName = status.signedIn && status.device?.name ? status.device.name : 'Mac';
    return { macId, macName, key, macPublicKey, macKeyFingerprint };
  }

  private hasActiveAdminDevice(nowMs = this.now()): boolean {
    const list = this.trustedDevices.list(new Date(nowMs));
    return list.devices.some((d) => d.role === 'admin' && !d.expired);
  }

  async info() {
    this.prune();
    const { macId, macName, key, macPublicKey, macKeyFingerprint } = await this.macIdentity();
    const enforced = this.trustedDevices.state().enforced;
    const hasAdminDevice = this.hasActiveAdminDevice();
    const timestamp = this.now();
    const nonce = randomBytes(32).toString('base64url');
    this.infoNonces.set(nonce, timestamp + INFO_NONCE_TTL_MS);
    if (this.infoNonces.size > 256) {
      const oldest = this.infoNonces.keys().next().value;
      if (oldest) this.infoNonces.delete(oldest);
    }
    const sig = key
      .sign(browserInfoMessage({ macId, macPublicKey, enforced, hasAdminDevice, timestamp, nonce }))
      .toString('base64');
    return {
      version: 1 as const,
      macId,
      macName,
      macPublicKey,
      macKeyFingerprint,
      enforced,
      hasAdminDevice,
      timestamp,
      nonce,
      macSignature: sig,
    };
  }

  async requestApproval(input: {
    browserDeviceId: string;
    browserPublicKey: string;
    browserName?: string;
    nonce: string;
    signature: string;
  }) {
    this.prune();
    const { macId, macName, macPublicKey, macKeyFingerprint } = await this.macIdentity();
    const nonce = input.nonce?.trim() ?? '';
    const nonceExp = this.infoNonces.get(nonce);
    if (!nonceExp || this.now() >= nonceExp) {
      throw Error('Expired or invalid handshake nonce. Retry connecting.');
    }
    this.infoNonces.delete(nonce);

    const browserDeviceId = input.browserDeviceId?.trim() ?? '';
    if (!browserDeviceId || browserDeviceId.length > 120) {
      throw Error('browserDeviceId is required.');
    }
    validateDevicePublicKey(input.browserPublicKey);
    const browserName = (input.browserName?.trim() || 'Web browser').slice(0, 100);
    const sigBytes = Buffer.from(input.signature ?? '', 'base64');
    const transcript = browserApprovalRequestMessage({
      macId,
      macKeyFingerprint,
      nonce,
      browserDeviceId,
      browserPublicKey: input.browserPublicKey,
      browserName,
    });
    if (!verifyDeviceSignature(input.browserPublicKey, transcript, sigBytes)) {
      throw Error('Browser key possession signature failed.');
    }

    // Reuse an existing unexpired pending challenge for the same browser key if one is already waiting,
    // avoiding notification spam when a tab reloads.
    for (const existing of this.challenges.values()) {
      if (
        existing.state === 'pending' &&
        existing.browserDeviceId === browserDeviceId &&
        existing.browserPublicKey === input.browserPublicKey &&
        this.now() + 30_000 < existing.expiresAtMs
      ) {
        return {
          challengeId: existing.challengeId,
          challengeNonce: existing.challengeNonce,
          macId: existing.macId,
          macName: existing.macName,
          macPublicKey: existing.macPublicKey,
          macKeyFingerprint: existing.macKeyFingerprint,
          confirmCode: existing.confirmCode,
          state: existing.state,
          expiresAt: new Date(existing.expiresAtMs).toISOString(),
        };
      }
    }

    if (this.challenges.size >= MAX_PENDING_APPROVALS) {
      const victim =
        [...this.challenges.values()].find((c) => c.state !== 'pending' && c.state !== 'approved') ??
        this.challenges.values().next().value;
      if (victim) this.challenges.delete(victim.challengeId);
    }

    const challengeId = randomUUID().toLowerCase();
    const challengeNonce = randomBytes(32).toString('base64url');
    const confirmCode = browserApprovalSasCode({
      macId,
      macKeyFingerprint,
      challengeId,
      challengeNonce,
      browserDeviceId,
      browserPublicKey: input.browserPublicKey,
    });
    const nowMs = this.now();
    const challenge: InternalChallenge = {
      challengeId,
      challengeNonce,
      macId,
      macName,
      macPublicKey,
      macKeyFingerprint,
      browserDeviceId,
      browserPublicKey: input.browserPublicKey,
      browserKeyFingerprint: publicKeyFingerprint(input.browserPublicKey),
      browserName,
      confirmCode,
      requestedAtMs: nowMs,
      expiresAtMs: nowMs + APPROVAL_TTL_MS,
      state: 'pending',
    };
    this.challenges.set(challengeId, challenge);
    this.hooks.onApprovalRequested?.(challengeId);
    this.hooks.onStateChanged?.();

    return {
      challengeId,
      challengeNonce,
      macId,
      macName,
      macPublicKey,
      macKeyFingerprint,
      confirmCode,
      state: challenge.state,
      expiresAt: new Date(challenge.expiresAtMs).toISOString(),
    };
  }

  getApprovalStatus(challengeId: string): {
    challengeId: string;
    state: BrowserApprovalState;
    decision?: 'allow_once' | 'remember_30d';
    expiresAt: string;
  } | null {
    const c = this.challenges.get(challengeId?.trim());
    if (!c) return null;
    this.refreshChallengeExpiry(c);
    return {
      challengeId: c.challengeId,
      state: c.state,
      ...(c.grant ? { decision: c.grant.decision } : {}),
      expiresAt: new Date(c.expiresAtMs).toISOString(),
    };
  }

  listPendingApprovals(): PendingBrowserApprovalView[] {
    this.prune();
    const out: PendingBrowserApprovalView[] = [];
    for (const c of this.challenges.values()) {
      this.refreshChallengeExpiry(c);
      if (c.state !== 'pending') continue;
      out.push({
        challengeId: c.challengeId,
        challengeNonce: c.challengeNonce,
        macId: c.macId,
        macName: c.macName,
        macPublicKey: c.macPublicKey,
        macKeyFingerprint: c.macKeyFingerprint,
        browserDeviceId: c.browserDeviceId,
        browserPublicKey: c.browserPublicKey,
        browserKeyFingerprint: c.browserKeyFingerprint,
        browserName: c.browserName,
        state: c.state,
        requestedAt: new Date(c.requestedAtMs).toISOString(),
        expiresAt: new Date(c.expiresAtMs).toISOString(),
      });
    }
    return out.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  }

  decideApprovalByAdmin(input: {
    adminDeviceId: string;
    challengeId: string;
    decision: BrowserApprovalDecision;
    grantExpiresAt?: string;
    grantSignature?: string;
  }): { challengeId: string; state: BrowserApprovalState } {
    this.prune();
    const challenge = this.challenges.get(input.challengeId?.trim());
    if (!challenge) throw Error('Browser approval request not found.');
    this.refreshChallengeExpiry(challenge);
    if (challenge.state === 'expired') throw Error('Browser approval request has expired.');
    if (challenge.state !== 'pending') throw Error('Browser approval request was already resolved.');

    const admin = this.findActiveAdmin(input.adminDeviceId);
    if (!admin) throw Error('Admin device is not authorized on this Mac.');

    if (input.decision === 'deny') {
      challenge.state = 'denied';
      this.hooks.onStateChanged?.();
      return { challengeId: challenge.challengeId, state: challenge.state };
    }
    if (input.decision !== 'allow_once' && input.decision !== 'remember_30d') {
      throw Error('decision must be "allow_once", "remember_30d", or "deny".');
    }

    const nowMs = this.now();
    const maxAllowedMs =
      nowMs + (input.decision === 'remember_30d' ? REMEMBER_30D_TTL_MS + 60_000 : ALLOW_ONCE_TTL_MS + 60_000);
    const parsedExp = input.grantExpiresAt ? Date.parse(input.grantExpiresAt) : NaN;
    if (Number.isNaN(parsedExp) || parsedExp <= nowMs || parsedExp > maxAllowedMs) {
      throw Error('Invalid or excessive grantExpiresAt timestamp.');
    }
    const canonicalGrantExpiresAt = input.grantExpiresAt!;
    const sigBytes = Buffer.from(input.grantSignature ?? '', 'base64');
    const grantMsg = browserApprovalGrantMessage({
      macId: challenge.macId,
      macKeyFingerprint: challenge.macKeyFingerprint,
      challengeId: challenge.challengeId,
      challengeNonce: challenge.challengeNonce,
      browserDeviceId: challenge.browserDeviceId,
      browserPublicKey: challenge.browserPublicKey,
      decision: input.decision,
      grantExpiresAt: canonicalGrantExpiresAt,
    });
    if (!verifyDeviceSignature(admin.publicKey, grantMsg, sigBytes)) {
      throw Error('Admin grant signature verification failed.');
    }

    if (input.decision === 'remember_30d') {
      this.trustedDevices.add(
        {
          deviceId: challenge.browserDeviceId,
          publicKey: challenge.browserPublicKey,
          role: 'browser',
          approvedByDeviceId: admin.deviceId,
          name: challenge.browserName,
          expiresAt: new Date(parsedExp).toISOString(),
        },
        new Date(nowMs),
      );
    }
    challenge.grant = {
      adminDeviceId: admin.deviceId,
      decision: input.decision,
      grantExpiresAt: new Date(parsedExp).toISOString(),
      grantSignature: input.grantSignature!,
    };
    challenge.state = 'approved';

    this.hooks.onStateChanged?.();
    return { challengeId: challenge.challengeId, state: challenge.state };
  }

  denyApprovalLocally(challengeId: string): { challengeId: string; state: BrowserApprovalState } {
    const challenge = this.challenges.get(challengeId?.trim());
    if (!challenge) throw Error('Browser approval request not found.');
    this.refreshChallengeExpiry(challenge);
    if (challenge.state === 'pending') {
      challenge.state = 'denied';
      this.hooks.onStateChanged?.();
    }
    return { challengeId: challenge.challengeId, state: challenge.state };
  }

  async createSession(input: {
    browserDeviceId: string;
    browserPublicKey: string;
    browserEphPub: string;
    clientNonce: string;
    challengeId?: string;
    signature: string;
  }) {
    this.prune();
    const { macId, macName, key, macPublicKey, macKeyFingerprint } = await this.macIdentity();
    const browserDeviceId = input.browserDeviceId?.trim() ?? '';
    if (!browserDeviceId) throw Error('browserDeviceId is required.');
    validateDevicePublicKey(input.browserPublicKey);
    const browserEphRaw = parseUncompressedP256PublicKey(input.browserEphPub ?? '');
    const clientNonce = input.clientNonce?.trim() ?? '';
    if (clientNonce.length < 16 || clientNonce.length > 128) {
      throw Error('Invalid clientNonce.');
    }
    const challengeId = input.challengeId?.trim() ?? '';

    const initMsg = e2eSessionInitMessage({
      macId,
      macKeyFingerprint,
      browserDeviceId,
      browserPublicKey: input.browserPublicKey,
      browserEphPub: input.browserEphPub,
      clientNonce,
      challengeId,
    });
    const sigBytes = Buffer.from(input.signature ?? '', 'base64');
    if (!verifyDeviceSignature(input.browserPublicKey, initMsg, sigBytes)) {
      throw Error('Browser E2E session signature verification failed.');
    }

    const nowMs = this.now();
    let mode: 'allow_once' | 'remember_30d';
    let expiresAtMs: number;
    let browserName = 'Web browser';
    let approvedByDeviceId: string | undefined;

    if (challengeId) {
      const challenge = this.challenges.get(challengeId);
      if (!challenge) {
        throw Object.assign(Error('Approval challenge not found.'), { statusCode: 403, code: 'APPROVAL_REQUIRED' });
      }
      this.refreshChallengeExpiry(challenge);
      if (challenge.state === 'redeemed') {
        throw Object.assign(Error('Approval grant has already been used.'), { statusCode: 403, code: 'GRANT_REPLAYED' });
      }
      if (challenge.state !== 'approved' || !challenge.grant) {
        throw Object.assign(Error('Browser approval is not ready.'), { statusCode: 403, code: 'APPROVAL_REQUIRED' });
      }
      if (
        challenge.browserDeviceId !== browserDeviceId ||
        challenge.browserPublicKey !== input.browserPublicKey
      ) {
        throw Object.assign(Error('Browser key does not match the approved request.'), {
          statusCode: 403,
          code: 'KEY_MISMATCH',
        });
      }
      // Re-verify that the approving admin device is STILL active and non-expired on this Mac.
      const admin = this.findActiveAdmin(challenge.grant.adminDeviceId, nowMs);
      if (!admin) {
        challenge.state = 'denied';
        throw Object.assign(Error('Approving admin device was revoked.'), { statusCode: 403, code: 'APPROVAL_REQUIRED' });
      }
      // If it was a remember_30d grant, also ensure the browser wasn't already revoked before redemption.
      if (challenge.grant.decision === 'remember_30d') {
        const stored = this.findActiveBrowser(browserDeviceId, input.browserPublicKey, nowMs);
        if (!stored || stored.approvedByDeviceId !== admin.deviceId) {
          throw Object.assign(Error('Browser access was revoked.'), { statusCode: 403, code: 'REVOKED' });
        }
      }
      const grantExpMs = Date.parse(challenge.grant.grantExpiresAt);
      if (Number.isNaN(grantExpMs) || grantExpMs <= nowMs) {
        challenge.state = 'expired';
        throw Object.assign(Error('Approval grant has expired.'), { statusCode: 403, code: 'APPROVAL_REQUIRED' });
      }
      // Consume single-use challenge atomically!
      challenge.state = 'redeemed';
      mode = challenge.grant.decision;
      expiresAtMs = grantExpMs;
      browserName = challenge.browserName;
      approvedByDeviceId = challenge.grant.adminDeviceId;
    } else {
      const remembered = this.findActiveBrowser(browserDeviceId, input.browserPublicKey, nowMs);
      if (!remembered) {
        throw Object.assign(Error('Browser approval required.'), { statusCode: 403, code: 'APPROVAL_REQUIRED' });
      }
      mode = 'remember_30d';
      expiresAtMs = remembered.expiresAt ? Date.parse(remembered.expiresAt) : nowMs + REMEMBER_30D_TTL_MS;
      approvedByDeviceId = remembered.approvedByDeviceId ?? undefined;
      browserName = remembered.name || 'Approved browser';
    }

    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const macEphPub = ecdh.getPublicKey(null, 'uncompressed').toString('base64');
    const sharedSecret = ecdh.computeSecret(browserEphRaw);

    const sessionIdBytes = randomBytes(16);
    const sessionId = sessionIdBytes.toString('hex');
    const keys = deriveE2eSessionKeys({
      sharedSecret,
      macId,
      browserDeviceId,
      sessionId,
      clientNonce,
    });

    if (this.sessions.size >= MAX_ACTIVE_E2E_SESSIONS) {
      let oldest: InternalE2eSession | undefined;
      for (const s of this.sessions.values()) {
        if (!oldest || s.lastActiveMs < oldest.lastActiveMs) oldest = s;
      }
      if (oldest) {
        this.terminateSession(oldest, 'Session limit reached');
        this.sessions.delete(oldest.sessionId);
      }
    }

    const expiresAt = new Date(expiresAtMs).toISOString();
    const session: InternalE2eSession = {
      sessionId,
      sessionIdBytes,
      macId,
      macName,
      browserDeviceId,
      browserPublicKey: input.browserPublicKey,
      browserName,
      mode,
      approvedByDeviceId,
      createdAtMs: nowMs,
      expiresAtMs,
      lastActiveMs: nowMs,
      keys,
      httpHighestSeq: 0n,
      httpBitmap: 0n,
      sockets: new Set(),
    };
    this.sessions.set(sessionId, session);

    const macSignature = key
      .sign(
        e2eSessionAckMessage({
          macId,
          macPublicKey,
          browserDeviceId,
          browserPublicKey: input.browserPublicKey,
          sessionId,
          clientNonce,
          browserEphPub: input.browserEphPub,
          macEphPub,
          mode,
          expiresAt,
        }),
      )
      .toString('base64');

    return {
      sessionId,
      macId,
      macName,
      macPublicKey,
      macEphPub,
      mode,
      expiresAt,
      macSignature,
    };
  }

  listActiveSessions(): ActiveBrowserSessionView[] {
    this.reconcileTrust();
    const out: ActiveBrowserSessionView[] = [];
    for (const s of this.sessions.values()) {
      out.push({
        sessionId: s.sessionId,
        browserDeviceId: s.browserDeviceId,
        browserName: s.browserName,
        mode: s.mode,
        ...(s.approvedByDeviceId ? { approvedByDeviceId: s.approvedByDeviceId } : {}),
        createdAt: new Date(s.createdAtMs).toISOString(),
        expiresAt: new Date(s.expiresAtMs).toISOString(),
      });
    }
    return out;
  }

  revokeDeviceOrSession(id: string): boolean {
    const trimmed = id?.trim();
    if (!trimmed) return false;
    const { removed: removedDevice } = this.trustedDevices.revoke(trimmed);
    let removedSession = false;
    for (const [sid, s] of this.sessions) {
      if (sid === trimmed || s.browserDeviceId === trimmed || s.approvedByDeviceId === trimmed) {
        this.terminateSession(s, 'Access revoked');
        this.sessions.delete(sid);
        removedSession = true;
      }
    }
    if (removedDevice || removedSession) {
      this.hooks.onStateChanged?.();
    }
    return removedDevice || removedSession;
  }

  async verifyAdminRequest(req: FastifyRequest, rawBody: string): Promise<{ adminDeviceId: string }> {
    if (!meshSockets.has(req.raw.socket) || untrustedSockets.has(req.raw.socket)) {
      throw Object.assign(Error('Admin RPC requires a direct trusted mesh tunnel.'), { statusCode: 403 });
    }
    const adminId = String(req.headers['x-rodeo-admin-id'] ?? '').trim();
    const tsStr = String(req.headers['x-rodeo-admin-ts'] ?? '').trim();
    const nonce = String(req.headers['x-rodeo-admin-nonce'] ?? '').trim();
    const sigB64 = String(req.headers['x-rodeo-admin-sig'] ?? '').trim();
    if (!adminId || !tsStr || !nonce || !sigB64) {
      throw Object.assign(Error('Missing admin authentication headers.'), { statusCode: 401 });
    }
    const ts = Number(tsStr);
    const nowMs = this.now();
    if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > ADMIN_CLOCK_SKEW_MS) {
      throw Object.assign(Error('Admin request timestamp out of range.'), { statusCode: 401 });
    }
    if (nonce.length < 12 || nonce.length > 128) {
      throw Object.assign(Error('Invalid admin request nonce.'), { statusCode: 401 });
    }
    this.pruneAdminNonces(nowMs);
    const replayKey = `${adminId}:${nonce}`;
    if (this.adminNonces.has(replayKey)) {
      throw Object.assign(Error('Replayed admin request.'), { statusCode: 401 });
    }

    const admin = this.findActiveAdmin(adminId, nowMs);
    if (!admin) {
      throw Object.assign(Error('Device is not an active trusted admin on this Mac.'), { statusCode: 403 });
    }

    const { macId } = await this.macIdentity();
    const bodySha256 = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const msg = adminRpcMessage({
      macId,
      method: req.method,
      path: req.url,
      timestamp: tsStr,
      nonce,
      bodySha256,
    });
    const sigBytes = Buffer.from(sigB64, 'base64');
    if (!verifyDeviceSignature(admin.publicKey, msg, sigBytes)) {
      throw Object.assign(Error('Admin signature verification failed.'), { statusCode: 403 });
    }
    this.adminNonces.set(replayKey, nowMs + ADMIN_CLOCK_SKEW_MS * 2);
    return { adminDeviceId: admin.deviceId };
  }

  private checkHttpSeq(session: InternalE2eSession, seq: bigint): boolean {
    if (seq <= 0n) return false;
    if (seq > session.httpHighestSeq) {
      const shift = seq - session.httpHighestSeq;
      if (shift >= HTTP_REPLAY_WINDOW) {
        session.httpBitmap = 1n;
      } else {
        session.httpBitmap = ((session.httpBitmap << shift) | 1n) & ((1n << HTTP_REPLAY_WINDOW) - 1n);
      }
      session.httpHighestSeq = seq;
      return true;
    }
    const age = session.httpHighestSeq - seq;
    if (age >= HTTP_REPLAY_WINDOW) return false;
    const bit = 1n << age;
    if ((session.httpBitmap & bit) !== 0n) return false;
    session.httpBitmap |= bit;
    return true;
  }

  private activeSession(sessionId: string): InternalE2eSession | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    const nowMs = this.now();
    if (!this.isSessionAuthorized(s, nowMs)) {
      this.terminateSession(s, 'Session expired or revoked');
      this.sessions.delete(sessionId);
      return null;
    }
    s.lastActiveMs = nowMs;
    return s;
  }

  private isSessionAuthorized(s: InternalE2eSession, nowMs: number): boolean {
    if (nowMs >= s.expiresAtMs || nowMs - s.lastActiveMs > E2E_SESSION_IDLE_MS) {
      return false;
    }
    if (s.mode === 'remember_30d') {
      const browser = this.findActiveBrowser(s.browserDeviceId, s.browserPublicKey, nowMs);
      return !!browser && browser.approvedByDeviceId === (s.approvedByDeviceId ?? null);
    }
    if (s.approvedByDeviceId) {
      return Boolean(this.findActiveAdmin(s.approvedByDeviceId, nowMs));
    }
    return false;
  }

  reconcileTrust(): void {
    const nowMs = this.now();
    for (const c of this.challenges.values()) {
      if (c.state === 'approved' && c.grant && !this.findActiveAdmin(c.grant.adminDeviceId, nowMs)) {
        c.state = 'denied';
      }
    }
    for (const [sid, s] of this.sessions) {
      if (!this.isSessionAuthorized(s, nowMs)) {
        this.terminateSession(s, 'Access revoked or expired');
        this.sessions.delete(sid);
      }
    }
  }

  private terminateSession(s: InternalE2eSession, reason: string): void {
    for (const ws of s.sockets) {
      try {
        ws.close(4003, reason);
      } catch {
        try {
          ws.terminate?.();
        } catch {
          // ignore
        }
      }
    }
    s.sockets.clear();
  }

  private findActiveAdmin(deviceId: string, nowMs = this.now()) {
    const list = this.trustedDevices.list(new Date(nowMs));
    return list.devices.find((d) => d.deviceId === deviceId && d.role === 'admin' && !d.expired);
  }

  private findActiveBrowser(deviceId: string, publicKey: string, nowMs = this.now()) {
    const list = this.trustedDevices.list(new Date(nowMs));
    const browser = list.devices.find(
      (d) => d.deviceId === deviceId && d.publicKey === publicKey && d.role === 'browser' && !d.expired,
    );
    // Older records have no verifiable approver and need a fresh approval.
    if (!browser || browser.approvedByDeviceId === undefined) return undefined;
    if (browser.approvedByDeviceId === null) return browser;
    return list.devices.some(
      (d) => d.deviceId === browser.approvedByDeviceId && d.role === 'admin' && !d.expired,
    ) ? browser : undefined;
  }

  private refreshChallengeExpiry(c: InternalChallenge): void {
    if ((c.state === 'pending' || c.state === 'approved') && this.now() >= c.expiresAtMs) {
      c.state = 'expired';
    }
  }

  private pruneAdminNonces(nowMs: number): void {
    for (const [k, exp] of this.adminNonces) {
      if (nowMs >= exp) this.adminNonces.delete(k);
    }
  }

  private prune(): void {
    const nowMs = this.now();
    for (const [nonce, exp] of this.infoNonces) {
      if (nowMs >= exp) this.infoNonces.delete(nonce);
    }
    this.pruneAdminNonces(nowMs);
    const challengeCutoff = nowMs - APPROVAL_TTL_MS;
    for (const [id, c] of this.challenges) {
      this.refreshChallengeExpiry(c);
      if (c.expiresAtMs < challengeCutoff) {
        this.challenges.delete(id);
      }
    }
    this.reconcileTrust();
  }

  handleRpc = async (app: FastifyInstance, req: FastifyRequest, reply: FastifyReply) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!raw || raw.length < 16 + 8 + 16) {
      return reply.code(400).send({ error: 'Invalid E2E RPC envelope.' });
    }
    const sessionId = raw.subarray(0, 16).toString('hex');
    const seq = raw.readBigUInt64BE(16);
    const ctAndTag = raw.subarray(24);

    const session = this.activeSession(sessionId);
    if (!session) {
      reply.header('X-Rodeo-E2E', 'revoked');
      return reply.code(403).send({ error: 'E2E browser session expired or revoked.', code: 'SESSION_INVALID' });
    }

    const reqIv = buildSeqIv(session.keys.c2sIvPrefix, seq);
    const reqAad = Buffer.from(`rodeo-e2e-v1:http-req:${sessionId}:${seq.toString()}`, 'utf8');
    let plain: Buffer;
    try {
      plain = openAesGcm(session.keys.c2sKey, reqIv, ctAndTag, reqAad);
    } catch {
      return reply.code(400).send({ error: 'E2E decryption failed.' });
    }
    if (!this.checkHttpSeq(session, seq)) {
      return reply.code(409).send({ error: 'Replayed or out-of-window E2E sequence number.' });
    }

    let inner: {
      header: { method?: string; url?: string; headers?: Record<string, string> };
      body: Buffer;
    };
    try {
      inner = decodeEnvelopePayload(plain);
    } catch {
      return reply.code(400).send({ error: 'Malformed E2E inner request.' });
    }

    const method = (inner.header.method ?? 'GET').toUpperCase();
    const url = inner.header.url ?? '';
    if (
      !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
      !url.startsWith('/api/') ||
      url.startsWith('/api/e2e/') ||
      url.startsWith('/api/cloud/admin/') ||
      url.startsWith('/api/cloud/pair/')
    ) {
      return reply.code(403).send({ error: 'Disallowed E2E RPC target.' });
    }

    const remoteHost = `${session.macId}.remote.rdo.run`;
    const forwardHeaders: Record<string, string> = {};
    if (inner.header.headers && typeof inner.header.headers === 'object') {
      for (const [k, v] of Object.entries(inner.header.headers)) {
        const lower = k.toLowerCase();
        if (
          typeof v !== 'string' ||
          lower === 'host' ||
          lower === 'origin' ||
          lower === 'cookie' ||
          lower === 'authorization' ||
          lower.startsWith('x-rodeo-internal') ||
          lower.startsWith('x-rodeo-admin')
        ) {
          continue;
        }
        forwardHeaders[lower] = v;
      }
    }
    forwardHeaders.host = remoteHost;
    forwardHeaders.origin = `https://${remoteHost}`;

    const injected = await app.inject({
      method: method as 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      url,
      headers: withInternalE2eRemote(forwardHeaders),
      ...(inner.body.length > 0 ? { payload: inner.body } : {}),
    });

    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(injected.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower === 'set-cookie' || lower === 'transfer-encoding' || lower === 'connection') continue;
      outHeaders[lower] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    if (url.split('?')[0] === '/api/health') {
      outHeaders['x-rodeo-device-name'] = encodeURIComponent(session.macName);
    }

    const resPlain = encodeEnvelopePayload({ status: injected.statusCode, headers: outHeaders }, injected.rawPayload);
    const resIv = buildSeqIv(session.keys.s2cIvPrefix, seq);
    const resAad = Buffer.from(`rodeo-e2e-v1:http-res:${sessionId}:${seq.toString()}`, 'utf8');
    const resCipher = sealAesGcm(session.keys.s2cKey, resIv, resPlain, resAad);

    const wireOut = Buffer.allocUnsafe(8 + resCipher.length);
    wireOut.writeBigUInt64BE(seq, 0);
    resCipher.copy(wireOut, 8);

    reply.header('Cache-Control', 'no-store');
    reply.type('application/octet-stream');
    return reply.send(wireOut);
  };

  attachEncryptedSocket(
    rawSocket: WebSocket,
    initialProgressMode: string | undefined,
    attachPlaintextSocket: (virtualSocket: WebSocket, progressMode?: string) => void,
  ): void {
    let session: InternalE2eSession | null = null;
    const serverNonce = randomBytes(32);
    let keys: ReturnType<typeof deriveSocketKeys>;
    let expectedInSeq = 1n;
    let nextOutSeq = 1n;
    let virtual: EncryptedWsAdapter | null = null;

    const authTimer = setTimeout(() => {
      if (!session) {
        try {
          rawSocket.close(4001, 'E2E authentication timeout');
        } catch {
          // ignore
        }
      }
    }, 8_000);
    authTimer.unref?.();

    const cleanup = () => {
      clearTimeout(authTimer);
      if (session) {
        session.sockets.delete(rawSocket);
      }
      virtual?.emit('close');
    };

    rawSocket.once('close', cleanup);
    rawSocket.on('pong', () => virtual?.emit('pong'));

    const sendEncrypted = (s: InternalE2eSession, plaintextUtf8: string) => {
      if (rawSocket.readyState !== 1) return;
      if (!this.isSessionAuthorized(s, this.now())) {
        this.terminateSession(s, 'Session expired or revoked');
        this.sessions.delete(s.sessionId);
        return;
      }
      const seq = nextOutSeq++;
      const iv = buildSeqIv(s.keys.wsS2cIvPrefix, seq);
      const aad = Buffer.from(`rodeo-e2e-v1:ws-s2c:${s.sessionId}:${seq.toString()}`, 'utf8');
      const ct = sealAesGcm(keys.s2c, iv, Buffer.from(plaintextUtf8, 'utf8'), aad);
      const frame = Buffer.allocUnsafe(8 + ct.length);
      frame.writeBigUInt64BE(seq, 0);
      ct.copy(frame, 8);
      rawSocket.send(frame);
    };

    rawSocket.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data);

      if (!session) {
        if (buf.length < 16 + 32 + 8 + 16) {
          rawSocket.close(4002, 'Malformed E2E WS auth');
          return;
        }
        const sessionId = buf.subarray(0, 16).toString('hex');
        const clientNonce = buf.subarray(16, 48);
        const seq = buf.readBigUInt64BE(48);
        if (seq !== 1n) {
          rawSocket.close(4002, 'Invalid E2E WS auth sequence');
          return;
        }
        const candidate = this.activeSession(sessionId);
        if (!candidate) {
          rawSocket.close(4003, 'Session expired or revoked');
          return;
        }
        keys = deriveSocketKeys(candidate.keys.wsRoot, serverNonce, clientNonce);
        const iv = buildSeqIv(candidate.keys.wsC2sIvPrefix, 1n);
        const aad = Buffer.from(`rodeo-e2e-v1:ws-c2s:${sessionId}:1`, 'utf8');
        let plain: Buffer;
        try {
          plain = openAesGcm(keys.c2s, iv, buf.subarray(56), aad);
          const parsed = JSON.parse(plain.toString('utf8')) as { type?: string; sessionId?: string };
          if (parsed.type !== 'e2e.auth' || parsed.sessionId !== sessionId) {
            throw Error('Bad auth payload');
          }
        } catch {
          rawSocket.close(4002, 'E2E WS auth decryption failed');
          return;
        }
        clearTimeout(authTimer);
        session = candidate;
        expectedInSeq = 2n;
        session.sockets.add(rawSocket);
        sendEncrypted(session, JSON.stringify({ type: 'e2e.ready' }));

        virtual = new EncryptedWsAdapter(rawSocket, (jsonText) => {
          if (session) sendEncrypted(session, jsonText);
        });
        attachPlaintextSocket(virtual as unknown as WebSocket, initialProgressMode);
        return;
      }

      const active = this.activeSession(session.sessionId);
      if (!active || buf.length < 8 + 16) {
        rawSocket.close(4003, 'Session expired or revoked');
        return;
      }
      const seq = buf.readBigUInt64BE(0);
      if (seq !== expectedInSeq) {
        rawSocket.close(4002, 'Out-of-order E2E WS frame');
        return;
      }
      expectedInSeq++;
      const iv = buildSeqIv(active.keys.wsC2sIvPrefix, seq);
      const aad = Buffer.from(`rodeo-e2e-v1:ws-c2s:${active.sessionId}:${seq.toString()}`, 'utf8');
      let plain: Buffer;
      try {
        plain = openAesGcm(keys.c2s, iv, buf.subarray(8), aad);
      } catch {
        rawSocket.close(4002, 'E2E WS frame tampering detected');
        return;
      }
      virtual?.emit('message', plain);
    });

    // The first binary frame challenges this socket only. The client replies
    // with session ID | client nonce | sequence | authenticated ciphertext.
    rawSocket.send(serverNonce);
  }
}

class EncryptedWsAdapter extends EventEmitter {
  constructor(
    private readonly raw: WebSocket,
    private readonly sendFn: (text: string) => void,
  ) {
    super();
  }

  get readyState(): number {
    return this.raw.readyState;
  }

  get bufferedAmount(): number {
    return this.raw.bufferedAmount ?? 0;
  }

  send(data: string | Buffer): void {
    this.sendFn(typeof data === 'string' ? data : data.toString('utf8'));
  }

  ping(): void {
    this.raw.ping?.();
  }

  terminate(): void {
    this.raw.terminate?.();
  }

  close(code?: number, reason?: string): void {
    this.raw.close(code, reason);
  }
}

export function registerBrowserE2eRoutes(
  app: FastifyInstance,
  e2e: BrowserE2eManager,
  mesh: { trustedDevices: TrustedDevices },
  attachPlaintextSocket: (socket: WebSocket, progressMode?: string) => void,
) {
  // ---- PUBLIC E2E BOOTSTRAP, APPROVAL CHALLENGE & OPAQUE RPC/WS ----
  app.get('/api/e2e/info', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return e2e.info();
  });

  app.post<{
    Body: {
      browserDeviceId?: string;
      browserPublicKey?: string;
      browserName?: string;
      nonce?: string;
      signature?: string;
    };
  }>('/api/e2e/approval/request', async (req, reply) => {
    const body = req.body ?? {};
    try {
      return await e2e.requestApproval({
        browserDeviceId: body.browserDeviceId ?? '',
        browserPublicKey: body.browserPublicKey ?? '',
        browserName: body.browserName,
        nonce: body.nonce ?? '',
        signature: body.signature ?? '',
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { challengeId: string } }>('/api/e2e/approval/:challengeId', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const status = e2e.getApprovalStatus(req.params.challengeId);
    if (!status) return reply.code(404).send({ error: 'Approval request not found.' });
    return status;
  });

  app.post<{
    Body: {
      browserDeviceId?: string;
      browserPublicKey?: string;
      browserEphPub?: string;
      clientNonce?: string;
      challengeId?: string;
      signature?: string;
    };
  }>('/api/e2e/session', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = req.body ?? {};
    try {
      return await e2e.createSession({
        browserDeviceId: body.browserDeviceId ?? '',
        browserPublicKey: body.browserPublicKey ?? '',
        browserEphPub: body.browserEphPub ?? '',
        clientNonce: body.clientNonce ?? '',
        challengeId: body.challengeId,
        signature: body.signature ?? '',
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({
        error: err instanceof Error ? err.message : String(err),
        ...(code ? { code } : {}),
      });
    }
  });

  app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post('/api/e2e/rpc', async (req, reply) => e2e.handleRpc(app, req, reply));
  });

  app.get<{ Querystring: { progress?: string } }>('/ws/e2e', { websocket: true }, (socket, req) => {
    e2e.attachEncryptedSocket(socket, req.query.progress, attachPlaintextSocket);
  });

  // ---- LOCAL MAC LOOPBACK PENDING APPROVALS ----
  app.get('/api/cloud/approvals', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    return { approvals: e2e.listPendingApprovals(), activeSessions: e2e.listActiveSessions() };
  });

  app.post<{ Params: { challengeId: string } }>('/api/cloud/approvals/:challengeId/deny', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    try {
      return e2e.denyApprovalLocally(req.params.challengeId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- TRUSTED ADMIN DEVICE SIGNED RPCs (OVER DIRECT E2E MESH) ----
  // Capture exact raw wire bytes on /api/cloud/admin/* so admin signature verification
  // is completely independent of JSON key ordering across Swift/Android/TS encoders.
  const rawAdminBodies = new WeakMap<FastifyRequest, string>();
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (!req.url.startsWith('/api/cloud/admin/') || req.method === 'GET' || req.method === 'HEAD') {
      return payload;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of payload) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > 16 * 1024) throw Object.assign(Error('Admin request body too large.'), { statusCode: 413 });
      chunks.push(buf);
    }
    const combined = Buffer.concat(chunks);
    rawAdminBodies.set(req, combined.toString('utf8'));
    const { Readable } = await import('node:stream');
    return Readable.from([combined]);
  });

  const rawJsonBody = (req: FastifyRequest) =>
    rawAdminBodies.get(req) ??
    (req.body === undefined || req.body === null
      ? ''
      : typeof req.body === 'string'
        ? req.body
        : JSON.stringify(req.body));

  app.get('/api/cloud/admin/approvals', async (req, reply) => {
    try {
      await e2e.verifyAdminRequest(req, '');
      return {
        enforced: mesh.trustedDevices.state().enforced,
        approvals: e2e.listPendingApprovals(),
      };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 403;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{
    Params: { challengeId: string };
    Body: {
      decision?: BrowserApprovalDecision;
      grantExpiresAt?: string;
      grantSignature?: string;
    };
  }>('/api/cloud/admin/approvals/:challengeId/decide', async (req, reply) => {
    try {
      // Canonical body for admin RPC signature: clients send JSON matching exact key order
      // or pass raw payload via header? Even cleaner: verify canonical JSON or accept raw body!
      const { adminDeviceId } = await e2e.verifyAdminRequest(req, rawJsonBody(req));
      const body = req.body ?? {};
      return e2e.decideApprovalByAdmin({
        adminDeviceId,
        challengeId: req.params.challengeId,
        decision: body.decision as BrowserApprovalDecision,
        grantExpiresAt: body.grantExpiresAt,
        grantSignature: body.grantSignature,
      });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/cloud/admin/devices', async (req, reply) => {
    try {
      await e2e.verifyAdminRequest(req, '');
      return {
        ...mesh.trustedDevices.list(),
        activeSessions: e2e.listActiveSessions(),
      };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 403;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Body: { deviceId?: string } }>('/api/cloud/admin/devices/revoke', async (req, reply) => {
    try {
      await e2e.verifyAdminRequest(req, rawJsonBody(req));
      const id = req.body?.deviceId ?? '';
      const removed = e2e.revokeDeviceOrSession(id);
      if (!removed) return reply.code(404).send({ error: 'Device or session not found.' });
      return {
        removed,
        ...mesh.trustedDevices.list(),
        activeSessions: e2e.listActiveSessions(),
      };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Body: { enforced?: boolean } }>('/api/cloud/admin/devices/enforce', async (req, reply) => {
    try {
      await e2e.verifyAdminRequest(req, rawJsonBody(req));
      if (typeof req.body?.enforced !== 'boolean') {
        return reply.code(400).send({ error: 'enforced must be a boolean.' });
      }
      mesh.trustedDevices.setEnforced(req.body.enforced);
      return {
        ...mesh.trustedDevices.list(),
        activeSessions: e2e.listActiveSessions(),
      };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
