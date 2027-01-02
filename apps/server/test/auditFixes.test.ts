import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Goal } from '@rodeo/protocol';

function initGitRepo(repoDir: string) {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'test@rodeo.local'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Rodeo Test'], { cwd: repoDir });
  fs.writeFileSync(join(repoDir, 'README.md'), '# Demo\n');
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir });
}

test('DEF-01 & DEF-11: blinded_anonymized delivers upstream dossiers to non-judge stages and redacts provider identity in checks and diffs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-audit-def01-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  t.after(async () => {
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  let synthesizerPrompt = '';
  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    availableProviders: () => ['claude', 'codex', 'agy'],
    checkRunner: async (_cwd, command) => ({
      command,
      status: 'pass',
      exitCode: 0,
      durationMs: 12,
      output: 'Checked /tmp/pipe-1-s1t1-claude and OpenAI GPT-5 output from AGY',
    }),
    turnRunner: async (params) => {
      if (params.roleLabel.includes('Synthesizer')) {
        synthesizerPrompt = params.prompt;
        return {
          exitCode: 0,
          text: 'Synthesized report.\nRODEO_APPROACH_JSON: {"summary":"Synthesized","mechanism":"Merged","tradeoffs":"None"}',
        };
      }
      if (params.cwd !== repoDir) {
        fs.writeFileSync(
          join(params.cwd, 'README.md'),
          `# Updated by ${params.provider} (OpenAI / Claude / AGY)\n`
        );
      }
      return {
        exitCode: 0,
        text: `Independent finding from ${params.provider}.\nRODEO_APPROACH_JSON: {"summary":"Found issue via ${params.provider}","mechanism":"Audit","tradeoffs":"None"}`,
      };
    },
  });

  const { pipeline } = orchestrator.createDraft({
    title: 'Blinded Synthesis Test',
    objective: 'Audit and synthesize independently',
    repoPath: repoDir,
    pattern: 'custom',
    checkCommands: ['git diff --check'],
  });

  orchestrator.updatePlan(pipeline.id, {
    stages: [
      {
        id: 's1',
        title: '1. Independent Audits',
        kind: 'work',
        workspacePolicy: 'isolated_worktrees',
        visibility: 'blinded',
        gate: 'auto',
        continueRule: 'all_succeeded',
        status: 'pending',
        tasks: [
          { id: 's1-t1', label: 'Auditor 1', provider: 'claude', instruction: 'Audit 1', status: 'draft' },
          { id: 's1-t2', label: 'Auditor 2', provider: 'codex', instruction: 'Audit 2', status: 'draft' },
        ],
      },
      {
        id: 's2',
        title: '2. Blinded Synthesizer',
        kind: 'synthesize',
        workspacePolicy: 'readonly',
        visibility: 'blinded_anonymized',
        gate: 'auto',
        continueRule: 'all_succeeded',
        status: 'pending',
        tasks: [
          {
            id: 's2-t1',
            label: 'Audit Synthesizer',
            provider: 'agy',
            instruction: 'Synthesize anonymized reports',
            status: 'draft',
          },
        ],
      },
    ],
  });

  const finished = await orchestrator.execute(pipeline.id);
  assert.equal(finished.status, 'completed');
  assert.match(synthesizerPrompt, /ANONYMIZED UPSTREAM CANDIDATES/);
  assert.match(synthesizerPrompt, /### Candidate A/);
  assert.match(synthesizerPrompt, /### Candidate B/);
  // Provider names and worktree provider suffixes must be redacted from checks and diffs (DEF-11).
  assert.doesNotMatch(synthesizerPrompt, /\b(Claude|Codex|OpenAI|AGY|GPT-5)\b/i);
  assert.doesNotMatch(synthesizerPrompt, /-s1t1-claude\b/i);
});

test('DEF-02 & DEF-21: nonzero exit with error text fails stage task, and readonly synthesis preserves readonly policy', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-audit-def02-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  t.after(async () => {
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    availableProviders: () => ['claude', 'codex'],
    turnRunner: async () => ({
      exitCode: 1,
      interrupted: true,
      text: '---\n> Run Interrupted (exited with non-zero code 1) after 0 step(s).',
    }),
  });

  const { pipeline } = orchestrator.createDraft({
    title: 'Fatal Exit Test',
    objective: 'Ensure nonzero exits fail',
    repoPath: repoDir,
    pattern: 'compare',
    workspacePolicy: 'readonly',
  });

  const failed = await orchestrator.execute(pipeline.id);
  assert.equal(failed.status, 'error');
  assert.equal(failed.stages[0].tasks[0].status, 'failed');

  // DEF-21: appendSynthesisStage on a readonly pipeline should keep readonly policy.
  const synth = await orchestrator.appendSynthesisStage(pipeline.id, {
    provider: 'claude',
    autoExecute: false,
  });
  const lastStage = synth.stages.at(-1)!;
  assert.equal(lastStage.kind, 'synthesize');
  assert.equal(lastStage.workspacePolicy, 'readonly');
  assert.equal(lastStage.autoRepairOnCheckFail, false);
});

