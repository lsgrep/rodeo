import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('mobile solo launches pass a validated model and effort to the agent', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-solo-settings-'));
  const repo = join(home, 'repo');
  const data = join(home, '.rodeo');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: data,
    RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);

  const { createSessionHost } = await import('../src/index.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const dispatched: unknown[] = [];
  const prompts: string[] = [];
  t.mock.method(SessionOrchestrator.prototype, 'dispatchSolo', async (input: { settings?: unknown; prompt: string }) => {
    dispatched.push(input.settings);
    prompts.push(input.prompt);
    return { id: 'solo-' + dispatched.length };
  });
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = (payload: object) =>
    host.app.inject({ method: 'POST', url: '/api/solos', headers, payload: { prompt: 'Fix it', repoPath: repo, ...payload } });

  assert.equal((await post({ provider: 'claude', settings: { model: 'opus', effort: 'max' } })).statusCode, 200);
  assert.equal((await post({ provider: 'codex' })).statusCode, 200);
  assert.deepEqual(dispatched, [{ model: 'opus', effort: 'max' }, undefined]);

  // Claude has no "ultra" effort, and model IDs become one argv entry each.
  assert.equal((await post({ provider: 'claude', settings: { model: '', effort: 'ultra' } })).statusCode, 400);
  assert.equal((await post({ provider: 'codex', settings: { model: '--yolo', effort: '' } })).statusCode, 400);
  assert.equal((await post({ provider: 'acp:gemini', settings: { model: '', effort: '' } })).statusCode, 400);
  assert.equal(dispatched.length, 2);

  const catalog = await host.app.inject({ method: 'GET', url: '/api/runs/references', headers });
  const { kind, id, token } = catalog.json().find((row: { kind: string }) => row.kind === 'provider');
  const launch = (referenceId: string) => host.app.inject({
    method: 'POST', url: '/api/solos/references', headers,
    payload: { prompt: 'Compare ' + token, repoPath: repo, provider: 'codex',
      mentions: [{ kind, id: referenceId, token }], texts: ['Extra context'] },
  });
  assert.equal((await launch('stale')).statusCode, 409);
  assert.equal(dispatched.length, 2);
  const launched = await launch(id);
  assert.equal(launched.statusCode, 200, launched.body);
  assert.match(prompts[2], /\[Rodeo references\]/);
  assert.match(prompts[2], /Extra context/);
});
