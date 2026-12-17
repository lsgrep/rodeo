import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { Goal, GoalCheck, GoalCycle } from '@rodeo/protocol';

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

test('DEF-12, DEF-18 & DEF-19: runGoalDirector catches choose errors cleanly, resets changes counter, and does not suppress failed replace', async () => {
  const { runGoalDirector } = await import('../src/services/goalDirector.js');

  const now = new Date().toISOString();
  const baseGoal: Goal = {
    id: 'g-dir',
    projectId: 'p-1',
    title: 'Director Test',
    brief: 'Test',
    metricLabel: 'Score',
    baselineValue: '0',
    currentValue: '0',
    targetValue: '100',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: now,
    updatedAt: now,
  };

  // 1. Throwing choose() closes ranking with finishedAt and stoppedBy: 'error'.
  const cycle1: GoalCycle = {
    id: 'c1',
    at: now,
    budget: { limit: 3, used: 0 },
    decisions: [],
    events: [],
  };
  const state1: GoalCheck = { cadence: 'manual', running: true, cycles: [cycle1] };
  await runGoalDirector({
    goal: baseGoal,
    cycle: cycle1,
    state: state1,
    current: () => true,
    snapshot: () => ({
      problems: [],
      actions: [],
      results: [],
      version: 'v1',
      options: [
        {
          kind: 'investigate',
          key: 'inv-1',
          title: 'Investigate',
          why: 'Check root cause',
          run: async () => ({ status: 'verified', detail: 'ok' }),
        },
      ],
    }),
    decide: (step) => cycle1.decisions!.push({ ...step, at: now }),
    choose: async () => {
      throw new Error('Provider network blip');
    },
    save: () => {},
    gear: () => 'understand',
    failed: () => {},
  });
  assert.equal(cycle1.stoppedBy, 'error');
  assert.ok(cycle1.rankings?.[0]?.finishedAt);
  assert.equal(cycle1.rankings?.[0]?.outcome?.status, 'failed');

  // 2. Failed replace move does NOT permanently suppress the actionId in subsequent turns.
  const cycle2: GoalCycle = {
    id: 'c2',
    at: now,
    budget: { limit: 2, used: 0 },
    decisions: [],
    events: [],
  };
  const state2: GoalCheck = { cadence: 'manual', running: true, cycles: [cycle2] };
  let turn = 0;
  let sawActionOnTurn2 = false;
  await runGoalDirector({
    goal: baseGoal,
    cycle: cycle2,
    state: state2,
    current: () => true,
    snapshot: () => ({
      problems: [],
      actions: [],
      results: [],
      version: 'v1',
      options: [
        {
          kind: 'replace',
          key: 'replace/act-1',
          actionId: 'act-1',
          title: 'Replace failed approach',
          why: 'Try another way',
          run: async () => {
            throw new Error('Discovery transient error');
          },
        },
        {
          kind: 'retry',
          key: 'retry/act-1',
          actionId: 'act-1',
          title: 'Retry approach',
          why: 'Still available if replace failed',
          run: async () => ({ status: 'review', detail: 'retried' }),
        },
      ],
    }),
    decide: (step) => cycle2.decisions!.push({ ...step, at: now }),
    choose: async (ctx) => {
      turn++;
      if (turn === 2) {
        sawActionOnTurn2 = ctx.options.some((o) => o.actionId === 'act-1');
      }
      return {
        pick: 1,
        reason: 'Pick first option',
        impact: 'high',
        effort: 'low',
        alternatives: [],
      };
    },
    save: () => {},
    gear: () => 'design',
    failed: () => {},
  });
  assert.equal(sawActionOnTurn2, true);
});
