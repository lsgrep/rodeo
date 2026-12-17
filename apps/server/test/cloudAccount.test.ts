import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { CloudAccount } from '../src/cloud/account.js';
import { DeviceKey } from '../src/cloud/deviceKey.js';
import { FileStorage } from '../src/cloud/fileStorage.js';
import { Mesh } from '../src/cloud/mesh.js';
import { registerCloudRoutes } from '../src/cloud/routes.js';

function tempHome(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-cloud-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const privateMode = (file: string) => statSync(file).mode & 0o777;

test('the device key is private, stable and signs for this Mac', (t) => {
  const home = tempHome(t);
  const key = DeviceKey.load(home);
  assert.equal(privateMode(join(home, 'device.key')), 0o600);
  // Tagged with the algorithm so other devices, such as iPhones, can use other key types.
  assert.match(key.publicKey, /^ed25519:[A-Za-z0-9+/]{43}=$/);
  assert.equal(DeviceKey.load(home).publicKey, key.publicKey);

  const message = Buffer.from('nonce');
  const raw = Buffer.from(key.publicKey.slice('ed25519:'.length), 'base64');
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
  assert.ok(verify(null, message, { key: spki, format: 'der', type: 'spki' }, key.sign(message)));

  const rotated = key.rotate();
  assert.notEqual(rotated.publicKey, key.publicKey);
  assert.equal(DeviceKey.load(home).publicKey, rotated.publicKey);
});

test('account storage is a private JSON file', async (t) => {
  const home = tempHome(t);
  const storage = new FileStorage(join(home, 'cloud.json'));
  assert.equal(storage.getItem('missing'), null);
  storage.setItem('a', 'one');
  storage.setItem('b', 'two');
  storage.removeItem('a');
  assert.equal(privateMode(join(home, 'cloud.json')), 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'cloud.json'), 'utf8')), { b: 'two' });
  assert.equal(new FileStorage(join(home, 'cloud.json')).getItem('b'), 'two');
});

test('login, status and callback routes only answer this machine', async (t) => {
  const home = tempHome(t);
  const app = Fastify();
  t.after(() => app.close());
  const account = new CloudAccount(home);
  registerCloudRoutes(app, account, new Mesh(account, home, { binary: '/missing', socket: '/test/mesh' }));

  const local = { host: '127.0.0.1:4310' };
  const login = await app.inject({ method: 'POST', url: '/api/cloud/login', headers: local });
  assert.equal(login.statusCode, 200, login.body);
  const url = new URL(login.json().url);
  assert.equal(url.origin + url.pathname, 'https://kmiutwomiikkibyknaui.supabase.co/auth/v1/authorize');
  assert.equal(url.searchParams.get('provider'), 'github');
  assert.equal(url.searchParams.get('redirect_to'), 'http://127.0.0.1:4310/auth/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 's256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.match(readFileSync(join(home, 'cloud.json'), 'utf8'), /code-verifier/);

  const foreign = await app.inject({
    method: 'POST',
    url: '/api/cloud/login',
    headers: { ...local, origin: 'https://evil.example' },
  });
  assert.equal(foreign.statusCode, 403);
  const sameOrigin = await app.inject({
    method: 'GET',
    url: '/api/cloud/status',
    headers: { ...local, origin: 'http://127.0.0.1:4310' },
  });
  assert.equal(sameOrigin.statusCode, 200);
  const rebound = await app.inject({ method: 'GET', url: '/api/cloud/status', headers: { host: 'evil.example' } });
  assert.equal(rebound.statusCode, 403);

  const status = await app.inject({ method: 'GET', url: '/api/cloud/status', headers: local });
  assert.deepEqual(status.json(), { signedIn: false });

  const denied = await app.inject({
    method: 'GET',
    url: '/auth/callback?error=access_denied&error_description=The+user+denied+access',
    headers: local,
  });
  assert.equal(denied.statusCode, 400);
  assert.match(denied.headers['content-type'] as string, /text\/html/);
  assert.match(denied.body, /The user denied access/);
  const missing = await app.inject({ method: 'GET', url: '/auth/callback', headers: local });
  assert.equal(missing.statusCode, 400);

  const connect = await app.inject({ method: 'POST', url: '/api/cloud/connect', headers: local });
  assert.equal(connect.statusCode, 400);
  assert.match(connect.json().error, /rodeo login/);
  const foreignConnect = await app.inject({
    method: 'POST',
    url: '/api/cloud/connect',
    headers: { ...local, origin: 'https://evil.example' },
  });
  assert.equal(foreignConnect.statusCode, 403);
  const disconnect = await app.inject({ method: 'POST', url: '/api/cloud/disconnect', headers: local });
  assert.deepEqual(disconnect.json(), { enabled: false, connected: false, peers: [] });
});

test('status waits for an in-flight login to register this Mac', async (t) => {
  const home = tempHome(t);
  const account = new CloudAccount(home);
  const storage = new FileStorage(join(home, 'cloud.json'));
  const session = {
    access_token: 'access',
    refresh_token: 'refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'u1', aud: 'authenticated', email: 'alex@example.com', user_metadata: { full_name: 'Alex', user_name: 'alex-example' }, app_metadata: {}, created_at: '' },
  };
  // Stand-ins for the Supabase calls: the session lands first, registration a moment later.
  const internals = account as unknown as {
    auth: { exchangeCodeForSession: (code: string) => Promise<{ error: null }> };
    registerDevice: () => Promise<unknown>;
  };
  internals.auth.exchangeCodeForSession = async () => {
    storage.setItem('rodeo-cloud', JSON.stringify(session));
    return { error: null };
  };
  internals.registerDevice = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    storage.setItem('rodeo-device', JSON.stringify({ id: 'd1', name: 'Test Mac' }));
  };

  const login = account.finishLogin('code');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const status = await account.status();
  assert.ok(status.signedIn);
  assert.deepEqual(status.device, { id: 'd1', name: 'Test Mac' });
  await login;
});
