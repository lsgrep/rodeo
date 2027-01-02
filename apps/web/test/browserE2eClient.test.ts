import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { CloudAccount } from '../../server/src/cloud/account.js';
import {
  BrowserE2eManager,
  browserApprovalGrantMessage,
  registerBrowserE2eRoutes,
} from '../../server/src/cloud/browserE2e.js';
import { formatEd25519PublicKey } from '../../server/src/cloud/deviceCrypto.js';
import { FileStorage } from '../../server/src/cloud/fileStorage.js';
import { TrustedDevices } from '../../server/src/cloud/trustedDevices.js';
import { issueToken, protectHost, untrustedSockets } from '../../server/src/runtime/access.js';
import {
  BrowserE2eSocket,
  checkBrowserApprovalStatus,
  clearActiveBrowserE2eSession,
  e2eApiFetch,
  fetchMacE2eInfo,
  loadOrCreateBrowserIdentity,
  openBrowserE2eSession,
  requestBrowserApprovalChallenge,
} from '../src/e2e/browserE2eClient.js';
import { verifyCanonicalDeviceSignature } from '../src/e2e/ed25519Verify.js';

test('verifyCanonicalDeviceSignature verifies Ed25519 and rejects tampered messages or non-canonical base64', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubText = formatEd25519PublicKey(publicKey);
  const msg = new TextEncoder().encode('rodeo-e2e-test-message');
  const sig = sign(null, Buffer.from(msg), privateKey).toString('base64');

  assert.equal(await verifyCanonicalDeviceSignature(pubText, msg, sig), true);
  assert.equal(
    await verifyCanonicalDeviceSignature(pubText, new TextEncoder().encode('tampered'), sig),
    false,
  );
  assert.equal(await verifyCanonicalDeviceSignature(pubText + '$$$', msg, sig), false);
});

test('concurrent first opens share the same browser identity without IndexedDB', async () => {
  const [first, second] = await Promise.all([loadOrCreateBrowserIdentity(), loadOrCreateBrowserIdentity()]);
  assert.equal(first.deviceId, second.deviceId);
  assert.equal(first.publicKeyText, second.publicKeyText);
  assert.equal((await loadOrCreateBrowserIdentity()).deviceId, first.deviceId);
});

