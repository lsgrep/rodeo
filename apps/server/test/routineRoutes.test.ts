import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import type { Routine, RunRecord } from '@rodeo/protocol';

const home = mkdtempSync(join(tmpdir(), 'rodeo-routines-'));
process.env.HOME = process.env.RODEO_DATA_DIR = home;
process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
const { RodeoDb } = await import('../src/db/database.js');
const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
const { routineViews } = await import('../src/services/routineView.js');
after(() => rmSync(home, { recursive: true, force: true }));

test('a routine needs what its kind runs, and forgets an old failure when that changes', async (t) => {
  const db = new RodeoDb(home);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
  });
  registerDefinitionRoutes(app, db, () => {});
  const projectId = db.listProjects()[0].id;
  const send = (payload: object) =>
    app.inject({ method: 'POST', url: '/api/routines', payload: { title: 'Kind', projectId, ...payload } });
  async function save(payload: object): Promise<Routine> {
    const res = await send(payload);
    assert.equal(res.statusCode, 200, res.body);
    return res.json().routine;
  }
  for (const [payload, error] of [
    [{ shape: 'command' }, /command/],
    [{ shape: 'command', checkCommand: '  ' }, /command/],
    [{ shape: 'metrics' }, /metric/],
    [{ shape: 'metrics', reportSources: [] }, /metric/],
    [{ shape: 'metrics', reportSources: ['weather'] }, /not supported/],
    [{ shape: 'metrics', reportSources: ['ga4'], projectId: 'all' }, /project/],
    [{ shape: 'script', checkCommand: 'npm test' }, /not supported/],
    [{ shape: 'pipeline', steps: Array(13).fill({ provider: 'claude', role: 'Build', instruction: 'Test' }) }, /12 steps/],
    [{ triggerKind: 'hourly' }, /not supported/],
    [{ shape: 'command', checkCommand: 'npm test', onFail: 'shout' }, /not supported/],
  ] as const) {
    const res = await send(payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.match(res.json().error, error);
  }

  const agent = await save({ promptTemplate: 'Review.', checkCommand: 'npm test', reportSources: ['ga4'], onFail: 'agent' });
  assert.equal(agent.shape, 'prompt');
  for (const field of ['checkCommand', 'reportSources', 'onFail'] as const)
    assert.equal(agent[field], undefined, field + ' belongs to commands and metrics');

  const metrics = await save({
    shape: 'metrics', reportSources: ['ga4', 'supabase'], reportPeriod: 'last7Days', reportView: 'bar',
    triggerKind: 'schedule', cronExpr: '0 9 * * 1', onFail: 'save',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(db.getRoutine(metrics.id))), metrics);
  const known = (values: Partial<Routine>) =>
    db.upsertRoutine({ ...db.getRoutine(metrics.id)!, dedupeCursor: 'known', lastStatus: 'Failed', ...values });
  known({});
  await save({ id: metrics.id, title: 'Renamed' });
  assert.equal(db.getRoutine(metrics.id)?.dedupeCursor, 'known');
  assert.equal(db.getRoutine(metrics.id)?.lastStatus, 'Failed');
  assert.deepEqual(db.getRoutine(metrics.id)?.reportSources, ['ga4', 'supabase']);
  await save({ id: metrics.id, onFail: 'inbox' });
  assert.equal(db.getRoutine(metrics.id)?.dedupeCursor, undefined, 'someone else is told now');
  for (const change of [{ reportSources: ['ga4'] }, { reportPeriod: 'previousWeek' }, { shape: 'command', checkCommand: 'true' }]) {
    known({});
    await save({ id: metrics.id, ...change });
    assert.equal(db.getRoutine(metrics.id)?.dedupeCursor, undefined);
    assert.equal(db.getRoutine(metrics.id)?.lastStatus, 'Ready');
  }
  assert.equal(db.getRoutine(metrics.id)?.reportSources, undefined, 'a command reads no metrics');
  const asked = await save({ id: metrics.id, onFail: 'agent', promptTemplate: 'Fix it.' });
  assert.equal(asked.promptTemplate, 'Fix it.');
  assert.equal((await save({ id: metrics.id, promptTemplate: '' })).promptTemplate, '');
});

test('the page gets the latest results of commands, metrics and agents in one list', (t) => {
  const db = new RodeoDb(home);
  t.after(() => db.db.close());
  const base = db.listRoutines().find((r) => r.shape === 'command')!;
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
  db.upsertRoutine({ ...base, id: 'build' });
  db.upsertRoutine({ ...base, id: 'numbers', shape: 'metrics', checkCommand: undefined, reportSources: ['ga4'] });
  db.upsertRoutine({ ...base, id: 'review', shape: 'prompt', checkCommand: undefined, onFail: undefined, promptTemplate: 'Review.' });
  for (let i = 0; i < 20; i++)
    db.saveReading({ id: 'r' + i, routineId: 'build', summary: 'n' + i, status: 'ok', rawOutput: 'out', createdAt: at(i) });
  const run = (id: string, minute: number, status: RunRecord['status'], measuredValue?: string) =>
    db.upsertRun({
      id, projectId: base.projectId, routineId: 'review', sessionKind: 'solo', provider: 'codex', origin: 'routine_cron',
      originLabel: '', title: id, instruction: 'Review.', status, repoPath: home, diffStat: '', outcomeSummary: 'did ' + id,
      measuredValue, createdAt: at(minute), updatedAt: at(minute),
    });
  run('first', 1, 'completed', '42 ms');
  run('broken', 2, 'error');
  run('stopped', 3, 'idle');
  run('latest', 4, 'running');

  const views = new Map(routineViews(db, db.listProjects(false), (id) => id === 'build').map((r) => [r.id, r]));
  const build = views.get('build')!;
  assert.equal(build.readings.length, 15);
  assert.equal(build.readings[0].summary, 'n19');
  assert.equal(build.readings[0].rawOutput, 'out');
  assert.equal(build.running, true);
  assert.equal(build.setupNeeded, undefined);
  const numbers = views.get('numbers')!;
  assert.equal(numbers.running, false);
  assert.deepEqual(numbers.setupNeeded, ['GA4 (ga4Property)']);
  const review = views.get('review')!;
  assert.equal(review.running, true, 'its latest run is still going');
  assert.deepEqual(review.readings, [
    { id: 'broken', routineId: 'review', runId: 'broken', summary: 'did broken', measuredValue: undefined, status: 'warn', createdAt: at(2) },
    { id: 'first', routineId: 'review', runId: 'first', summary: 'did first', measuredValue: '42 ms', status: 'ok', createdAt: at(1) },
  ]);
});
