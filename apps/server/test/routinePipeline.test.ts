import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Routine } from '@rodeo/protocol';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-routine-pipeline-')));
Object.assign(process.env, {
  HOME: home, RODEO_DATA_DIR: join(home, 'data'), RODEO_SEEDS_PATH: join(home, 'seeds.json'),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
});
const { RodeoDb } = await import('../src/db/database.js');
const { GitService } = await import('../src/git/gitService.js');
const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
const { RoutineEngine } = await import('../src/services/routineEngine.js');
const { hasPendingWork } = await import('../src/runtime/work.js');
const repo = join(home, 'project');
mkdirSync(repo);
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd: repo });
git('init', '-q', '-b', 'main');
git('commit', '--allow-empty', '-qm', 'Initial');
const db = new RodeoDb(repo);
after(() => {
  db.db.close();
  rmSync(home, { recursive: true, force: true });
});

function fixture(id: string, gateMode: Routine['gateMode'], count = 2) {
  const now = new Date().toISOString();
  const routine: Routine = {
    id, projectId: db.listProjects(false)[0].id, title: id, description: id,
    triggerKind: 'event', eventType: 'github_ci_failure', shape: 'pipeline', provider: 'claude',
    workspaceMode: 'worktree', gateMode, targetRepo: repo, promptTemplate: 'Fix {{RUN_ID}}: {{OUTPUT}}',
    steps: Array.from({ length: count }, (_, i) => ({
      provider: 'claude', role: 'Step ' + (i + 1), instruction: 'Check {{EVENT_SUMMARY}}',
    })),
    enabled: true, runCount: 0, lastStatus: 'Ready', createdAt: now, updatedAt: now,
  };
  db.upsertRoutine(routine);
  const prompts: string[] = [];
  const service = new GitService();
  const pipelines = new PipelineOrchestrator(db, service, () => {}, {
    turnRunner: async ({ cwd, prompt }) => {
      prompts.push(prompt);
      appendFileSync(join(cwd, 'output.txt'), 'changed\n');
      return { exitCode: 0, text: 'Updated the test fixture.' };
    },
  });
  const settled = new Promise<void>(resolve => { pipelines.onPipelineSettled = resolve; });
  const engine = new RoutineEngine(db, new SessionOrchestrator(db, service, () => {}), () => {}, pipelines);
  const invoke = () => engine.invokeRoutine(id, {
    origin: 'routine_ci', externalEventId: 'gh-456-12345678',
    templateVars: { RUN_ID: '456', OUTPUT: 'failure $& {{RUN_ID}}', EVENT_SUMMARY: 'test suite' },
  });
  return { invoke, prompts, pipelines, settled, routine };
}

test('CI routines retain the event, run every step and send the promoted diff to Inbox once', { timeout: 30000 }, async () => {
  const { invoke, prompts, pipelines, settled, routine } = fixture('ci', 'worktree_inbox', 7);
  const { pipeline, run } = await invoke();
  assert.ok(pipeline && run);
  assert.equal(pipeline.objective, 'Fix 456: failure $& {{RUN_ID}}');
  assert.equal(pipeline.approvalInboxId, undefined);
  assert.equal(run.status, 'running');
  assert.equal(run.origin, 'routine_ci');
  assert.equal(run.externalEventId, 'gh-456-12345678');
  assert.equal(run.routineId, routine.id);
  db.upsertRoutine({ ...routine, gateMode: 'auto' });
  await settled;
  const result = db.getPipeline(pipeline.id)!;
  assert.equal(result.status, 'completed');
  assert.equal(prompts.length, 7);
  assert.ok(prompts.every(p => p.includes('Check test suite')));
  assert.equal(result.promotedTaskId, 's7-t1');
  const saved = db.getRun(run.id)!;
  assert.equal(saved.origin, 'routine_ci');
  assert.equal(saved.originLabel, 'CI Event · gh-456-12345678');
  assert.equal(saved.externalEventId, 'gh-456-12345678');
  const reviews = () => db.listOpenInbox().filter(item => item.runId === run.id);
  const [review] = reviews();
  assert.equal(reviews().length, 1);
  assert.equal(review.routineId, routine.id);
  assert.equal(review.repoPath, result.promotedWorktreePath);
  assert.equal(review.primaryAction, 'ship_commit_push');
  db.resolveInboxItem(review.id, 'resolved');
  pipelines.promoteTask(pipeline.id, result.promotedTaskId);
  assert.equal(reviews().length, 0);
});

test('plan review stays in draft and oversized saved routines cannot run a partial plan', async () => {
  const { invoke, prompts } = fixture('plan', 'plan_inbox');
  const { pipeline } = await invoke();
  assert.equal(pipeline?.status, 'draft');
  assert.equal(db.getInboxItem(pipeline!.approvalInboxId!)?.primaryAction, 'resume_approve');
  assert.equal(db.getInboxItem(pipeline!.approvalInboxId!)?.routineId, 'plan');
  assert.equal(prompts.length, 0);
  const large = fixture('oversized', 'auto', 13);
  await assert.rejects(large.invoke(), /12 steps/);
  assert.equal(db.listRoutineRuns('oversized', 1).length, 0);
});

test('unreachable origin settles a tracked routine as an error without launching an agent', { timeout: 10000 }, async t => {
  git('remote', 'add', 'origin', join(home, 'missing.git'));
  t.after(() => { git('remote', 'remove', 'origin'); });
  const { invoke, prompts, settled } = fixture('offline', 'auto');
  const { pipeline, run } = await invoke();
  assert.ok(pipeline && run);
  assert.ok(hasPendingWork());
  await settled;
  await setImmediate();
  assert.equal(hasPendingWork(), false);
  assert.equal(db.getPipeline(pipeline.id)?.status, 'error');
  assert.equal(db.getRun(run.id)?.status, 'error');
  assert.match(db.getRun(run.id)!.outcomeSummary, /Cannot refresh/);
  assert.equal(prompts.length, 0);
  assert.ok(!db.listOpenInbox().some(item => item.runId === run.id));
});
