import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { sessionPaths } from '../apps/server/src/runtime/paths.ts';

test('Core refuses to attach to a running Pro host for the same workspace', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-other-edition-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const previous = process.env.RODEO_DATA_DIR;
  let paths;
  try {
    process.env.RODEO_DATA_DIR = home;
    paths = sessionPaths();
  } finally {
    if (previous === undefined) delete process.env.RODEO_DATA_DIR;
    else process.env.RODEO_DATA_DIR = previous;
  }
  const host = createServer(socket => {
    socket.end(JSON.stringify({ repoRoot: process.cwd(), pid: process.pid }) + '\n');
  });
  host.listen(paths.control);
  await once(host, 'listening');
  t.after(async () => {
    await new Promise(resolve => host.close(resolve));
    rmSync(dirname(paths.control), { recursive: true, force: true });
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
    env: { HOME: home, RODEO_DATA_DIR: home, PORT: '0', PATH: '/usr/bin:/bin' },
    timeout: 10000,
  });
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(code, 1);
  assert.match(error, /separate RODEO_DATA_DIR/);
  assert.equal(existsSync(join(home, 'rodeo.db')), false);
});

async function until(check, message) {
  for (let i = 0; i < 120; i++) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  assert.fail(message);
}

async function launch(env) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
    env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 25000,
  });
  let hostPid;
  for await (const line of createInterface({ input: child.stdout })) {
    const pid = line.match(/Session host PID (\d+)/);
    if (pid) hostPid = Number(pid[1]);
    const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!url) continue;
    assert.ok(hostPid);
    return { child, url, hostPid };
  }
  assert.fail('Listener exited during startup');
}

async function terminate(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  child.kill(signal);
  await ended;
}

