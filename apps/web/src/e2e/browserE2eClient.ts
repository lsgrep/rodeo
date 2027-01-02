import { machineId } from '../routing';
import { decodeBase64Strict, verifyCanonicalDeviceSignature } from './ed25519Verify';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

const IDB_NAME = 'rodeo-e2e-v1';
const IDB_STORE = 'keystore';
const IDENTITY_KEY = 'browser-identity';
const PINNED_MACS_KEY = 'pinned-macs';

export type MacE2eInfo = {
  version: 1;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  enforced: boolean;
  hasAdminDevice: boolean;
  timestamp: number;
  nonce: string;
  macSignature: string;
};

export type BrowserApprovalChallenge = {
  challengeId: string;
  challengeNonce: string;
  macId: string;
  macName: string;
  macPublicKey: string;
  macKeyFingerprint: string;
  confirmCode: string;
  qrUri: string;
  state: 'pending' | 'approved' | 'redeemed' | 'denied' | 'expired';
  expiresAt: string;
};

type BrowserIdentityRecord = {
  deviceId: string;
  publicKeyText: string;
  privateKey: CryptoKey;
};

type ActiveClientSession = {
  sessionId: string;
  sessionIdBytes: Uint8Array;
  macId: string;
  macName: string;
  mode: 'allow_once' | 'remember_30d';
  expiresAtMs: number;
  c2sKey: CryptoKey;
  s2cKey: CryptoKey;
  wsRoot: CryptoKey;
  c2sIvPrefix: Uint8Array;
  s2cIvPrefix: Uint8Array;
  wsC2sIvPrefix: Uint8Array;
  wsS2cIvPrefix: Uint8Array;
  nextHttpSeq: bigint;
};

let activeSession: ActiveClientSession | null = null;
let e2eRequiredForHost = false;
let browserIdentity: Promise<BrowserIdentityRecord> | undefined;
const memoryPinnedMacs = new Map<string, string>();

export function isRemoteMachineOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return Boolean(machineId(host)) && host !== 'guest.remote.rdo.run';
}

export function isBrowserE2eActive(): boolean {
  return e2eRequiredForHost || activeSession !== null;
}

