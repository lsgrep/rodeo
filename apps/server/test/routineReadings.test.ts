import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Routine, RunRecord } from '@rodeo/protocol';
import type { SessionOrchestrator } from '../src/orchestrator/sessionOrchestrator.js';

const home = mkdtempSync(join(tmpdir(), 'rodeo-readings-'));
process.env.HOME = process.env.RODEO_DATA_DIR = home;
process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
const { RodeoDb } = await import('../src/db/database.js');
const { RoutineEngine } = await import('../src/services/routineEngine.js');
after(() => rmSync(home, { recursive: true, force: true }));

function start(t: TestContext) {
  const db = new RodeoDb(home);
  t.after(() => {
    db.db.close();
    for (const name of ['rodeo.db', 'rodeo.db-wal', 'rodeo.db-shm', 'output']) rmSync(join(home, name), { force: true });
  });
  const project = db.listProjects(false)[0];
  db.upsertProject({ ...project, primaryRepo: home, repos: [home] });
  for (const r of db.listRoutines()) db.deleteRoutine(r.id);
  const asked: Parameters<SessionOrchestrator['dispatchSolo']>[0][] = [];
  const orchestrator = {
    async dispatchSolo(params: (typeof asked)[number]) {
      asked.push(params);
      const id = 'run-' + asked.length;
      const now = new Date().toISOString();
      db.upsertRun({
        id, projectId: project.id, routineId: params.routineId, sessionKind: 'solo', provider: 'codex',
        origin: params.runOrigin!, originLabel: params.runOriginLabel!, title: params.title!, instruction: params.prompt,
        status: 'running', repoPath: home, diffStat: '', outcomeSummary: '', createdAt: now, updatedAt: now,
      });
      return { id };
    },
  } as unknown as SessionOrchestrator;
  const engine = new RoutineEngine(db, orchestrator, () => {});
  const now = new Date().toISOString();
  const add = (id: string, values: Partial<Routine>) => {
    db.upsertRoutine({
      id, title: id, description: '', projectId: project.id, triggerKind: 'schedule', cronExpr: '* * * * *',
      catchUpOnWake: false, shape: 'command', onFail: 'agent', provider: 'codex', workspaceMode: 'worktree',
      gateMode: 'worktree_inbox', promptTemplate: 'Fix it.', targetRepo: home, enabled: true, runCount: 0,
      lastStatus: 'Ready', createdAt: now, updatedAt: now, ...values,
    });
    return id;
  };
  const output = (text: string) => writeFileSync(join(home, 'output'), text);
  // Prints the file, and fails when it says so.
  const watched = 'cat output; ! grep -q FAIL output';
  const internals = engine as unknown as { tickSchedules(): Promise<void>; queue: Promise<unknown> };
  async function tick() {
    // Every minute is due again.
    db.db.exec("UPDATE routines SET last_scheduled_slot = '2020-01-01T00:00'");
    await internals.tickSchedules();
    await internals.queue;
  }
  const finish = (id: string, status: RunRecord['status'] = 'completed') => db.upsertRun({ ...db.getRun(id)!, status });
  return { db, engine, project, asked, add, output, watched, tick, finish, internals };
}

test('a scheduled run and Run now agree, whatever words a passing command prints', async (t) => {
  const f = start(t);
  f.add('words', { checkCommand: 'echo "0 failed, no error, failure handling ok"', onFail: 'inbox' });
  await f.tick();
  await f.engine.measure('words', { force: true });
  assert.deepEqual(f.db.listReadings('words').map((r) => r.status), ['ok', 'ok']);
  assert.deepEqual(f.db.listOpenInbox(), []);
  assert.equal(f.db.getRoutine('words')?.runCount, 2);
  assert.equal(f.db.getRoutine('words')?.lastStatus, 'Passed');
  assert.deepEqual(f.db.listRuns(), [], 'results stay with their routine instead of filling Runs');
});

