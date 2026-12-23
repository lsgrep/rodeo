import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { initialAgents, type SoloSession } from '@rodeo/protocol';

test('switching model and effort resumes the same Solo and leaves other sessions alone', { timeout: 20000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-solo-settings-'));
  const data = join(home, 'data');
  const repo = join(home, 'repo');
  Object.assign(process.env, {
    HOME: home, RODEO_DATA_DIR: data, RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  await mkdir(join(home, '.local/bin'), { recursive: true });
  process.env.PATH = join(home, '.local/bin') + ':' + process.env.PATH;
  await writeFile(join(home, '.local/bin/codex'), `#!/bin/sh
[ "$1" = exec ] || exit 0
printf '%s\\n' "$@" > "$HOME/args"
echo '{"type":"thread.started","thread_id":"native-thread"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  const { createSessionHost } = await import('../src/index.js');
  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(repo);
  const defaults = { model: 'default-model', effort: 'medium' };
  db.versions.writeAgents({ ...initialAgents, codex: defaults });
  db.upsertSolo({
    id: 'codex', nativeId: 'old-codex', provider: 'codex', title: 'Other', origin: 'discovered', cwd: repo,
    summary: '', leaseMode: 'idle', diffStat: '', status: 'idle', updatedAt: new Date().toISOString(),
  });
  db.db.close();

  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = (path: string, payload: object) => host.app.inject({ method: 'POST', url: '/api/solos' + path, headers, payload });
  const read = async (id: string): Promise<SoloSession> => (await host.app.inject({ url: '/api/sessions/' + id, headers })).json().solo;
  const launch = await host.app.inject({
    method: 'POST', url: '/api/runs/launch', headers,
    payload: { mode: 'solo', provider: 'codex', repoPath: repo, instruction: 'Start', settings: { model: 'first', effort: '' } },
  });
  assert.equal(launch.statusCode, 200, launch.body);
  const { targetId: id } = launch.json();
  const finished = async () => {
    while ((await read(id)).status === 'running') await delay(20);
    const solo = await read(id);
    assert.equal(solo.status, 'completed', solo.summary);
    return solo;
  };
  assert.deepEqual((await finished()).settings, { model: 'first', effort: 'medium' });
  const next = { model: 'second', effort: 'high' };
  const path = '/' + id + '/settings';
  assert.equal((await post(path, next)).statusCode, 200);
  assert.equal((await post(path, { ...next, model: '--help' })).statusCode, 400);
  assert.equal((await post(path, { ...next, effort: 'bad' })).statusCode, 400);
  assert.equal((await post('/missing/settings', next)).statusCode, 404);
  assert.deepEqual((await read('codex')).settings, initialAgents.codex);
  assert.deepEqual((await read(id)).settings, next);
  assert.equal((await post('/' + id + '/messages', { text: 'Continue' })).statusCode, 200);
  const resumed = await finished();
  assert.equal(resumed.nativeId, 'native-thread');
  assert.deepEqual(resumed.settings, next);
  assert.match(await readFile(join(home, 'args'), 'utf8'),
    /^exec\nresume\n[\s\S]*--model\nsecond\n-c\nmodel_reasoning_effort="high"\nnative-thread\nContinue/);
  assert.equal((await post(path, initialAgents.codex)).statusCode, 200);
  assert.deepEqual((await read(id)).settings, initialAgents.codex);
});
