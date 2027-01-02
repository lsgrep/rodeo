import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import type { UpgradePreview } from '@rodeo/protocol';

test('system upgrades preview, apply, restore and persist without reverting telemetry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-versions-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  let db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let answer: unknown;
  let sent: string[] = [];
  registerUpgradeRoutes(
    app,
    db,
    () => {},
    async (_, entries) => {
      sent = entries.map((e) => e.id);
      return answer;
    },
    async (input) => {
      const owner = db.listProjects().find((p) => p.repos.includes(rule.targetRepo));
      const ruleKey = owner ? 'project:' + owner.id : 'rule:' + rule.id;
      const key = input.includes('Request: "Edit the shared rule"')
        ? ruleKey
        : 'project:' + proj.id;
      return { matches: [{ key, reason: 'Test match' }] };
    }
  );
  const { registerGoalRoutes } = await import('../src/goals/routes.js');
  registerGoalRoutes(app, db, () => {});
  registerDefinitionRoutes(app, db, () => {});
  const post = async (url: string, payload: object, code = 200) => {
    const res = await app.inject({ method: 'POST', url, payload });
    assert.equal(res.statusCode, code, res.body);
    return res.json();
  };
  const preview = (body: object, code = 200): Promise<UpgradePreview> =>
    post('/api/upgrades/preview', { baseVersion: db.versions.current(), ...body }, code);
  const apply = (draft: UpgradePreview, code = 200) =>
    post('/api/upgrades/apply', { token: draft.token }, code);
  const proj = db.listProjects()[0];
  const rt = db.listRoutines().find((r) => r.shape === 'command')!;
  const rule = db.listRules()[0];
  assert.equal(db.versions.current(), 1);
  const { goal } = await post('/api/goals', {
    projectId: proj.id,
    title: 'Weekly sales',
    targetValue: '100',
  });
  const scope = { kind: 'routine', id: rt.id };
  const prompt = 'Move the morning check to 10, update sales target and rename the project';
  answer = {
    edits: [
      { ...scope, patch: { cronExpr: '0 10 * * *' } },
      { kind: 'goal', id: goal.id, patch: { targetValue: '200' } },
      { kind: 'project', id: proj.id, patch: { name: 'Renamed' } },
    ],
  };
  await preview({ prompt, scope }, 422);
  const mentions = [scope, { kind: 'goal', id: goal.id }];
  await preview({ prompt, mentions }, 422);
  assert.deepEqual(sent.sort(), [rt.id, goal.id].sort());
  await preview({ prompt, mentions: [...mentions, { kind: 'project', id: 'missing' }] }, 404);
  await preview({ prompt, mentions, scope }, 400);
  await preview({ restoreVersion: 1, mentions }, 400);
  const draft = await preview({
    prompt,
    mentions: [...mentions, { kind: 'project', id: proj.id }],
  });
  assert.equal(draft.changes.length, 3);
  assert.equal(db.versions.current(), 2);
  assert.equal(db.getRoutine(rt.id)?.cronExpr, rt.cronExpr);
  assert.equal(db.getProject(proj.id)?.name, proj.name);
  const stale = await preview({ prompt });
  db.recordGoalMetric(goal.id, {
    runId: '1',
    title: 'Run',
    measuredValue: '50',
    createdAt: goal.createdAt,
    summary: 'ready',
  });
  await apply(draft);
  assert.equal(db.versions.current(), 3);
  assert.equal(db.getGoal(goal.id)?.progressPct, 25);
  assert.equal(db.getProject(proj.id)?.name, 'Renamed');
  assert.equal(db.getRoutine(rt.id)?.cronExpr, '0 10 * * *');
  await apply(stale, 409);
  await apply(draft, 409);
  await post('/api/upgrades/apply', { token: stale.token, changes: [] }, 400);
  const restoreOne = await preview({ restoreVersion: 2, scope });
  assert.equal(restoreOne.changes.length, 1);
  await apply(restoreOne);
  assert.equal(db.getRoutine(rt.id)?.cronExpr, rt.cronExpr);
  assert.equal(db.getProject(proj.id)?.name, 'Renamed');
  await apply(await preview({ restoreVersion: 2 }));
  assert.equal(db.getProject(proj.id)?.name, proj.name);
  assert.equal(db.getGoal(goal.id)?.ledger[0].measuredValue, '50');
  assert.equal(db.getGoal(goal.id)?.progressPct, 50);
  await apply(await preview({ restoreVersion: 1 }));
  assert.equal(db.getGoal(goal.id), undefined);
  await apply(await preview({ restoreVersion: 3 }));
  assert.equal(db.getGoal(goal.id)?.ledger[0].measuredValue, '50');
  assert.equal(db.versions.current(), 7);
  for (const patch of [
    { runCount: 0 },
    { id: 'oops' },
    { cronExpr: '99 9 * * *' },
    { provider: 'bad' },
    { promptTemplate: 'irrelevant' },
  ]) {
    answer = { edits: [{ ...scope, patch }] };
    await preview({ prompt, scope }, 422);
  }
  assert.equal(db.versions.current(), 7);
  answer = { edits: [{ kind: 'rule', id: rule.id, patch: { ruleContent: '- New content' } }] };
  await apply(await preview({ prompt: 'Edit the shared rule' }));
  assert.equal(db.getRule(rule.id)?.status, 'proposed');
  assert.equal(db.getRule(rule.id)?.ruleContent, '- New content');
  assert.throws(() =>
    db.versions.commit('failed', () => {
      db.upsertProject({ ...proj, name: 'not saved' });
      throw Error('abort');
    })
  );
  assert.equal(db.getProject(proj.id)?.name, 'Renamed');
  assert.equal(db.versions.current(), 8);
  await post('/api/routines', { id: rt.id, title: rt.title, projectId: proj.id, goalId: goal.id });
  await post('/api/goals', { id: goal.id, title: goal.title, projectId: proj.id, routineId: rt.id });
  assert.equal(db.versions.current(), 10);
  const otherRt = db.listRoutines().find((r) => r.id !== rt.id)!;
  answer = { deleteRoutines: [otherRt.id] };
  await preview({ prompt: 'Delete another routine', scope }, 422);
  answer = { deleteRoutines: [rt.id], edits: [{ ...scope, patch: { enabled: false } }] };
  await preview({ prompt: 'Delete and edit same routine', scope }, 422);
  answer = { deleteRoutines: [rt.id] };
  const removePreview = await preview({ prompt: 'Delete this routine', scope });
  assert.equal(removePreview.changes.find((c) => c.kind === 'routine')?.action, 'removed');
  await apply(removePreview);
  assert.equal(db.getRoutine(rt.id), undefined);
  assert.equal(db.getGoal(goal.id)?.routineId, undefined);
  await apply(await preview({ restoreVersion: 10, scope }));
  assert.equal(db.getRoutine(rt.id)?.cronExpr, '0 10 * * *');
  assert.equal(db.getGoal(goal.id)?.routineId, rt.id);
  db.versions.commit('Remove routine again', () => db.deleteRoutine(rt.id));
  db.db.close();
  db = new RodeoDb(dir);
  assert.equal(db.versions.current(), 13);
  assert.equal(db.versions.history()[10].summary, prompt);
  assert.equal(db.getRoutine(rt.id), undefined);
});
