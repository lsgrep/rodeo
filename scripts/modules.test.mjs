import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { build } from 'esbuild';

// Check both the session host and the dashboard, including lazy imports.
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
      '@rodeo/protocol': resolve('packages/protocol/src/index.ts'),
      '@': resolve('apps/web/src'),
    },
    loader: { '.css': 'empty' },
    outdir: 'dist/check',
  });
  return Object.keys(result.metafile.inputs);
}

test('the distributed entry points include the Goals engine and workspace', async () => {
  for (const [platform, host, entry, modules] of [
    ['node', 'apps/server/src/index.ts', 'apps/server/src/sessionHost.ts', [
      'goals/index.ts', 'goals/routes.ts', 'goals/references.ts', 'problemRoutes.ts',
      'investigationRoutes.ts', 'goalChecks.ts', 'goalProblems.ts', 'services/goalDirector.ts',
    ]],
    ['browser', 'apps/web/src/App.tsx', 'apps/web/src/main.tsx', [
      'goals/index.tsx', 'components/GoalsWorkspace.tsx', 'components/Problems.tsx',
      'components/GoalResults.tsx', 'components/GoalMetricsPanel.tsx', 'components/InvestigationView.tsx',
    ]],
  ]) {
    const hostInputs = await inputs(host, platform);
    const entryInputs = await inputs(entry, platform);
    assert.ok(entryInputs.includes(host), entry + ' must reuse ' + host);
    for (const path of modules) {
      const file = host.slice(0, host.lastIndexOf('/') + 1) + path;
      assert.ok(entryInputs.includes(file), 'Missing module ' + file);
      assert.ok(!hostInputs.includes(file), 'Unexpected host dependency ' + file);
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
    return;
  }
  assert.fail('Host exited before listening');
});