export function clearActiveBrowserE2eSession(lockUi = true): void {
  activeSession = null;
  if (lockUi && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('rodeo:e2e-lock'));
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function buildSeqIv(prefix4: Uint8Array, seq: bigint): Uint8Array {
  const iv = new Uint8Array(12);
  iv.set(prefix4.subarray(0, 4), 0);
  new DataView(iv.buffer).setBigUint64(4, seq, false);
  return iv;
}

export async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function computeBrowserApprovalSas(fields: {
  macId: string;
  macKeyFingerprint: string;
  challengeId: string;
  challengeNonce: string;
  browserDeviceId: string;
  browserPublicKey: string;
}): Promise<string> {
  const text = [
    'rodeo-browser-approve-v1:sas',
    fields.macId,
    fields.macKeyFingerprint,
    fields.challengeId,
    fields.challengeNonce,
    fields.browserDeviceId,
    fields.browserPublicKey,
  ].join('\n');
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  const num = new DataView(digest).getUint32(0, false) % 1_000_000;
  return String(num).padStart(6, '0');
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? Error('IndexedDB open failed'));
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openIdb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbWrite(key: string, value: unknown, mode: 'add' | 'put'): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE)[mode](value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function loadOrCreateBrowserIdentity(): Promise<BrowserIdentityRecord> {
  // Share the first lookup and key generation across simultaneous bootstraps.
  // Keep the result for this tab even when private browsing blocks storage.
  return browserIdentity ??= readOrCreateIdentity().catch(error => {
    browserIdentity = undefined;
    throw error;
  });
}

async function readOrCreateIdentity(): Promise<BrowserIdentityRecord> {
  const existing = await idbGet<BrowserIdentityRecord>(IDENTITY_KEY).catch(() => undefined);
  if (existing?.deviceId && existing.publicKeyText && existing.privateKey) return existing;

  // Non-extractable private key so scripts cannot export raw private key material.
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const publicKeyText = 'p256:' + bytesToBase64(rawPub);
  const deviceId = 'browser-' + crypto.randomUUID().toLowerCase();
  const record: BrowserIdentityRecord = {
    deviceId,
    publicKeyText,
    privateKey: pair.privateKey,
  };
  try {
    // A second tab may have enrolled while this tab was generating its key.
    await idbWrite(IDENTITY_KEY, record, 'add');
  } catch (error) {
    if (error instanceof DOMException && error.name === 'ConstraintError') {
      const winner = await idbGet<BrowserIdentityRecord>(IDENTITY_KEY);
      if (winner?.deviceId && winner.publicKeyText && winner.privateKey) return winner;
      throw error;
    }
  }
  return record;
}

export async function getPinnedMacKey(macId: string): Promise<string | undefined> {
  const normalized = macId.toLowerCase();
  try {
    const map = (await idbGet<Record<string, string>>(PINNED_MACS_KEY)) ?? {};
    return map[normalized] ?? memoryPinnedMacs.get(normalized);
  } catch {
    return memoryPinnedMacs.get(normalized);
  }
}

export async function pinMacKey(macId: string, macPublicKey: string): Promise<void> {
  const normalized = macId.toLowerCase();
  memoryPinnedMacs.set(normalized, macPublicKey);
  try {
    const map = (await idbGet<Record<string, string>>(PINNED_MACS_KEY)) ?? {};
    map[normalized] = macPublicKey;
    await idbWrite(PINNED_MACS_KEY, map, 'put');
  } catch {
    // ignore
  }
}

export async function clearPinnedMacKey(macId: string): Promise<void> {
  const normalized = macId.toLowerCase();
  memoryPinnedMacs.delete(normalized);
  try {
    const map = (await idbGet<Record<string, string>>(PINNED_MACS_KEY)) ?? {};
    delete map[normalized];
    await idbWrite(PINNED_MACS_KEY, map, 'put');
  } catch {
    // ignore
  }
}

async function signBrowserTranscript(identity: BrowserIdentityRecord, transcript: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    encoder.encode(transcript),
  );
  return bytesToBase64(new Uint8Array(sig));
}

function detectBrowserLabel(): string {
  if (typeof navigator === 'undefined') return 'Web browser';
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua) && !/Chromium\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Mac OS X|Macintosh/.test(ua)
    ? 'macOS'
    : /Windows/.test(ua)
      ? 'Windows'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Android/.test(ua)
          ? 'Android'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

export async function fetchMacE2eInfo(signal?: AbortSignal): Promise<MacE2eInfo | null> {
  const res = await fetch('/api/e2e/info', { cache: 'no-store', redirect: 'error', signal });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw Error(`Could not verify Mac E2E status (HTTP ${res.status}).`);
  }
  const info = (await res.json()) as MacE2eInfo;
  const fp = await sha256Base64Url(info.macPublicKey);
  if (fp !== info.macKeyFingerprint) {
    throw Error('Mac public key fingerprint mismatch.');
  }
  const infoMsg = encoder.encode(
    [
      'rodeo-browser-e2e-v1:info',
      info.macId,
      info.macPublicKey,
      info.enforced ? '1' : '0',
      info.hasAdminDevice ? '1' : '0',
      String(info.timestamp),
      info.nonce,
    ].join('\n'),
  );
  const validSig = await verifyCanonicalDeviceSignature(info.macPublicKey, infoMsg, info.macSignature);
  if (!validSig) {
    throw Error('Mac E2E handshake signature verification failed.');
  }
  return info;
}