test('metrics run on a schedule', async (t) => {
  const f = start(t);
  f.add('numbers', { shape: 'metrics', reportSources: ['supabase'], onFail: 'inbox' });
  await f.tick();
  const [reading] = f.db.listReadings('numbers');
  assert.equal(reading.status, 'warn');
  assert.match(reading.summary, /Supabase needs setup/);
  assert.ok(reading.report);
  assert.equal(f.db.listOpenInbox()[0].title, 'numbers');
  assert.equal(f.asked.length, 0);
});

test('an agent is asked when a command starts failing, and again after it recovers', async (t) => {
  const f = start(t);
  f.add('watch', { checkCommand: f.watched });
  f.output('all good');
  await f.tick();
  assert.equal(f.asked.length, 0);

  f.output('FAIL cart.test.ts (3ms) costs $& and $1');
  await f.tick();
  assert.equal(f.asked.length, 1);
  assert.equal(f.asked[0].runOrigin, 'routine_fix');
  assert.equal(f.asked[0].useWorktree, true);
  assert.match(f.asked[0].prompt, /^Fix it\.\n\nThis command failed:\ncat output.*\n\nOutput:\nFAIL cart\.test\.ts \(3ms\) costs \$& and \$1$/s);
  assert.equal(f.db.listReadings('watch')[0].runId, 'run-1');

  f.finish('run-1');
  f.output('FAIL cart.test.ts (9ms) costs $& and $1');
  await f.tick();
  assert.equal(f.asked.length, 1, 'the same failure is known');

  f.output('all good');
  await f.tick();
  assert.equal(f.db.listReadings('watch')[0].status, 'ok');
  f.output('FAIL cart.test.ts (3ms) costs $& and $1');
  await f.tick();
  assert.equal(f.asked.length, 2, 'the same failure after a recovery is news');
  assert.equal(f.db.listReadings('watch')[0].status, 'warn');
});

test('one fix at a time: a new failure waits for the running agent and its unread patch', async (t) => {
  const f = start(t);
  f.add('watch', { checkCommand: f.watched, promptTemplate: 'Fix this first:\n{{OUTPUT}}\nThen test.' });
  f.output('FAIL one');
  await f.tick();
  assert.equal(f.asked[0].prompt, 'Fix this first:\nFAIL one\nThen test.');
  f.output('FAIL another');
  await f.tick();
  await f.engine.measure('watch', { force: true });
  assert.equal(f.asked.length, 1, 'the agent is still working');

  f.finish('run-1', 'ready');
  const item = f.db.createInboxItem({
    projectId: f.project.id, routineId: 'watch', runId: 'run-1', kind: 'ci_fix_ready', categoryLabel: 'Routine fix',
    title: 'watch', summary: '', primaryAction: 'ship_commit_push', primaryLabel: 'Commit & Push Fix',
  });
  await f.tick();
  assert.equal(f.asked.length, 1, 'its patch waits in the Inbox');
  f.db.resolveInboxItem(item.id, 'resolved');
  await f.tick();
  assert.equal(f.asked.length, 2);
});

test('the Inbox holds one item per failing routine', async (t) => {
  const f = start(t);
  f.add('watch', { checkCommand: f.watched, onFail: 'inbox' });
  f.output('FAIL one');
  await f.tick();
  await f.tick();
  const [first] = f.db.listOpenInbox();
  assert.equal(f.db.listOpenInbox().length, 1);
  assert.equal(first.summary, 'FAIL one');
  assert.equal(first.routineId, 'watch');
  assert.equal(first.primaryAction, 'spawn_fix_run');

  f.output('FAIL two');
  await f.tick();
  assert.deepEqual(f.db.listOpenInbox().map((i) => i.summary), ['FAIL two']);

  f.db.resolveInboxItem(f.db.listOpenInbox()[0].id, 'dismissed');
  await f.tick();
  assert.deepEqual(f.db.listOpenInbox(), [], 'a dismissed failure stays dismissed until it changes');
  await f.engine.measure('watch', { force: true });
  assert.equal(f.db.listOpenInbox().length, 1, 'Run now always reports a failure');

  f.db.resolveInboxItem(f.db.listOpenInbox()[0].id, 'dismissed');
  await f.engine.runAll(f.project.id, 'command');
  await f.internals.queue;
  assert.deepEqual(f.db.listOpenInbox(), [], 'Run all does not repeat known failures');
  assert.equal(f.db.listReadings('watch').length, 6);
});