test('WebCrypto browser approval, encrypted RPC, socket reconnects and admin revocation', { timeout: 15000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-web-e2e-'));
  const macId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const storage = new FileStorage(join(home, 'cloud.json'));
  storage.setItem(
    'rodeo-cloud',
    JSON.stringify({
      access_token: 'tok',
      refresh_token: 'ref',
      token_type: 'bearer',
      expires_in: 86400,
      expires_at: Math.floor(Date.now() / 1000) + 86400,
      user: { id: 'u1', aud: 'authenticated', email: 'y@example.com', user_metadata: {}, app_metadata: {}, created_at: '' },
    }),
  );
  storage.setItem('rodeo-device', JSON.stringify({ id: macId, name: 'Studio Mac' }));

  const account = new CloudAccount(home);
  const trusted = new TrustedDevices(home);
  const { publicKey: phonePub, privateKey: phonePriv } = generateKeyPairSync('ed25519');
  trusted.add({
    deviceId: 'iphone-admin',
    publicKey: formatEd25519PublicKey(phonePub),
    role: 'admin',
    name: 'iPhone',
  });
  trusted.setEnforced(true);

  const e2e = new BrowserE2eManager(home, account, trusted);
  const app = Fastify({ logger: false, keepAliveTimeout: 500 });
  await app.register(websocket);
  protectHost(app, issueToken(home));
  app.post('/api/echo', async (req) => ({ received: req.body, ok: true }));
  registerBrowserE2eRoutes(app, e2e, { trustedDevices: trusted }, (socket) => {
    socket.on('message', (data) => socket.send(data));
  });
  await app.ready();

  const server = createServer((sock) => {
    untrustedSockets.add(sock);
    app.server.emit('connection', sock);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const origFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { location: new URL(baseUrl) }) });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' && input.startsWith('/') ? baseUrl + input : input;
    const headers = new Headers(init?.headers);
    headers.set('Origin', `https://${macId}.remote.rdo.run`);
    return origFetch(url, { ...init, headers });
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    if (originalWindow) globalThis.window = originalWindow;
    else Reflect.deleteProperty(globalThis, 'window');
    clearActiveBrowserE2eSession(false);
    e2e.close();
    server.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });

  const identity = await loadOrCreateBrowserIdentity();
  assert.ok(identity.publicKeyText.startsWith('p256:'));
  // Ensure private key is non-extractable!
  assert.equal(identity.privateKey.extractable, false);

  const info = await fetchMacE2eInfo();
  assert.ok(info);
  assert.equal(info.enforced, true);
  assert.equal(info.macName, 'Studio Mac');

  const challenge = await requestBrowserApprovalChallenge(info);
  assert.match(challenge.confirmCode, /^\d{6}$/);
  assert.ok(challenge.qrUri.startsWith('rodeo://approve-browser?'));

  // Simulate paired iPhone signing a Remember 30 days grant
  const grantExpiresAt = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
  const grantSig = sign(
    null,
    browserApprovalGrantMessage({
      macId: challenge.macId,
      macKeyFingerprint: challenge.macKeyFingerprint,
      challengeId: challenge.challengeId,
      challengeNonce: challenge.challengeNonce,
      browserDeviceId: identity.deviceId,
      browserPublicKey: identity.publicKeyText,
      decision: 'remember_30d',
      grantExpiresAt,
    }),
    phonePriv,
  ).toString('base64');

  e2e.decideApprovalByAdmin({
    adminDeviceId: 'iphone-admin',
    challengeId: challenge.challengeId,
    decision: 'remember_30d',
    grantExpiresAt,
    grantSignature: grantSig,
  });

  const polled = await checkBrowserApprovalStatus(challenge.challengeId);
  assert.equal(polled.state, 'approved');

  const freshInfo = (await fetchMacE2eInfo())!;
  const opened = await openBrowserE2eSession(freshInfo, challenge.challengeId);
  assert.deepEqual(opened, { ok: true });

  // Send an encrypted POST /api/echo request via e2eApiFetch!
  const res = await e2eApiFetch('/api/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'private workspace secret' }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    received: { prompt: 'private workspace secret' },
    ok: true,
  });

  // Exercise the real WebCrypto client twice with one approval and one HTTP session.
  async function exchange() {
    const socket = new BrowserE2eSocket('summary');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => socket.close(), 5000);
      socket.onopen = () => socket.send('session.watch');
      socket.onmessage = ({ data }) => {
        resolve(data);
        socket.close();
      };
      socket.onclose = () => {
        clearTimeout(timer);
        reject(Error('Encrypted socket closed before echo'));
      };
    });
  }
  assert.equal(await exchange(), 'session.watch');
  assert.equal(await exchange(), 'session.watch');
  assert.equal(e2e.listActiveSessions().length, 1);

  // Both the original session and a later silent login belong to the same admin.
  assert.deepEqual(await openBrowserE2eSession(freshInfo), { ok: true });
  assert.deepEqual(e2e.listActiveSessions().map(s => s.approvedByDeviceId), ['iphone-admin', 'iphone-admin']);
  const resumed = new BrowserE2eSocket('delta');
  await new Promise<void>((resolve, reject) => {
    resumed.onopen = resolve;
    resumed.onclose = () => reject(Error('Could not reopen remembered browser'));
  });
  // 4003 triggers a silent reconnect. The revoked grant must cause a UI lock.
  const locked = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Browser stayed unlocked after revocation')), 5000);
    window.addEventListener('rodeo:e2e-lock', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
  assert.equal(e2e.revokeDeviceOrSession('iphone-admin'), true);
  await locked;
  assert.equal(resumed.readyState, WebSocket.CLOSED);
  assert.deepEqual(e2e.listActiveSessions(), []);
  assert.equal((await openBrowserE2eSession(freshInfo)).ok, false);
});
