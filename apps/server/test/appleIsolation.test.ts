import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { selectRunner } from '../src/containerRunner.js';
import { startIsolatedRun } from '../src/apple/environment.js';
import { receiveResult } from '../src/apple/launch.js';
import { snapshot, applyCandidate } from '../src/apple/workspace.js';
import { sessionProxy } from '../src/apple/gateway.js';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-apple-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'main');
  const work = join(dir, 'candidate');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args]);
  git('init', '-q', '-b', 'main', repo);
  writeFileSync(join(repo, 'marker'), 'original\n');
  writeFileSync(join(repo, '.env'), 'should never be seen');
  writeFileSync(join(repo, '.gitignore'), 'local-only\n');
  symlinkSync(join(dir, 'private'), join(repo, 'link'));
  writeFileSync(join(dir, 'private'), 'private');
  git('-C', repo, 'add', '.');
  git('-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'fixture');
  git('-C', repo, 'worktree', 'add', '-qb', 'candidate', work);
  writeFileSync(join(work, 'local-only'), 'private');
  return { repo, work, dir, git };
}

test('a snapshot has no host Git, credentials, ignored files or links and only accepts safe changes', async (t) => {
  const { repo, work, dir, git } = fixture(t);
  const dest = join(dir, 'snapshot');
  await assert.rejects(snapshot(repo, dest, true), /separate/);
  const { copied: files, assets } = await snapshot(work, dest, true);
  assert.deepEqual(assets, []);
  assert.deepEqual([...files].sort(), ['.gitignore', 'marker']);
  assert.equal(existsSync(join(dest, '.git')), false);
  writeFileSync(join(work, 'marker'), 'new\n');
  const diff = git('-C', work, 'diff', '--binary');
  await assert.rejects(applyCandidate(work, diff, files, dest), /changed/);
  writeFileSync(join(work, 'marker'), 'original\n');
  await assert.rejects(
    applyCandidate(work, Buffer.from(diff.toString().replaceAll('marker', '.env')), files, dest),
    /excluded/
  );
  await assert.rejects(applyCandidate(work, Buffer.from('new file mode 120000\n'), files, dest), /Unsafe/);
  await applyCandidate(work, diff, files, dest);
  assert.equal(readFileSync(join(work, 'marker'), 'utf8'), 'new\n');
  assert.equal(readFileSync(join(repo, 'marker'), 'utf8'), 'original\n');
  assert.throws(() => sessionProxy('http://127.0.0.1:4310/api/goals'));
});

const apple = { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 30000 };
const isolated = { ...apple, skip: apple.skip && process.env.RODEO_TEST_RUNNER !== '1' };

test('runner selection is platform specific and rejects unsupported configurations', () => {
  assert.equal(selectRunner('darwin', 'arm64', ''), 'apple');
  assert.equal(selectRunner('linux', 'x64', ''), 'docker');
  assert.equal(selectRunner('linux', 'arm64', 'docker'), 'docker');
  assert.throws(() => selectRunner('linux', 'x64', 'apple'), /RODEO_RUNNER/);
  assert.throws(() => selectRunner('linux', 'x64', 'host'), /RODEO_RUNNER/);
  assert.throws(() => selectRunner('win32', 'x64', ''), /RODEO_RUNNER/);
});

test('an unavailable runner rejects isolated check execution without executing commands on the host', async (t) => {
  const { work, git } = fixture(t);
  writeFileSync(join(work, 'Makefile'), 'test:\n\t@touch ran-on-host\n');
  git('-C', work, 'add', 'Makefile');
  git('-C', work, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'test');
  const { executeVmBatch } = await import('../src/services/problemEvaluation.js');
  const previous = process.env.RODEO_RUNNER;
  process.env.RODEO_RUNNER = 'host';
  t.after(() => {
    if (previous === undefined) delete process.env.RODEO_RUNNER;
    else process.env.RODEO_RUNNER = previous;
  });
  await assert.rejects(
    executeVmBatch(work, [{ command: 'make test', bin: 'make', args: ['test'] }], () => {}),
    /RODEO_RUNNER=docker/
  );
  assert.ok(!existsSync(join(work, 'ran-on-host')));
});

