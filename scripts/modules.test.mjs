import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';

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
      '@rodeo/protocol': resolve('packages/protocol/src/index.ts'),
      '@': resolve('apps/web/src'),
    },
    loader: { '.css': 'empty' },
    outdir: 'dist/check',
  });
  return Object.keys(result.metafile.inputs);
}

test('the Core CLI and browser have no private module dependencies', async () => {
  const server = await inputs('apps/server/src/core.ts', 'node');
  const browser = await inputs('apps/web/src/main.tsx', 'browser');
  assert.ok(server.includes('apps/server/src/index.ts'));
  assert.ok(browser.includes('apps/web/src/App.tsx'));
  for (const path of [...server, ...browser]) {
    assert.doesNotMatch(path, /\/(?:goals?\/|pro\.ts$|[Gg]oal[A-Zs.]|[Pp]roblem[A-Zs.]|[Ii]nvestigation[A-Zs.])/);
  }
});

test('Core refuses an existing Pro database before changing its contents', t => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-db-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const filename = join(home, 'rodeo.db');
  const db = new DatabaseSync(filename);
  db.exec("CREATE TABLE goals (id TEXT); INSERT INTO goals VALUES ('old')");
  db.close();
  const check = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { RodeoDb } from './apps/server/src/db/database.ts';
    new RodeoDb(process.env.HOME);
  `], { env: { HOME: home, RODEO_DATA_DIR: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.notEqual(check.status, 0);
  assert.match(check.stderr, /separate RODEO_DATA_DIR/);
  const after = new DatabaseSync(filename, { readOnly: true });
  assert.equal(after.prepare('SELECT id FROM goals').get().id, 'old');
  assert.equal(after.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n, 1);
  after.close();
});

test('Core exposes normal workspaces without Goals endpoints, records or tables', async (t) => {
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
    const snapshot = await (await fetch(url + '/api/snapshot')).json();
    assert.equal(snapshot.investigationsEnabled, undefined);
    assert.equal(snapshot.goals, undefined);
    assert.equal(snapshot.goalChecks, undefined);
    assert.ok(Array.isArray(snapshot.routines));
    const db = new DatabaseSync(join(home, '.rodeo-core', 'rodeo.db'), { readOnly: true });
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table'").all();
    db.close();
    assert.doesNotMatch(JSON.stringify(schema), /\b(goals?|goal_id|investigations?|problems?|problem_id)\b/i);
    assert.equal(snapshot.problems, undefined);
    assert.ok(Array.isArray(snapshot.projects));
    const refs = await (await fetch(url + '/api/runs/references')).json();
    assert.ok(refs.some(r => r.kind === 'project'));
    assert.ok(!refs.some(r => r.kind === 'goal' || r.kind === 'problem'));
    for (const path of ['/api/goals', '/api/problems', '/api/investigations', '/api/runs/example/goal', '/api/runs/example/metric']) {
      const response = await fetch(url + path, { method: 'POST' });
      assert.equal(response.status, 404, path);
      assert.match((await response.json()).message, /not found/i);
    }
    return;
  }
  assert.fail('Host exited before listening');
});
