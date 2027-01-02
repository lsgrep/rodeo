import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

async function until(check, message) {
  for (let i = 0; i < 120; i++) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  assert.fail(message);
}

async function launch(env, onHost = () => {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts'], {
    env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 25000,
  });
  let hostPid;
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      const pid = line.match(/Session host PID (\d+)/);
      if (pid) {
        hostPid = Number(pid[1]);
        onHost(hostPid);
      }
      const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url && hostPid) resolve({ child, url, hostPid });
    });
    child.once('error', reject);
    lines.once('close', () => reject(new Error('Listener exited during startup')));
  });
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
parent=$PPID
while ! test -f "$HOME/go"; do test -d "$HOME" && kill -0 "$parent" 2>/dev/null || exit 0; sleep .05; done
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"during outage"}]}}'
touch "$HOME/wrote"
while ! test -f "$HOME/finish"; do test -d "$HOME" || exit 0; sleep .05; done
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
    ({ child, url } = await launch(env, pid => { hostPid = pid; }));
    env.PORT = new URL(url).port;
  }
  async function crashHost() {
    await stop('SIGKILL');
    process.kill(hostPid, 'SIGKILL');
    await until(hostExited, 'session host did not exit');
  }
  const auth = () => ({ authorization: 'Bearer ' + readFileSync(join(home, '.rodeo/auth.token'), 'utf8').trim() });
  async function api(path, body, expectedStatus = 200) {
    const res = await fetch(url + '/api/' + path, !body ? { headers: auth() } : {
      method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await res.json();
    assert.equal(res.status, expectedStatus, JSON.stringify(value).slice(0, 300));
    return value;
  }
  async function connect() {
    ws = new WebSocket(url.replace('http:', 'ws:') + '/ws', { headers: auth() });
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
  return { start, stop, crashHost, api, connect, repo, home, hostExited, host: () => hostPid, listener: child };
}

test('the private mesh socket serves owner dashboard reads but blocks device sign-in', { timeout: 25000 }, async t => {
  const { home } = await setup(t);
  const id = createHash('sha256').update(join(home, '.rodeo')).digest('hex').slice(0, 32);
  const socketPath = '/tmp/rodeo-' + process.getuid() + '-' + id + '/mesh';
  const get = path => new Promise((resolve, reject) => {
    request({ socketPath, path, headers: { host: '127.0.0.1:4310' } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject).end();
  });
  assert.equal(await get('/api/health'), 200);
  assert.equal(await get('/api/system/vm-accounts'), 200);
  assert.equal(await get('/api/cloud/status'), 403);
  assert.equal(await get('/auth/callback'), 403);
});

test('two listeners starting together share one database owner', { timeout: 25000 }, async t => {
  const { api } = await setup(t, true);
  await delay(550);
  assert.equal((await api('health')).ok, true);
});

test('a killed session host is replaced on the same port without replaying a turn', { timeout: 25000 }, async t => {
  const { api, host, repo, home, connect } = await setup(t);
  const { solo } = await api('solos', { provider: 'claude', prompt: 'lost host fixture', repoPath: repo });
  const detail = () => api('sessions/' + solo.id);
  await until(async () => (await detail()).solo.nativeId === 'fixed-native-id', 'agent never started');
  const original = host();
  process.kill(original, 'SIGKILL');
  await until(() => host() !== original, 'listener did not replace the host');
  assert.equal((await api('health')).ok, true);
  const recovered = await detail();
  assert.equal(recovered.solo.nativeId, 'fixed-native-id');
  assert.notEqual(recovered.solo.status, 'running');
  assert.match(readFileSync(join(home, 'started'), 'utf8'), /^\d+\n$/);
  await connect();
});

test('repeated host failures stop the listener after three recovery attempts', { timeout: 25000 }, async t => {
  const { host, listener, api } = await setup(t);
  for (let i = 0; i < 3; i++) {
    const old = host();
    process.kill(old, 'SIGKILL');
    await until(() => host() !== old, 'host was not replaced');
    assert.equal((await api('health')).ok, true);
  }
  const exited = once(listener, 'exit');
  process.kill(host(), 'SIGKILL');
  assert.deepEqual(await exited, [1, null]);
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

test('Solo queue survives a killed database owner before and during delivery', { timeout: 25000 }, async t => {
  const { api, crashHost, start, repo, home } = await setup(t);
  const { solo } = await api('solos', { provider: 'claude', prompt: 'first', repoPath: repo });
  const base = 'solos/' + solo.id;
  const detail = async () => (await api('sessions/' + solo.id)).solo;
  const launches = () => readFileSync(join(home, 'started'), 'utf8').trim().split('\n').length;
  await until(async () => (await detail()).messages.at(-1).text.includes('before restart'), 'first turn missing');
  const png = 'iVBORw0KGgo=';
  const second = await api(base + '/messages', { text: 'second', images: ['data:image/png;base64,' + png] });
  const third = await api(base + '/messages', { text: 'third', texts: ['saved notes'] });
  const pending = [
    { id: second.queuedId, text: 'second · 1 image' },
    { id: third.queuedId, text: 'third · Pasted text' },
  ];
  await crashHost();
  await start();
  assert.deepEqual((await detail()).queuedMessages, pending);
  assert.equal(launches(), 1);

  const queue = base + '/queue/' + second.queuedId;
  await api(queue + '/resume', {});
  await until(async () => launches() === 2 && (await detail()).messages.at(-1).text.includes('before restart'), 'second turn missing');
  await api(queue + '/remove', {}, 409);
  await crashHost();
  await start();
  const recovered = await detail();
  assert.deepEqual(recovered.queuedMessages, [{ ...pending[0], interrupted: true }, pending[1]]);
  assert.match(recovered.messages.at(-1).text, /before restart/);
  const image = recovered.messages.find(m => m.id === second.queuedId).text.split('\n').at(-1);
  assert.equal(readFileSync(image).toString('base64'), png);
  await api(queue + '/resume', {}, 409);
  await api(base + '/queue/' + third.queuedId + '/resume', {}, 409);
  assert.equal(launches(), 2);

  writeFileSync(join(home, 'go'), '');
  writeFileSync(join(home, 'finish'), '');
  await api(queue + '/retry', {});
  await until(async () => (await detail()).status === 'completed', 'queue did not finish');
  const done = await detail();
  assert.equal(launches(), 4);
  assert.deepEqual(done.queuedMessages, []);
  const prompts = done.messages.filter(m => m.provider === 'user').map(m => m.text);
  assert.deepEqual(prompts.map(p => p.split('\n')[0]), ['first', 'second', 'second', 'third']);
  assert.equal(prompts[1], prompts[2]);
  assert.match(prompts[3], /saved notes/);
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
  const { api, stop, start, connect, repo } = await setup(t);
  await api('projects', { name: 'Terminal fixture', primaryRepo: repo });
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