async function deriveWebCryptoSessionKeys(params: {
  sharedSecret: ArrayBuffer;
  macId: string;
  browserDeviceId: string;
  sessionId: string;
  clientNonce: string;
}) {
  const saltBytes = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      encoder.encode(['rodeo-e2e-v1:salt', params.macId, params.browserDeviceId, params.sessionId, params.clientNonce].join('\n')),
    ),
  );
  const baseKey = await crypto.subtle.importKey('raw', params.sharedSecret, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const deriveAes = (info: string, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: encoder.encode(info) },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      usages,
    );
  const deriveIvPrefix = async (info: string) =>
    new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: encoder.encode(info) }, baseKey, 32),
    );

  const [c2sKey, s2cKey, wsRoot, c2sIvPrefix, s2cIvPrefix, wsC2sIvPrefix, wsS2cIvPrefix] = await Promise.all([
    deriveAes('rodeo-e2e-v1:c2s:key', ['encrypt']),
    deriveAes('rodeo-e2e-v1:s2c:key', ['decrypt']),
    crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: saltBytes, info: encoder.encode('rodeo-e2e-v1:ws-root') },
      baseKey, 256,
    ).then((raw) => crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])),
    deriveIvPrefix('rodeo-e2e-v1:c2s:iv'),
    deriveIvPrefix('rodeo-e2e-v1:s2c:iv'),
    deriveIvPrefix('rodeo-e2e-v1:ws-c2s:iv'),
    deriveIvPrefix('rodeo-e2e-v1:ws-s2c:iv'),
  ]);

  return { c2sKey, s2cKey, wsRoot, c2sIvPrefix, s2cIvPrefix, wsC2sIvPrefix, wsS2cIvPrefix };
}

export async function openBrowserE2eSession(
  info: MacE2eInfo,
  challengeId?: string,
): Promise<{ ok: true } | { ok: false; code?: string; error: string }> {
  const pinned = await getPinnedMacKey(info.macId);
  if (pinned && pinned !== info.macPublicKey) {
    return {
      ok: false,
      code: 'MAC_KEY_CHANGED',
      error: 'This Mac’s device key changed since you last paired this browser.',
    };
  }

  const identity = await loadOrCreateBrowserIdentity();
  const ecdhPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const rawBrowserEph = new Uint8Array(await crypto.subtle.exportKey('raw', ecdhPair.publicKey));
  const browserEphPub = bytesToBase64(rawBrowserEph);
  const clientNonceBytes = crypto.getRandomValues(new Uint8Array(24));
  const clientNonce = bytesToBase64Url(clientNonceBytes);

  const initTranscript = [
    'rodeo-e2e-session-v1:init',
    info.macId,
    info.macKeyFingerprint,
    identity.deviceId,
    identity.publicKeyText,
    browserEphPub,
    clientNonce,
    challengeId ?? '',
  ].join('\n');
  const signature = await signBrowserTranscript(identity, initTranscript);

  const res = await fetch('/api/e2e/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    body: JSON.stringify({
      browserDeviceId: identity.deviceId,
      browserPublicKey: identity.publicKeyText,
      browserEphPub,
      clientNonce,
      ...(challengeId ? { challengeId } : {}),
      signature,
    }),
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    return { ok: false, code: body.code, error: body.error ?? `HTTP ${res.status}` };
  }

  const ack = (await res.json()) as {
    sessionId: string;
    macId: string;
    macName: string;
    macPublicKey: string;
    macEphPub: string;
    mode: 'allow_once' | 'remember_30d';
    expiresAt: string;
    macSignature: string;
  };

  if (ack.macId !== info.macId || ack.macPublicKey !== info.macPublicKey) {
    return { ok: false, code: 'KEY_MISMATCH', error: 'Mac identity mismatch during E2E session setup.' };
  }

  const ackMsg = encoder.encode(
    [
      'rodeo-e2e-session-v1:ack',
      ack.macId,
      ack.macPublicKey,
      identity.deviceId,
      identity.publicKeyText,
      ack.sessionId,
      clientNonce,
      browserEphPub,
      ack.macEphPub,
      ack.mode,
      ack.expiresAt,
    ].join('\n'),
  );
  const sigOk = await verifyCanonicalDeviceSignature(ack.macPublicKey, ackMsg, ack.macSignature);
  if (!sigOk) {
    return { ok: false, code: 'BAD_MAC_SIG', error: 'Mac signature over E2E key exchange failed verification.' };
  }

  const rawMacEph = decodeBase64Strict(ack.macEphPub, 65);
  if (!rawMacEph || rawMacEph[0] !== 0x04) {
    return { ok: false, code: 'BAD_ECDH', error: 'Invalid Mac ephemeral ECDH public key.' };
  }
  const macEphKey = await crypto.subtle.importKey(
    'raw',
    rawMacEph as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedSecret = await crypto.subtle.deriveBits({ name: 'ECDH', public: macEphKey }, ecdhPair.privateKey, 256);
  const derived = await deriveWebCryptoSessionKeys({
    sharedSecret,
    macId: ack.macId,
    browserDeviceId: identity.deviceId,
    sessionId: ack.sessionId,
    clientNonce,
  });

  await pinMacKey(ack.macId, ack.macPublicKey);
  activeSession = {
    sessionId: ack.sessionId,
    sessionIdBytes: hexToBytes(ack.sessionId),
    macId: ack.macId,
    macName: ack.macName,
    mode: ack.mode,
    expiresAtMs: Date.parse(ack.expiresAt),
    ...derived,
    nextHttpSeq: 1n,
  };
  e2eRequiredForHost = true;
  return { ok: true };
}

