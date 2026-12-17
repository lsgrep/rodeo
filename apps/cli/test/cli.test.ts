import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { createUI } from '../src/ui.js';
import { runCli, type Deps } from '../src/cli.js';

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
