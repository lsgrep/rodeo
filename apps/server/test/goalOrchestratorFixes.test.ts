import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import {
  applyTopologyPreset,
  canAnswer,
  goalRoute,
  goalWorkflows,
  initialAgents,
  premiseVerified,
  splitGoalItems,
  type Goal,
  type WorkRecord,
} from '@rodeo/protocol';
import { clientArgs } from '../src/apple/environment.js';
import { acquire, profileBusy } from '../src/apple/profiles.js';
import type { RodeoDb } from '../src/db/database.js';
import { GitService } from '../src/git/gitService.js';
import { registerProblemRoutes } from '../src/problemRoutes.js';
import { collectReadings, releaseMetric } from '../src/services/goalResults.js';
import { planSchema, supervise } from '../src/services/problemSupervisor.js';

test('sketch and fix problems advance to design under bottleneck and triage topologies without falsely marking Solved', async (t) => {
  const sql = new DatabaseSync(':memory:');
  const app = Fastify();
  t.after(async () => {
    await app.close();
    sql.close();
  });

  const goal: Goal = {
    id: 'goal-bottleneck',
    projectId: 'alpha',
    title: 'Relieve queue choke point',
    brief: 'Improve end-to-end throughput',
    metricLabel: 'Throughput',
    baselineValue: '100',
    currentValue: '100',
    targetValue: '250',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const project = {
    id: 'alpha',
    kind: 'project',
    values: { name: 'Alpha', primaryRepo: '/repo-alpha', repos: ['/repo-alpha'], dataSources: [] },
  };
  const db = {
    db: sql,
    listGoals: () => [goal],
    getGoal: (id: string) => (id === goal.id ? goal : undefined),
    buildGoalLedgerPromptContext: () => goal.title,
    getProject: (id: string) => (id === 'alpha' ? project.values : undefined),
    listSavedChecks: () => [],
    getSolo: () => undefined,
    getRun: () => ({ id: 'run-1' }),
    versions: {
      agents: () => ({ ...initialAgents, provider: 'codex' }),
      read: () => new Map([['project:alpha', project]]),
    },
  } as unknown as RodeoDb;

  const complete = async (prompt: string) => {
    if (prompt.startsWith('Choose the next move for this goal')) {
      const { choices } = JSON.parse(prompt.split('\n').find((l) => l.startsWith('{"goal":'))!);
      const designChoice = choices.find((c: { kind: string }) => c.kind === 'design');
      const checkChoice = choices.find((c: { kind: string }) => c.kind === 'investigate');
      const chosen = designChoice ?? checkChoice;
      return {
        pick: chosen ? chosen.pick : 0,
        reason: chosen ? 'Advance bottleneck fix' : 'Ready for review',
        impact: '+150 throughput',
        effort: '1 day',
        alternatives: [],
      };
    }
    if (prompt.startsWith('Verify a claim')) {
      return {
        reconciliation: { status: 'aligned', detail: 'Consistent queue metrics', sources: ['T1'] },
        verdict: 'supported',
        conclusion: 'Worker pool saturates at 100 RPS while downstream DB is at 15% utilization.',
        limit: '7-day sample',
        next: 'Relieve worker pool cap',
        answersProblem: true,
        citations: ['T1'],
        assessment: {
          answer: 'Worker pool saturates at 100 RPS while downstream DB is at 15% utilization.',
          gap: 'Trial needed to confirm tail latency',
          next: 'Increase worker concurrency with backpressure',
          impact: 'supports',
          needs: 'none',
        },
      };
    }
    if (prompt.startsWith('Turn the finding')) {
      const { sources } = JSON.parse(prompt.split('\n').find((l) => l.startsWith('{"goal":'))!);
      const kinds = ['design', 'implement', 'evaluate', 'release', 'observe'];
      return {
        rationale: 'Relieve verified worker pool choke point.',
        supporting: [],
        alternatives: [
          {
            name: 'Adaptive pool sizing',
            mechanism: 'Raise worker pool cap',
            ceiling: '250 RPS',
            test: 'Load test in worktree',
            medium: 'software',
          },
        ],
        actions: kinds.map((k, i) => ({
          id: k,
          kind: k,
          read: null,
          title: k,
          instruction: 'Run ' + k,
          criterion: 'Pass ' + k,
          dependsOn: i ? [kinds[i - 1]] : [],
          evidence: [sources[0].id],
        })),
      };
    }
    if (prompt.startsWith('Independently challenge')) {
      return {
        reads: [],
        recommendation: 'A',
        synthesis: null,
        rationale: 'Directly relieves binding choke point',
        objection: 'Memory overhead',
        unknown: 'Peak burst behavior',
        nextStep: 'Prototype in worktree',
        changed: 'Initial round',
      };
    }
    return {
      name: 'Adaptive pool sizing',
      alternative: 'Adaptive pool sizing',
      draft: null,
      hypothesis: 'Worker pool caps throughput at 100 RPS',
      experience: 'Faster queue drain',
      risk: 'Memory usage',
      test: 'Benchmark queue throughput',
      stopIf: 'DB saturates first',
      sources: ['T1'],
      steps: [{ title: 'Adjust pool', deliverable: 'Configurable concurrency' }],
      checks: ['Benchmark passes'],
    };
  };

  const store = registerProblemRoutes(
    app,
    db,
    new GitService(),
    { dispatchSolo: async () => assert.fail('Should stop at approval') },
    () => {},
    {
      // Also exercise the 'explore' guard: even if session returns 'explore' during a goal check,
      // it must verify collected evidence instead of orphaning the problem in a non-action Review round!
      session: async ({ read, goalCheck }) => {
        assert.equal(goalCheck, true);
        await read({ action: 'accounts', argument: '', question: 'Check capacity' });
        return {
          outcome: 'explore',
          conclusion: 'Worker pool saturates at 100 RPS',
          remaining: '',
          sources: ['T1'],
        };
      },
      reports: {
        discover: async () => ({
          analytics: false,
          search: false,
          attribution: false,
          accounts: true,
        }),
        read: async () => ({
          id: 'R1',
          kind: 'report',
          label: 'queue-capacity',
          text: '100 RPS cap',
        }),
      },
      claude: complete,
      codex: complete,
      agy: complete,
    }
  );

  // Create a 'fix' problem under a 'bottleneck' topology (where partial === 'recheck')
  const created = (
    await app.inject({
      method: 'POST',
      url: '/api/investigations',
      payload: { projectId: 'alpha', goalId: goal.id, prompt: 'Fix worker pool choke point' },
    })
  ).json() as WorkRecord;
  sql
    .prepare("UPDATE investigations SET body=json_set(body,'$.kind','fix') WHERE id=?")
    .run(created.id);

  const bottleneckFlow = applyTopologyPreset(
    { ...goalWorkflows.Solutions, discover: false },
    'bottleneck'
  );
  assert.equal(bottleneckFlow.partial, 'recheck');
  await app.inject({
    method: 'POST',
    url: '/api/goals/' + goal.id + '/check',
    payload: { action: 'workflow', workflow: bottleneckFlow },
  });

  // Simulate background routine updating goal.updatedAt & unverified agent metric reading mid-run
  goal.metricReadings = [
    {
      metricLabel: 'Throughput',
      value: '999',
      firstValue: '100',
      trendPoints: [999],
      at: new Date().toISOString(),
      source: 'agent',
    },
  ];

  // Set a daily schedule first, then trigger a manual run and ensure nextAt is NOT reset
  await app.inject({
    method: 'POST',
    url: '/api/goals/' + goal.id + '/check',
    payload: { action: 'schedule', cadence: 'daily' },
  });
  const scheduledNextAt = '2026-12-20T00:00:00.000Z';
  const savedCheck = store.checks.list()[goal.id];
  sql
    .prepare('UPDATE goal_checks SET body=? WHERE goal=?')
    .run(JSON.stringify({ ...savedCheck, nextAt: scheduledNextAt }), goal.id);

  const runRes = await app.inject({
    method: 'POST',
    url: '/api/goals/' + goal.id + '/check',
    payload: { action: 'run' },
  });
  assert.equal(runRes.statusCode, 200, runRes.body);
  // Bumping updatedAt / checklist mid-run must not abort the cycle as 'changed'
  goal.updatedAt = new Date(Date.now() + 5000).toISOString();
  goal.checklist = [{ id: 'c1', text: 'Note', done: true }];

  for (let i = 0; i < 200 && store.checks.active.size; i++) await delay(10);
  assert.equal(store.checks.active.size, 0);

  const finalCheck = store.checks.list()[goal.id];
  // 1. Unverified agent stdout metric (999 >= 250) did NOT falsely trip target_gate
  assert.notEqual(finalCheck.cycles?.[0].stoppedBy, 'target');
  // 2. Benign goal.updatedAt / checklist mutation did NOT abort the run as 'changed'
  assert.notEqual(finalCheck.cycles?.[0].stoppedBy, 'changed');
  // 3. Manual run preserved the scheduled daily nextAt timestamp
  assert.equal(finalCheck.nextAt, scheduledNextAt);

  // 4. The 'fix' problem was NOT hijacked into an orphaned Round on ProblemRecord, was NOT marked Solved,
  //    AND advanced cleanly to a GoalAction under bottleneck (partial='recheck')!
  const updatedProblem = (await app.inject('/api/investigations/' + created.id)).json() as WorkRecord;
  assert.equal(updatedProblem.rounds.length, 0, 'explore must not create rounds on ProblemRecord');
  const lastPass = updatedProblem.passes!.at(-1)!;
  assert.equal(canAnswer(updatedProblem, lastPass), false);
  assert.equal(premiseVerified(updatedProblem, lastPass), true);
  assert.equal(goalRoute(updatedProblem, bottleneckFlow, Date.now()).action, 'design');

  const { goalActions } = splitGoalItems(store.list());
  assert.equal(goalActions.length, 1);
  assert.equal(goalActions[0].actionOrigin.problemId, created.id);
});

test('multi-metric releaseMetric, unit-aware collectReadings, and attribution window bounds', () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE goal_results (
    id TEXT PRIMARY KEY, goal TEXT NOT NULL, plan TEXT NOT NULL, slot TEXT NOT NULL,
    body TEXT NOT NULL, UNIQUE(plan,slot)
  )`);

  const releaseTime = '2026-06-01T10:00:00.000Z';
  const readingTime = '2026-06-05T10:00:00.000Z';
  const goal: Goal = {
    id: 'g1',
    projectId: 'p1',
    title: 'Improve latency and conversion',
    brief: 'Multi-metric goal',
    metricLabel: 'Conversion rate',
    baselineValue: '2%',
    currentValue: '2%',
    targetValue: '5%',
    direction: 'higher',
    additionalMetrics: [
      { metricLabel: 'P95 Latency', baselineValue: '450ms', targetValue: '200ms', direction: 'lower' },
    ],
    metricReadings: [
      {
        metricLabel: 'P95 Latency',
        value: '240ms',
        firstValue: '420ms',
        trendPoints: [420, 240],
        at: readingTime,
        source: 'manual',
      },
    ],
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: releaseTime,
    updatedAt: readingTime,
  };

  // 1. releaseMetric selects secondary metric ('P95 Latency') when referenced in resultPlan context
  const tracked = releaseMetric(goal, '2026-06-01', 'Measure P95 Latency over 7 days after rollout');
  assert.equal(tracked?.metricLabel, 'P95 Latency');
  assert.equal(tracked?.targetValue, '200ms');

  const makeAction = (id: string, planId: string, relAt: string) => ({
    id,
    projectId: 'p1',
    goalId: 'g1',
    revision: 1,
    title: 'Cache query · ' + id,
    actionOrigin: {
      problemId: 'prob-' + id,
      passId: 'pass-1',
      title: 'Slow query',
      checkedAt: relAt,
      verified: true,
    },
    actionPlanId: planId,
    actionState: {
      label: 'Released',
      phase: 'complete' as const,
      status: 'done' as const,
      total: 4,
      completed: 4,
      inconclusive: 0,
      observation: {
        planId,
        title: 'Check P95 Latency',
        instruction: 'Compare P95 Latency',
        criterion: 'Under 200ms',
        evidence: ['C1/R1'],
        release: {
          workId: 'work-' + id,
          reference: 'v1.2',
          at: relAt,
          day: relAt.slice(0, 10),
          tracking: tracked,
        },
      },
    },
  });

  // Action 1: active recent release -> captures reading with parsed numeric measure (240 from "240ms")
  const activeAction = makeAction('a1', 'plan-1', releaseTime);
  // Action 2: release older than 90 days -> skipped (no historical fan-out stampede)
  const ancientAction = makeAction('a2', 'plan-2', '2025-01-01T00:00:00.000Z');
  // Action 3: dropped action -> skipped
  const droppedAction = { ...makeAction('a3', 'plan-3', releaseTime), dropReason: 'Superseded' };

  const collected = collectReadings(sql, goal, [activeAction, ancientAction, droppedAction]);
  assert.equal(collected.length, 1);
  assert.equal(collected[0].actionId, 'a1');
  assert.deepEqual(collected[0].measure, { label: 'P95 Latency', baseline: undefined, observed: 240 });

  // Agent-scraped unverified reading is ignored by collectReadings
  goal.metricReadings![0] = {
    ...goal.metricReadings![0],
    at: '2026-06-06T10:00:00.000Z',
    source: 'agent',
  };
  assert.equal(collectReadings(sql, goal, [activeAction]).length, 0);
  sql.close();
});

test('supervise forwards AbortSignal, acquire enforces bounded wait timeout, and noWorkspace strips VM tools', async () => {
  // 1. supervise forwards AbortSignal and aborts promptly
  const ctrl = new AbortController();
  let receivedSignal: AbortSignal | undefined;
  const pending = supervise(
    async (_prompt, _publish, _schema, sig) => {
      receivedSignal = sig;
      ctrl.abort();
      sig?.throwIfAborted();
      return {};
    },
    planSchema,
    'test',
    () => {},
    'plan',
    'Claude Code',
    ctrl.signal
  );
  await assert.rejects(pending);
  assert.equal(receivedSignal, ctrl.signal);

  // 2. acquire times out cleanly when an upstream turn hangs, leaving the lock recoverable
  const releaseFirst = await acquire('claude');
  await assert.rejects(acquire('claude', undefined, 25), /Timed out waiting/);
  assert.equal(profileBusy('claude'), true);
  releaseFirst();
  await delay(5);
  const releaseNext = await acquire('claude', undefined, 100);
  releaseNext();
  assert.equal(profileBusy('claude'), false);

  // 3. clientArgs with noWorkspace strips workspace MCP server and workspace tools
  const claudeArgs = clientArgs('claude', {
    kind: 'agent',
    provider: 'claude',
    repo: '/repo',
    noWorkspace: true,
    args: ['--model', 'claude-sonnet'],
  });
  assert.ok(!claudeArgs.some((a) => a.includes('rodeo_workspace')));
  assert.ok(!claudeArgs.includes('--allowedTools'));

  const agyArgs = clientArgs('agy', {
    kind: 'agent',
    provider: 'agy',
    repo: '/repo',
    noWorkspace: true,
    args: ['--model', 'gemini-pro'],
  });
  assert.ok(!agyArgs.some((a) => a.includes('mcp(workspace/*)')));
});

test('permanent deletion from problem trash cleans up isolated rodeo/problem worktree and branch', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-wt-cleanup-'));
  const oldHome = process.env.HOME;
  const oldData = process.env.RODEO_DATA_DIR;
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'index.ts'), 'export const x = 1;\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-qm', 'init'], {
    cwd: repo,
  });

  const sql = new DatabaseSync(':memory:');
  const app = Fastify();
  t.after(async () => {
    await app.close();
    sql.close();
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    if (oldData === undefined) delete process.env.RODEO_DATA_DIR;
    else process.env.RODEO_DATA_DIR = oldData;
    rmSync(dir, { recursive: true, force: true });
  });

  const git = new GitService();
  const wt = git.provisionWorktree(repo, 'cleanup-test', 'rodeo/problem');
  // In case WORKTREES_ROOT was initialized at module load under ~/.rodeo/worktrees, ensure cleanup on exit too
  t.after(() => {
    if (existsSync(wt.worktreePath)) {
      git.cleanupIsolatedWorktree({
        worktreePath: wt.worktreePath,
        repoPath: wt.repoPath,
        branchName: wt.branchName,
        force: true,
      });
    }
  });
  assert.equal(wt.isolated, true);
  assert.equal(existsSync(wt.worktreePath), true);

  const project = {
    id: 'p1',
    kind: 'project',
    values: { name: 'P1', primaryRepo: repo, repos: [repo], dataSources: [] },
  };
  const db = {
    db: sql,
    versions: { read: () => new Map([['project:p1', project]]) },
    getProject: () => project.values,
    getSolo: () => ({ id: 's1', status: 'idle', messages: [{ provider: 'codex', text: 'done' }] }),
    getRun: () => ({ id: 'run-s1' }),
  } as unknown as RodeoDb;

  registerProblemRoutes(
    app,
    db,
    git,
    {
      dispatchSolo: async () =>
        ({ id: 's1', provider: 'codex', status: 'idle', messages: [] }) as any,
    },
    () => {},
    async () => ({
      title: 'Cleanup test',
      objective: 'Test cleanup',
      approaches: [
        { name: 'A', tradeoff: 't1' },
        { name: 'B', tradeoff: 't2' },
      ],
      steps: [{ title: 's1', deliverable: 'd1' }],
      criteria: ['c1'],
    })
  );

  const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt.worktreePath, encoding: 'utf8' }).trim();
  sql.prepare('INSERT INTO problems VALUES (?,?,?)').run(
    'prob-wt',
    new Date().toISOString(),
    JSON.stringify({
      id: 'prob-wt',
      projectId: 'p1',
      repo,
      prompt: 'Test',
      revision: 1,
      title: 'Cleanup test',
      workspace: { ...wt, baseCommit },
      plan: {
        title: 'Cleanup test',
        objective: 'Test',
        approaches: [{ name: 'A', tradeoff: 't' }],
        steps: [{ title: 's', deliverable: 'd' }],
        criteria: ['c'],
      },
      attempts: [{ sessionId: 's1', runId: 'run-s1', provider: 'codex', direction: '', startedAt: new Date().toISOString() }],
    })
  );

  // Soft-delete moves to trash and preserves worktree for restore
  const softDel = await app.inject({ method: 'DELETE', url: '/api/problems/prob-wt?revision=1' });
  assert.equal(softDel.statusCode, 200, softDel.body);
  assert.equal(existsSync(wt.worktreePath), true);

  // Permanent delete removes from trash AND deletes isolated worktree + branch
  const permDel = await app.inject({ method: 'DELETE', url: '/api/problem-trash/prob-wt' });
  assert.equal(permDel.statusCode, 200, permDel.body);
  assert.equal(existsSync(wt.worktreePath), false);
  const branches = execFileSync('git', ['branch', '--list', wt.branchName], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();
  assert.equal(branches, '');
});
