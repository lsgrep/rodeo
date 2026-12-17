import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import {
  defaultGoalId,
  goalMetrics,
  goalProblems,
  type ProblemSuggestion,
  type ProblemStreamEvent,
} from '@rodeo/protocol';

test('Goal discovery requires owner decisions and preserves linked work and evidence', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'goal-work-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seed.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const { registerProblemRoutes } = await import('../src/problemRoutes.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { draftDefinition } = await import('../src/services/definitionDraft.js');
  const app = Fastify();
  const db = new RodeoDb(dir);
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const projectId = db.listProjects()[0].id;
  const title = 'Make Overlay worth returning to';
  const draft = await draftDefinition({ kind: 'goal', prompt: title }, async () => ({
    title,
    brief: title,
    metrics: [],
  }));
  const { registerGoalRoutes } = await import('../src/goals/routes.js');
  registerGoalRoutes(app, db, () => {});
  registerDefinitionRoutes(app, db, () => {});
  const prompts: string[] = [];
  const ideas = ['measure', 'diagnose', 'sketch'].map((kind, i) => ({
    kind,
    driver: ['Return rate', 'First-session friction', 'Reasons to return'][i],
    ceiling: ['100% of repeat visits', 'Up to 65% of first-time drop-offs', 'Up to +20pp 7d return'][i],
    title: ['Measure returns', 'Diagnose churn', 'Sketch a daily reason'][i],
    source: 'S2',
    brief: 'Establish the return rate',
    why: 'Check whether people return',
    disproof: 'Repeat visits are already high',
  }));
  let answer = ideas;
  const calls: string[] = [];
  const store = registerProblemRoutes(
    app,
    db,
    new GitService(),
    { dispatchSolo: async () => assert.fail('Unexpected dispatch') },
    () => {},
    {
      claude: async (prompt) => {
        calls.push('claude');
        prompts.push(prompt);
        return {
          diagnosis: {
            objective: 'measure',
            workingModel: null,
            regime: 'baseline',
            summary: 'No return metric recorded yet — establishing baseline before ranking features.',
            limitingFactor: 'Missing 7-day extension return baseline',
            ruledOut: 'Visual polish without exposure counts',
          },
          suggestions: answer,
        };
      },
      codex: async (_, publish) => {
        calls.push('codex');
        // Simulate a settings change while Codex is correcting an invalid response.
        if (calls.filter((id) => id === 'codex').length === 1) {
          db.versions.writeAgents({ ...db.versions.agents(), provider: 'agy' });
          return {};
        }
        publish({ kind: 'agent', title: 'Codex', detail: 'Reviewing evidence' });
        return {
          diagnosis: {
            objective: 'measure',
            workingModel: null,
            regime: 'baseline',
            summary: 'Compare repeat visits',
            limitingFactor: 'Unknown retention',
            ruledOut: 'Styling',
          },
          suggestions: answer,
        };
      },
      agy: async () => {
        calls.push('agy');
        throw Object.assign(new Error('Antigravity is unavailable.'), { statusCode: 503 });
      },
    }
  );
  const post = async (url: string, payload: object = {}, status = 200) => {
    const r = await app.inject({ method: 'POST', url, payload });
    assert.equal(r.statusCode, status, r.body);
    return r.json();
  };
  const { goal } = await post('/api/goals', { ...draft, projectId });
  assert.deepEqual(goalMetrics(goal), []);
  const find = '/api/goals/' + goal.id + '/find-problems';
  const choose = (s: ProblemSuggestion, choice: object, status = 200) =>
    post('/api/suggestions/' + s.id, { revision: s.revision, choice }, status);
  assert.equal(await post(find), 3);
  assert.equal(store.checks.list()[goal.id]?.diagnosis?.regime, 'baseline');
  assert.match(store.diagnosis(goal.id)?.limitingFactor ?? '', /7-day extension return/);
  assert.equal(store.list().length, 0);
  const [measure, diagnose, sketch] = store.suggestions();
  assert.equal(measure.driver, 'Return rate');
  assert.match(measure.evidence, /No metric/);
  const { problemId } = await choose(measure, { action: 'accept' });
  await choose(measure, { action: 'accept' }, 409);
  await choose(diagnose, { action: 'edit', title: 'Study first visits', brief: 'Review a short session' });
  await choose(sketch, { action: 'dismiss', reason: 'Already tried last sprint' });
  assert.equal(store.list()[0].investigation, 'Open');
  assert.equal(store.list()[0].goalId, goal.id);
  const read = async () => (await app.inject('/api/investigations/' + problemId)).json();
  assert.deepEqual((await read()).rounds, []);
  assert.match((await read()).prompt, /Repeat visits/);
  await post(find);
  assert.match(prompts.at(-1)!, /Already tried last sprint/);
  assert.deepEqual(
    store.suggestions().map((s) => s.title),
    ['Study first visits']
  );
  const adjust = (adjust: object, status = 200) =>
    post(
      '/api/goal-problems/' + problemId,
      { revision: store.list().find((p) => p.id === problemId)!.revision, adjust },
      status
    );
  await adjust({ action: 'effect', effect: 'No measurable effect' }, 409);
  await adjust({ action: 'drop', reason: 'No traffic yet' });
  await post(
    '/api/investigations/' + problemId,
    {
      revision: (await read()).revision,
      action: 'add',
      source: 'owner',
      kind: 'question',
      text: 'Anything?',
    },
    409
  );
  await adjust({ action: 'reopen' });
  await post('/api/investigations/' + problemId, {
    revision: (await read()).revision,
    action: 'add',
    source: 'owner',
    kind: 'question',
    text: 'What about last week?',
  });
  await adjust({ action: 'move', goalId: 'unknown' }, 409);
  const attempts = [{ sessionId: 'old-run', result: 'Reviewed' }];
  db.db.prepare('INSERT INTO problems VALUES(?,?,?)').run(
    'child',
    'today',
    JSON.stringify({
      id: 'child',
      projectId,
      revision: 1,
      goalId: goal.id,
      title: 'Measure',
      origin: { id: problemId, round: 1 },
      acceptedAt: 'today',
      attempts,
    })
  );
  await adjust({ action: 'effect', effect: 'No measurable effect' });
  assert.equal(goalProblems(store.list(), goal.id)[0].state, 'Solved');
  answer = [];
  await post(find);
  assert.match(prompts.at(-1)!, /No measurable effect/);
  const oneOff = await post('/api/investigations', { projectId, prompt: 'Fix typo' });
  const fallback = defaultGoalId(projectId);
  assert.equal(oneOff.goalId, fallback);
  assert.ok(!db.getGoal(fallback));
  const before = prompts.length;
  await post('/api/goals/' + fallback + '/find-problems', {}, 409);
  assert.equal(prompts.length, before);
  await adjust({ action: 'move', goalId: fallback });
  assert.equal((await read()).findings[0].text, 'What about last week?');
  assert.deepEqual((await app.inject('/api/problems/child')).json().attempts, attempts);
  assert.equal(goalProblems(store.list(), fallback).find((p) => p.id === problemId)?.plans[0].id, 'child');
  assert.equal(goalProblems(store.list(), goal.id).length, 0);
  await adjust({ action: 'move', goalId: goal.id });
  // Discovery keeps the selected agent through retries. The next request picks up the new default.
  assert.deepEqual(calls, ['claude', 'claude', 'claude']);
  db.versions.writeAgents({
    ...db.versions.agents(),
    provider: 'codex',
    codex: { model: 'test-model', effort: 'high' },
  });
  const response = await app.inject({
    method: 'POST',
    url: find,
    headers: { accept: 'application/x-ndjson' },
  });
  const frames: ProblemStreamEvent[] = response.body
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  assert.equal(frames.at(-1)?.type, 'discovery', JSON.stringify(frames.at(-1)));
  const events = frames.flatMap((f) => (f.type === 'activity' ? [f.event] : []));
  assert.ok(events.some((e) => e.title === 'Codex · test-model · high effort'));
  assert.ok(events.some((e) => e.kind === 'agent' && e.provider === 'codex'));
  assert.equal(events.filter((e) => e.title.startsWith('Codex · Looking for')).length, 2);
  assert.ok(!events.some((e) => e.title.includes('Claude')));
  await post(find, {}, 503);
  assert.deepEqual(calls.slice(3), ['codex', 'codex', 'agy']);
  db.deleteGoal(goal.id);
  assert.equal(store.list().find((p) => p.id === problemId)?.goalId, fallback);
  assert.equal(store.list().find((p) => p.id === 'child')?.goalId, fallback);
});