test('asking for a fix from the Inbox hands over the output that failed', async (t) => {
  const f = start(t);
  f.add('watch', { checkCommand: f.watched, onFail: 'inbox', promptTemplate: '' });
  f.add('numbers', { shape: 'metrics', reportSources: ['ga4'], onFail: 'inbox', cronExpr: '0 0 1 1 *' });
  assert.equal(await f.engine.fix('watch'), undefined, 'nothing has failed yet');
  f.output('FAIL one');
  await f.tick();
  f.output('all good');
  await f.tick();
  const solo = await f.engine.fix('watch');
  assert.equal(solo?.id, 'run-1');
  assert.match(f.asked[0].prompt, /This command failed:\ncat output.*\n\nOutput:\nFAIL one$/s);
  assert.equal(f.asked[0].routineId, 'watch');
  assert.deepEqual(f.db.listReadings('watch').map((r) => r.runId), [undefined, 'run-1']);
  await f.engine.measure('numbers');
  assert.equal(await f.engine.fix('numbers'), undefined, 'an agent cannot connect an account');
  assert.equal(await f.engine.fix('gone'), undefined);
});

test('a routine that only saves its result never interrupts', async (t) => {
  const f = start(t);
  f.add('quiet', { checkCommand: 'echo FAIL; false', onFail: 'save' });
  await f.tick();
  await f.engine.measure('quiet', { force: true });
  assert.deepEqual(f.db.listOpenInbox(), []);
  assert.equal(f.asked.length, 0);
  assert.equal(f.db.getRoutine('quiet')?.lastStatus, 'Failed');
});

test('an All projects routine runs its edited command and stays deleted', async (t) => {
  const f = start(t);
  f.add('everywhere', { projectId: 'all', checkCommand: 'echo before', onFail: 'inbox' });
  await f.tick();
  f.db.upsertRoutine({ ...f.db.getRoutine('everywhere')!, checkCommand: 'echo after; false' });
  await f.tick();
  assert.deepEqual(f.db.listReadings('everywhere').map((r) => r.summary), ['after', 'before']);
  assert.equal(f.db.listOpenInbox()[0].projectId, f.project.id);
  f.db.deleteRoutine('everywhere');
  await f.tick();
  assert.equal(f.db.getRoutine('everywhere'), undefined);
  assert.equal(f.db.listReadings('everywhere').length, 2);
});

test('a slow command neither blocks the schedule nor runs twice', async (t) => {
  const f = start(t);
  f.add('slow', { checkCommand: 'sleep 0.6; echo done', onFail: 'save' });
  f.add('next', { checkCommand: 'echo next', onFail: 'save' });
  f.add('agent', { shape: 'prompt', onFail: undefined });
  f.db.db.exec("UPDATE routines SET last_scheduled_slot = '2020-01-01T00:00'");
  const started = Date.now();
  await f.internals.tickSchedules();
  assert.ok(Date.now() - started < 400, 'the schedule moves on');
  assert.equal(f.asked.length, 1, 'an agent routine does not wait for commands');
  assert.equal(f.engine.isRunning('slow'), true);
  assert.equal(f.engine.isRunning('next'), true);
  f.db.db.exec("UPDATE routines SET last_scheduled_slot = '2020-01-01T00:00'");
  await f.internals.tickSchedules();
  await Promise.all([f.engine.measure('slow'), f.internals.queue]);
  assert.equal(f.db.listReadings('slow').length, 1);
  assert.equal(f.db.listReadings('next').length, 1);
  assert.equal(f.engine.isRunning('slow'), false);
});

