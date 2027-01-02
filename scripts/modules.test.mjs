import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { build } from 'esbuild';

// Inspect inputs before tree shaking, including lazy chunks. A runtime flag cannot
// hide a private import from this check.
async function inputs(entry, platform) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform,
    format: 'esm',
    metafile: true,
    packages: 'external',
    alias: {
      '@rodeo/protocol/pro': resolve('packages/protocol/src/pro.ts'),
      '@rodeo/protocol': resolve('packages/protocol/src/index.ts'),
      '@': resolve('apps/web/src'),
    },
    loader: { '.css': 'empty' },
    outdir: 'dist/check',
  });
  return Object.keys(result.metafile.inputs);
}

test('only the Pro entry points import the Goals engine and workspace', async () => {
  for (const [platform, host, pro, modules] of [
    ['node', 'apps/server/src/index.ts', 'apps/server/src/sessionHost.ts', [
      'goals/index.ts', 'goals/routes.ts', 'goals/references.ts',
      'goals/parts/index.ts', 'goals/parts/runner.ts', 'goals/parts/rules.ts',
    ]],
    ['browser', 'apps/web/src/App.tsx', 'apps/web/src/main.tsx', [
      'goals/index.tsx', 'components/GoalsWorkspace.tsx',
      'components/GoalMetricsPanel.tsx',
      'goals/parts/index.ts', 'goals/parts/PartsPage.tsx',
    ]],
  ]) {
    const coreInputs = await inputs(host, platform);
    const proInputs = await inputs(pro, platform);
    assert.ok(proInputs.includes(host), pro + ' must reuse ' + host);
    for (const path of modules) {
      const file = host.slice(0, host.lastIndexOf('/') + 1) + path;
      assert.ok(proInputs.includes(file), 'Missing Pro module ' + file);
      assert.ok(!coreInputs.includes(file), 'Unexpected host dependency ' + file);
    }
    for (const proProto of [
      'packages/protocol/src/pro.ts',
      'packages/protocol/src/claims.ts',
      'packages/protocol/src/goalParts.ts',
      'packages/protocol/src/goalGraph.ts',
      'packages/protocol/src/investigation.ts',
    ]) {
      assert.ok(proInputs.includes(proProto), 'Expected Pro protocol module ' + proProto + ' in ' + pro);
      assert.ok(!coreInputs.includes(proProto), 'Unexpected Pro protocol leak ' + proProto + ' in ' + host);
    }
  }
});

test('the server can boot without registering the Goals extension', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-host-'));
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { createSessionHost } from './apps/server/src/index.ts';
    const { app } = await createSessionHost(process.env.HOME, process.env.HOME + '/web');
    const url = await app.listen({port: 0, host: '127.0.0.1'});
    console.log('Listening on ' + url);
  `], {
    env: { HOME: home, PATH: '/usr/bin:/bin', PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30000,
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    rmSync(home, { recursive: true, force: true });
  });
  for await (const line of createInterface({ input: child.stdout })) {
    const url = line.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!url) continue;
    const headers = { authorization: 'Bearer ' + readFileSync(join(home, '.rodeo/auth.token'), 'utf8').trim() };
    const snapshot = await (await fetch(url + '/api/snapshot', { headers })).json();
    assert.equal(snapshot.machinePlatform, (process.platform === 'darwin' ? 'macOS' : process.platform) + ' ' + process.arch);
    assert.equal(snapshot.investigationsEnabled, false);
    assert.deepEqual(snapshot.goals, []);
    assert.equal(snapshot.problems, undefined);
    assert.ok(Array.isArray(snapshot.projects));
    const refs = await (await fetch(url + '/api/runs/references', { headers })).json();
    assert.ok(refs.some(r => r.kind === 'project'));
    assert.ok(!refs.some(r => r.kind === 'goal' || r.kind === 'problem'));
    for (const path of ['/api/goals', '/api/problems', '/api/runs/example/goal']) {
      const response = await fetch(url + path, { headers, method: 'POST' });
      assert.equal(response.status, 404, path);
      assert.match((await response.json()).message, /not found/i);
    }
    const jsonHeaders = { ...headers, 'content-type': 'application/json' };
    const goalDraft = await fetch(url + '/api/definitions/draft', {
      headers: jsonHeaders,
      method: 'POST',
      body: JSON.stringify({ kind: 'goal', projectId: snapshot.projects[0]?.id ?? 'rodeo', prompt: 'Add a goal' }),
    });
    assert.equal(goalDraft.status, 404);
    const goalUpgrade = await fetch(url + '/api/upgrades/preview', {
      headers: jsonHeaders,
      method: 'POST',
      body: JSON.stringify({ baseVersion: snapshot.systemVersion ?? 1, scope: { kind: 'goal', id: 'g1' }, prompt: 'Update goal' }),
    });
    assert.equal(goalUpgrade.status, 404);
    return;
  }
  assert.fail('Host exited before listening');
});
