import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { accountManager, projectCheckFailure, registerAccounts } from '../src/apple/accounts.js';
import { profile, acquire, newVolume, profileBusy } from '../src/apple/profiles.js';
import { clientArgs } from '../src/apple/environment.js';
import { isolatedProviderConfigured } from '../src/apple/gateway.js';
import { loginPort, signInBridge } from '../src/apple/signinBridge.js';
import { launch, manageVolume } from '../src/apple/launch.js';

function isolated(t: TestContext) {
  const original = process.env.RODEO_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-profile-'));
  process.env.RODEO_DATA_DIR = dir;
  t.after(() => {
    if (original === undefined) delete process.env.RODEO_DATA_DIR;
    else process.env.RODEO_DATA_DIR = original;
    rmSync(dir, { force: true, recursive: true });
  });
  return dir;
}

test('the guest can serve its loopback proxy while agy login --status runs', async (t) => {
  const dir = isolated(t);
  const { signedIn } = createRequire(import.meta.url)('../src/apple/account.cjs');
  const proxy = createServer((socket) => socket.end('ok'));
  t.after(() => {
    proxy.close();
  });
  await once(proxy.listen(0, '127.0.0.1'), 'listening');
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  const bin = join(dir, 'agy');
  writeFileSync(
    bin,
    `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== 'login --status') process.exit(1);
setTimeout(() => process.exit(2), 2000);
require('node:net').connect(${address.port}, '127.0.0.1')
  .on('data', b => process.exit(b.toString() === 'ok' ? 0 : 3));
`,
    { mode: 0o700 }
  );
  assert.equal(await signedIn(bin, {}), true);
});

test('a quota rejection keeps the sign-in across restarts until a project test succeeds', async (t) => {
  const dir = isolated(t);
  const diagnostic = '429 RESOURCE_EXHAUSTED quota exhausted for private-identity';
  const calls: string[] = [];
  let exhausted = true;
  const create = () =>
    accountManager(() => {}, {
      async manageVolume(_provider, _volume, action) {
        calls.push(action);
      },
      async native(_provider, _volume, action, _signal, opened, responded) {
        calls.push(action);
        opened();
        responded?.();
        opened(); // Browser open may finish after the loopback response.
        assert.equal(manager.read('agy').phase, 'finishing');
      },
      async verifyAccount(provider, _volume, _signal, model) {
        calls.push('test ' + model);
        if (exhausted) throw projectCheckFailure(provider, diagnostic);
      },
      agyModel: () => (exhausted ? 'claude-opus' : 'gemini-pro'),
    });
  let manager = create();
  manager.start('agy', 'connect');
  while (manager.read('agy').busy) await delay(5);
  manager = create();
  const state = manager.read('agy');
  assert.equal(state.issue, 'quota');
  assert.equal(state.mode, 'profile');
  assert.equal(state.ready, false);
  assert.equal(isolatedProviderConfigured('agy'), false);
  assert.doesNotMatch(
    JSON.stringify(state) + readFileSync(join(dir, 'vm-accounts', 'agy.json')),
    /private-identity/
  );
  assert.equal(projectCheckFailure('agy', '429 backend unavailable').message, 'Model check failed.');
  exhausted = false;
  manager.start('agy', 'test');
  while (manager.read('agy').busy) await delay(5);
  assert.equal(manager.read('agy').issue, undefined);
  assert.equal(isolatedProviderConfigured('agy'), true);
  assert.deepEqual(calls, ['create', 'login', 'test claude-opus', 'test gemini-pro']);
});

