import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  createECDH,
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { CloudAccount } from '../src/cloud/account.js';
import {
  BrowserE2eManager,
  adminRpcMessage,
  browserApprovalGrantMessage,
  browserApprovalRequestMessage,
  browserApprovalSasCode,
  buildSeqIv,
  decodeEnvelopePayload,
  deriveE2eSessionKeys,
  deriveSocketKeys,
  e2eSessionAckMessage,
  e2eSessionInitMessage,
  encodeEnvelopePayload,
  openAesGcm,
  registerBrowserE2eRoutes,
  sealAesGcm,
} from '../src/cloud/browserE2e.js';
import {
  formatEd25519PublicKey,
  formatP256PublicKey,
  signP256Raw,
  verifyDeviceSignature,
} from '../src/cloud/deviceCrypto.js';
import { FileStorage } from '../src/cloud/fileStorage.js';
import { TrustedDevices } from '../src/cloud/trustedDevices.js';
import { issueToken, meshSockets, protectHost, untrustedSockets } from '../src/runtime/access.js';

function makeEd25519Actor() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyText: formatEd25519PublicKey(publicKey),
    sign: (msg: Buffer) => sign(null, msg, privateKey).toString('base64'),
  };
}

function makeWebCryptoLikeBrowser(id: string, name: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    deviceId: id,
    name,
    publicKeyText: formatP256PublicKey(publicKey),
    sign: (msg: Buffer) => signP256Raw(privateKey, msg).toString('base64'),
  };
}