export type BootstrapE2eResult =
  | { kind: 'ready' }
  | { kind: 'approval_required'; info: MacE2eInfo; keyChanged?: boolean }
  | { kind: 'error'; message: string };

export async function bootstrapBrowserE2e(signal?: AbortSignal): Promise<BootstrapE2eResult> {
  if (!isRemoteMachineOrigin()) return { kind: 'ready' };
  if (activeSession && Date.now() < activeSession.expiresAtMs) {
    return { kind: 'ready' };
  }
  const info = await fetchMacE2eInfo(signal);
  if (!info || !info.enforced) {
    e2eRequiredForHost = false;
    return { kind: 'ready' };
  }
  e2eRequiredForHost = true;
  if (!info.hasAdminDevice) {
    return { kind: 'approval_required', info };
  }
  const attempt = await openBrowserE2eSession(info);
  if (attempt.ok) return { kind: 'ready' };
  if (attempt.code === 'MAC_KEY_CHANGED') {
    return { kind: 'approval_required', info, keyChanged: true };
  }
  return { kind: 'approval_required', info };
}

export async function requestBrowserApprovalChallenge(info: MacE2eInfo): Promise<BrowserApprovalChallenge> {
  const identity = await loadOrCreateBrowserIdentity();
  const browserName = detectBrowserLabel();
  const transcript = [
    'rodeo-browser-approve-v1:request',
    info.macId,
    info.macKeyFingerprint,
    info.nonce,
    identity.deviceId,
    identity.publicKeyText,
    browserName,
  ].join('\n');
  const signature = await signBrowserTranscript(identity, transcript);

  const res = await fetch('/api/e2e/approval/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    body: JSON.stringify({
      browserDeviceId: identity.deviceId,
      browserPublicKey: identity.publicKeyText,
      browserName,
      nonce: info.nonce,
      signature,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Error((body as { error?: string }).error ?? `Approval request failed (HTTP ${res.status})`);
  }

  const expectedCode = await computeBrowserApprovalSas({
    macId: body.macId,
    macKeyFingerprint: body.macKeyFingerprint,
    challengeId: body.challengeId,
    challengeNonce: body.challengeNonce,
    browserDeviceId: identity.deviceId,
    browserPublicKey: identity.publicKeyText,
  });
  if (expectedCode !== body.confirmCode || body.macId !== info.macId || body.macPublicKey !== info.macPublicKey) {
    throw Error('Verification code mismatch from server.');
  }

  const params = new URLSearchParams({
    v: '1',
    m: body.macId,
    fp: body.macKeyFingerprint,
    c: body.challengeId,
    code: expectedCode,
  });
  return {
    challengeId: body.challengeId,
    challengeNonce: body.challengeNonce,
    macId: body.macId,
    macName: body.macName,
    macPublicKey: body.macPublicKey,
    macKeyFingerprint: body.macKeyFingerprint,
    confirmCode: expectedCode,
    qrUri: `rodeo://approve-browser?${params.toString()}`,
    state: body.state,
    expiresAt: body.expiresAt,
  };
}

