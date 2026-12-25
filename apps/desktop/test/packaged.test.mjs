import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('the macOS downloads contain a standalone, authenticated workspace', { timeout: 90_000 }, async t => {
  const release = resolve(import.meta.dirname, '../release');
  const { version } = JSON.parse(readFileSync(join(release, '../package.json')));
  const base = join(release, `Rodeo-${version}-arm64`);
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-desktop-')));
  const data = join(home, '.rodeo-core');
  const project = join(home, 'test project');
  mkdirSync(project);
  const listeners = [];
  let otherRequests = 0;
  const other = createServer((_req, res) => {
    otherRequests++;
    res.writeHead(403).end();
  });
  t.after(async () => {
    other.close();
    for (const child of listeners) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    rmSync(home, { recursive: true, force: true });
  });

  execFileSync('hdiutil', ['verify', base + '.dmg'], { stdio: 'pipe' });
  // Unpack outside the checkout so missing libraries cannot resolve from npm ci.
  execFileSync('ditto', ['-x', '-k', base + '-mac.zip', home]);
  const contents = join(home, 'Rodeo.app/Contents');
  const resources = join(contents, 'Resources');
  const backend = join(resources, 'backend');
  const runner = join(resources, 'app.asar.unpacked/dist/backend-runner.js');
  const mesh = join(backend, 'mesh/darwin-arm64/rodeo-mesh');
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.txt', 'pty_bridge.py', 'apple/setup.sh']) {
    accessSync(join(backend, file), constants.R_OK);
  }
  assert.deepEqual(readdirSync(join(backend, 'mesh')), ['darwin-arm64']);
  execFileSync(mesh, ['-help'], { stdio: 'pipe' });

  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  async function launch(cwd) {
    const child = fork(runner, [join(backend, 'server.js'), cwd, join(backend, 'web'), join(backend, 'sessionHost.js')], {
      execPath: join(contents, 'MacOS/Rodeo'),
      execArgv: [],
      cwd,
      env: {
        HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', RODEO_DATA_DIR: data,
        PORT: String(other.address().port), ELECTRON_RUN_AS_NODE: '1',
      },
    });
    listeners.push(child);
    const [{ url, repoRoot }] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code, signal]) => { throw Error('Packaged listener exited: ' + (signal || code)); }),
    ]);
    assert.equal(repoRoot, project);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    return url;
  }

  const url = await launch(project);
  const token = readFileSync(join(data, 'auth.token'), 'utf8').trim();
  const headers = { authorization: 'Bearer ' + token };
  assert.equal((await fetch(url + '/api/health')).status, 401);
  const snapshot = await (await fetch(url + '/api/snapshot', { headers })).json();
  assert.equal(snapshot.projects[0].primaryRepo, project);
  assert.deepEqual(snapshot.goals, []);
  const html = await (await fetch(url + '/arena')).text();
  const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(asset);
  assert.equal((await fetch(url + asset)).status, 200);

  // Joining an active workspace must keep its host and token alive.
  const second = await launch(home);
  assert.notEqual(second, url);
  const done = once(listeners[0], 'exit');
  listeners[0].kill();
  await done;
  const health = await fetch(second + '/api/health', { headers });
  assert.deepEqual(await health.json(), { ok: true, repoRoot: project });
  assert.equal(otherRequests, 0);
});
