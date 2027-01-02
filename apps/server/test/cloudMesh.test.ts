import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CloudAccount } from '../src/cloud/account.js';
import { FileStorage } from '../src/cloud/fileStorage.js';
import { Mesh } from '../src/cloud/mesh.js';

// Stands in for rodeo-mesh -stdio: records its arguments and tokens, reports a
// peer once it has a token, and exits when stdin closes or, if asked, crashes.
const FAKE = `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const log = process.env.FAKE_MESH_LOG;
appendFileSync(log, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const msg = JSON.parse(line);
    appendFileSync(log, JSON.stringify({ token: msg.access_token, allowlist: msg.allowlist }) + '\\n');
    const needToken = process.env.FAKE_MESH_NEED_TOKEN === '1' && msg.access_token === 'access-1';
    console.log(JSON.stringify({
      addr: 'fd52::1',
      connected: !needToken,
      ...(needToken ? { need_token: true } : {}),
      peers: [{ device_id: 'b', name: 'Mac B', addr: 'fd52::2', ready: true, epoch: 1 }],
    }));
    if (process.env.FAKE_MESH_CRASH) process.exit(1);
  })
  .on('close', () => process.exit(0));
`;

function setup(t: { after: (fn: () => void) => void }, signedIn = true) {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-mesh-'));
  const binary = join(home, 'fake-mesh.mjs');
  const log = join(home, 'fake.log');
  writeFileSync(binary, FAKE);
  chmodSync(binary, 0o755);
  writeFileSync(log, '');
  process.env.FAKE_MESH_LOG = log;
  const made: Mesh[] = [];
  t.after(() => {
    for (const m of made) m.stop();
    delete process.env.FAKE_MESH_CRASH;
    delete process.env.FAKE_MESH_NEED_TOKEN;
    rmSync(home, { recursive: true, force: true });
  });
  if (signedIn) {
    const storage = new FileStorage(join(home, 'cloud.json'));
    storage.setItem('rodeo-cloud', JSON.stringify({
      access_token: 'access-1',
      refresh_token: 'refresh',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'u1', aud: 'authenticated', email: 'alex@example.com', user_metadata: { full_name: 'Alex' }, app_metadata: {}, created_at: '' },
    }));
    storage.setItem('rodeo-device', JSON.stringify({ id: 'd1', name: 'Test Mac' }));
  }
  const account = new CloudAccount(home);
  const mesh = () => {
    const m = new Mesh(account, home, {
      binary, socket: '/test/mesh', e2eSocket: '/test/e2e', restartDelayMs: 50, tokenRetryDelayMs: 30,
    });
    made.push(m);
    return m;
  };
  const entries = () =>
    readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { home, account, mesh, entries };
}

async function until(what: string, ok: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > deadline) throw Error('timed out waiting for ' + what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('connecting needs a signed-in, registered Mac', async (t) => {
  const { mesh } = setup(t, false);
  await assert.rejects(mesh().connect(), /rodeo login/);
});

test('connect runs the sidecar with fresh tokens, remembers it and disconnects', async (t) => {
  const { home, mesh, entries } = setup(t);
  const first = mesh();
  await first.connect();
  await until('the sidecar to report', () => first.status().connected);
  assert.deepEqual(first.status(), {
    enabled: true,
    connected: true,
    addr: 'fd52::1',
    peers: [{ deviceId: 'b', name: 'Mac B', addr: 'fd52::2', ready: true, epoch: 1 }],
  });
  const [{ args }, { token }] = entries();
  assert.deepEqual(args.slice(0, 4), ['-stdio', '-device', 'd1', '-home']);
  assert.equal(args[4], home);
  assert.ok(args.includes('-socket') && args[args.indexOf('-socket') + 1] === '/test/mesh');
  assert.ok(args.includes('-e2e-socket') && args[args.indexOf('-e2e-socket') + 1] === '/test/e2e');
  assert.equal(token, 'access-1');

  // A restarted server resumes the connection.
  first.stop();
  const second = mesh();
  assert.equal(second.status().enabled, true);
  await second.resume();
  await until('the resumed sidecar', () => second.status().connected);

  second.disconnect();
  assert.deepEqual(second.status(), { enabled: false, connected: false, peers: [] });
  assert.equal(mesh().status().enabled, false);
});

test('a crashed sidecar is restarted', async (t) => {
  const { mesh, entries } = setup(t);
  process.env.FAKE_MESH_CRASH = '1';
  const m = mesh();
  await m.connect();
  await until('a second sidecar start', () => entries().filter((e) => e.args).length >= 2);
});

test('local allowlist updates are pushed live to the running sidecar', async (t) => {
  const { mesh, entries } = setup(t);
  const m = mesh();
  await m.connect();
  await until('sidecar connected', () => m.status().connected);

  const { publicKey } = generateKeyPairSync('ed25519');
  const key = 'ed25519:' + publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  m.trustedDevices.add({ deviceId: 'iphone-1', publicKey: key, role: 'admin', name: 'iPhone' });
  await until('allowlist add sent (opt-in off)', () =>
    entries().some((e) => e.allowlist?.enforced === false && e.allowlist.devices?.length === 1),
  );

  m.trustedDevices.setEnforced(true);
  await until('allowlist enforce sent', () =>
    entries().some((e) => e.allowlist?.enforced === true && e.allowlist.devices?.length === 1),
  );

  m.trustedDevices.revoke('iphone-1');
  await until('allowlist revoke sent', () =>
    entries().some((e) => e.allowlist?.enforced === true && e.allowlist.devices?.length === 0),
  );
});

test('sidecar need_token after sleep retries rapidly when wake refresh initially returns null', async (t) => {
  const { account, mesh, entries } = setup(t);
  process.env.FAKE_MESH_NEED_TOKEN = '1';
  let calls = 0;
  account.accessToken = async () => {
    calls++;
    if (calls === 1) return { access_token: 'access-1', expires_at: Math.floor(Date.now() / 1000) + 3600 };
    if (calls === 2) return null; // Wi-Fi not ready right after wake
    return { access_token: 'access-refreshed', expires_at: Math.floor(Date.now() / 1000) + 3600 };
  };
  const m = mesh();
  await m.connect();
  await until('refreshed token pushed without waiting 60s', () =>
    entries().some((e) => e.token === 'access-refreshed') && m.status().connected,
  );
});
