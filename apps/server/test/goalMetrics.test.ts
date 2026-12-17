import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { goalMetrics, type Goal } from '@rodeo/protocol';

test('multiple goal targets keep measurements separate across runs, upgrades, rollback and restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-targets-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const { agentMeasurements, metricInstructions } = await import('../src/services/goalMetrics.js');
  let db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { registerGoalRoutes } = await import('../src/goals/routes.js');
  registerGoalRoutes(app, db, () => {});
  registerDefinitionRoutes(
    app,
    db,
    () => {},
    async () => assert.fail('simple counts do not need an agent')
  );
  let answer: unknown;
  registerUpgradeRoutes(
    app,
    db,
    () => {},
    async () => answer,
    async () => ({ matches: [{ key: 'goal:' + goal.id, reason: 'The selected goal' }] })
  );
  const post = async (url: string, payload: object, status = 200) => {
    const res = await app.inject({ method: 'POST', url, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  };
  const draft = await post('/api/definitions/draft', {
    kind: 'goal',
    prompt: 'Reach 1500 registered users, and 50 DAU',
  });
  assert.equal(draft.metricLabel, 'Registered users');
  assert.equal(draft.targetValue, '1500');
  assert.equal(draft.additionalMetrics[0].metricLabel, 'DAU');
  assert.equal(draft.additionalMetrics[0].targetValue, '50');
  const create = { ...draft, projectId: db.listProjects()[0].id, title: 'Make Overlay alive' };
  await post('/api/goals', { ...create, metricLabel: 'dau' }, 422);
  const { goal }: { goal: Goal } = await post('/api/goals', create);
  const version = db.versions.current();
  const get = () => db.getGoal(goal.id)!;
  const metrics = () => goalMetrics(get());
  assert.deepEqual(
    metrics().map((m) => m.currentValue),
    ['', '']
  );
  assert.deepEqual(
    metrics().map((m) => m.progress),
    [undefined, undefined]
  );
  const log = (values: object, status = 200) =>
    post('/api/goals/' + goal.id + '/measurements', { values }, status);
  await log({ DAU: 0, 'Registered users': '1,000' });
  await log({ DAU: 25 });
  await log({ DAU: 30, unknown: '4' }, 400);
  assert.equal(db.versions.current(), version);
  assert.equal(get().ledger.length, 0);
  assert.equal(metrics()[1].baseline, '0');
  assert.deepEqual(
    metrics().map((m) => m.progress),
    [0, 50]
  );
  const line = 'RODEO_METRICS: {"Registered users":1500,"DAU":42,"other":7}';
  assert.match(metricInstructions(get()), /DAU/);
  assert.match(db.buildGoalLedgerPromptContext(goal.id), /DAU.*25.*50/);
  const entry = {
    runId: 'run1',
    title: 'Cycle',
    summary: 'Observed',
    createdAt: new Date().toISOString(),
  };
  db.recordGoalMetric(goal.id, { ...entry, measurements: agentMeasurements(get(), line) });
  assert.deepEqual(
    metrics().map((m) => m.reached),
    [true, false]
  );
  db.recordGoalMetric(goal.id, {
    ...entry,
    measurements: agentMeasurements(get(), 'RODEO_METRICS: {"DAU":50}'),
  });
  assert.equal(get().ledger.length, 1);
  assert.equal(get().ledger[0].measuredValue, 'Registered users 1500 · DAU 50');
  assert.deepEqual(
    metrics().map((m) => m.reached),
    [true, true]
  );
  assert.deepEqual(metrics()[0].trendPoints, [1000, 1500]);
  assert.deepEqual(metrics()[1].trendPoints, [0, 25, 42, 50]);
  const scope = { kind: 'goal', id: goal.id };
  const preview = async (body: object) =>
    post('/api/upgrades/preview', { baseVersion: db.versions.current(), scope, ...body });
  const apply = async (body: object) =>
    post('/api/upgrades/apply', { token: (await preview(body)).token });
  answer = {
    edits: [
      {
        ...scope,
        patch: { additionalMetrics: [{ ...draft.additionalMetrics[0], targetValue: '100' }] },
      },
    ],
  };
  await apply({ prompt: 'Raise DAU to 100' });
  assert.equal(metrics()[1].progress, 50);
  await log({ DAU: 60 });
  await apply({ restoreVersion: version });
  assert.equal(metrics()[1].targetValue, '50');
  assert.equal(metrics()[1].currentValue, '60');
  const before = metrics();
  db.db.close();
  db = new RodeoDb(dir);
  assert.deepEqual(metrics(), before);
});

test('the planner can draft mixed directions without inventing missing baselines', async () => {
  const { draftDefinition } = await import('../src/services/definitionDraft.js');
  const draft = await draftDefinition(
    { kind: 'goal', prompt: 'Increase active users to 100 and lower churn from 8% to 4%' },
    async (prompt) => {
      assert.match(prompt, /EVERY distinct/);
      return {
        title: 'Retain customers',
        brief: 'Grow while reducing churn',
        metrics: [
          { metricLabel: 'Active users', targetValue: '100', direction: 'higher' },
          { metricLabel: 'Churn', baselineValue: '8%', targetValue: '4%', direction: 'lower' },
        ],
      };
    }
  );
  assert.equal(draft.kind, 'goal');
  if (draft.kind === 'goal') {
    assert.equal(draft.baselineValue, '');
    assert.equal(draft.additionalMetrics?.[0].direction, 'lower');
  }
});
