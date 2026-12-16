import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

test('the packed CLI starts outside the checkout and serves the dashboard', async (t) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-cli-')));
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      server.kill();
      await closed;
    }
    rmSync(cwd, { recursive: true, force: true });
  });
  assert.equal(JSON.parse(readFileSync('dist/cli/package.json', 'utf8')).private, true);
  const pack = execFileSync('npm', ['pack', './dist/cli', '--json', '--pack-destination', cwd]);
  const [pkg] = JSON.parse(pack);
  assert.ok(pkg.files.some(entry => entry.path === 'core.js'));
  assert.ok(!pkg.files.some(entry => /^(?:pro\.js|goals\/)/.test(entry.path)));
  for (const file of ['pty_bridge.py', 'account.cjs', 'guest.cjs', 'relay.cjs', 'workspace.cjs']) {
    assert.ok(pkg.files.some(entry => entry.path === file), file);
  }
  execFileSync('npm', ['install', '--no-audit', '--no-fund', join(cwd, pkg.filename)], { cwd });
  server = spawn(join(cwd, 'node_modules/.bin/rodeo'), ['start'], {
    cwd,
    env: {
      ...process.env,
      HOME: cwd,
      RODEO_DATA_DIR: join(cwd, '.rodeo'),
      RODEO_SEEDS_PATH: join(cwd, 'seeds.json'),
      RODEO_AUTO_TRUST: '0',
      PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30000,
  });
  for await (const line of createInterface({ input: server.stdout })) {
    const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!url) continue;
    assert.deepEqual(await (await fetch(url + '/api/health')).json(), { ok: true, repoRoot: cwd });
    const snapshot = await (await fetch(url + '/api/snapshot')).json();
    assert.equal(snapshot.projects.length, 1);
    const [project] = snapshot.projects;
    assert.equal(project.name, basename(cwd));
    assert.equal(project.primaryRepo, cwd);
    assert.equal(project.ciStatus, 'Not checked');
    assert.deepEqual(project.dataSources, []);
    for (const key of ['routines', 'savedChecks', 'rules', 'monitors', 'playbooks', 'rsiLoops']) {
      assert.deepEqual(snapshot[key], [], key);
    }
    for (const runtime of Object.values(snapshot.runtimes)) {
      assert.equal('vmAuthConfigured' in runtime, false);
    }
    assert.equal(snapshot.goals, undefined);
    assert.equal(snapshot.problems, undefined);
    assert.equal((await fetch(url + '/api/goals')).status, 404);
    const html = await (await fetch(url)).text();
    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(asset);
    const response = await fetch(url + asset);
    assert.equal(response.status, 200);
    assert.ok((await response.arrayBuffer()).byteLength);
    return;
  }
  assert.fail('Rodeo exited before listening');
});
