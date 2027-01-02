import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RodeoDb } from '../src/db/database.js';

test('a launch whose reply was lost can be found and never starts twice', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-solo-retry-'));
  const repo = join(home, 'repo');
  const data = join(home, '.rodeo');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: data,
    RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const { createSessionHost } = await import('../src/index.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let failure: Error | undefined;
  const dispatch = t.mock.method(SessionOrchestrator.prototype, 'dispatchSolo',
    async function (this: unknown, input: { id?: string; title?: string }) {
      started.resolve();
      await release.promise;
      if (failure) throw failure;
      const { db } = this as { db: RodeoDb };
      const now = new Date().toISOString();
      const id = db.upsertSolo({
        id: input.id ?? 'solo-00000000', provider: 'codex', title: input.title ?? '', summary: '', origin: 'rodeo',
        cwd: repo, leaseMode: 'structured', status: 'running', diffStat: '', createdAt: now, updatedAt: now,
      });
      return db.getSolo(id)!;
    } as never);
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = (launchId: unknown) => host.app.inject({
    method: 'POST', url: '/api/solos', headers, payload: { prompt: 'Fix it', provider: 'codex', repoPath: repo, launchId },
  });
  const check = async (launchId: string) =>
    (await host.app.inject({ method: 'GET', url: '/api/solos/launches/' + launchId, headers })).json();

  const launchId = randomUUID();
  assert.equal((await post('../nope')).statusCode, 400);
  assert.deepEqual(await check(launchId), { status: 'missing' });
  const first = post(launchId);
  await started.promise;
  const second = post(launchId);
  assert.deepEqual(await check(launchId), { status: 'pending' });
  release.resolve();
  const id = 'solo-' + launchId.slice(0, 8);
  assert.equal((await first).json().solo.id, id);
  assert.equal((await second).json().solo.id, id);
  // The saved session answers a later retry, including one after a restart.
  assert.equal((await post(launchId)).json().solo.id, id);
  const found = await check(launchId);
  assert.equal(found.status, 'started');
  assert.equal(found.solo.id, id);
  assert.equal(dispatch.mock.callCount(), 1);

  const failed = randomUUID();
  failure = Error('Unavailable');
  assert.equal((await post(failed)).statusCode, 500);
  assert.deepEqual(await check(failed), { status: 'missing' });
  failure = undefined;
  assert.equal((await post(failed)).statusCode, 200, 'a failed launch can be sent again');
});