test('a stage that branches from upstream work keeps it despite user hooks, and fails instead of starting from the base commit', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-audit-upstream-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);
  // A user's hook must not decide whether later stages see the upstream work.
  fs.writeFileSync(join(repoDir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');

  const db = new RodeoDb(repoDir);
  t.after(async () => {
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const sawScaffold: boolean[] = [];
  let lockIndex = false;
  const orchestrator = new PipelineOrchestrator(db, new GitService(), () => {}, {
    availableProviders: () => ['claude', 'codex'],
    turnRunner: async (params) => {
      if (params.roleLabel === 'Scaffold') {
        fs.writeFileSync(join(params.cwd, 'scaffold.txt'), 'shared types\n');
        const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: params.cwd, encoding: 'utf8' }).trim();
        if (lockIndex) fs.writeFileSync(join(gitDir, 'index.lock'), '');
      } else sawScaffold.push(fs.existsSync(join(params.cwd, 'scaffold.txt')));
      return { exitCode: 0, text: 'Done.\nRODEO_APPROACH_JSON: {"summary":"Done","mechanism":"Edit","tradeoffs":"None"}' };
    },
  });
  const plan = (title: string, pause = false) => {
    const { pipeline } = orchestrator.createDraft({ title, objective: 'Build on a scaffold', repoPath: repoDir, pattern: 'custom' });
    orchestrator.updatePlan(pipeline.id, {
      stages: [
        {
          id: 's1', title: '1. Scaffold', kind: 'work', workspacePolicy: 'isolated_worktrees', visibility: 'shared',
          gate: 'auto', continueRule: 'all_succeeded', status: 'pending',
          tasks: [{ id: 's1-t1', label: 'Scaffold', provider: 'claude', instruction: 'Scaffold', status: 'draft' }],
        },
        {
          id: 's2', title: '2. Build', kind: 'work', workspacePolicy: 'isolated_worktrees', visibility: 'shared',
          gate: pause ? 'pause_before' : 'auto', continueRule: 'all_succeeded', status: 'pending', branchFromUpstream: true,
          tasks: [
            { id: 's2-t1', label: 'Builder 1', provider: 'claude', instruction: 'Build 1', status: 'draft' },
            { id: 's2-t2', label: 'Builder 2', provider: 'codex', instruction: 'Build 2', status: 'draft' },
          ],
        },
      ],
    });
    return pipeline.id;
  };

  const missing = plan('Missing worktree', true);
  const paused = await orchestrator.execute(missing);
  assert.equal(paused.status, 'paused_at_gate');
  await rm(paused.stages[0].tasks[0].worktreePath!, { recursive: true });
  const resumed = await orchestrator.execute(missing, { approveGateForStageId: 's2' });
  assert.equal(resumed.status, 'error');
  assert.equal(resumed.stages[1].status, 'failed');
  assert.deepEqual(sawScaffold, []);

  execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: repoDir });
  const built = await orchestrator.execute(plan('Hooked'));
  assert.equal(built.stages[1].status, 'completed');
  assert.deepEqual(sawScaffold, [true, true]);

  // A held index lock stops Git from committing the snapshot. Never continue from the base commit.
  sawScaffold.length = 0;
  lockIndex = true;
  const blocked = plan('Blocked');
  const failed = await orchestrator.execute(blocked);
  assert.equal(failed.status, 'error');
  assert.equal(failed.stages[0].status, 'completed');
  assert.equal(failed.stages[1].status, 'failed');
  assert.deepEqual(sawScaffold, []);
  assert.match(db.getRun(blocked)!.outcomeSummary, /Could not commit the results of "1\. Scaffold"/);
});

