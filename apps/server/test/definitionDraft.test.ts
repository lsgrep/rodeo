import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDefinitionRoutes } from '../src/definitionRoutes.js';
import type { RodeoDb } from '../src/db/database.js';

test('previewing a new routine only uses the submitted description', async (t) => {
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
  await preview('goal', 'Create a sales target', 400);
  await preview('routine', '  ', 400);
  await preview('project', 'Create a project', 400);
  assert.equal(calls, 0);
  draft = { clarification: 'Which metric?' };
  assert.equal((await preview('routine', 'Improve something', 422)).message, 'Which metric?');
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
  draft = { ...routine, shape: 'saved_check', checkCommand: 'npm test' };
  await preview('routine', 'Check the build.', 422);
  assert.equal((await preview('routine', 'Save the output of npm test.')).checkCommand, 'npm test');
});
