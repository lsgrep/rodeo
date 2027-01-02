import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { createUI } from '../src/ui.js';
import { runCli, type Deps } from '../src/cli.js';
import { LocalRodeo } from '../src/local.js';
import { SUPABASE_URL } from '../../server/src/cloud/config.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

// A stand-in for the local Rodeo server.
async function fakeRodeo(t: { after: (fn: () => Promise<void>) => void }, handle: Handler) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    await once(server, 'close');
  });
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function deps(baseUrl: string, overrides: Partial<Deps> = {}) {
  const out: string[] = [];
  const opened: string[] = [];
  const d: Deps = {
    baseUrl,
    startForeground: async () => ({ url: baseUrl, repoRoot: '/work' }),
    setupApple: () => {},
    startBackground: () => {},
    open: (url) => opened.push(url),
    sleep: async () => {},
    ui: createUI({ out: (line) => out.push(line), err: (line) => out.push(line) }),
    ...overrides,
  };
  return { d, out, opened };
}

const signedIn = {
  signedIn: true,
  account: { name: 'Alex', email: 'alex@example.com', handle: 'alex-example' },
  device: { id: 'd1', name: 'Alex’s MacBook Pro' },
};

test('help lists the commands and unknown commands fail', async () => {
  const help = deps('http://127.0.0.1:9');
  assert.equal(await runCli(['--help'], help.d), 0);
  assert.match(help.out.join('\n'), /--provider google/);
  for (const command of ['start', 'status', 'login', 'logout']) {
    assert.ok(help.out.join('\n').includes('rodeo ' + command), command);
  }
  assert.equal(await runCli(['bogus'], deps('http://127.0.0.1:9').d), 1);
});

test('setup:apple builds the goal image only when requested', async () => {
  let builds = 0;
  const { d } = deps('http://127.0.0.1:9', { setupApple: () => builds++ });
  assert.equal(await runCli(['setup:apple', 'extra'], d), 1);
  assert.equal(await runCli(['setup:apple'], d), 0);
  assert.equal(builds, 1);
});

test('login opens GitHub through the local server and waits for the account', async (t) => {
  let polls = 0;
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/login' && req.method === 'POST') return json(res, { url: 'https://auth.example/authorize' });
    if (req.url === '/api/cloud/status') return json(res, ++polls < 3 ? { signedIn: false } : signedIn);
    json(res, {}, 404);
  });
  const { d, out, opened } = deps(url);
  assert.equal(await runCli(['login'], d), 0);
  assert.deepEqual(opened, ['https://auth.example/authorize']);
  assert.match(out.join('\n'), /https:\/\/auth\.example\/authorize/);
  assert.match(out.join('\n'), /Signed in as Alex \(@alex-example\)/);
  assert.match(out.join('\n'), /This Mac is registered as Alex’s MacBook Pro/);
});

test('login selects a provider and shows a Google identity without a GitHub handle', async (t) => {
  const requests: string[] = [];
  let ready = false;
  const base = await fakeRodeo(t, (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/health') return json(res, { ok: true });
    if (url.pathname === '/api/cloud/status') {
      return json(res, ready ? { ...signedIn, account: { name: 'Alex Lee' } } : { signedIn: false });
    }
    if (url.pathname === '/api/cloud/login' && req.method === 'POST') {
      const provider = url.searchParams.get('provider') ?? 'github';
      requests.push(provider);
      ready = true;
      return json(res, { url: 'https://auth.example/authorize?provider=' + provider });
    }
    json(res, {}, 404);
  });
  for (const provider of ['google', 'github']) {
    ready = false;
    const { d, out, opened } = deps(base);
    assert.equal(await runCli(['login', '--provider', provider], d), 0);
    assert.deepEqual(opened, ['https://auth.example/authorize?provider=' + provider]);
    assert.match(out.join('\n'), provider === 'google' ? /sign in with Google/ : /sign in with GitHub/);
    assert.match(out.join('\n'), /Signed in as Alex Lee\./);
  }
  assert.deepEqual(requests, ['google', 'github']);
});

test('login rejects invalid options before contacting the host', async () => {
  for (const args of [['google'], ['--provider'], ['--provider', 'other'], ['--provider', 'google', 'extra']]) {
    const { d, out, opened } = deps('http://localhost', { localFetch: async () => assert.fail('unexpected request') });
    assert.equal(await runCli(['login', ...args], d), 1);
    assert.match(out.join('\n'), /--provider google\|github/);
    assert.deepEqual(opened, []);
  }
});