test('a missing local daemon stops an investigation before any agent can run', {
  skip: process.platform !== 'linux',
}, async (t) => {
  const { repo, dir } = fixture(t);
  const previous = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = 'unix://' + join(dir, 'missing.sock');
  t.after(() => {
    if (previous === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = previous;
  });
  await assert.rejects(
    startIsolatedRun({ kind: 'agent', provider: 'codex', args: [], repo }),
    { statusCode: 503, message: /docker version|setup:docker/ }
  );
});

test('snapshot limits still apply to non-media and oversized projects', async (t) => {
  const { work, dir } = fixture(t);
  const file = join(work, 'data.bin');
  writeFileSync(file, '');
  truncateSync(file, 1024 ** 3);
  await assert.rejects(snapshot(work, join(dir, 'stage'), true), /1 GiB excluding media/);
  truncateSync(file, 0);
  const image = join(work, 'film.mov');
  writeFileSync(image, '');
  truncateSync(image, 8 * 1024 ** 3);
  await assert.rejects(snapshot(work, join(dir, 'stage'), true), /8 GiB/);
});

test('a large media project keeps assets readable but outside the writable guest copy', isolated, async (t) => {
  const { work } = fixture(t);
  const dir = join(work, 'test assets');
  mkdirSync(dir);
  const image = join(dir, 'large.png');
  writeFileSync(image, 'fixture');
  truncateSync(image, 1024 ** 3);
  symlinkSync(join(work, '.env'), join(dir, 'secret.png'));
  const vm = await startIsolatedRun({
    kind: 'check',
    repo: work,
    bin: 'sh',
    args: [
      '-ec',
      `
      file="test assets/large.png"
      test -L "$file" && test ! -w "$file" || exit 1
      test "$(head -c 7 "$file")" = fixture
      test ! -e "test assets/secret.png"
      test "$(cat marker)" = original
      test -z "$(git status --porcelain)"
    `,
    ],
  });
  vm.child.stdin.end();
  assert.equal((await vm.finished).changed, false);
  assert.equal(vm.child.exitCode, 0);
});

test('the verifier isolates commands, credentials, files, network and test edits', isolated, async (t) => {
  const { work } = fixture(t);
  process.env.RODEO_TEST_SECRET = 'host-only';
  t.after(() => {
    delete process.env.RODEO_TEST_SECRET;
  });
  const vm = await startIsolatedRun({
    kind: 'check',
    repo: work,
    bin: 'sh',
    args: [
      '-ec',
      `
    test "$(id -u)" != 0
    test "$(ls /sys/class/net)" = lo
    test "$(cat marker)" = original
    test ! -e /Users && test ! -e .env && test ! -e link && test ! -e local-only
    test ! -e /run/model && test ! -e /run/session
    test ! -e /account && test ! -e /var/run/docker.sock && test ! -e /run/workspace
    test -z "$DOCKER_HOST$SSH_AUTH_SOCK$DOCKER_CONFIG"
    test ! -w /input/project/marker
    test -z "$RODEO_TEST_SECRET$OPENAI_API_KEY$ANTHROPIC_API_KEY$GEMINI_API_KEY"
    test "$(curl --max-time 5 --proxy "$HTTPS_PROXY" --noproxy '' -s -o /dev/null -w '%{http_connect}' https://localhost:443 || :)" = 403
    test "$(curl --max-time 5 --proxy "$HTTPS_PROXY" --noproxy '' -s -o /dev/null -w '%{http_connect}' https://example.com:443 || :)" = 403
    echo changed > marker
  `,
    ],
  });
  vm.child.stdin.end();
  const result = await vm.finished;
  assert.equal(vm.child.exitCode, 0);
  assert.equal(result.changed, true);
  assert.equal(readFileSync(join(work, 'marker'), 'utf8'), 'original\n');
});

test(
  'aborting a running check removes the guest and its private staging directory',
  isolated,
  async (t) => {
    const { work } = fixture(t);
    const controller = new AbortController();
    const vm = await startIsolatedRun({
      kind: 'check',
      repo: work,
      bin: 'sh',
      args: ['-c', 'echo ready; sleep 60'],
      signal: controller.signal,
    });
    t.after(() => controller.abort());
    vm.child.stdin.end();
    const mount = vm.child.spawnargs.find((arg) => arg.includes('/input:ro') || arg.includes('dst=/input,'))!;
    const input = mount.startsWith('type=bind') ? mount.split(',')[1].slice(4) : mount.split(':')[0];
    await once(vm.child.stdout, 'data', { signal: AbortSignal.timeout(15000) });
    controller.abort();
    await vm.finished;
    assert.equal(existsSync(input), false);
    const id = vm.child.spawnargs[vm.child.spawnargs.indexOf('--name') + 1];
    const list = process.platform === 'linux' ? ['container', 'ls', '-a'] : ['ls', '-a'];
    const listing = execFileSync(vm.child.spawnfile, list, { encoding: 'utf8' });
    assert.ok(!listing.includes(id));
  }
);

test(
  'VM result frames acknowledge complete payloads and discard short or oversized data',
  { timeout: 5000 },
  async (t) => {
    const results: Buffer[] = [];
    const server = createServer((socket) => {
      socket.on('error', () => socket.destroy());
      receiveResult(socket, 3, (data) => results.push(data));
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    t.after(() => {
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const port = address.port;
    async function transmit(length: number, data: string) {
      const socket = connect(port, '127.0.0.1');
      const header = Buffer.alloc(4);
      header.writeUInt32BE(length);
      socket.write(header.subarray(0, 2));
      await once(socket, 'connect');
      socket.end(Buffer.concat([header.subarray(2), Buffer.from(data)]));
      const ack: Buffer[] = [];
      for await (const chunk of socket) ack.push(chunk);
      return Buffer.concat(ack);
    }
    assert.deepEqual(await transmit(0, ''), Buffer.from([1]));
    assert.deepEqual(await transmit(3, 'abc'), Buffer.from([1]));
    assert.equal((await transmit(3, 'ab')).length, 0);
    assert.equal((await transmit(4, 'abcd')).length, 0);
    assert.deepEqual(results, [Buffer.alloc(0), Buffer.from('abc')]);
  }
);

test('the runner returns a patch larger than the socket buffer without waiting for EOF', isolated, async (t) => {
  const { work } = fixture(t);
  const { launch } = await import('../src/apple/launch.js');
  const vm = await launch({
    kind: 'workspace',
    args: [],
    repo: work,
    patch: true,
    allowImport: () => true,
    signal: AbortSignal.timeout(15000),
  });
  t.after(() => {
    if (vm.child.exitCode == null) vm.cancel();
  });
  vm.child.stderr.resume();
  vm.child.stdout.resume();
  await vm.ready;
  vm.child.stdin.end(
    JSON.stringify({
      id: 1,
      method: 'tools/call',
      params: { name: 'shell', arguments: { command: "yes 'patch line' | head -n 32768 > large.txt" } },
    }) + '\n'
  );
  await vm.finished;
  assert.equal(vm.child.killed, false);
  assert.equal(vm.child.exitCode, 0);
  assert.equal(readFileSync(join(work, 'large.txt'), 'utf8'), 'patch line\n'.repeat(32768));
});

test('stopping a turn discards a pending patch even when the CLI exits successfully', apple, async (t) => {
  const { dir, work } = fixture(t);
  const previous = {
    HOME: process.env.HOME,
    CODEX_HOME: process.env.CODEX_HOME,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };
  Object.assign(process.env, { HOME: dir, CODEX_HOME: dir, OPENAI_API_KEY: 'test-only' });
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const bin = join(dir, '.local/share/rodeo/apple-container/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'container'),
    `#!${process.execPath}
if (process.argv[2] !== 'run') process.exit(0);
const result = process.argv.find(arg => arg.endsWith(':/run/result')).split(':')[0];
process.on('SIGTERM', () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
const socket = require('node:net').connect(result);
socket.on('end', () => {
  console.log(JSON.stringify({type:'item.completed', item: {type:'agent_message', text:'stopping'}}));
});
socket.resume();
const data = Buffer.from('diff --git a/marker b/marker\\n--- a/marker\\n+++ b/marker\\n@@ -1 +1 @@\\n-original\\n+changed\\n');
const header = Buffer.alloc(4);
header.writeUInt32BE(data.length);
socket.write(Buffer.concat([header, data]));
`,
    { mode: 0o755 }
  );
  const { runHeadlessAgentTurn, cancelProcessesForTarget } = await import('../src/adapters/cliRunner.js');
  let stopped = 0;
  const result = await runHeadlessAgentTurn({
    provider: 'codex',
    targetId: 'cancel-turn',
    prompt: 'Test',
    cwd: work,
    isolatedPrototype: true,
    onDelta(text) {
      if (text === 'stopping') stopped = cancelProcessesForTarget('cancel-turn');
    },
  });
  assert.equal(stopped, 1);
  assert.notEqual(result.exitCode, 0);
  assert.equal(readFileSync(join(work, 'marker'), 'utf8'), 'original\n');
});

test(
  'a second container can use workspace MCP while the project gets no account mount or model access',
  { ...isolated, timeout: 45000 },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { chmodSync } = await import('node:fs');
    const { launch } = await import('../src/apple/launch.js');
    const { workspaceBridge } = await import('../src/apple/environment.js');
    const { work, repo, dir: home } = fixture(t);
    const notes = join(home, 'test notes.txt');
    writeFileSync(notes, 'attached file\n');
    let commit = false;
    const worker = await launch({
      kind: 'workspace',
      args: [],
      repo: work,
      files: [notes],
      patch: true,
      allowImport: () => commit,
    });
    worker.child.stderr.resume();
    const listener = workspaceBridge(worker);
    const dir = mkdtempSync('/tmp/rodeo-relay-test-');
    const socket = join(dir, 'channel');
    t.after(async () => {
      if (worker.child.exitCode == null) worker.cancel();
      await worker.finished.catch(() => {});
      listener.close();
      rmSync(dir, { force: true, recursive: true });
    });
    await once(listener.listen(socket), 'listening');
    chmodSync(socket, 0o666);
    const relay = readFileSync(new URL('../src/apple/relay.cjs', import.meta.url), 'utf8');
    const client = spawn(worker.child.spawnfile, [
      'run',
      '--rm',
      ...(process.platform === 'linux' ? ['--pull=never'] : ['--progress', 'none']),
      '--user',
      'node',
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '-v',
      socket + ':/run/workspace',
      '-i',
      'rodeo-agent:v1',
      'node',
      '-e',
      relay,
    ]);
    client.stderr.resume();
    const closed = once(client, 'close');
    const command =
      'test ! -e /account && test ! -e /run/model && test ! -e /run/session && test ! -e /run/signin && test ! -e /input/account.cjs && ' +
      'test ! -w "/input/file-1/test notes.txt" && cat "/input/file-1/test notes.txt" && cat marker && echo updated > marker';
    const { createInterface } = await import('node:readline');
    const output = createInterface({ input: client.stdout });
    const reply = async (id: number, method: string, params: any = {}) => {
      const line = once(output, 'line', { signal: AbortSignal.timeout(14000) });
      client.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      const message = JSON.parse((await line)[0]);
      assert.equal(message.id, id);
      return message.result;
    };
    try {
      assert.equal(
        (await reply(1, 'initialize', { protocolVersion: '2025-03-26' })).serverInfo.name,
        'workspace'
      );
      assert.equal((await reply(2, 'tools/list')).tools[0].name, 'shell');
      const result = await reply(3, 'tools/call', { name: 'shell', arguments: { command } });
      assert.equal(result.isError, false);
      assert.match(result.content[0].text, /attached file/);
      assert.match(result.content[0].text, /original/);
      assert.equal(readFileSync(join(work, 'marker'), 'utf8'), 'original\n');
      commit = true;
    } finally {
      client.stdin.end();
      worker.child.stdin.end();
      await closed;
    }
    await worker.finished;
    assert.equal(readFileSync(join(work, 'marker'), 'utf8'), 'updated\n');
    assert.equal(readFileSync(join(repo, 'marker'), 'utf8'), 'original\n');
  }
);
