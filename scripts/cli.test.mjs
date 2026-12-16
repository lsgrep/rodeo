import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

test('npx starts the packed CLI in the current folder without editing agent settings', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-cli-')));
  const cwd = join(home, 'my project');
  mkdirSync(cwd);
  let server;
  let timeout;
  t.after(async () => {
    clearTimeout(timeout);
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      process.kill(-server.pid, 'SIGTERM');
      await closed;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const manifest = JSON.parse(readFileSync('dist/cli/package.json', 'utf8'));
  assert.equal(manifest.name, 'rdo.run');
  assert.equal(manifest.homepage, 'https://rdo.run/');
  assert.match(readFileSync('dist/cli/README.md', 'utf8'), /^npx rdo\.run start$/m);
  assert.ok(!manifest.private);
  assert.equal(manifest.publishConfig.access, 'public');
  assert.deepEqual(manifest.bin, { rodeo: 'rodeo.mjs' });
  assert.equal(manifest.dependencies['@rodeo/protocol'], undefined);
  assert.equal(execFileSync(process.execPath, ['dist/cli/rodeo.mjs', '--version'], { encoding: 'utf8' }).trim(), manifest.version);
  const pack = execFileSync('npm', ['pack', './dist/cli', '--json', '--pack-destination', home]);
  const [pkg] = JSON.parse(pack);
  assert.ok(pkg.files.some(entry => entry.path === 'README.md'));
  assert.ok(pkg.files.some(entry => entry.path === 'rodeo.mjs' && (entry.mode & 0o111)));
  assert.ok(pkg.files.some(entry => entry.path === 'core.js'));
  assert.ok(!pkg.files.some(entry => /^(?:pro\.js|goals\/|node_modules\/)|\.env|\.db$|\.map$/.test(entry.path)));
  for (const file of ['pty_bridge.py', 'account.cjs', 'guest.cjs', 'relay.cjs', 'workspace.cjs']) {
    assert.ok(pkg.files.some(entry => entry.path === file), file);
  }
  server = spawn('npx', ['--yes', 'file:' + join(home, pkg.filename), 'start'], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, PORT: '0', npm_config_update_notifier: 'false' },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  timeout = setTimeout(() => process.kill(-server.pid, 'SIGTERM'), 90000);
  for await (const line of createInterface({ input: server.stdout })) {
    const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!url) continue;
    assert.deepEqual(await (await fetch(url + '/api/health')).json(), { ok: true, repoRoot: cwd });
    const snapshot = await (await fetch(url + '/api/snapshot')).json();
    for (const file of ['.claude.json', '.codex/config.toml', '.gemini/antigravity-cli/settings.json']) {
      assert.equal(existsSync(join(home, file)), false, file);
    }
    assert.equal(existsSync(join(cwd, 'node_modules')), false);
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