test('Google login detects older hosts and keeps the provider on timeout', async () => {
  for (const provider of ['github', 'google']) {
    const { d, out, opened } = deps('http://localhost', {
      localFetch: async input => Response.json(String(input).includes('/login')
        ? { url: 'https://auth.example/authorize?provider=' + provider } : { signedIn: false }),
    });
    assert.equal(await runCli(['login', '--provider', 'google'], d), 1);
    assert.equal(opened.length, provider === 'google' ? 1 : 0);
    assert.match(out.join('\n'), provider === 'google' ? /Timed out.*rodeo login --provider google/ : /restart Rodeo/);
  }
});

test('Google login works with the original host PKCE flow on the same port', async () => {
  const base = 'http://127.0.0.1:5441';
  const url = new URL('/auth/v1/authorize', SUPABASE_URL);
  url.search = new URLSearchParams({
    provider: 'github', redirect_to: base + '/auth/callback',
    code_challenge: 'a'.repeat(43), code_challenge_method: 's256',
  }).toString();
  const host = new LocalRodeo(base, async () => Response.json({ url: url.href }));
  const google = new URL(await host.login('google'));
  assert.equal(google.searchParams.get('provider'), 'google');
  assert.equal(google.searchParams.get('scopes'), 'openid');
  assert.equal(google.searchParams.get('code_challenge'), url.searchParams.get('code_challenge'));
  assert.equal(google.searchParams.get('redirect_to'), base + '/auth/callback');
  assert.equal(await host.login(), url.href);
  url.searchParams.set('redirect_to', 'http://127.0.0.1:5442/auth/callback');
  await assert.rejects(host.login('google'), /restart Rodeo/);
  url.searchParams.set('redirect_to', base + '/auth/callback');
  url.searchParams.delete('code_challenge');
  await assert.rejects(host.login('google'), /restart Rodeo/);
});

test('explicit Google login preserves an existing session and explains how to switch', async () => {
  const { d, out, opened } = deps('http://localhost', {
    localFetch: async (url, init) => {
      assert.equal(init?.method ?? 'GET', 'GET');
      return Response.json(String(url).endsWith('/health') ? { ok: true } : signedIn);
    },
  });
  assert.equal(await runCli(['login', '--provider', 'google'], d), 0);
  assert.deepEqual(opened, []);
  assert.match(out.join('\n'), /rodeo logout.*rodeo login --provider google.*disconnects remote access/);
  assert.match(out.join('\n'), /revoke this Mac/);
});

test('login reports a pairing conflict instead of success or a timeout, including on older hosts', async () => {
  for (const result of [{ signedIn: false, loginError: 'Already paired' }, { ...signedIn, device: null }]) {
    let started = false;
    const { d, out } = deps('http://localhost', {
      localFetch: async url => {
        if (String(url).includes('/login')) {
          started = true;
          return Response.json({ url: 'https://auth.example/authorize?provider=google' });
        }
        return Response.json(started ? result : { signedIn: false });
      },
    });
    assert.equal(await runCli(['login', '--provider', 'google'], d), 1);
    assert.match(out.join('\n'), /Already paired|not registered/);
    assert.doesNotMatch(out.join('\n'), /Signed in as|Timed out/);
  }
});

test('login starts Rodeo in the background when it is not running', async (t) => {
  let running = false;
  const url = await fakeRodeo(t, (req, res) => {
    if (!running) return req.socket.destroy();
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, signedIn);
    json(res, {}, 404);
  });
  const { d, out } = deps(url, { startBackground: () => (running = true) });
  assert.equal(await runCli(['login'], d), 0);
  assert.ok(running);
  assert.match(out.join('\n'), /Already signed in as Alex/);
});

test('status reports the local server and account, and fails when Rodeo is stopped', async (t) => {
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, { signedIn: false });
    json(res, {}, 404);
  });
  const up = deps(url);
  assert.equal(await runCli(['status'], up.d), 0);
  assert.match(up.out.join('\n'), new RegExp('Rodeo is running at ' + url + ' for /work'));
  assert.match(up.out.join('\n'), /Not signed in\. Run `rodeo login`/);
  assert.match(up.out.join('\n'), /rodeo login --provider google/);

  const down = deps('http://127.0.0.1:9');
  assert.equal(await runCli(['status'], down.d), 1);
  assert.match(down.out.join('\n'), /Rodeo isn’t running\. Start it with `rodeo start`/);
});

test('logout signs out through the local server', async (t) => {
  let loggedOut = false;
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/logout' && req.method === 'POST') {
      loggedOut = true;
      return json(res, { signedIn: false });
    }
    json(res, {}, 404);
  });
  const { d, out } = deps(url);
  assert.equal(await runCli(['logout'], d), 0);
  assert.ok(loggedOut);
  assert.match(out.join('\n'), /Signed out/);
});

test('an older running Rodeo without account routes asks for a restart', async (t) => {
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    json(res, { message: 'Route GET:/api/cloud/status not found' }, 404);
  });
  const { d, out } = deps(url);
  assert.equal(await runCli(['status'], d), 1);
  assert.match(out.join('\n'), /running Rodeo is older than this CLI\. Restart Rodeo/);
});