async function setup(t, simultaneous = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-restart-')));
  const repo = join(home, 'project');
  execFileSync('git', ['init', '-q', repo]);
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  // No network or real credentials. The test controls both sides of the outage.
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
set -e
echo "$$" >> "$HOME/started"
echo '{"type":"system","subtype":"init","session_id":"fixed-native-id"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"before restart"}]}}'
while ! test -f "$HOME/go"; do sleep .05; done
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"during outage"}]}}'
touch "$HOME/wrote"
while ! test -f "$HOME/finish"; do sleep .05; done
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"after restart"}]}}'
echo '{"type":"result","result":"complete"}'
`, { mode: 0o755 });

  let child, url, ws, hostPid;
  function hostExited() {
    if (!hostPid) return true;
    try {
      process.kill(hostPid, 0);
      return false;
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
      return true;
    }
  }
  const env = { HOME: home, PORT: '0', PATH: '/usr/bin:/bin', SHELL: '/bin/sh' };
  const stop = signal => terminate(child, signal);
  t.after(async () => {
    writeFileSync(join(home, 'go'), '');
    writeFileSync(join(home, 'finish'), '');
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'pty.kill', ptyKey: 'test:zsh' }));
      ws.close();
    }
    await stop();
    try {
      await until(hostExited, 'idle host did not retire');
    } finally {
      if (!hostExited()) process.kill(hostPid, 'SIGTERM');
      rmSync(home, { recursive: true, force: true });
    }
  });
  async function start() {
    ({ child, hostPid, url } = await launch(env));
    env.PORT = new URL(url).port;
  }
  async function api(path, body) {
    const res = await fetch(url + '/api/' + path, body && {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await res.json();
    assert.equal(res.status, 200, JSON.stringify(value).slice(0, 300));
    return value;
  }
  async function connect() {
    ws = new WebSocket(url.replace('http:', 'ws:') + '/ws');
    const messages = [];
    ws.on('message', data => messages.push(JSON.parse(data)));
    await once(ws, 'open');
    return {
      messages,
      send: message => ws.send(JSON.stringify({ ptyKey: 'test:zsh', ...message })),
      output: () => messages.filter(m => m.type === 'pty.output').map(m => m.data).join(''),
    };
  }
  if (simultaneous) {
    const [, other] = await Promise.all([start(), launch(env)]);
    await terminate(other.child, 'SIGKILL');
    assert.equal(hostPid, other.hostPid);
    assert.notEqual(url, other.url);
  } else await start();
  return { start, stop, api, connect, repo, home, hostExited };
}

test('two listeners starting together share one database owner', { timeout: 25000 }, async t => {
  const { api } = await setup(t, true);
  await delay(550);
  assert.equal((await api('health')).ok, true);
});

test('same headless turn, output and progress survive a killed listener', { timeout: 25000 }, async t => {
  const { api, stop, start, connect, repo, home } = await setup(t);
  const { solo } = await api('solos', { provider: 'claude', prompt: 'restart fixture', repoPath: repo });
  const detail = () => api('sessions/' + solo.id);
  const texts = async () => (await detail()).solo.messages.map(m => m.text).join('\n');
  await until(async () => (await texts()).includes('before restart'), 'missing initial output');
  await stop('SIGKILL');
  await delay(550);
  writeFileSync(join(home, 'go'), '');
  await until(() => existsSync(join(home, 'wrote')), 'agent could not stream while offline');
  await start();
  const live = await detail();
  assert.equal(live.solo.status, 'running');
  assert.equal(live.run.status, 'running');
  assert.equal(live.solo.nativeId, 'fixed-native-id');
  const client = await connect();
  const event = await until(() => client.messages.find(m => m.type === 'session.progress' && m.progress.targetId === solo.id), 'no live progress');
  assert.equal(readFileSync(join(home, 'started'), 'utf8').trim(), String(event.progress.pid));
  writeFileSync(join(home, 'finish'), '');
  await until(async () => (await detail()).solo.status === 'completed', 'turn did not finalize');
  assert.match(await texts(), /before restart[\s\S]*during outage[\s\S]*after restart/);
});

test('a turn can finish offline and the idle host retires after saving it', { timeout: 25000 }, async t => {
  const { api, stop, start, repo, home, hostExited } = await setup(t);
  const { solo } = await api('solos', { provider: 'claude', prompt: 'offline fixture', repoPath: repo });
  const detail = () => api('sessions/' + solo.id);
  await until(async () => (await detail()).solo.nativeId === 'fixed-native-id', 'agent never started');
  await stop('SIGKILL');
  await delay(550);
  assert.equal(hostExited(), false);
  writeFileSync(join(home, 'go'), '');
  writeFileSync(join(home, 'finish'), '');
  await until(hostExited, 'host did not exit after offline completion');
  await start();
  const saved = await detail();
  assert.equal(saved.solo.status, 'completed');
  assert.match(saved.solo.messages.map(m => m.text).join('\n'), /during outage[\s\S]*after restart/);
  assert.match(readFileSync(join(home, 'started'), 'utf8'), /^\d+\n$/);
});

test('Stop still controls the original process after reconnecting', { timeout: 25000 }, async t => {
  const { api, stop, start, repo, home } = await setup(t);
  const { solo } = await api('solos', { provider: 'claude', prompt: 'stop fixture', repoPath: repo });
  const detail = () => api('sessions/' + solo.id);
  await until(async () => (await detail()).solo.nativeId === 'fixed-native-id', 'agent never started');
  await stop();
  await start();
  const result = await api('solos/' + solo.id + '/stop', {});
  assert.equal(result.killed, 1);
  await until(async () => (await detail()).solo.status === 'idle', 'agent still running');
  assert.match(readFileSync(join(home, 'started'), 'utf8'), /^\d+\n$/);
});

test('the same interactive shell survives a graceful restart', { timeout: 25000 }, async t => {
  const { stop, start, connect, repo } = await setup(t);
  const attach = { type: 'pty.attach', cwd: repo, provider: 'zsh' };
  const first = await connect();
  first.send(attach);
  first.send({ type: 'pty.input', data: 'RODEO_TEST=hello; echo shell-$$\n' });
  const id = await until(() => first.output().match(/shell-(\d+)/)?.[1], 'no interactive shell');
  await stop();
  await delay(550);
  await start();
  const second = await connect();
  second.send({ type: 'pty.replay' });
  await until(() => second.output().includes('shell-' + id), 'missing terminal replay');
  second.send({ type: 'pty.input', data: 'echo "$RODEO_TEST-$$"\n' });
  await until(() => second.output().includes('hello-' + id), 'shell state lost');
  second.send({ type: 'pty.kill' });
  await until(() => second.messages.some(m => m.type === 'pty.exit'), 'explicit kill failed');
});
