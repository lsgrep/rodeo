import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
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

  for (const provider of ['google', 'github']) {
    const result = await app.inject({
      method: 'POST', url: '/api/cloud/login?provider=' + provider, headers: { host: 'localhost:5123' },
    });
    assert.equal(result.statusCode, 200);
    const params = new URL(result.json().url).searchParams;
    assert.equal(params.get('provider'), provider);
    assert.equal(params.get('redirect_to'), 'http://localhost:5123/auth/callback');
    assert.equal(params.get('scopes'), provider === 'google' ? 'openid' : null);
    assert.equal(params.get('code_challenge_method'), 's256');
    assert.notEqual(params.get('code_challenge'), url.searchParams.get('code_challenge'));
  }
  const before = readFileSync(join(home, 'cloud.json'), 'utf8');
  for (const query of ['provider=twitter', 'provider=', 'provider=github&provider=google']) {
    const invalid = await app.inject({ method: 'POST', url: '/api/cloud/login?' + query, headers: local });
    assert.equal(invalid.statusCode, 400);
    assert.equal(readFileSync(join(home, 'cloud.json'), 'utf8'), before);
  }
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
  assert.match(denied.body, /rodeo login --provider google/);
  for (const query of ['code=one&code=two', 'code=one&error=access_denied', 'code=%20']) {
    const invalid = await app.inject({ method: 'GET', url: '/auth/callback?' + query, headers: local });
    assert.equal(invalid.statusCode, 400);
    assert.match(invalid.body, /rodeo login --provider google/);
  }
  const retry = await app.inject({ method: 'POST', url: '/api/cloud/login?provider=google', headers: local });
  assert.equal(new URL(retry.json().url).searchParams.get('provider'), 'google');
  assert.notEqual(readFileSync(join(home, 'cloud.json'), 'utf8'), before);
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

// Exercise the real auth client, local session storage and device registration.
function mockSupabase(t: TestContext, devices: (request: Request, url: URL) => Promise<Response>) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'pkce');
      const body = await request.json();
      assert.ok(body.code_verifier);
      return Response.json({
        access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600,
        user: {
          id: 'user-1', email: 'alex@example.com', app_metadata: { provider: 'google' },
          user_metadata: body.auth_code === 'first' ? { name: 'Alex Lee' } : { full_name: ' ' },
        },
      });
    }
    if (url.pathname === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      return new Response(null, { status: 204 });
    }
    assert.equal(url.pathname, '/rest/v1/devices');
    assert.equal(request.headers.get('authorization'), 'Bearer access');
    return devices(request, url);
  });
}

test('Google login registers once, reuses a paired Mac and falls back to email', async (t) => {
  const home = tempHome(t);
  const device = { id: 'd1', name: 'Test Mac', revoked_at: null };
  let key: string | undefined;
  let inserts = 0;
  mockSupabase(t, async (request, url) => {
    if (request.method === 'GET') {
      if (key) assert.equal(url.searchParams.get('public_key'), 'eq.' + key);
      return Response.json(key ? [device] : []);
    }
    assert.equal(request.method, 'POST');
    key = (await request.json()).public_key;
    inserts++;
    return Response.json(device);
  });

  const account = new CloudAccount(home);
  for (const [code, name] of [['first', 'Alex Lee'], ['second', 'alex@example.com']]) {
    await account.startLogin('http://127.0.0.1:4310/auth/callback', 'google');
    const status = await account.finishLogin(code);
    assert.ok(status.signedIn);
    assert.equal(status.account.name, name);
    assert.equal(status.account.handle, undefined);
    assert.equal(status.device?.id, device.id);
    assert.equal(inserts, 1);
    assert.ok(key);
    await account.logout();
    assert.deepEqual(await account.status(), { signedIn: false });
  }
});

for (const code of ['PT409', '23505']) {
  test(`an invisible pairing (${code}) preserves the key and leaves no session`, async (t) => {
    const home = tempHome(t);
    const original = DeviceKey.load(home).publicKey;
    let posts = 0;
    let originalOwner = false;
    mockSupabase(t, async (request, url) => {
      if (request.method === 'GET') {
        assert.equal(url.searchParams.get('public_key'), 'eq.' + original);
        return Response.json(originalOwner ? [{ id: 'existing', name: 'Mac', revoked_at: null }] : []);
      }
      posts++;
      return Response.json({ code, message: 'database details' }, { status: 409 });
    });
    const account = new CloudAccount(home);
    const callback = 'http://127.0.0.1:4310/auth/callback';
    await account.startLogin(callback, 'google');
    await assert.rejects(account.finishLogin('other'), /already paired/);
    assert.equal(DeviceKey.load(home).publicKey, original);
    const status = await account.status();
    assert.ok(!status.signedIn);
    assert.match(status.loginError!, /original Rodeo account/);
    assert.equal(await account.accessToken(), null);
    assert.deepEqual(await new CloudAccount(home).status(), { signedIn: false });

    originalOwner = true;
    await account.startLogin(callback, 'github');
    assert.deepEqual(await account.status(), { signedIn: false });
    const retry = await account.finishLogin('first');
    assert.ok(retry.signedIn);
    assert.equal(retry.device?.id, 'existing');
    assert.equal(posts, 1);
  });
}

