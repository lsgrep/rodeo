import { DeviceKey } from '../cloud/deviceKey.js';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { LiveQuotaSummary } from '@rodeo/protocol';

export type LiveAccount = () => Promise<{ access_token: string; deviceId: string } | null>;
const gateway = 'https://api.rdo.run/v1/live';

function failure(message: string, statusCode = 503) {
  return Object.assign(new Error(message), { statusCode });
}

async function accounting(account: LiveAccount, request: typeof fetch, body?: { mode: string; client_pub: string; idempotency_key: string }, home?: string) {
  const token = await account();
  if (!token) throw failure('Sign in to Rodeo on your Mac to use managed Live.', 401);
  let signed;
  if (body && home) {
    const issued = Math.floor(Date.now() / 1000);
    const message = ['rodeo-live-device-v1', token.deviceId, body.mode, body.client_pub, body.idempotency_key, issued].join(':');
    signed = { ...body, device_id: token.deviceId, issued_at: issued,
      device_proof: DeviceKey.load(home).sign(Buffer.from(message)).toString('base64url') };
  }
  const res = await request(gateway + (body ? '/grants' : '/quota'), {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' },
    body: signed ? JSON.stringify(signed) : undefined,
  });
  if (res.status === 402) throw failure('Live quota reached.', 402);
  if (!res.ok) throw failure('Managed Live access is unavailable.', res.status);
  return res;
}

export async function liveQuota(account: LiveAccount, request: typeof fetch): Promise<LiveQuotaSummary> {
  const q = await (await accounting(account, request)).json();
  if (!q.enabled || !q.eligible || typeof q.quota_exhausted !== 'boolean') {
    throw failure('Managed Live is unavailable.');
  }
  return { quotaExhausted: q.quota_exhausted, remainingMicrodollars: q.remaining_microdollars, talkSecondsUsed: q.talk_seconds_used };
}

export async function managedTurn(home: string, url: string, account: LiveAccount, request: typeof fetch) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.origin === new URL(gateway).origin) throw failure('Invalid managed Live endpoint.');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'jwk' }).x;
  if (!pub) throw failure('Could not create Live key.');
  const { grant, grant_id } = await (await accounting(account, request, {
    mode: 'ask', client_pub: pub, idempotency_key: randomUUID(),
  }, home)).json();
  if (typeof grant !== 'string' || typeof grant_id !== 'string') throw failure('Invalid Live grant.');
  let handle: string | null = null;
  let started = false;
  return async (body: object, signal: AbortSignal) => {
    if (started && !handle) throw failure('Live turn limit reached.', 429);
    const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const proof = sign(null, Buffer.from(`rodeo-live-proof-v1:${grant_id}:ask:${digest}`), privateKey).toString('base64url');
    const res = await request(new URL('/v1/live/ask', endpoint), {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(started ? { turn_handle: handle } : { grant }), proof, body }),
    });
    started = true;
    handle = res.headers.get('X-Rodeo-Turn-Handle');
    if (!res.ok) throw failure(res.status === 402 ? 'Live quota reached.' : 'Managed Live could not complete this turn.', res.status);
    return res;
  };
}