test('only verified profiles enable native VM turns, with no fallback after expiry or logout', async (t) => {
  const dir = isolated(t);
  const previous = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (previous) process.env.ANTHROPIC_API_KEY = previous;
    else delete process.env.ANTHROPIC_API_KEY;
  });
  const calls: string[] = [];
  let failCheck = false;
  const manager = accountManager(() => {}, {
    async manageVolume(_id, _volume, action) {
      calls.push(action);
    },
    async native(_id, _volume, action, _signal, opened) {
      calls.push(action);
      if (action === 'login') opened();
    },
    async verifyAccount() {
      calls.push('test');
      if (failCheck) throw Error('sensitive output');
    },
  });
  const app = Fastify();
  registerAccounts(app, manager);
  t.after(() => app.close());
  const { meshSockets } = await import('../src/runtime/access.js');
  const remoteHost = '12345678-1234-1234-1234-123456789abc.remote.rdo.run';
  let remote = false;
  app.addHook('onRequest', async req => { if (remote) meshSockets.add(req.raw.socket); });
  const post = (origin: string, action: string, host = 'localhost:4310') =>
    app.inject({
      method: 'POST',
      url: '/api/system/vm-accounts',
      headers: { host, origin, 'x-rodeo-account': '1' },
      payload: { provider: 'claude', action },
    });
  const untilDone = async () => {
    for (let i = 0; i < 50 && manager.read('claude').busy; i++) await delay(5);
  };
  assert.equal((await post('https://external.example', 'connect')).statusCode, 403);
  assert.equal((await post('http://localhost:4310', 'wrong')).statusCode, 400);
  assert.equal((await post('https://' + remoteHost, 'connect', remoteHost)).statusCode, 403);
  remote = true;
  assert.equal((await post('https://external.example', 'connect', remoteHost)).statusCode, 403);
  assert.equal((await post('https://' + remoteHost, 'connect', remoteHost)).statusCode, 200);
  remote = false;
  await untilDone();
  assert.equal(manager.read('claude').ready, true);
  assert.equal(isolatedProviderConfigured('claude'), true);
  assert.equal(profile('agy'), undefined);
  const files = readdirSync(join(dir, 'vm-accounts'));
  assert.deepEqual(files, ['claude.json']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'vm-accounts', files[0]), 'utf8'))).sort(), [
    'ready',
    'volume',
  ]);
  const lock = await acquire('claude');
  assert.equal((await post('http://localhost:4310', 'disconnect')).statusCode, 409);
  lock();
  process.env.ANTHROPIC_API_KEY = 'should-not-be-used';
  failCheck = true;
  manager.start('claude', 'test');
  await untilDone();
  assert.equal(isolatedProviderConfigured('claude'), false);
  assert.doesNotMatch(JSON.stringify(manager.read('claude')), /sensitive output/);
  manager.start('claude', 'disconnect');
  await untilDone();
  assert.equal(isolatedProviderConfigured('claude'), false);
  assert.deepEqual(calls, ['create', 'login', 'test', 'test', 'logout', 'delete']);
});
test('cancelled login closes and removes the new volume, and queued turns cannot race', async (t) => {
  isolated(t);
  const previous = process.env.RODEO_VM_GEMINI_API_KEY;
  delete process.env.RODEO_VM_GEMINI_API_KEY;
  t.after(() => {
    if (previous) process.env.RODEO_VM_GEMINI_API_KEY = previous;
  });
  let deleted = false;
  const manager = accountManager(() => {}, {
    async manageVolume(_id, _volume, action) {
      deleted = action === 'delete';
    },
    async native(_id, _volume, _action, signal, opened) {
      opened();
      await once(signal, 'abort');
      signal.throwIfAborted();
    },
    async verifyAccount() {
      assert.fail();
    },
  });
  manager.start('agy', 'connect');
  await delay(5);
  assert.equal(manager.read('agy').phase, 'browser');
  assert.equal(manager.start('agy', 'connect'), undefined);
  manager.start('agy', 'cancel');
  await delay(5);
  assert.equal(manager.read('agy').mode, 'off');
  assert.ok(deleted);
  const unlock = await acquire('agy');
  const controller = new AbortController();
  const blocked = acquire('agy', controller.signal);
  controller.abort();
  await assert.rejects(blocked);
  assert.ok(profileBusy('agy'));
  unlock();
  const next = await acquire('agy');
  next();
  assert.ok(!profileBusy('agy'));
});

