import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

test('the public CLI serves Goals and account routes outside the checkout', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-cli-')));
  const cwd = join(home, 'my project');
  mkdirSync(cwd);
  const sessions = join(home, '.codex/sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'sample.jsonl'), JSON.stringify({
    type: 'token_usage_record', timestamp: '2026-01-02T10:00:00',
    payload: { response_id: 'r', model: 'gpt-5.4', usage: { input_tokens: 10000, cached_input_tokens: 4000, output_tokens: 1000 } },
  }));
  // Agent discovery must not invoke a developer's installed CLIs. Some create
  // their own configuration files even when asked only for their version.
  mkdirSync(join(home, 'bin'));
  symlinkSync(process.execPath, join(home, 'bin/node'));
  const env = { PATH: join(home, 'bin') + ':/usr/bin:/bin', HOME: home, PORT: '0' };
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      server.kill();
      await closed;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const manifest = JSON.parse(readFileSync('dist/cli/package.json', 'utf8'));
  assert.equal(manifest.name, 'rdo.run');
  assert.equal(manifest.license, 'AGPL-3.0-only');
  assert.equal(manifest.repository.url, 'git+https://github.com/lsgrep/rodeo.git');
  assert.equal(manifest.publishConfig.access, 'public');
  assert.ok(!manifest.private);
  assert.equal(manifest.dependencies['@rodeo/protocol'], undefined);
  assert.equal(manifest.dependencies['@huggingface/transformers'], undefined, 'the local model stays optional');
  const readme = readFileSync('dist/cli/README.md', 'utf8');
  assert.match(readme, /https:\/\/github\.com\/lsgrep\/rodeo\/releases\/latest/);
  assert.ok(readme.includes('npx rdo.run@latest start'));
  assert.ok(readme.includes('npm install -g rdo.run'));
  assert.ok(readme.includes('#### Install from source'));
  assert.ok(readme.includes('npm run build:cli\nnpm install -g --install-links ./dist/cli'));
  assert.doesNotMatch(readme, /rdo\.run\.tgz/);
  const pack = execFileSync('npm', ['pack', './dist/cli', '--json', '--pack-destination', cwd]);
  const [pkg] = JSON.parse(pack);
  assert.ok(!pkg.files.some(entry => /(^|\/)(node_modules|\.env)|\.(db|map)$/.test(entry.path)));
  for (const platform of ['darwin', 'linux', 'win32']) {
    const binName = platform === 'win32' ? 'rodeo-mesh.exe' : 'rodeo-mesh';
    for (const arch of ['arm64', 'x64']) {
      const path = 'mesh/' + platform + '-' + arch + '/' + binName;
      assert.ok(pkg.files.some(entry => entry.path === path && (platform === 'win32' || (entry.mode & 0o111))), path);
    }
  }
  for (const file of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt', 'rodeo.mjs', 'cli.js', 'sessionHost.js', 'web/index.html',
    'apple/setup.sh', 'apple/Dockerfile', 'pty_bridge.py', 'account.cjs', 'guest.cjs', 'relay.cjs', 'workspace.cjs']) {
    assert.ok(pkg.files.some(entry => entry.path === file), file);
  }
  execFileSync('npm', ['install', '--no-audit', '--no-fund', join(cwd, pkg.filename)], { cwd });
  const bin = join(cwd, 'node_modules/.bin/rodeo');
  const installed = join(cwd, 'node_modules/rdo.run');
  assert.deepEqual(readFileSync(join(installed, 'LICENSE')), readFileSync('LICENSE'));
  assert.equal(execFileSync(bin, ['--version'], { cwd, env, encoding: 'utf8' }).trim(), manifest.version);
  const mesh = join(installed, 'mesh', process.platform + '-' + process.arch, 'rodeo-mesh');
  execFileSync(mesh, ['-help'], { cwd, env, stdio: 'pipe' });
  server = spawn(bin, ['start'], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30000,
  });
  for await (const line of createInterface({ input: server.stdout })) {
    const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!url) continue;
    const headers = { authorization: 'Bearer ' + readFileSync(join(home, '.rodeo-core/auth.token'), 'utf8').trim() };
    assert.equal((await fetch(url + '/api/snapshot')).status, 401);
    assert.deepEqual(await (await fetch(url + '/api/health', { headers })).json(), { ok: true, repoRoot: cwd });
    assert.equal((await fetch(url + '/api/system/token-usage')).status, 401);
    const usage = await fetch(url + '/api/system/token-usage', { headers });
    assert.equal(usage.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await usage.json()).days[0].hourlyCosts[10], { usd: 0.031, pricedTokens: 11000 });
    const snapshot = await (await fetch(url + '/api/snapshot', { headers })).json();
    assert.equal(snapshot.investigationsEnabled, true);
    assert.ok(snapshot.goalParts && typeof snapshot.goalParts === 'object');
    assert.equal(snapshot.projects.length, 1);
    assert.equal(snapshot.projects[0].primaryRepo, cwd);
    assert.ok(existsSync(join(home, '.rodeo-core/rodeo.db')));
    for (const file of ['.claude.json', '.codex/config.toml', '.gemini/antigravity-cli/settings.json']) {
      assert.equal(existsSync(join(home, file)), false, file);
    }
    for (const key of ['routines', 'rules', 'goals']) {
      assert.deepEqual(snapshot[key], [], key);
    }
    const created = await fetch(url + '/api/goals', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: snapshot.projects[0].id, title: 'Reduce build time' }),
    });
    assert.equal(created.status, 200);
    const { goal } = await created.json();
    const updated = await (await fetch(url + '/api/snapshot', { headers })).json();
    assert.equal(updated.goals[0].id, goal.id);
    const refs = await (await fetch(url + '/api/runs/references', { headers })).json();
    assert.ok(refs.some(ref => ref.kind === 'goal' && ref.id === goal.id));
    const html = await (await fetch(url + '/arena')).text();
    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(asset);
    const response = await fetch(url + asset);
    assert.equal(response.status, 200);
    assert.ok((await response.arrayBuffer()).byteLength);

    const port = new URL(url).port;
    const status = execFileSync(bin, ['status'], {
      cwd,
      env: { ...env, PORT: port },
      encoding: 'utf8',
    });
    assert.match(status, new RegExp(`Rodeo is running at ${url} for ${cwd}`));
    assert.match(status, /Not signed in/);
    for (const [query, provider] of [['', 'github'], ['?provider=google', 'google']]) {
      const login = await (await fetch(url + '/api/cloud/login' + query, { method: 'POST', headers })).json();
      const params = new URL(login.url).searchParams;
      assert.equal(params.get('provider'), provider);
      assert.equal(params.get('redirect_to'), `http://127.0.0.1:${port}/auth/callback`);
    }
    return;
  }
  assert.fail('Rodeo exited before listening');
});
