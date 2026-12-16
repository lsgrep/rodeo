import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { addCheckAndRule } from './definitions.js';
import type { Routine } from '@rodeo/protocol';
import type { SwarmOrchestrator } from '../src/orchestrator/swarmOrchestrator.js';
import { RoutineEngine } from '../src/services/routineEngine.js';

test('edit definitions in place without rewriting history', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-definitions-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  registerDefinitionRoutes(app, db, () => {});
  async function save(url: string, payload: object, method: 'POST' | 'PUT' = 'POST') {
    const res = await app.inject({ method, url, payload });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  }

  const project = db.listProjects()[0];
  const projectId = project.id;
  await save('/api/projects', { id: projectId, name: 'Renamed', primaryRepo: dir });
  assert.equal(db.getProject(projectId)?.name, 'Renamed');
  assert.deepEqual(db.getProject(projectId)?.shipCommands, project.shipCommands);
  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: { name: projectId, primaryRepo: dir },
  });
  assert.equal(duplicate.statusCode, 409);

  const { routine }: { routine: Routine } = await save('/api/routines', {
    title: 'Try',
    projectId,
    enabled: false,
    triggerKind: 'schedule',
    cronExpr: '0 9 * * *',
    provider: 'codex',
  });
  db.upsertRoutine({ ...routine, runCount: 7, lastScheduledSlot: '2026-01-01T09:00' });
  const edit = { id: routine.id, title: 'New title', projectId, promptTemplate: 'New prompt' };
  await save('/api/routines', edit);
  const updated = db.getRoutine(routine.id)!;
  assert.equal(updated.runCount, 7);
  assert.equal(updated.lastScheduledSlot, '2026-01-01T09:00');
  assert.equal(updated.provider, 'codex');
  assert.equal(updated.enabled, false);
  assert.equal(updated.promptTemplate, 'New prompt');
  await save('/api/routines', { ...edit, triggerKind: 'manual' });
  assert.equal(db.getRoutine(routine.id)?.cronExpr, undefined);

  const { check, rule } = addCheckAndRule(db);
  db.upsertRule({ ...rule, status: 'synced', syncedAt: routine.createdAt });
  await save('/api/rules/' + rule.id, { title: 'Edited', ruleContent: '- Updated' }, 'PUT');
  assert.equal(db.getRule(rule.id)?.status, 'proposed');
  assert.deepEqual(db.getRule(rule.id)?.targets, rule.targets);
  assert.equal(db.getRule(rule.id)?.targetRepo, rule.targetRepo);

  db.upsertSavedCheckSeries({ ...check, id: 'standalone', routineId: undefined });
  await save('/api/checks/standalone', { title: 'Updated', command: 'echo test' }, 'PUT');
  assert.equal(db.listSavedChecks().find((s) => s.id === 'standalone')?.command, 'echo test');
  assert.equal(db.listRuns().length, 0);

  // Finish a deterministic check while a new definition is being saved.
  const engine = new RoutineEngine(db, {} as SwarmOrchestrator, () => {});
  assert.throws(() => engine.toggleRoutine(routine.id), /cron schedule/);
  assert.equal(db.getRoutine(routine.id)?.enabled, false);
  const scheduleId = check.routineId!;
  const disabled = engine.toggleRoutine(scheduleId);
  assert.equal(disabled.enabled, false);
  const resumed = engine.toggleRoutine(scheduleId);
  assert.equal(resumed.enabled, true);
  assert.ok(resumed.lastScheduledSlot);
  assert.equal(resumed.cronExpr, disabled.cronExpr);
  assert.equal(resumed.runCount, disabled.runCount);
  const linked = db.getRoutine(scheduleId)!;
  const pending = engine.invokeRoutine(linked.id);
  await save('/api/routines', {
    id: linked.id,
    projectId,
    title: 'Latest',
    checkCommand: 'echo next',
  });
  await pending;
  assert.equal(db.getRoutine(linked.id)?.checkCommand, 'echo next');
  assert.equal(db.getRoutine(linked.id)?.runCount, linked.runCount + 1);
  const series = db.listSavedChecks().find((s) => s.id === check.id)!;
  assert.equal(series.command, 'echo next');
  assert.equal(series.entries.length, check.entries.length + 1);
  const second = await save('/api/routines', {
    title: 'Second check',
    projectId: linked.projectId,
    triggerKind: 'manual',
    shape: 'saved_check',
    targetRepo: dir,
    checkCommand: 'echo second',
  });
  await engine.invokeRoutine(second.routine.id);
  const updatedChecks = db.listSavedChecks();
  assert.equal(
    updatedChecks.find((s) => s.routineId === second.routine.id)?.entries[0].summary,
    'second'
  );
  assert.equal(
    updatedChecks.find((s) => s.id === series.id)?.entries.length,
    series.entries.length
  );

  const removeCheck = (id: string) => app.inject({ method: 'DELETE', url: '/api/checks/' + id });
  const secondCheck = db.listSavedChecks().find((s) => s.routineId === second.routine.id)!;
  const beforeCheckDelete = db.versions.current();
  assert.equal((await removeCheck(secondCheck.id)).statusCode, 200);
  assert.equal(db.versions.current(), beforeCheckDelete + 1);
  assert.equal(db.listSavedChecks().find((s) => s.id === secondCheck.id), undefined);
  assert.equal(db.getRoutine(second.routine.id), undefined);
  assert.equal((await removeCheck('standalone')).statusCode, 200);
  assert.equal(db.listSavedChecks().find((s) => s.id === 'standalone'), undefined);
  assert.equal((await removeCheck('standalone')).statusCode, 404);
});