export async function checkBrowserApprovalStatus(challengeId: string): Promise<{
  state: 'pending' | 'approved' | 'redeemed' | 'denied' | 'expired';
  expiresAt: string;
}> {
  const res = await fetch(`/api/e2e/approval/${encodeURIComponent(challengeId)}`, {
    cache: 'no-store',
    redirect: 'error',
  });
  if (!res.ok) throw Error('Approval challenge expired or unavailable.');
  return res.json();
}

function encodeInnerEnvelope(header: Record<string, unknown>, body: Uint8Array): Uint8Array {
  const headBytes = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + headBytes.length + body.length);
  new DataView(out.buffer).setUint32(0, headBytes.length, false);
  out.set(headBytes, 4);
  out.set(body, 4 + headBytes.length);
  return out;
}

function decodeInnerEnvelope<T>(raw: Uint8Array): { header: T; body: Uint8Array } {
  if (raw.length < 4) throw Error('Malformed E2E response envelope.');
  const headLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, false);
  if (headLen > 64 * 1024 || 4 + headLen > raw.length) {
    throw Error('Malformed E2E response header.');
  }
  const header = JSON.parse(decoder.decode(raw.subarray(4, 4 + headLen))) as T;
  const body = raw.subarray(4 + headLen);
  return { header, body };
}

async function serializeBody(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body == null) return new Uint8Array(0);
  if (typeof body === 'string') return encoder.encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof URLSearchParams) return encoder.encode(body.toString());
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return new Uint8Array(await new Response(body).arrayBuffer());
}

let silentReconnectInFlight: Promise<boolean> | null = null;

async function trySilentReconnect(): Promise<boolean> {
  if (silentReconnectInFlight) return silentReconnectInFlight;
  silentReconnectInFlight = (async () => {
    try {
      const info = await fetchMacE2eInfo(AbortSignal.timeout(8_000));
      if (!info || !info.enforced) return false;
      const res = await openBrowserE2eSession(info);
      return res.ok;
    } catch {
      return false;
    } finally {
      silentReconnectInFlight = null;
    }
  })();
  return silentReconnectInFlight;
}

