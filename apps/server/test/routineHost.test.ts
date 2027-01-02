import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { DashboardSnapshot, Routine } from '@rodeo/protocol';

test('a failing command reaches the Inbox as a failure, or as a patch from an agent', { timeout: 60_000 }, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-routine-host-')));
  const repo = join(home, 'shop');
  const data = join(home, 'data');
  Object.assign(process.env, {
    HOME: home, RODEO_DATA_DIR: data, RODEO_SEEDS_PATH: join(import.meta.dirname, 'fixtures/seeds.json'), RODEO_WORKSPACE_ROOTS: '',
    PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd: repo, encoding: 'utf8' });
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'price.txt'), 'broken\n');
  git('add', '.');
  git('commit', '-qm', 'Start');
  // An agent that keeps its instruction and fixes the file.
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  const agent = (edit: string) => {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh
for arg in "$@"; do :; done
printf '%s' "$arg" > ${home}/asked
${edit}
printf '%s\\n' '{"type":"result","result":"The price was wrong."}'
`);
    chmodSync(join(bin, 'claude'), 0o755);
  };
  agent('echo fixed > price.txt');

  const { createSessionHost } = await import('../src/index.js');
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + readFileSync(join(data, 'auth.token'), 'utf8').trim() };
  const post = (url: string, payload: object = {}) => host.app.inject({ method: 'POST', url, headers, payload });
  const snapshot = async (): Promise<DashboardSnapshot> => (await host.app.inject({ url: '/api/snapshot', headers })).json();
  const view = async (id: string) => (await snapshot()).routines.find((r) => r.id === id)!;
  async function until<T>(what: string, find: () => Promise<T | undefined | false>): Promise<T> {
    for (let i = 0; i < 400; i++) {
      const found = await find();
      if (found) return found;
      await delay(25);
    }
    return assert.fail('Timed out waiting for ' + what);
  }
  const projectId = (await snapshot()).projects[0].id;
  async function add(values: Partial<Routine>): Promise<Routine> {
    const res = await post('/api/routines', { projectId, targetRepo: repo, shape: 'command', ...values });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().routine;
  }

  let sounds = 0;
  await host.app.ready();
  const page = await host.app.injectWS('/ws?progress=summary', { headers });
  page.on('message', (data: Buffer) => { if (JSON.parse(data.toString()).type === 'work.ready') sounds++; });

  const slow = await add({ title: 'Slow', checkCommand: 'sleep 0.4; echo done', onFail: 'save' });
  assert.deepEqual((await post(`/api/routines/${slow.id}/invoke`)).json(), { ok: true });
  assert.equal((await view(slow.id)).running, true, 'the page does not wait for the command');
  const done = await until('its result', async () => {
    const now = await view(slow.id);
    return !now.running && now;
  });
  assert.equal(done.readings[0].summary, 'done');
  assert.equal(done.lastStatus, 'Passed');
  assert.equal((await post('/api/routines/gone/invoke')).statusCode, 404);
  assert.equal((await post('/api/routines/run', { shape: 'prompt' })).statusCode, 400);
  assert.equal((await post('/api/checks/run')).statusCode, 404);

  const watch = await add({ title: 'Price', checkCommand: 'cat price.txt; ! grep -q broken price.txt', onFail: 'inbox' });
  assert.equal((await post('/api/routines/run', { projectId, shape: 'command' })).json().started, 3);
  const told = await until('an Inbox item', async () => (await snapshot()).inbox.find((i) => i.routineId === watch.id));
  assert.equal(told.categoryLabel, 'Routine failed');
  assert.equal(told.summary, 'broken');
  assert.equal(sounds, 1, 'passing commands stay quiet');
  page.terminate();
  const asked = await post(`/api/inbox/${told.id}/resolve`, { action: 'spawn_fix' });
  assert.equal(asked.statusCode, 200, asked.body);
  const patch = await until('a patch', async () => (await snapshot()).inbox.find((i) => i.routineId === watch.id));
  assert.equal(patch.kind, 'ci_fix_ready');
  assert.equal(patch.categoryLabel, 'Routine fix');
  assert.equal(patch.title, 'Price (+1 -1)');
  assert.equal(patch.summary, 'The price was wrong.');
  assert.equal(patch.primaryAction, 'ship_commit_push');
  assert.equal(readFileSync(join(patch.repoPath!, 'price.txt'), 'utf8'), 'fixed\n');
  assert.equal(readFileSync(join(repo, 'price.txt'), 'utf8'), 'broken\n', 'nothing changes before you approve it');
  assert.match(readFileSync(join(home, 'asked'), 'utf8'), /This command failed:\ncat price\.txt.*Output:\nbroken/s);
  assert.equal((await view(watch.id)).readings[0].runId, patch.runId);

  // The same path without asking first, by an agent that finds nothing to change.
  agent('true');
  const auto = await add({ title: 'Automatic', checkCommand: 'echo broken; false', onFail: 'agent', promptTemplate: 'Look into it.' });
  await post(`/api/routines/${auto.id}/invoke`);
  const answer = await until('an answer', async () => (await snapshot()).inbox.find((i) => i.routineId === auto.id));
  assert.equal(answer.title, 'Automatic');
  assert.equal(answer.primaryAction, 'acknowledge');
  assert.match(readFileSync(join(home, 'asked'), 'utf8'), /^Look into it\./);
});