test('merge only commits and merges a verified Rodeo worktree of the same repository', async (t) => {
  const root = fs.realpathSync(await mkdtemp(join(tmpdir(), 'rodeo-audit-merge-')));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  const otherDir = join(root, 'other');
  initGitRepo(repoDir);
  initGitRepo(otherDir);
  t.after(() => rm(root, { recursive: true, force: true }));

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  const { GitService } = await import('../src/git/gitService.js');
  const git = new GitService();
  const log = (dir: string) => execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');

  // Any other checkout keeps its uncommitted files and history.
  fs.writeFileSync(join(otherDir, 'draft.txt'), 'not for commit\n');
  const refused = git.mergeWorktree({
    worktreePath: otherDir, repoPath: repoDir, branchName: 'main', baseBranch: 'main', commitTitle: 'Take over',
  });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Not an isolated Rodeo worktree/);
  assert.deepEqual(log(otherDir), ['chore: init']);
  assert.deepEqual(log(repoDir), ['chore: init']);

  execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: repoDir });
  const tree = await git.provisionWorktree(repoDir, 'merge');
  fs.writeFileSync(join(tree.worktreePath, 'feature.txt'), 'done\n');
  // The recorded branch must be the one checked out in that worktree.
  assert.equal(git.mergeWorktree({ ...tree, branchName: 'rodeo/other', commitTitle: 'Feature' }).ok, false);
  assert.deepEqual(log(tree.worktreePath), ['chore: init']);
  const merged = git.mergeWorktree({ ...tree, commitTitle: 'Feature' });
  assert.equal(merged.ok, true, merged.message);
  assert.ok(fs.existsSync(join(repoDir, 'feature.txt')));
});

test('DEF-20: symlink outside worktree is blocked with 403 and invalid plan patch returns 400', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-audit-def20-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  const secretFile = join(root, 'secret.txt');
  initGitRepo(repoDir);
  await writeFile(secretFile, 'TOP_SECRET_VALUE\n');
  await symlink(secretFile, join(repoDir, 'escape-link.txt'));

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  const app = Fastify();
  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    availableProviders: () => ['claude'],
  });
  registerPipelineRoutes(app, db, orchestrator);
  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const { pipeline } = orchestrator.createDraft({
    title: 'Symlink Security Test',
    objective: 'Check file preview symlink guard',
    repoPath: repoDir,
    pattern: 'sequential',
    workspacePolicy: 'readonly',
  });
  const taskId = pipeline.stages[0].tasks[0].id;

  const res = await app.inject({
    method: 'GET',
    url: `/api/pipelines/${pipeline.id}/tasks/${taskId}/file?path=escape-link.txt`,
  });
  assert.equal(res.statusCode, 403);

  const badPlan = await app.inject({
    method: 'PUT',
    url: `/api/pipelines/${pipeline.id}/plan`,
    payload: { stages: 'not-an-array' },
  });
  assert.equal(badPlan.statusCode, 400);
});

test('DEF-07 & ARCH-07: assignRunGoal preserves agent provenance and never overwrites verified manual readings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-audit-def07-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(repoDir);
  t.after(async () => {
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const now = new Date().toISOString();
  const goal: Goal = {
    id: 'goal-prov-1',
    projectId: db.listProjects(false)[0].id,
    title: 'Improve P95 Latency',
    brief: 'Lower P95 latency under 100ms',
    metricLabel: 'P95 Latency',
    baselineValue: '250',
    currentValue: '250',
    targetValue: '100',
    direction: 'lower',
    progressPct: 0,
    trendPoints: [250],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: now,
    updatedAt: now,
  };
  db.upsertGoal(goal);
  assert.equal(db.getGoal(goal.id)?.title, 'Improve P95 Latency');

  // Record a verified manual reading.
  db.logGoalMeasurements(goal.id, [{ metricLabel: 'P95 Latency', value: '180' }], 'manual');
  const afterManual = db.getGoal(goal.id)!;
  assert.equal(afterManual.currentValue, '180');
  assert.equal(afterManual.metricReadings?.[0]?.source, 'manual');

  // Link an agent run with a claimed measurement of 50ms: must NOT clobber the verified manual reading!
  db.upsertRun({
    id: 'run-agent-1',
    projectId: goal.projectId,
    sessionKind: 'solo',
    provider: 'claude',
    origin: 'quick_launch',
    originLabel: 'Solo',
    title: 'Claimed speedup',
    instruction: 'Optimize',
    status: 'completed',
    repoPath: repoDir,
    diffStat: '1 file changed',
    outcomeSummary: 'Claimed 50ms',
    measuredValue: '50',
    createdAt: now,
    updatedAt: now,
  });
  db.assignRunGoal('run-agent-1', goal.id);

  const afterAgentLink = db.getGoal(goal.id)!;
  assert.equal(afterAgentLink.currentValue, '180');
  assert.equal(afterAgentLink.metricReadings?.[0]?.source, 'manual');
  assert.equal(afterAgentLink.ledger.length, 1);

  // On a goal with NO prior verified reading, assignRunGoal must tag the reading as source: 'agent'.
  const goal2: Goal = { ...goal, id: 'goal-prov-2', metricReadings: undefined, ledger: [] };
  db.upsertGoal(goal2);
  db.assignRunGoal('run-agent-1', goal2.id);
  const g2After = db.getGoal(goal2.id)!;
  assert.equal(g2After.metricReadings?.[0]?.source, 'agent');
});