export async function e2eApiFetch(url: string, init?: RequestInit, retried = false): Promise<Response> {
  if (!url.startsWith('/api/')) {
    return fetch(url, init);
  }
  let session = activeSession;
  if (!session) {
    if (!retried && (await trySilentReconnect())) {
      session = activeSession;
    }
    if (!session) {
      clearActiveBrowserE2eSession(true);
      return new Response(JSON.stringify({ error: 'Browser E2E approval required.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  const method = (init?.method ?? 'GET').toUpperCase();
  const inHeaders = new Headers(init?.headers);
  const checkGatewaySession = inHeaders.get('X-Rodeo-Session') === 'check';
  const innerHeaders: Record<string, string> = {};
  inHeaders.forEach((value, key) => {
    if (key.toLowerCase() !== 'x-rodeo-session') {
      innerHeaders[key] = value;
    }
  });

  const bodyBytes = await serializeBody(init?.body);
  const plainReq = encodeInnerEnvelope({ method, url, headers: innerHeaders }, bodyBytes);
  const seq = session.nextHttpSeq++;
  const reqIv = buildSeqIv(session.c2sIvPrefix, seq);
  const reqAad = encoder.encode(`rodeo-e2e-v1:http-req:${session.sessionId}:${seq.toString()}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: reqIv as BufferSource, additionalData: reqAad as BufferSource },
    session.c2sKey,
    plainReq as BufferSource,
  );
  const ctBytes = new Uint8Array(ctBuf);

  const wire = new Uint8Array(16 + 8 + ctBytes.length);
  wire.set(session.sessionIdBytes, 0);
  new DataView(wire.buffer).setBigUint64(16, seq, false);
  wire.set(ctBytes, 24);

  const outerHeaders: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
  if (checkGatewaySession) outerHeaders['X-Rodeo-Session'] = 'check';

  const outerRes = await fetch('/api/e2e/rpc', {
    method: 'POST',
    headers: outerHeaders,
    body: wire,
    cache: 'no-store',
    redirect: 'error',
    signal: init?.signal,
  });

  // Gateway cookie expired -> pass 401 X-Rodeo-Session: expired straight through for dashboard renewal.
  if (outerRes.status === 401 && outerRes.headers.get('X-Rodeo-Session') === 'expired') {
    return outerRes;
  }

  if (outerRes.status === 403 && outerRes.headers.get('X-Rodeo-E2E') === 'revoked') {
    activeSession = null;
    if (!retried && (await trySilentReconnect())) {
      return e2eApiFetch(url, init, true);
    }
    clearActiveBrowserE2eSession(true);
    return outerRes;
  }

  if (!outerRes.ok) {
    return outerRes;
  }

  const resWire = new Uint8Array(await outerRes.arrayBuffer());
  if (resWire.length < 8 + 16) {
    throw Error('Truncated E2E RPC response.');
  }
  const echoedSeq = new DataView(resWire.buffer, resWire.byteOffset, resWire.byteLength).getBigUint64(0, false);
  if (echoedSeq !== seq) {
    throw Error('Mismatched E2E RPC response sequence.');
  }
  const resIv = buildSeqIv(session.s2cIvPrefix, seq);
  const resAad = encoder.encode(`rodeo-e2e-v1:http-res:${session.sessionId}:${seq.toString()}`);
  const decBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: resIv as BufferSource, additionalData: resAad as BufferSource },
    session.s2cKey,
    resWire.subarray(8) as BufferSource,
  );
  const decoded = decodeInnerEnvelope<{ status: number; headers: Record<string, string> }>(new Uint8Array(decBuf));
  const status = decoded.header.status;
  const noBodyStatus = status === 204 || status === 205 || status === 304;
  const bodyCopy = noBodyStatus ? null : decoded.body.slice().buffer;
  return new Response(bodyCopy, {
    status,
    headers: decoded.header.headers,
  });
}

async function deriveSocketKeys(root: CryptoKey, serverNonce: Uint8Array, clientNonce: Uint8Array) {
  const salt = new Uint8Array(64);
  salt.set(serverNonce);
  salt.set(clientNonce, 32);
  const derive = (info: string, usage: KeyUsage) => crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(info) },
    root, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
  const [c2s, s2c] = await Promise.all([
    derive('rodeo-e2e-v1:ws-c2s:key', 'encrypt'),
    derive('rodeo-e2e-v1:ws-s2c:key', 'decrypt'),
  ]);
  return { c2s, s2c };
}

export class BrowserE2eSocket {
  readyState: number = WebSocket.CONNECTING;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;

  private ws?: WebSocket;
  private channel?: { session: ActiveClientSession; keys: Awaited<ReturnType<typeof deriveSocketKeys>> };
  private closed = false;
  private outSeq = 1n;
  private expectedInSeq = 1n;
  private outChain: Promise<void> = Promise.resolve();
  private inChain: Promise<void> = Promise.resolve();

  constructor(mode: 'summary' | 'delta') {
    void this.start(mode);
  }

  private async start(mode: 'summary' | 'delta') {
    let session = activeSession;
    if (!session) {
      if (await trySilentReconnect()) session = activeSession;
      if (!session) {
        this.fail(true);
        return;
      }
    }
    if (this.closed) return;

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/e2e?progress=${mode}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const captured = session;

    ws.onmessage = (ev) => {
      if (this.closed || !(ev.data instanceof ArrayBuffer)) return;
      const buf = new Uint8Array(ev.data);
      this.inChain = this.inChain
        .then(async () => {
          if (this.closed) return;
          if (!this.channel) {
            if (buf.length !== 32) return this.close();
            const nonce = crypto.getRandomValues(new Uint8Array(32));
            const keys = await deriveSocketKeys(captured.wsRoot, buf, nonce);
            if (this.closed) return;
            this.channel = { session: captured, keys };
            await this.writeFrame(JSON.stringify({ type: 'e2e.auth', sessionId: captured.sessionId }), nonce);
            return;
          }
          if (buf.length < 8 + 16) {
            this.close();
            return;
          }
          const seq = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getBigUint64(0, false);
          if (seq !== this.expectedInSeq) {
            this.close();
            return;
          }
          this.expectedInSeq++;
          const iv = buildSeqIv(captured.wsS2cIvPrefix, seq);
          const aad = encoder.encode(`rodeo-e2e-v1:ws-s2c:${captured.sessionId}:${seq.toString()}`);
          const plainBuf = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
            this.channel.keys.s2c,
            buf.subarray(8) as BufferSource,
          );
          const text = decoder.decode(new Uint8Array(plainBuf));
          if (seq === 1n) {
            const hello = JSON.parse(text) as { type?: string };
            if (hello.type !== 'e2e.ready') {
              this.close();
              return;
            }
            this.readyState = WebSocket.OPEN;
            this.onopen?.();
            return;
          }
          this.onmessage?.({ data: text });
        })
        .catch(() => this.close());
    };

    ws.onclose = (ev) => {
      if (ev.code === 4003 && activeSession === captured) {
        activeSession = null;
        void trySilentReconnect().then((ok) => {
          if (!ok) clearActiveBrowserE2eSession(true);
        });
      }
      this.fail(false);
    };

    ws.onerror = () => {
      // handled in onclose
    };
  }

  send(data: string) {
    if (this.closed || this.readyState !== WebSocket.OPEN) return;
    this.outChain = this.outChain.then(() => this.writeFrame(data)).catch(() => this.close());
  }

  private async writeFrame(data: string, clientNonce?: Uint8Array) {
    const ws = this.ws;
    if (!this.channel || this.closed || ws?.readyState !== WebSocket.OPEN) return;
    const { session, keys } = this.channel;
    const seq = this.outSeq++;
    const iv = buildSeqIv(session.wsC2sIvPrefix, seq);
    const aad = encoder.encode(`rodeo-e2e-v1:ws-c2s:${session.sessionId}:${seq}`);
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad }, keys.c2s, encoder.encode(data),
    );
    const offset = clientNonce ? 16 + 32 : 0;
    const frame = new Uint8Array(offset + 8 + ct.byteLength);
    if (clientNonce) {
      frame.set(session.sessionIdBytes);
      frame.set(clientNonce, 16);
    }
    new DataView(frame.buffer).setBigUint64(offset, seq, false);
    frame.set(new Uint8Array(ct), offset + 8);
    if (!this.closed && ws.readyState === WebSocket.OPEN) ws.send(frame);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = WebSocket.CLOSED;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.onclose?.();
  }

  private fail(lockUi: boolean) {
    if (lockUi) clearActiveBrowserE2eSession(true);
    this.close();
  }
}