const meshOn = {
  enabled: true,
  connected: true,
  addr: 'fd52:6f64:656f::1',
  peers: [{ deviceId: 'b', name: 'Mac mini', addr: 'fd52:6f64:656f::2', ready: true, epoch: 3 }],
};

test('connect joins the mesh and lists the other devices', async (t) => {
  let connected = false;
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/connect' && req.method === 'POST') {
      connected = true;
      return json(res, { ...meshOn, connected: false, peers: [] });
    }
    if (req.url === '/api/cloud/status') {
      return json(res, { ...signedIn, mesh: connected ? meshOn : { enabled: false, connected: false, peers: [] } });
    }
    json(res, {}, 404);
  });
  const { d, out } = deps(url);
  assert.equal(await runCli(['connect'], d), 0);
  assert.match(out.join('\n'), /Connected to Rodeo cloud as fd52:6f64:656f::1/);
  assert.match(out.join('\n'), /Mac mini\s+fd52:6f64:656f::2/);
});

test('connect asks for a login first, and the server explains other failures', async (t) => {
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, { signedIn: false });
    json(res, {}, 404);
  });
  const out = deps(url);
  assert.equal(await runCli(['connect'], out.d), 1);
  assert.match(out.out.join('\n'), /rodeo login/);

  const broken = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, { ...signedIn, mesh: { enabled: false, connected: false, peers: [] } });
    if (req.url === '/api/cloud/connect') return json(res, { error: 'The mesh helper is missing. Run `npm run build:mesh`.' }, 400);
    json(res, {}, 404);
  });
  const failed = deps(broken);
  assert.equal(await runCli(['connect'], failed.d), 1);
  assert.match(failed.out.join('\n'), /npm run build:mesh/);
});

test('status lists mesh peers and disconnect leaves the mesh', async (t) => {
  let left = false;
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, { ...signedIn, mesh: meshOn });
    if (req.url === '/api/cloud/disconnect' && req.method === 'POST') {
      left = true;
      return json(res, { enabled: false, connected: false, peers: [] });
    }
    json(res, {}, 404);
  });
  const status = deps(url);
  assert.equal(await runCli(['status'], status.d), 0);
  assert.match(status.out.join('\n'), /Connected to Rodeo cloud as fd52:6f64:656f::1 with 1 other device/);
  assert.match(status.out.join('\n'), /Mac mini\s+fd52:6f64:656f::2/);

  const leave = deps(url);
  assert.equal(await runCli(['disconnect'], leave.d), 0);
  assert.ok(left);
  assert.match(leave.out.join('\n'), /Disconnected/);
});

function terminal(columns = 80) {
  const out: string[] = [];
  const err: string[] = [];
  const ui = createUI({ out: line => out.push(line), err: line => err.push(line) }, 3, columns);
  return { ui, out, err };
}

test('interactive help groups all commands and stacks descriptions in a narrow terminal', async () => {
  const { ui, out, err } = terminal(40);
  const { d } = deps('http://127.0.0.1:9', { ui });
  assert.equal(await runCli([], d), 0);
  const help = stripVTControlCharacters(out.join('\n'));
  assert.notEqual(help, out.join('\n'));
  assert.match(help, /Local[\s\S]*Account[\s\S]*Remote access/);
  for (const command of ['start', 'status', 'login', 'logout', 'connect', 'disconnect']) {
    assert.ok(help.includes('rodeo ' + command + '\n'), command);
  }
  for (const line of help.split('\n')) assert.ok(line.length <= 40, line);
  assert.equal(await runCli(['bogus'], d), 1);
  assert.match(err.join('\n'), /Unknown command/);
});

test('interactive start shows the actual bound port and workspace', async () => {
  const { ui, out } = terminal();
  const { d } = deps('http://127.0.0.1:0', {
    ui,
    startForeground: async quiet => {
      assert.ok(quiet);
      return { url: 'http://127.0.0.1:58210', repoRoot: '/work' };
    },
  });
  assert.equal(await runCli(['start'], d), 0);
  const text = stripVTControlCharacters(out.join('\n'));
  assert.match(text, /Rodeo.*Running/);
  assert.match(text, /Dashboard\s+http:\/\/127.0.0.1:58210/);
  assert.match(text, /Workspace\s+\/work/);
  assert.match(text, /Ctrl\+C/);
});