test('login destination is provider-specific and callback traffic stays on loopback', async (t) => {
  const temp = createServer();
  await once(temp.listen(0, '127.0.0.1'), 'listening');
  const address = temp.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise((resolve) => temp.close(resolve));
  const dir = isolated(t);
  const url =
    'https://claude.com/oauth/authorize?state=example&code_challenge=check&redirect_uri=http://localhost:' +
    port +
    '/callback';
  assert.equal(loginPort('claude', url), port);
  assert.throws(() => loginPort('agy', url));
  assert.throws(() => loginPort('claude', url.replace('localhost', 'example.com')));
  assert.throws(() => loginPort('claude', url.replace('claude.com', 'claude.com.example')));
  let opened = false;
  let responded = false;
  const bridge = signInBridge(
    'claude',
    () => {
      opened = true;
    },
    async (received) => {
      assert.equal(received, url);
    },
    () => {
      responded = true;
    }
  );
  t.after(() => {
    bridge.close();
    bridge.opener.close();
    bridge.callback.close();
  });
  await once(bridge.opener.listen(join(dir, 'open')), 'listening');
  await once(bridge.callback.listen(join(dir, 'cb')), 'listening');
  const control = connect(join(dir, 'open'));
  control.write(url + '\n');
  for (let i = 0; i < 60 && !opened; i++) await delay(4);
  assert.ok(opened);
  const browser = connect(port, '127.0.0.1');
  await once(control, 'data');
  const client = connect(join(dir, 'cb'));
  browser.write('synthetic request');
  assert.equal((await once(client, 'data'))[0].toString(), 'synthetic request');
  assert.equal(responded, false);
  client.write('synthetic response');
  assert.equal((await once(browser, 'data'))[0].toString(), 'synthetic response');
  assert.equal(responded, true);
  client.destroy();
  browser.destroy();
  control.destroy();
});

test('credential VM rejects host arguments and exposes only built-in workspace transport', () => {
  for (const provider of ['claude', 'agy'] as const) {
    const args = clientArgs(provider, {
      kind: 'agent',
      repo: '/tmp',
      provider,
      patch: true,
      args: [
        '--dangerously-skip-permissions',
        '--add-dir',
        '/tmp/foo',
        '--output-format',
        'stream-json',
        '--model',
        'foo',
        '--custom-prompt',
      ],
    });
    assert.ok(!args.includes('--dangerously-skip-permissions'));
    assert.ok(!args.includes('--add-dir'));
    assert.equal(args.at(-1), '--custom-prompt');
    assert.ok(args.includes('foo'));
    if (provider === 'claude') {
      assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
      assert.equal(args[args.indexOf('--tools') + 1], '');
      const { mcpServers } = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
      assert.deepEqual(Object.keys(mcpServers), ['rodeo_workspace']);
      assert.equal(
        args[args.indexOf('--allowedTools') + 1],
        'mcp__rodeo_workspace__shell,mcp__rodeo_workspace__attachment'
      );
    } else {
      const permissions = JSON.parse(args[args.indexOf('--settings') + 1]).permissions;
      assert.ok(permissions.deny.includes('command(*)') && permissions.deny.includes('read_file(*)'));
      assert.deepEqual(permissions.allow, ['mcp(workspace/*)']);
    }
  }
});

test(
  'fresh profiles reach native browser handoff without a host account and can log out',
  { skip: (process.platform !== 'darwin' || process.arch !== 'arm64') && process.env.RODEO_TEST_RUNNER !== '1', timeout: 65000 },
  async (t) => {
    isolated(t);
    for (const provider of ['agy', 'claude'] as const) {
      const volume = newVolume(provider);
      await manageVolume(provider, volume, 'create');
      try {
        for (const action of ['status', 'login', 'logout'] as const) {
          const controller = new AbortController();
          let opened = false;
          const vm = await launch({
            kind: 'account',
            provider,
            volume,
            action,
            args: [],
            open: async () => {},
            opened: () => {
              opened = true;
              controller.abort();
            },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          });
          vm.child.stdin.end();
          vm.child.stdout.resume();
          vm.child.stderr.resume();
          await vm.finished;
          assert.equal(opened, action === 'login');
          if (action === 'status') assert.equal(vm.child.exitCode, 78);
          if (action === 'logout') assert.equal(vm.child.exitCode, 0);
        }
      } finally {
        await manageVolume(provider, volume, 'delete');
      }
    }
  }
);