async function setupE2eHarness(t: { after: (fn: () => Promise<void> | void) => void }) {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-e2e-'));
  let clock = Date.parse('2026-12-30T16:00:00.000Z');
  const macId = '11111111-2222-4333-8444-555555555555';
  const storage = new FileStorage(join(home, 'cloud.json'));
  storage.setItem(
    'rodeo-cloud',
    JSON.stringify({
      access_token: 'tok',
      refresh_token: 'ref',
      token_type: 'bearer',
      expires_in: 86400,
      expires_at: Math.floor(Date.now() / 1000) + 86400,
      user: {
        id: 'u1',
        aud: 'authenticated',
        email: 'y@example.com',
        user_metadata: { full_name: 'Sam' },
        app_metadata: {},
        created_at: '',
      },
    }),
  );
  storage.setItem('rodeo-device', JSON.stringify({ id: macId, name: 'Sam MacBook' }));

  const account = new CloudAccount(home);
  const trusted = new TrustedDevices(home);
  const notifications: string[] = [];
  const e2e = new BrowserE2eManager(
    home,
    account,
    trusted,
    { onApprovalRequested: (cid) => notifications.push(cid) },
    () => clock,
  );

  const app = Fastify({ logger: false, keepAliveTimeout: 500 });
  const localToken = issueToken(home);
  await app.register(websocket);
  protectHost(app, localToken);

  app.get('/remote.html', async (_req, reply) => reply.type('text/html').send('<!doctype html><title>Rodeo</title>'));
  app.get('/api/health', async () => ({ ok: true, repoRoot: '/workspace' }));
  // Register real targets so a 404 verifies browser isolation, not an absent route.
  app.get('/api/live/status', async () => ({ configured: true }));
  app.post('/api/live/session', async () => ({ sdp: 'private' }));
  app.get('/api/secret', async () => ({ secret: 'top-secret-workspace-diff' }));
  app.post('/api/cloud/devices/reset', async (req, reply) => {
    if (meshSockets.has(req.raw.socket)) return reply.code(403).send({ error: 'Not allowed' });
    trusted.reset();
    return { ok: true };
  });

  const wsClients = new Set<WebSocket>();
  registerBrowserE2eRoutes(app, e2e, { trustedDevices: trusted }, (virtualSocket) => {
    wsClients.add(virtualSocket);
    virtualSocket.once('close', () => wsClients.delete(virtualSocket));
    virtualSocket.send(JSON.stringify({ type: 'state.updated' }));
    virtualSocket.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString('utf8'));
      virtualSocket.send(JSON.stringify({ type: 'echo', got: msg }));
    });
  });

  await app.ready();

  // Start two real TCP listeners forwarding into app.server:
  // 1) untrustedServer -> untrustedSockets (simulating Gateway over FrameUntrusted)
  // 2) meshServer -> meshSockets (simulating paired iPhone over DirectMesh WireGuard)
  const untrustedServer = createServer((sock) => {
    untrustedSockets.add(sock);
    app.server.emit('connection', sock);
  });
  await new Promise<void>((resolve) => untrustedServer.listen(0, '127.0.0.1', resolve));
  const untrustedPort = (untrustedServer.address() as AddressInfo).port;

  const meshServer = createServer((sock) => {
    meshSockets.add(sock);
    app.server.emit('connection', sock);
  });
  await new Promise<void>((resolve) => meshServer.listen(0, '127.0.0.1', resolve));
  const meshPort = (meshServer.address() as AddressInfo).port;

  t.after(async () => {
    e2e.close();
    untrustedServer.close();
    meshServer.close();
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });

  return {
    macId,
    trusted,
    e2e,
    notifications,
    wsClients,
    untrustedBase: `http://127.0.0.1:${untrustedPort}`,
    untrustedWsBase: `ws://127.0.0.1:${untrustedPort}`,
    meshBase: `http://127.0.0.1:${meshPort}`,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function signedAdminHeaders(params: {
  adminId: string;
  adminSign: (m: Buffer) => string;
  macId: string;
  method: string;
  path: string;
  timestampMs: number;
  rawBody?: string;
}) {
  const nonce = randomBytes(16).toString('base64url');
  const timestamp = String(params.timestampMs);
  const bodySha256 = createHash('sha256').update(params.rawBody ?? '', 'utf8').digest('hex');
  const sig = params.adminSign(
    adminRpcMessage({
      macId: params.macId,
      method: params.method,
      path: params.path,
      timestamp,
      nonce,
      bodySha256,
    }),
  );
  return {
    'x-rodeo-admin-id': params.adminId,
    'x-rodeo-admin-ts': timestamp,
    'x-rodeo-admin-nonce': nonce,
    'x-rodeo-admin-sig': sig,
  };
}

test('RIP-0022 Phase 2: untrusted carrier blocks plaintext APIs/WS, enforces admin-signed grants, E2E HTTP/WS, Allow once vs Remember 30d, and immediate revocation', async (t) => {
  const h = await setupE2eHarness(t);
  const iphone = makeEd25519Actor();
  const nonAdminPeer = makeEd25519Actor();
  const browserOnce = makeWebCryptoLikeBrowser('browser-once-1', 'Safari on Borrowed Mac');
  const browserRemember = makeWebCryptoLikeBrowser('browser-rem-1', 'Chrome on Work Laptop');

  h.trusted.add({ deviceId: 'iphone-1', publicKey: iphone.publicKeyText, role: 'admin', name: 'Sam iPhone' }, new Date(h.now()));
  h.trusted.add({ deviceId: 'peer-1', publicKey: nonAdminPeer.publicKeyText, role: 'peer', name: 'Linux Box' }, new Date(h.now()));
  h.trusted.setEnforced(true);

  const remoteOrigin = `https://${h.macId}.remote.rdo.run`;

  // 1. Gate #2: Valid gateway proxy connection WITHOUT E2E grant cannot read plaintext /api/* or /ws,
  //    nor reach admin RPCs on the untrusted carrier!
  const htmlRes = await fetch(`${h.untrustedBase}/remote.html`);
  assert.equal(htmlRes.status, 200);

  const plainSecret = await fetch(`${h.untrustedBase}/api/secret`);
  assert.equal(plainSecret.status, 403);
  assert.equal((await plainSecret.json()).code, 'E2E_REQUIRED');

  const plainHealth = await fetch(`${h.untrustedBase}/api/health`);
  assert.equal(plainHealth.status, 403);

  const adminOverUntrusted = await fetch(`${h.untrustedBase}/api/cloud/admin/approvals`, {
    headers: signedAdminHeaders({
      adminId: 'iphone-1',
      adminSign: iphone.sign,
      macId: h.macId,
      method: 'GET',
      path: '/api/cloud/admin/approvals',
      timestampMs: h.now(),
    }),
  });
  assert.equal(adminOverUntrusted.status, 403);

  // 2. Unapproved browser fetches /api/e2e/info and tries /api/e2e/session without approval -> rejected 403!
  const info1 = await (await fetch(`${h.untrustedBase}/api/e2e/info`)).json();
  assert.equal(info1.enforced, true);
  assert.equal(info1.hasAdminDevice, true);

  const unauthEph = createECDH('prime256v1');
  unauthEph.generateKeys();
  const unauthEphB64 = unauthEph.getPublicKey(null, 'uncompressed').toString('base64');
  const unauthClientNonce = randomBytes(24).toString('base64url');
  const unauthInitSig = browserOnce.sign(
    e2eSessionInitMessage({
      macId: info1.macId,
      macKeyFingerprint: info1.macKeyFingerprint,
      browserDeviceId: browserOnce.deviceId,
      browserPublicKey: browserOnce.publicKeyText,
      browserEphPub: unauthEphB64,
      clientNonce: unauthClientNonce,
      challengeId: '',
    }),
  );
  const unauthSessRes = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserOnce.deviceId,
      browserPublicKey: browserOnce.publicKeyText,
      browserEphPub: unauthEphB64,
      clientNonce: unauthClientNonce,
      signature: unauthInitSig,
    }),
  });
  assert.equal(unauthSessRes.status, 403);
  assert.equal((await unauthSessRes.json()).code, 'APPROVAL_REQUIRED');

  // 3. Browser 1 requests approval -> triggers push notification hook & appears in signed admin RPC.
  const reqSig1 = browserOnce.sign(
    browserApprovalRequestMessage({
      macId: info1.macId,
      macKeyFingerprint: info1.macKeyFingerprint,
      nonce: info1.nonce,
      browserDeviceId: browserOnce.deviceId,
      browserPublicKey: browserOnce.publicKeyText,
      browserName: browserOnce.name,
    }),
  );
  const challenge1 = await (
    await fetch(`${h.untrustedBase}/api/e2e/approval/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: remoteOrigin },
      body: JSON.stringify({
        browserDeviceId: browserOnce.deviceId,
        browserPublicKey: browserOnce.publicKeyText,
        browserName: browserOnce.name,
        nonce: info1.nonce,
        signature: reqSig1,
      }),
    })
  ).json();
  assert.equal(challenge1.state, 'pending');
  assert.deepEqual(h.notifications, [challenge1.challengeId]);

  // Verify non-admin `role: "peer"` cannot read or approve challenges even over DirectMesh!
  const peerTry = await fetch(`${h.meshBase}/api/cloud/admin/approvals`, {
    headers: signedAdminHeaders({
      adminId: 'peer-1',
      adminSign: nonAdminPeer.sign,
      macId: h.macId,
      method: 'GET',
      path: '/api/cloud/admin/approvals',
      timestampMs: h.now(),
    }),
  });
  assert.equal(peerTry.status, 403);

  // Paired admin iPhone fetches pending approvals over DirectMesh and verifies 6-digit SAS matches browser!
  const adminHeadersList = signedAdminHeaders({
    adminId: 'iphone-1',
    adminSign: iphone.sign,
    macId: h.macId,
    method: 'GET',
    path: '/api/cloud/admin/approvals',
    timestampMs: h.now(),
  });
  const pendingList = await (await fetch(`${h.meshBase}/api/cloud/admin/approvals`, { headers: adminHeadersList })).json();
  assert.equal(pendingList.approvals.length, 1);
  const pending1 = pendingList.approvals[0];
  assert.equal(pending1.challengeId, challenge1.challengeId);
  const phoneComputedSas = browserApprovalSasCode({
    macId: pending1.macId,
    macKeyFingerprint: pending1.macKeyFingerprint,
    challengeId: pending1.challengeId,
    challengeNonce: pending1.challengeNonce,
    browserDeviceId: pending1.browserDeviceId,
    browserPublicKey: pending1.browserPublicKey,
  });
  assert.equal(phoneComputedSas, challenge1.confirmCode);

  // Replaying the exact same admin headers must fail (replay protection)!
  const replayAdmin = await fetch(`${h.meshBase}/api/cloud/admin/approvals`, { headers: adminHeadersList });
  assert.equal(replayAdmin.status, 401);

  // 4. iPhone approves Browser 1 with `allow_once`!
  const onceExpiresAt = new Date(h.now() + 2 * 3600_000).toISOString();
  const onceGrantSig = iphone.sign(
    browserApprovalGrantMessage({
      macId: pending1.macId,
      macKeyFingerprint: pending1.macKeyFingerprint,
      challengeId: pending1.challengeId,
      challengeNonce: pending1.challengeNonce,
      browserDeviceId: pending1.browserDeviceId,
      browserPublicKey: pending1.browserPublicKey,
      decision: 'allow_once',
      grantExpiresAt: onceExpiresAt,
    }),
  );
  const decidePath1 = `/api/cloud/admin/approvals/${pending1.challengeId}/decide`;
  // Intentionally reorder JSON keys in wire body to prove preParsing raw-body verification!
  const rawDecideBody1 = JSON.stringify({
    grantSignature: onceGrantSig,
    decision: 'allow_once',
    grantExpiresAt: onceExpiresAt,
  });
  const decideRes1 = await fetch(`${h.meshBase}${decidePath1}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...signedAdminHeaders({
        adminId: 'iphone-1',
        adminSign: iphone.sign,
        macId: h.macId,
        method: 'POST',
        path: decidePath1,
        timestampMs: h.now(),
        rawBody: rawDecideBody1,
      }),
    },
    body: rawDecideBody1,
  });
  assert.equal(decideRes1.status, 200);
  // `allow_once` must NOT persist to trusted-devices.json!
  assert.equal(h.trusted.state().devices.some((d) => d.deviceId === browserOnce.deviceId), false);

  // Gate #3: Attacker browser (`browserRemember`) tries to hijack Browser 1's approved challengeId -> rejected 403 KEY_MISMATCH!
  const swapInitSig = browserRemember.sign(
    e2eSessionInitMessage({
      macId: info1.macId,
      macKeyFingerprint: info1.macKeyFingerprint,
      browserDeviceId: browserRemember.deviceId,
      browserPublicKey: browserRemember.publicKeyText,
      browserEphPub: unauthEphB64,
      clientNonce: unauthClientNonce,
      challengeId: challenge1.challengeId,
    }),
  );
  const swapRes = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserRemember.deviceId,
      browserPublicKey: browserRemember.publicKeyText,
      browserEphPub: unauthEphB64,
      clientNonce: unauthClientNonce,
      challengeId: challenge1.challengeId,
      signature: swapInitSig,
    }),
  });
  assert.equal(swapRes.status, 403);
  assert.equal((await swapRes.json()).code, 'KEY_MISMATCH');

  // Browser 1 redeems its single-use `allow_once` grant and opens an E2E session!
  const eph1 = createECDH('prime256v1');
  eph1.generateKeys();
  const eph1B64 = eph1.getPublicKey(null, 'uncompressed').toString('base64');
  const clientNonce1 = randomBytes(24).toString('base64url');
  const sess1Res = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserOnce.deviceId,
      browserPublicKey: browserOnce.publicKeyText,
      browserEphPub: eph1B64,
      clientNonce: clientNonce1,
      challengeId: challenge1.challengeId,
      signature: browserOnce.sign(
        e2eSessionInitMessage({
          macId: info1.macId,
          macKeyFingerprint: info1.macKeyFingerprint,
          browserDeviceId: browserOnce.deviceId,
          browserPublicKey: browserOnce.publicKeyText,
          browserEphPub: eph1B64,
          clientNonce: clientNonce1,
          challengeId: challenge1.challengeId,
        }),
      ),
    }),
  });
  assert.equal(sess1Res.status, 200);
  const sess1 = await sess1Res.json();
  assert.equal(sess1.mode, 'allow_once');
  assert.equal(
    verifyDeviceSignature(
      sess1.macPublicKey,
      e2eSessionAckMessage({
        macId: sess1.macId,
        macPublicKey: sess1.macPublicKey,
        browserDeviceId: browserOnce.deviceId,
        browserPublicKey: browserOnce.publicKeyText,
        sessionId: sess1.sessionId,
        clientNonce: clientNonce1,
        browserEphPub: eph1B64,
        macEphPub: sess1.macEphPub,
        mode: sess1.mode,
        expiresAt: sess1.expiresAt,
      }),
      Buffer.from(sess1.macSignature, 'base64'),
    ),
    true,
  );

  // Gate #3: Replaying the consumed challengeId fails immediately with 403 GRANT_REPLAYED!
  const replayGrantRes = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserOnce.deviceId,
      browserPublicKey: browserOnce.publicKeyText,
      browserEphPub: eph1B64,
      clientNonce: clientNonce1,
      challengeId: challenge1.challengeId,
      signature: browserOnce.sign(
        e2eSessionInitMessage({
          macId: info1.macId,
          macKeyFingerprint: info1.macKeyFingerprint,
          browserDeviceId: browserOnce.deviceId,
          browserPublicKey: browserOnce.publicKeyText,
          browserEphPub: eph1B64,
          clientNonce: clientNonce1,
          challengeId: challenge1.challengeId,
        }),
      ),
    }),
  });
  assert.equal(replayGrantRes.status, 403);
  assert.equal((await replayGrantRes.json()).code, 'GRANT_REPLAYED');

  // 5. Gate #4: Derive E2E keys and perform encrypted HTTP RPCs (including out-of-order concurrent requests)
  //    and encrypted WebSocket frames over the untrusted carrier!
  const shared1 = eph1.computeSecret(Buffer.from(sess1.macEphPub, 'base64'));
  const keys1 = deriveE2eSessionKeys({
    sharedSecret: shared1,
    macId: sess1.macId,
    browserDeviceId: browserOnce.deviceId,
    sessionId: sess1.sessionId,
    clientNonce: clientNonce1,
  });

  async function callEncryptedRpc(seq: bigint, method: string, url: string, body = Buffer.alloc(0)) {
    const plainReq = encodeEnvelopePayload({ method, url, headers: {} }, body);
    const reqIv = buildSeqIv(keys1.c2sIvPrefix, seq);
    const reqAad = Buffer.from(`rodeo-e2e-v1:http-req:${sess1.sessionId}:${seq.toString()}`, 'utf8');
    const ct = sealAesGcm(keys1.c2sKey, reqIv, plainReq, reqAad);
    const wire = Buffer.allocUnsafe(16 + 8 + ct.length);
    Buffer.from(sess1.sessionId, 'hex').copy(wire, 0);
    wire.writeBigUInt64BE(seq, 16);
    ct.copy(wire, 24);

    // Ensure no plaintext leaked into wire bytes!
    assert.equal(wire.includes(Buffer.from('/api/secret')), false);

    const res = await fetch(`${h.untrustedBase}/api/e2e/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', origin: remoteOrigin },
      body: wire,
    });
    if (res.status !== 200) {
      return { outerStatus: res.status, outerJson: await res.json() };
    }
    const resBuf = Buffer.from(await res.arrayBuffer());
    assert.equal(resBuf.includes(Buffer.from('top-secret-workspace-diff')), false);
    const echoedSeq = resBuf.readBigUInt64BE(0);
    assert.equal(echoedSeq, seq);
    const resIv = buildSeqIv(keys1.s2cIvPrefix, seq);
    const resAad = Buffer.from(`rodeo-e2e-v1:http-res:${sess1.sessionId}:${seq.toString()}`, 'utf8');
    const dec = openAesGcm(keys1.s2cKey, resIv, resBuf.subarray(8), resAad);
    const parsed = decodeEnvelopePayload<{ status: number; headers: Record<string, string> }>(dec);
    return {
      outerStatus: 200,
      status: parsed.header.status,
      headers: parsed.header.headers,
      json: JSON.parse(parsed.body.toString('utf8')),
    };
  }

  // Send seq=2 BEFORE seq=1 to verify sliding replay window supports concurrent fetches, then replay seq=2 (rejected 409)!
  const rpc2 = await callEncryptedRpc(2n, 'GET', '/api/secret');
  assert.equal(rpc2.status, 200);
  assert.equal(rpc2.json.secret, 'top-secret-workspace-diff');

  const rpc1 = await callEncryptedRpc(1n, 'GET', '/api/health');
  assert.equal(rpc1.status, 200);
  assert.equal(rpc1.json.ok, true);
  assert.equal(decodeURIComponent(rpc1.headers!['x-rodeo-device-name']), 'Sam MacBook');

  const live = await callEncryptedRpc(4n, 'GET', '/api/live/status');
  assert.equal(live.status, 404);
  assert.equal((await callEncryptedRpc(5n, 'POST', '/api/live/session')).status, 404);
  assert.equal((await callEncryptedRpc(6n, 'POST', '/api/dictation')).status, 404);
  assert.equal((await fetch(h.untrustedBase + '/api/live/status')).status, 403);

  const replayRpc = await callEncryptedRpc(2n, 'GET', '/api/secret');
  assert.equal(replayRpc.outerStatus, 409);

  // Remote browser inside E2E RPC must STILL be blocked from loopback-only routes like /api/cloud/devices/reset!
  const escRpc = await callEncryptedRpc(3n, 'POST', '/api/cloud/devices/reset');
  assert.equal(escRpc.status, 403);
  assert.equal(h.trusted.state().enforced, true);

  // Open encrypted WebSocket /ws/e2e over untrusted carrier!
  const ws = new WebSocket(`${h.untrustedWsBase}/ws/e2e`, { headers: { Origin: remoteOrigin } });
  const [serverNonce] = await once(ws, 'message');
  assert.equal(serverNonce.length, 32);
  const socketNonce = randomBytes(32);
  const socketKeys = deriveSocketKeys(keys1.wsRoot, serverNonce, socketNonce);
  const wsInbox: unknown[] = [];
  let wsWaiter: (() => void) | undefined;
  ws.on('message', (data: Buffer) => {
    const buf = Buffer.from(data);
    assert.equal(buf.includes(Buffer.from('state.updated')), false);
    const seq = buf.readBigUInt64BE(0);
    const iv = buildSeqIv(keys1.wsS2cIvPrefix, seq);
    const aad = Buffer.from(`rodeo-e2e-v1:ws-s2c:${sess1.sessionId}:${seq.toString()}`, 'utf8');
    const plain = openAesGcm(socketKeys.s2c, iv, buf.subarray(8), aad);
    wsInbox.push(JSON.parse(plain.toString('utf8')));
    wsWaiter?.();
  });

  // Send frame 1: encrypted e2e.auth
  const authPlain = Buffer.from(JSON.stringify({ type: 'e2e.auth', sessionId: sess1.sessionId }), 'utf8');
  const authCt = sealAesGcm(
    socketKeys.c2s,
    buildSeqIv(keys1.wsC2sIvPrefix, 1n),
    authPlain,
    Buffer.from(`rodeo-e2e-v1:ws-c2s:${sess1.sessionId}:1`, 'utf8'),
  );
  const authFrame = Buffer.allocUnsafe(16 + 32 + 8 + authCt.length);
  Buffer.from(sess1.sessionId, 'hex').copy(authFrame, 0);
  socketNonce.copy(authFrame, 16);
  authFrame.writeBigUInt64BE(1n, 48);
  authCt.copy(authFrame, 56);
  ws.send(authFrame);

  while (wsInbox.length < 2) {
    await new Promise<void>((r) => {
      wsWaiter = r;
    });
  }
  assert.deepEqual(wsInbox[0], { type: 'e2e.ready' });
  assert.deepEqual(wsInbox[1], { type: 'state.updated' });

  // A second socket cannot reuse the first socket's authentication frame.
  const second = new WebSocket(`${h.untrustedWsBase}/ws/e2e`, { headers: { Origin: remoteOrigin } });
  const [nextNonce] = await once(second, 'message');
  assert.notDeepEqual(nextNonce, serverNonce);
  const rejected = once(second, 'close');
  second.send(authFrame);
  assert.equal((await rejected)[0], 4002);
  assert.equal(h.wsClients.size, 1);

  // Send frame 2: encrypted client command
  const cmdPlain = Buffer.from(JSON.stringify({ type: 'session.watch', mode: 'summary' }), 'utf8');
  const cmdCt = sealAesGcm(
    socketKeys.c2s,
    buildSeqIv(keys1.wsC2sIvPrefix, 2n),
    cmdPlain,
    Buffer.from(`rodeo-e2e-v1:ws-c2s:${sess1.sessionId}:2`, 'utf8'),
  );
  const cmdFrame = Buffer.allocUnsafe(8 + cmdCt.length);
  cmdFrame.writeBigUInt64BE(2n, 0);
  cmdCt.copy(cmdFrame, 8);
  ws.send(cmdFrame);

  while (wsInbox.length < 3) {
    await new Promise<void>((r) => {
      wsWaiter = r;
    });
  }
  assert.deepEqual(wsInbox[2], { type: 'echo', got: { type: 'session.watch', mode: 'summary' } });

  // 6. Gate #5: Revoking the active `allow_once` browser from the paired iPhone immediately closes its WebSocket (4003)
  //    and rejects future HTTP RPCs!
  const closedPromise = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
  const revokeBody = JSON.stringify({ deviceId: browserOnce.deviceId });
  const revokeRes = await fetch(`${h.meshBase}/api/cloud/admin/devices/revoke`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...signedAdminHeaders({
        adminId: 'iphone-1',
        adminSign: iphone.sign,
        macId: h.macId,
        method: 'POST',
        path: '/api/cloud/admin/devices/revoke',
        timestampMs: h.now(),
        rawBody: revokeBody,
      }),
    },
    body: revokeBody,
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(await closedPromise, 4003);

  const afterRevokeRpc = await callEncryptedRpc(5n, 'GET', '/api/secret');
  assert.equal(afterRevokeRpc.outerStatus, 403);

  // 7. Gate #5: Test `Deny` and `Remember 30 days` + 30-day expiry on Browser 2!
  const info2 = await (await fetch(`${h.untrustedBase}/api/e2e/info`)).json();
  const denyChallenge = await (
    await fetch(`${h.untrustedBase}/api/e2e/approval/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: remoteOrigin },
      body: JSON.stringify({
        browserDeviceId: browserRemember.deviceId,
        browserPublicKey: browserRemember.publicKeyText,
        browserName: browserRemember.name,
        nonce: info2.nonce,
        signature: browserRemember.sign(
          browserApprovalRequestMessage({
            macId: info2.macId,
            macKeyFingerprint: info2.macKeyFingerprint,
            nonce: info2.nonce,
            browserDeviceId: browserRemember.deviceId,
            browserPublicKey: browserRemember.publicKeyText,
            browserName: browserRemember.name,
          }),
        ),
      }),
    })
  ).json();

  const denyPath = `/api/cloud/admin/approvals/${denyChallenge.challengeId}/decide`;
  const denyRaw = JSON.stringify({ decision: 'deny' });
  await fetch(`${h.meshBase}${denyPath}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...signedAdminHeaders({
        adminId: 'iphone-1',
        adminSign: iphone.sign,
        macId: h.macId,
        method: 'POST',
        path: denyPath,
        timestampMs: h.now(),
        rawBody: denyRaw,
      }),
    },
    body: denyRaw,
  });
  const deniedStatus = await (await fetch(`${h.untrustedBase}/api/e2e/approval/${denyChallenge.challengeId}`)).json();
  assert.equal(deniedStatus.state, 'denied');

  // Now approve Browser 2 with `remember_30d` -> can open multiple E2E sessions without a new challenge until 30 days pass!
  const info3 = await (await fetch(`${h.untrustedBase}/api/e2e/info`)).json();
  const remChallenge = await (
    await fetch(`${h.untrustedBase}/api/e2e/approval/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: remoteOrigin },
      body: JSON.stringify({
        browserDeviceId: browserRemember.deviceId,
        browserPublicKey: browserRemember.publicKeyText,
        browserName: browserRemember.name,
        nonce: info3.nonce,
        signature: browserRemember.sign(
          browserApprovalRequestMessage({
            macId: info3.macId,
            macKeyFingerprint: info3.macKeyFingerprint,
            nonce: info3.nonce,
            browserDeviceId: browserRemember.deviceId,
            browserPublicKey: browserRemember.publicKeyText,
            browserName: browserRemember.name,
          }),
        ),
      }),
    })
  ).json();

  const remExpires = new Date(h.now() + 30 * 24 * 3600_000).toISOString();
  const remPath = `/api/cloud/admin/approvals/${remChallenge.challengeId}/decide`;
  const remRaw = JSON.stringify({
    decision: 'remember_30d',
    grantExpiresAt: remExpires,
    grantSignature: iphone.sign(
      browserApprovalGrantMessage({
        macId: info3.macId,
        macKeyFingerprint: info3.macKeyFingerprint,
        challengeId: remChallenge.challengeId,
        challengeNonce: remChallenge.challengeNonce,
        browserDeviceId: browserRemember.deviceId,
        browserPublicKey: browserRemember.publicKeyText,
        decision: 'remember_30d',
        grantExpiresAt: remExpires,
      }),
    ),
  });
  const remDecideRes = await fetch(`${h.meshBase}${remPath}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...signedAdminHeaders({
        adminId: 'iphone-1',
        adminSign: iphone.sign,
        macId: h.macId,
        method: 'POST',
        path: remPath,
        timestampMs: h.now(),
        rawBody: remRaw,
      }),
    },
    body: remRaw,
  });
  assert.equal(remDecideRes.status, 200);
  assert.equal(h.trusted.state().devices.some((d) => d.deviceId === browserRemember.deviceId && d.role === 'browser'), true);

  // Reconnect later (day 10) WITHOUT challengeId -> succeeds!
  h.advance(10 * 24 * 3600_000);
  const remEph = createECDH('prime256v1');
  remEph.generateKeys();
  const remEphB64 = remEph.getPublicKey(null, 'uncompressed').toString('base64');
  const remNonce = randomBytes(24).toString('base64url');
  const reconnectOk = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserRemember.deviceId,
      browserPublicKey: browserRemember.publicKeyText,
      browserEphPub: remEphB64,
      clientNonce: remNonce,
      signature: browserRemember.sign(
        e2eSessionInitMessage({
          macId: info3.macId,
          macKeyFingerprint: info3.macKeyFingerprint,
          browserDeviceId: browserRemember.deviceId,
          browserPublicKey: browserRemember.publicKeyText,
          browserEphPub: remEphB64,
          clientNonce: remNonce,
          challengeId: '',
        }),
      ),
    }),
  });
  assert.equal(reconnectOk.status, 200);

  // Advance past 30 days (day 31) -> expired! Reconnect rejected with 403 APPROVAL_REQUIRED!
  h.advance(21 * 24 * 3600_000);
  const remNonceExpired = randomBytes(24).toString('base64url');
  const reconnectExp = await fetch(`${h.untrustedBase}/api/e2e/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: remoteOrigin },
    body: JSON.stringify({
      browserDeviceId: browserRemember.deviceId,
      browserPublicKey: browserRemember.publicKeyText,
      browserEphPub: remEphB64,
      clientNonce: remNonceExpired,
      signature: browserRemember.sign(
        e2eSessionInitMessage({
          macId: info3.macId,
          macKeyFingerprint: info3.macKeyFingerprint,
          browserDeviceId: browserRemember.deviceId,
          browserPublicKey: browserRemember.publicKeyText,
          browserEphPub: remEphB64,
          clientNonce: remNonceExpired,
          challengeId: '',
        }),
      ),
    }),
  });
  assert.equal(reconnectExp.status, 403);
  assert.equal((await reconnectExp.json()).code, 'APPROVAL_REQUIRED');
});