test('interactive status lists only ready devices and strips terminal controls from names', async (t) => {
  const peers = [
    { ...meshOn.peers[0], name: 'Mac\x1b[2J mini' },
    { ...meshOn.peers[0], name: 'Offline', ready: false },
  ];
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    json(res, { ...signedIn, mesh: { ...meshOn, peers } });
  });
  const { ui, out } = terminal();
  assert.equal(await runCli(['status'], deps(url, { ui }).d), 0);
  const raw = out.join('\n');
  assert.ok(!raw.includes('\x1b[2J'));
  const text = stripVTControlCharacters(raw);
  assert.match(text, /Account\s+Alex \(@alex-example\)/);
  assert.match(text, /Mesh\s+● Connected · 1 other device/);
  assert.match(text, /Mac mini\s+fd52:6f64:656f::2/);
  assert.doesNotMatch(text, /Offline/);
});

test('plain help and status contain no terminal escape sequences', async () => {
  const { d, out } = deps('http://127.0.0.1:9');
  await runCli(['help'], d);
  await runCli(['status'], d);
  assert.equal(out.join('\n'), stripVTControlCharacters(out.join('\n')));
});

test('devices lists, toggles enforcement, revokes, and resets local trust', async (t) => {
  let enforced = true;
  let devices = [
    {
      deviceId: 'iphone-1',
      publicKey: 'ed25519:AAA',
      role: 'admin' as const,
      name: 'Sam iPhone',
      addedAt: '2026-12-30T10:00:00.000Z',
      expired: false,
    },
  ];
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/devices' && req.method === 'GET') {
      return json(res, { enforced, devices });
    }
    if (req.url === '/api/cloud/devices/enforce' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        enforced = Boolean(JSON.parse(raw).enforced);
        json(res, { enforced, devices });
      });
      return;
    }
    if (req.url === '/api/cloud/devices/iphone-1' && req.method === 'DELETE') {
      devices = [];
      return json(res, { removed: true, enforced, devices });
    }
    if (req.url === '/api/cloud/devices/reset' && req.method === 'POST') {
      enforced = false;
      devices = [];
      return json(res, { enforced, devices });
    }
    json(res, {}, 404);
  });

  const list = deps(url);
  assert.equal(await runCli(['devices'], list.d), 0);
  assert.match(list.out.join('\n'), /Enforced \(Mac allowlist\)/);
  assert.match(list.out.join('\n'), /Sam iPhone \(iphone-1\)/);

  const off = deps(url);
  assert.equal(await runCli(['devices', 'enforce', 'off'], off.d), 0);
  assert.match(off.out.join('\n'), /enforcement disabled/i);

  const revoke = deps(url);
  assert.equal(await runCli(['devices', 'revoke', 'iphone-1'], revoke.d), 0);
  assert.match(revoke.out.join('\n'), /Revoked device iphone-1/);

  const reset = deps(url);
  assert.equal(await runCli(['devices', 'reset'], reset.d), 0);
  assert.match(reset.out.join('\n'), /Cleared all locally approved devices/);
});

test('pair displays QR code, waits for phone scan, and confirms or rejects locally', async (t) => {
  let polls = 0;
  let confirmed = false;
  let cancelled = false;
  const session = {
    sessionId: 'sess-1',
    state: 'waiting',
    macId: 'd1',
    macName: 'Sam’s MacBook Pro',
    macPublicKey: 'ed25519:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    expiresAt: '2026-12-30T10:05:00.000Z',
    uri: 'rodeo://pair?v=1&m=d1&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&n=nonce123&s=sess-1&e=1798596300',
  };
  const claim = {
    deviceId: 'iphone-1',
    publicKey: 'ed25519:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
    deviceName: 'Sam iPhone',
    claimedAt: '2026-12-30T10:00:10.000Z',
    confirmCode: '482910',
  };
  const url = await fakeRodeo(t, (req, res) => {
    if (req.url === '/api/health') return json(res, { ok: true, repoRoot: '/work' });
    if (req.url === '/api/cloud/status') return json(res, signedIn);
    if (req.url === '/api/cloud/pair/start' && req.method === 'POST') return json(res, session);
    if (req.url === '/api/cloud/pair/sess-1/status') {
      return json(res, ++polls < 2 ? session : { ...session, state: 'pending_confirm', claim });
    }
    if (req.url === '/api/cloud/pair/sess-1/confirm' && req.method === 'POST') {
      confirmed = true;
      return json(res, { ...session, state: 'completed', claim });
    }
    if (req.url === '/api/cloud/pair/sess-1/cancel' && req.method === 'POST') {
      cancelled = true;
      return json(res, { ...session, state: 'cancelled', claim });
    }
    json(res, {}, 404);
  });

  const approve = deps(url, { confirm: async () => true });
  assert.equal(await runCli(['pair'], approve.d), 0);
  assert.ok(confirmed);
  assert.match(approve.out.join('\n'), /482910/);
  assert.match(approve.out.join('\n'), /Paired "Sam iPhone"/);

  polls = 0;
  const reject = deps(url, { confirm: async () => false });
  assert.equal(await runCli(['pair'], reject.d), 1);
  assert.ok(cancelled);
  assert.match(reject.out.join('\n'), /Pairing rejected/);
});