test('a change made while a command runs is kept, and its old failure is not acted on', async (t) => {
  const f = start(t);
  f.add('edited', { checkCommand: 'sleep 0.2; echo old; false' });
  const running = f.engine.measure('edited', { force: true });
  await delay(50);
  f.db.upsertRoutine({ ...f.db.getRoutine('edited')!, checkCommand: 'echo new' });
  await running;
  assert.equal(f.db.getRoutine('edited')?.checkCommand, 'echo new');
  assert.equal(f.db.listReadings('edited')[0].summary, 'old');
  assert.equal(f.asked.length, 0);

  const deleted = f.engine.measure('edited');
  f.db.deleteRoutine('edited');
  assert.equal(await deleted, undefined);
  assert.equal(f.db.listReadings('edited').length, 1);
});

test('a routine switched off while it waits its turn does not run', async (t) => {
  const f = start(t);
  f.add('slow', { checkCommand: 'sleep 0.3', onFail: 'save' });
  f.add('next', { checkCommand: 'echo next', onFail: 'save' });
  f.db.db.exec("UPDATE routines SET last_scheduled_slot = '2020-01-01T00:00'");
  await f.internals.tickSchedules();
  f.engine.toggleRoutine('next');
  await f.internals.queue;
  assert.deepEqual(f.db.listReadings('next'), []);
});

test('refreshing a report from a Problem reads it without telling anyone', async (t) => {
  const f = start(t);
  f.add('numbers', { shape: 'metrics', reportSources: ['ga4'], onFail: 'agent' });
  f.add('command', { checkCommand: 'echo no' });
  const reading = await f.engine.refreshReport(f.db.getRoutine('numbers')!);
  assert.equal(reading.routineId, 'numbers');
  assert.equal(f.asked.length, 0);
  assert.deepEqual(f.db.listOpenInbox(), []);
  await assert.rejects(() => f.engine.refreshReport(f.db.getRoutine('command')!), /metrics report/);
});

test('every failed CI run counts for a command that CI starts', async (t) => {
  const f = start(t);
  f.add('ci', { triggerKind: 'event', eventType: 'github_ci_failure', cronExpr: undefined, checkCommand: 'echo FAIL; false', onFail: 'inbox', dedupeCursor: '41' });
  await f.engine.invokeRoutine('ci', { origin: 'routine_ci' });
  assert.equal(f.db.listOpenInbox().length, 1);
  assert.equal(f.db.getRoutine('ci')?.dedupeCursor, '41', 'the CI position is untouched');

  const paused = f.engine.toggleRoutine('ci');
  assert.equal(paused.enabled, false);
  assert.equal(f.engine.toggleRoutine('ci').dedupeCursor, undefined, 'failures from the pause are not fixed later');
  f.add('manual', { triggerKind: 'manual', cronExpr: undefined });
  assert.throws(() => f.engine.toggleRoutine('manual'), /cron schedule/);
});

test('Run all starts the commands that the list of a project shows', async (t) => {
  const f = start(t);
  const values = { checkCommand: 'echo ok', onFail: 'save' } as const;
  f.add('own', values);
  f.add('everywhere', { ...values, projectId: 'all' });
  f.add('other', { ...values, projectId: 'another' });
  f.add('numbers', { shape: 'metrics', reportSources: ['ga4'], onFail: 'save' });
  assert.equal(f.engine.runAll(f.project.id, 'command'), 2);
  await f.internals.queue;
  assert.deepEqual(['own', 'everywhere', 'other', 'numbers'].map((id) => f.db.listReadings(id).length), [1, 1, 0, 0]);
  assert.equal(f.engine.runAll('all', 'command'), 3);
  await f.internals.queue;
});