test('a concurrent insert by the same owner reuses the winning registration', async (t) => {
  const home = tempHome(t);
  const original = DeviceKey.load(home).publicKey;
  let posts = 0;
  mockSupabase(t, async request => {
    if (request.method === 'GET') return Response.json(posts ? [{ id: 'winner', name: 'Mac', revoked_at: null }] : []);
    posts++;
    return Response.json({ code: 'PT409', message: 'Already paired' }, { status: 409 });
  });
  const account = new CloudAccount(home);
  await account.startLogin('http://127.0.0.1:4310/auth/callback');
  const status = await account.finishLogin('first');
  assert.ok(status.signedIn);
  assert.equal(status.device?.id, 'winner');
  assert.equal(posts, 1);
  assert.equal(DeviceKey.load(home).publicKey, original);
});

for (const visible of [true, false]) {
  test(`a confirmed revocation permits a fresh key (same account: ${visible})`, async (t) => {
    const home = tempHome(t);
    const original = DeviceKey.load(home).publicKey;
    const keys: string[] = [];
    mockSupabase(t, async request => {
      if (request.method === 'GET') return Response.json(visible ? [{ id: 'old', revoked_at: '2026-12-19' }] : []);
      const key = (await request.json()).public_key;
      keys.push(key);
      if (key === original) return Response.json({
        code: '23505', hint: 'rodeo_device_key_revoked', message: 'Revoked',
      }, { status: 409 });
      return Response.json({ id: 'new', name: 'Mac' });
    });
    const account = new CloudAccount(home);
    await account.startLogin('http://127.0.0.1:4310/auth/callback');
    const status = await account.finishLogin('first');
    assert.ok(status.signedIn);
    assert.equal(status.device?.id, 'new');
    const rotated = DeviceKey.load(home).publicKey;
    assert.notEqual(rotated, original);
    assert.deepEqual(keys, visible ? [rotated] : [original, rotated]);
  });
}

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
  await assert.rejects(account.finishLogin('duplicate'), /already finishing/);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const status = await account.status();
  assert.ok(status.signedIn);
  assert.deepEqual(status.device, { id: 'd1', name: 'Test Mac' });
  await login;
  await assert.rejects(account.finishLogin('replay'), /already signed in/);
});

test('accessToken never returns an expired JWT when refresh fails and coalesces concurrent refreshes', async (t) => {
  const home = tempHome(t);
  const account = new CloudAccount(home);
  const storage = new FileStorage(join(home, 'cloud.json'));
  const baseUser = { id: 'u1', aud: 'authenticated', email: 'y@example.com', user_metadata: { full_name: 'Sam' }, app_metadata: {}, created_at: '' };

  // 1. Expired pre-sleep session while offline: returns null and preserves stored refresh token.
  storage.setItem('rodeo-cloud', JSON.stringify({
    access_token: 'expired-pre-sleep',
    refresh_token: 'refresh-1',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) - 60,
    user: baseUser,
  }));
  t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));
  assert.equal(await account.accessToken(), null);
  assert.ok(storage.getItem('rodeo-cloud'), 'transient 503 must not wipe stored cloud session');

  // 2. Proactive 5-minute refresh window: concurrent callers coalesce onto a single refreshSession() call.
  const proactiveAccount = new CloudAccount(home);
  const soonExpires = Math.floor(Date.now() / 1000) + 180;
  const freshExpires = Math.floor(Date.now() / 1000) + 3600;
  const soonSession = {
    access_token: 'expiring-soon',
    refresh_token: 'refresh-2',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: soonExpires,
    user: baseUser,
  };
  storage.setItem('rodeo-cloud', JSON.stringify(soonSession));
  let refreshCalls = 0;
  const internals = proactiveAccount as unknown as {
    auth: { refreshSession: () => Promise<{ data: { session: typeof soonSession | null }; error: Error | null }> };
  };
  internals.auth.refreshSession = async () => {
    refreshCalls++;
    await new Promise((resolve) => setTimeout(resolve, 25));
    const next = { ...soonSession, access_token: 'fresh-post-wake', expires_at: freshExpires };
    storage.setItem('rodeo-cloud', JSON.stringify(next));
    return { data: { session: next }, error: null };
  };

  const [a, b] = await Promise.all([proactiveAccount.accessToken(), proactiveAccount.accessToken()]);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(a, { access_token: 'fresh-post-wake', expires_at: freshExpires });
  assert.deepEqual(b, { access_token: 'fresh-post-wake', expires_at: freshExpires });
});
