import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDefinitionRoutes } from '../src/definitionRoutes.js';
import type { RodeoDb } from '../src/db/database.js';

test('previewing a new goal or routine only uses the submitted description', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  let draft: unknown;
  let calls = 0;
  // No database or broadcast access is needed to preview.
  registerDefinitionRoutes(
    app,
    {} as RodeoDb,
    () => assert.fail('unexpected broadcast'),
    async (request) => {
      calls++;
      assert.match(request, /Draft one new Rodeo/);
      return draft;
    }
  );
  async function preview(kind: string, prompt: string, status = 200) {
    const result = await app.inject({
      url: '/api/definitions/draft',
      method: 'POST',
      payload: { kind, prompt },
    });
    assert.equal(result.statusCode, status, result.body);
    return result.json();
  }
  await preview('goal', '  ', 400);
  await preview('project', 'Create a project', 400);
  assert.equal(calls, 0);
  const goal = {
    title: 'Faster builds',
    metricLabel: 'Build time (min)',
    baselineValue: '15',
    targetValue: '5',
    direction: 'lower',
    brief: 'Keep tests.',
  };
  draft = goal;
  assert.deepEqual(await preview('goal', 'Reduce build time from 15 to 5 minutes. Keep tests.'), {
    kind: 'goal',
    ...goal,
  });
  draft = { ...goal, id: 'existing' };
  await preview('goal', 'Reduce build time', 422);
  draft = { clarification: 'Which metric?' };
  assert.equal((await preview('goal', 'Improve something', 422)).message, 'Which metric?');
  const routine = {
    title: 'Build review',
    triggerKind: 'schedule',
    cronExpr: '0 9 * * 1-5',
    promptTemplate: 'Review builds.',
    provider: 'codex',
  };
  draft = routine;
  assert.deepEqual(await preview('routine', 'Review builds with Codex on weekdays at 9'), {
    kind: 'routine',
    shape: 'prompt',
    catchUpOnWake: true,
    ...routine,
  });
  for (const change of [
    { cronExpr: '0 30 * * 22' },
    { cronExpr: null },
    { targetRepo: '/elsewhere' },
    { gateMode: 'auto' },
    { workspaceMode: 'in-place' },
    { checkCommand: 'echo test' },
    { promptTemplate: '' },
  ]) {
    draft = { ...routine, ...change };
    await preview('routine', 'Review builds.', 422);
  }
  const { promptTemplate: _agent, provider: _codex, ...timed } = routine;
  draft = { ...timed, shape: 'command', checkCommand: 'npm test' };
  await preview('routine', 'Check the build.', 422);
  assert.deepEqual(await preview('routine', 'Run npm test on weekdays at 9.'), {
    kind: 'routine', catchUpOnWake: true, provider: 'claude', promptTemplate: '', onFail: 'inbox', ...(draft as object),
  });
  draft = { ...timed, shape: 'command', checkCommand: 'npm test', onFail: 'agent', provider: 'codex', promptTemplate: 'Fix it.' };
  const fixed = await preview('routine', 'Run npm test and let Codex fix failures.');
  assert.deepEqual([fixed.onFail, fixed.provider, fixed.promptTemplate], ['agent', 'codex', 'Fix it.']);
  draft = { ...timed, shape: 'metrics', reportSources: ['ga4'], onFail: null, promptTemplate: 'Unused.' };
  const metrics = await preview('routine', 'Read visitors on weekdays at 9.');
  assert.deepEqual([metrics.reportSources, metrics.onFail, metrics.promptTemplate], [['ga4'], 'inbox', '']);
  for (const change of [
    { shape: 'metrics' },
    { shape: 'metrics', reportSources: ['weather'] },
    { shape: 'metrics', reportSources: ['ga4'], checkCommand: 'npm test' },
    { shape: 'prompt', promptTemplate: 'Read them.', reportSources: ['ga4'] },
    { shape: 'command', checkCommand: 'npm test', triggerKind: 'event', cronExpr: null },
    { shape: 'script', checkCommand: 'npm test' },
    { triggerKind: 'hourly', checkCommand: 'npm test' },
  ]) {
    draft = { ...timed, ...change };
    await preview('routine', 'Run npm test.', 422);
  }
});
