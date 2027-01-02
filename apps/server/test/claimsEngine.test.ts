import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import {
  buildPipelinePreset,
  parseMeasuredValue,
  type Goal,
  type Pipeline,
} from '@rodeo/protocol';
import {
  compilePipelineToClaim,
  evaluateMeasure,
  type GoalGraph,
  type GoalPartsCommand,
  type GoalPartsView,
} from '@rodeo/protocol/pro';
import { apply, replay, stamp } from '../src/goals/parts/apply.js';
import type { NewEvent } from '../src/goals/parts/record.js';
import { afford, due, free, isPruned, partOf, ready, settled, total } from '../src/goals/parts/rules.js';
import { clean, git, home, makeProject, open } from './partsWorld.js';

// RIP-0021 acceptance & property tests:
// 1. Bogus bug closed autonomously with positive-control proof + zero-click Lesson
// 2. Positive-control safety (broken check cannot falsely dismiss a real bug)
// 3. Belief-to-build selective invalidation & autonomous double-loop pivot (0 owner clicks)
// 4. Quantitative Pareto hill-climb (`measures` + guardrails + parallel `fanout`)
// 5. Elastic Bitter-Lesson collapse + world-time `observe()` suspension & wakeup
// 6. Overlapping-path `integrate` + Pipeline-to-Claim compiler + randomized Claim DAG fuzzing

after(clean);

test('bogus bug report is closed autonomously as refuted when positive control catches the planted fault', async (t) => {
  const repo = makeProject('bogus-closed');
  writeFileSync(
    join(repo, 'checkout.js'),
    `const seen = new Set();
export function placeOrder(id) {
  if (seen.has(id)) return 'duplicate-ignored';
  seen.add(id);
  return 'created';
}
`
  );
  writeFileSync(
    join(repo, 'verify-orders.mjs'),
    `import { placeOrder } from './checkout.js';
const a = placeOrder('ord-1');
const b = placeOrder('ord-1');
if (a !== 'created' || b !== 'duplicate-ignored') process.exit(1);
`
  );
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Idempotent checkout');

  const world = await open({
    name: 'bogus-closed',
    repo,
    probe: () => ({
      verdict: 'refuted',
      report: 'Checkout already deduplicates repeated order IDs via the seen Set.',
      discriminatingCommand: 'node verify-orders.mjs',
      // Planted fault removes the deduplication guard so verify-orders.mjs MUST fail.
      plantedFaultCommand: `printf "export function placeOrder(){ return 'created'; }\\n" > checkout.js`,
      reopenIf: 'checkout.js changes idempotency handling',
    }),
  });
  t.after(world.close);

  const started = await world.send({
    action: 'build',
    promise: 'Fix duplicate orders bug in checkout.js',
    limit: 30,
    flow: 'autonomous-solve',
  });
  assert.equal(started.status, 200);

  const closed = await world.until('refuted closure with proof', (now) => now.status === 'refuted');
  assert.equal(closed.asks, 0, 'zero owner questions or approval gates');
  assert.equal(closed.whole.state, 'refuted');
  assert.equal(closed.whole.resolution, 'refuted');
  assert.equal(closed.whole.positiveControl, 'caught');
  assert.equal(closed.whole.reopenIf, 'checkout.js changes idempotency handling');
  assert.equal(world.of('work').length, 0, 'zero wasted build turns');
  assert.equal(world.of('split').length, 0, 'never decomposed a bogus problem');

  // Cannot accept a branch on a not-real closure, and main is untouched.
  assert.equal((await world.send({ action: 'accept' })).status, 409);
  assert.equal(git(repo, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
});

test('positive-control safety blocks refuted verdict when the check misses the planted fault', async (t) => {
  const repo = makeProject('bogus-unsafe-check');
  const world = await open({
    name: 'bogus-unsafe-check',
    repo,
    probe: ({ n }) =>
      n === 1
        ? {
            verdict: 'refuted',
            report: 'Claiming bug is gone using a broken trivial check.',
            // Broken check always exits 0 even after planting a fault!
            discriminatingCommand: 'true',
            plantedFaultCommand: 'echo broken > README.md',
            reopenIf: 'never',
          }
        : {
            verdict: 'inconclusive',
            report: 'Still cannot reproduce without external logs.',
          },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Fix intermittent race condition',
    limit: 20,
    flow: 'autonomous-solve',
  });

  // Two inconclusive probes trigger the Hard Gate #2 (`unsure`) rather than falsely closing as refuted!
  const gated = await world.until('escalated as unsure rather than falsely refuted', (now) => now.asks === 1);
  assert.notEqual(gated.status, 'refuted', 'never falsely dismissed');
  assert.equal(gated.whole.question?.kind, 'unsure');
  const probedEvents = world.log().filter((e) => e.t === 'probed');
  assert.equal(probedEvents[0]?.t === 'probed' && probedEvents[0].positiveControl, 'missed');
});

test('refuted finding prunes dependent build, preserves unrelated work, and pivots autonomously', async (t) => {
  const repo = makeProject('belief-pivot');
  writeFileSync(join(repo, 'form.txt'), 'valid-form\n');
  writeFileSync(join(repo, 'worker.txt'), 'slow-batch\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Initial app');

  const world = await open({
    name: 'belief-pivot',
    repo,
    // Root probe confirms onboarding issue is real, so we decompose.
    probe: ({ title }) => {
      if (title === 'Conference') {
        return { verdict: 'verified', report: 'Onboarding delay confirmed; testing form vs worker.' };
      }
      // Child finding H1 ("Form broken") is REFUTED with positive control!
      return {
        verdict: 'refuted',
        report: '98% of users submit form.txt cleanly; form is not broken.',
        discriminatingCommand: 'grep -q valid-form form.txt',
        plantedFaultCommand: 'printf "broken\\n" > form.txt',
        reopenIf: 'form.txt validation changes',
      };
    },
    split: ({ n }) =>
      n === 1
        ? {
            question: null,
            summary: 'Audit telemetry while testing form hypothesis before rebuilding form.',
            keep: [],
            parts: [
              {
                id: 'telemetry',
                title: 'Telemetry',
                promise: 'Write funnel latency audit to telemetry/report.txt.',
                needs: [],
                paths: ['telemetry/'],
                checks: [{ text: 'Telemetry report exists.', command: 'test -s telemetry/report.txt' }],
              },
              {
                id: 'h-form',
                title: 'Form Hypothesis',
                kind: 'finding',
                promise: 'Verify whether signup form blocks submission.',
                needs: [],
                paths: [],
                checks: [{ text: 'Form premise settled.', command: null }],
              },
              {
                id: 'rebuild-form',
                title: 'Rebuild Form',
                promise: 'Rewrite form.txt validation.',
                needs: ['h-form'],
                paths: ['form.txt'],
                checks: [{ text: 'Form updated.', command: 'test -s form.txt' }],
              },
            ],
            fits: [
              {
                text: 'Telemetry and fix align.',
                command: 'test -s telemetry/report.txt',
                between: ['telemetry', 'rebuild-form'],
              },
            ],
          }
        : {
            // Pivot split keeps `telemetry` untouched and replaces pruned `rebuild-form` with `fix-worker`!
            question: null,
            summary: 'Keep telemetry audit and fix worker queue starvation instead.',
            keep: ['telemetry'],
            parts: [
              {
                id: 'fix-worker',
                title: 'Fix Worker',
                promise: 'Switch worker.txt to immediate dispatch.',
                needs: ['telemetry'],
                paths: ['worker.txt'],
                checks: [{ text: 'Worker uses immediate dispatch.', command: 'grep -q immediate worker.txt' }],
              },
            ],
            fits: [
              {
                text: 'Telemetry and worker fix align.',
                command: 'test -s telemetry/report.txt && grep -q immediate worker.txt',
                between: ['telemetry', 'fix-worker'],
              },
            ],
          },
    build: (call, write) => {
      if (call.title === 'Telemetry') write('telemetry/report.txt', 'invite-worker-p95=45m\n');
      else if (call.title === 'Fix Worker') write('worker.txt', 'immediate-dispatch\n');
      else if (call.title === 'Rebuild Form') write('form.txt', 'SHOULD-NEVER-RUN\n');
      return `${call.title} complete.`;
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Fix broken onboarding',
    limit: 50,
    flow: 'autonomous-solve',
  });

  const done = await world.until('autonomous pivot finished without waking owner', (now) => now.status === 'ready');
  assert.equal(world.of('work', 'Rebuild Form').length, 0, 'dependent build on refuted premise was pruned');
  assert.equal(world.of('work', 'Telemetry').length, 1, 'unrelated finished sibling was preserved across pivot');
  assert.equal(world.of('work', 'Fix Worker').length, 1, 'pivoted worker fix ran and passed');
  assert.equal(done.pivots?.length, 1, 'recorded What Changed Our Mind pivot');
  assert.match(done.pivots![0].reason, /Form Hypothesis/);
  assert.equal(world.log().filter((e) => e.t === 'ask').length, 0, 'zero mid-run owner prompts');

  // Verify GoalGraph strangler-fig projection endpoint
  const graphRes = await world.app.inject({ url: `/api/goals/${world.goal.id}/claims/graph` });
  assert.equal(graphRes.statusCode, 200);
  const { graph } = graphRes.json() as { graph: GoalGraph };
  assert.equal(graph.decisions.length, 1);
  assert.equal(graph.actions.some((a) => a.id === 'fix-worker'), true);

  const accepted = await world.send({ action: 'accept' });
  assert.equal(accepted.status, 200);
  const branch = accepted.body.result!.branch!;
  assert.equal(git(repo, 'show', branch + ':form.txt'), 'valid-form');
  assert.equal(git(repo, 'show', branch + ':worker.txt'), 'immediate-dispatch');
});

test('quantitative hill-climb enforces must-pass guardrails across parallel fanout candidates', async (t) => {
  // Unit-check pure measure & guardrail evaluator + ANSI escape stripping first
  assert.equal(parseMeasuredValue('\x1B[33m69\x1B[39m\n'), 69);
  assert.equal(parseMeasuredValue('metric: \x1B[32m91.5\x1B[0m\n'), 91.5);
  assert.equal(parseMeasuredValue('log line 1\n{"value": 72.25}\n'), 72.25);
  const prec = { id: 'prec', metric: 'Precision', command: 'echo 70', baseline: 52, direction: 'higher' as const, minDelta: 15 };
  const recGuard = { id: 'rec', metric: 'Recall', command: 'echo 88', direction: 'higher' as const, target: 90, guardrail: true };
  assert.equal(evaluateMeasure(prec, '{"value": 70}', 0).status, 'pass');
  assert.equal(evaluateMeasure(recGuard, '88.0', 0).status, 'fail');

  const repo = makeProject('hill-climb');
  writeFileSync(join(repo, 'metrics.json'), JSON.stringify({ precision: 52, recall: 92 }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Baseline metrics');

  const world = await open({
    name: 'hill-climb',
    repo,
    build: (call, write) => {
      // Candidate 1 over-optimizes precision (78%) while breaking the ≥90% recall guardrail (85%).
      // Candidate 2 hits +17pp precision (69%) while preserving 91.5% recall!
      const isFirstLens = call.prompt.includes('First principles:');
      const next = isFirstLens ? { precision: 78, recall: 85 } : { precision: 69, recall: 91.5 };
      write('metrics.json', JSON.stringify(next) + '\n');
      return isFirstLens ? 'Aggressive cutoff' : 'Scoped ranker preserving recall';
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Improve memory precision by at least +15pp without dropping recall below 90%',
    limit: 25,
    flow: 'hill-climb',
    measures: [
      {
        id: 'precision',
        metric: 'Injection precision',
        command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).precision)"`,
        baseline: 52,
        direction: 'higher',
        minDelta: 15,
      },
      {
        id: 'recall',
        metric: 'Memory recall',
        command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).recall)"`,
        baseline: 92,
        direction: 'higher',
        target: 90,
        guardrail: true,
      },
    ],
  });

  const done = await world.until('Pareto-valid candidate verified', (now) => now.status === 'ready');
  assert.equal(done.total, 0, 'elastic root completed without unnecessary split');
  assert.equal(done.whole.candidateCount, 2);
  // Candidate 2 (index 1, second vendor in roster) won; verifier MUST be a distinct vendor (not self-graded).
  assert.notEqual(done.whole.builtBy, undefined);
  assert.equal(done.whole.sameVendor, undefined, 'winning fanout candidate was checked by a different vendor');
  assert.deepEqual(
    done.whole.measureVerdicts?.map((m) => [m.measure, m.observed, m.status]),
    [
      ['precision', 69, 'pass'],
      ['recall', 91.5, 'pass'],
    ]
  );

  const accepted = await world.send({ action: 'accept' });
  assert.equal(accepted.status, 200);
  const delivered = JSON.parse(git(repo, 'show', accepted.body.result!.branch + ':metrics.json'));
  assert.deepEqual(delivered, { precision: 69, recall: 91.5 });
});

test('elastic direct execution + world-time observe() parks at zero seats and wakes on reading', async (t) => {
  const repo = makeProject('elastic-observe');
  const world = await open({
    name: 'elastic-observe',
    repo,
    build: (_call, write) => {
      write('feature.txt', 'shipped\n');
      return 'Built directly in one turn.';
    },
  });
  t.after(world.close);

  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  await world.send({
    action: 'build',
    promise: 'Ship feature.txt and observe post-release retention window',
    limit: 20,
    flow: 'direct-verify',
    checks: [{ id: 'feat', text: 'feature.txt exists', command: 'test -s feature.txt' }],
    observe: {
      source: 'reading',
      description: 'Await 500 shadow turns after rollout',
      untilAt: futureIso,
    },
  });

  // 1. Irreversible/effect root asks ONCE at Hard Gate #1 (`effect`) before entering observation/work
  const effectGate = await world.until('effect gate', (now) => now.whole.question?.kind === 'effect');
  assert.equal(effectGate.asks, 1);
  await world.send({ action: 'answer', part: 'whole', note: 'Approved shadow rollout' });

  // 2. Runs direct `work` + cross-vendor `check` (0 splits!) and parks in `observing` with 0 active seats!
  const parked = await world.until('parked in observing state', (now) => now.status === 'observing');
  assert.equal(parked.working, 0, 'zero agent seats held during observation window');
  assert.equal(world.of('split').length, 0, 'Bitter-Lesson collapse: no split needed');
  assert.deepEqual(world.parts.signals()[world.goal.id], { state: 'waiting', label: 'Observing' });

  // 3. External telemetry reading wakes the claim and settles it as verified!
  const woke = await world.send({
    action: 'observe',
    part: 'whole',
    observed: 68.4,
    pass: true,
    evidence: '500 shadow turns collected: +16.4pp precision, 0 regressions.',
  });
  assert.equal(woke.status, 200);
  assert.equal(woke.body.status, 'ready');

  const accepted = await world.send({ action: 'accept' });
  assert.equal(accepted.status, 200);
  assert.equal(git(repo, 'show', accepted.body.result!.branch + ':feature.txt'), 'shipped');
});

test('pipelineId compiles split_integrate workstreams directly into Claim parts and scheduled observe command wakes automatically', async (t) => {
  const repo = makeProject('pipeline-and-auto-wake');
  writeFileSync(join(repo, 'api.txt'), 'v1\n');
  writeFileSync(join(repo, 'ui.txt'), 'v1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed api and ui');

  const splitPreset = buildPipelinePreset({
    pattern: 'split_integrate',
    objective: 'Upgrade api.txt and ui.txt to v2',
    checkCommands: ['grep -q v2 api.txt && grep -q v2 ui.txt'],
  });
  // Scope the two parallel workstreams to disjoint files
  const workStage = splitPreset.stages.find((s) => s.kind === 'work')!;
  workStage.tasks = [
    { ...workStage.tasks[0], label: 'API module', instruction: 'Write v2 to api.txt', allowedPaths: ['api.txt'] },
    { ...workStage.tasks[1], label: 'UI module', instruction: 'Write v2 to ui.txt', allowedPaths: ['ui.txt'] },
  ];

  const { DatabaseSync } = await import('node:sqlite');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { initialAgents } = await import('@rodeo/protocol');

  const sql = new DatabaseSync(join(home, 'pipe-claim.db'));
  const goal = { id: 'goal-pipe', projectId: 'p', title: 'Pipeline Migration', status: 'active' } as Goal;
  const pipeline = {
    id: 'pipe-split-1',
    title: 'Split API & UI',
    objective: 'Upgrade api.txt and ui.txt to v2',
    pattern: 'split_integrate',
    criteria: splitPreset.criteria,
    checkCommands: ['grep -q v2 api.txt && grep -q v2 ui.txt'],
    stages: splitPreset.stages,
  } as unknown as Pipeline;

  const db = {
    db: sql,
    getGoal: (id: string) => (id === goal.id ? goal : undefined),
    getProject: () => ({ primaryRepo: repo }),
    getPipeline: (id: string) => (id === pipeline.id ? pipeline : undefined),
    versions: { agents: () => initialAgents },
  };

  let splitCalls = 0;
  const app = Fastify();
  const parts = registerGoalParts(app, db as never, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex', 'agy'],
      taken: () => false,
      async ask(_agent, { action, schema, prompt }) {
        if (action === 'split') splitCalls++;
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { prompt, dir }) {
        if (prompt.includes('API module')) writeFileSync(join(dir, 'api.txt'), 'v2\n');
        else if (prompt.includes('UI module')) writeFileSync(join(dir, 'ui.txt'), 'v2\n');
        return 'Updated assigned module to v2.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    sql.close();
  });

  // Schedule an immediate past `untilAt` observation command to verify automatic wakeup + command verification!
  const pastIso = new Date(Date.now() - 1000).toISOString();
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goal.id}/parts`,
    payload: {
      action: 'build',
      promise: 'Upgrade api and ui',
      limit: 25,
      pipelineId: pipeline.id,
      observe: {
        source: 'command',
        description: 'Post-merge smoke probe passes',
        untilAt: pastIso,
        command: 'grep -q v2 api.txt && grep -q v2 ui.txt',
      },
    } satisfies GoalPartsCommand,
  });
  assert.equal(startRes.statusCode, 200);

  // Approve the initial external effect gate (testing `pass: true` from UI does NOT skip build/check)
  let view!: GoalPartsView;
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goal.id}/parts` })).json();
    if (view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.whole.question?.kind, 'effect');
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goal.id}/parts`,
    payload: { action: 'answer', part: 'whole', pass: true, note: 'Approved' } satisfies GoalPartsCommand,
  });

  // Wait for parallel workstreams -> join -> check -> observing -> auto-wake -> observe-cmd check -> ready!
  for (let i = 0; i < 400; i++) {
    parts.runner.tick();
    view = (await app.inject({ url: `/api/goals/${goal.id}/parts` })).json();
    if (view.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(view.status, 'ready');
  assert.equal(splitCalls, 0, 'pre-compiled pipeline workstreams needed zero LLM split turns');
  assert.equal(view.parts.length, 2);
  assert.equal(view.whole.checks.some((c) => c.id === 'observe-cmd'), true, 'scheduled observe command was verified on wakeup');
});

test('overlapping sibling files reconcile via integrate turn, and real RodeoDb captures zero-click lessons + Flow stats', async (t) => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CODEX_HOME = join(home, 'no-codex-mem');
  process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');

  const repo = makeProject('integrate-and-memory');
  writeFileSync(join(repo, 'shared.ts'), 'export const v = 0;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Shared file');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const nowIso = new Date().toISOString();
  const goalId = 'goal-int-mem';
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Shared API Upgrade',
    brief: 'Upgrade shared.ts across client and server',
    status: 'active',
    metricLabel: '',
    baselineValue: '',
    currentValue: '',
    targetValue: '',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    ledger: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  } as Goal);

  // Verify Pipeline -> Claim compiler on compare & split_integrate presets
  const preset = buildPipelinePreset({
    pattern: 'compare',
    objective: 'Optimize parser throughput',
    checkCommands: ['npm test'],
  });
  const compiled = compilePipelineToClaim({
    title: 'Compare parsers',
    objective: 'Optimize parser throughput',
    pattern: 'compare',
    criteria: preset.criteria,
    checkCommands: ['npm test'],
    stages: preset.stages,
  } as Pipeline);
  assert.equal(compiled.flow.key, 'compete-select');
  assert.equal(compiled.flow.candidates, 3);

  let recalledInLaterRun = '';
  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex', 'agy'],
      taken: () => false,
      async ask(_agent, { action, schema, prompt }) {
        if (action === 'split') {
          recalledInLaterRun = prompt;
          return schema.parse({
            question: null,
            summary: 'Both parts touch shared.ts and combine via integrate.',
            reduceMode: 'integrate',
            keep: [],
            parts: [
              {
                id: 'server-api',
                title: 'Server API',
                promise: 'Export serverVersion from shared.ts.',
                needs: [],
                paths: ['shared.ts'],
                checks: [{ text: 'Has serverVersion', command: 'grep -q serverVersion shared.ts' }],
              },
              {
                id: 'client-api',
                title: 'Client API',
                promise: 'Export clientVersion from shared.ts.',
                needs: [],
                paths: ['shared.ts'],
                checks: [{ text: 'Has clientVersion', command: 'grep -q clientVersion shared.ts' }],
              },
            ],
            fits: [
              {
                text: 'Both exports coexist in shared.ts.',
                command: 'grep -q serverVersion shared.ts && grep -q clientVersion shared.ts',
                between: ['server-api', 'client-api'],
              },
            ],
          });
        }
        if (action === 'split review') return schema.parse({ ok: true, findings: 'Overlap handled by integrate.' });
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { prompt, dir }) {
        if (prompt.includes('Integrate parallel child workstreams')) {
          writeFileSync(join(dir, 'shared.ts'), 'export const serverVersion = 2;\nexport const clientVersion = 2;\n');
          return 'Integrated both exports cleanly.';
        }
        if (prompt.includes('Server API')) {
          writeFileSync(join(dir, 'shared.ts'), 'export const serverVersion = 2;\n');
          return 'Added serverVersion.';
        }
        writeFileSync(join(dir, 'shared.ts'), 'export const clientVersion = 2;\n');
        return 'Added clientVersion.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  // Seed a project lesson via owner check change after launch to verify zero-click capture + recall
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Upgrade shared.ts exports for server and client',
      limit: 30,
      flow: 'cherny-flow',
    } satisfies GoalPartsCommand,
  });
  assert.equal(startRes.statusCode, 200);

  let finalView!: GoalPartsView;
  for (let i = 0; i < 400; i++) {
    const r = await app.inject({ url: `/api/goals/${goalId}/parts` });
    finalView = r.json();
    if (finalView.status === 'ready') break;
    await new Promise((res) => setTimeout(res, 15));
  }
  assert.equal(finalView.status, 'ready');

  // Owner adds a permanent check -> zero-click captured into project Memory!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'change',
      part: 'whole',
      check: 'Shared API exports must retain numeric version constants.',
    } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 400; i++) {
    const r = await app.inject({ url: `/api/goals/${goalId}/parts` });
    finalView = r.json();
    if (finalView.status === 'ready') break;
    await new Promise((res) => setTimeout(res, 15));
  }
  assert.equal(finalView.status, 'ready');
  assert.ok((finalView.lessonsCaptured?.length ?? 0) >= 1, 'owner check captured into project Memory');

  const memories = db.memories.list({ role: 'owner', projectId });
  assert.ok(memories.some((m) => m.collection === 'claim-lessons' && m.text.includes('numeric version constants')));
  const recalled = parts.memory.recallForClaim(projectId, 'Shared API exports version');
  assert.match(recalled ?? '', /numeric version constants/);
  assert.ok(recalledInLaterRun.length > 0);

  const track = parts.memory.listFlowTrackRecords(projectId);
  assert.equal(track.length, 1);
  assert.equal(track[0].flowKey, 'cherny-flow');
  assert.equal(track[0].verified, 1);

  const acceptRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'accept' } satisfies GoalPartsCommand,
  });
  assert.equal(acceptRes.statusCode, 200);
  const branch = acceptRes.json().result.branch as string;
  assert.equal(
    git(repo, 'show', branch + ':shared.ts'),
    'export const serverVersion = 2;\nexport const clientVersion = 2;'
  );
});

test('randomized autonomous Claim DAG fuzzer: 300 seeds with findings, refutations, pivots, observations, and restarts', () => {
  function rng(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  let refutedCount = 0;
  let pivotCount = 0;
  let observedCount = 0;

  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed);
    const rules = { tries: 2, depth: 2, keep: 0.25 };
    const log: ReturnType<typeof stamp>[] = [];
    let build = replay([]);
    let used = 0;
    const costs = new Map<string, number>();
    let seq = 0;

    const add = (e: NewEvent) => {
      const s = stamp(e, '2026-12-26T00:00:00.000Z');
      log.push(s);
      const ok = apply(build, s);
      if (ok) {
        if (e.t === 'start') {
          costs.set(e.turn, e.cost);
          used += e.cost;
        }
        if (e.t === 'judged' || e.t === 'lost' || e.t === 'probed' || e.t === 'made') {
          used -= Math.min(e.refund ?? 0, costs.get(e.turn) ?? 0);
        }
      }
      // Check core conservation & soundness invariants after every single event!
      const root = partOf(build, 'whole');
      assert.equal(total(build, root), used, `seed ${seed}: turn accounting drift`);
      for (const p of build.parts.values()) {
        assert.ok(total(build, p) <= p.limit, `seed ${seed}: ${p.id} exceeded limit`);
        assert.ok(free(build, p) >= 0, `seed ${seed}: ${p.id} negative free turns`);
        if (isPruned(build, p)) assert.equal(p.turn, undefined, `seed ${seed}: pruned node still running`);
      }
      return ok;
    };

    const flow = r() < 0.5 ? 'autonomous-solve' : 'direct-verify';
    add({ t: 'goal', id: 'whole', title: 'Goal', promise: 'Solve it', limit: 120, flow });

    for (let step = 0; step < 220 && !settled(build, 'whole'); step++) {
      // Random crash & replay
      if (r() < 0.04) {
        build = replay(log);
        for (const p of [...build.parts.values()]) {
          if (p.turn) add({ t: 'lost', part: p.id, turn: p.turn.id, why: 'restart', refund: p.turn.cost });
        }
      }

      // Wake observing claims
      for (const p of [...build.parts.values()]) {
        if (p.state === 'observing' && r() < 0.5) {
          observedCount++;
          add({ t: 'woke', part: p.id, pass: r() < 0.85, evidence: 'Window observed' });
        }
      }

      for (let d = due(build, rules); d; d = due(build, rules)) {
        if ('split' in d) add({ t: 'split', part: d.split });
        else if ('pivot' in d) {
          pivotCount++;
          add({ t: 'pivoted', part: d.pivot, reason: d.reason, refutedPartId: d.refutedPartId });
        } else {
          add({ t: 'ask', part: d.ask, question: { kind: d.kind, text: '?' } });
        }
      }

      for (const p of [...build.parts.values()]) {
        if (p.question) {
          add({ t: 'answer', part: p.id, note: 'Go', turns: 20, pass: p.question.kind !== 'plan' && r() < 0.4 });
        }
      }

      const todos = ready(build, rules);
      for (const todo of todos.slice(0, 2)) {
        const c = todo.kind === 'join' ? 0 : 1;
        const pay = afford(build, todo.part, c);
        if (!pay) continue;
        for (const pe of pay) add(pe);
        const turn = 't' + seq++;
        add({ t: 'start', part: todo.part, turn, kind: todo.kind, cost: c, agent: 'claude' });
      }

      const running = [...build.parts.values()].filter((p) => p.turn);
      if (!running.length) continue;
      const picked = running[Math.floor(r() * running.length)];
      const turn = picked.turn!;

      if (turn.kind === 'probe') {
        const roll = r();
        if (roll < 0.2) {
          refutedCount++;
          add({
            t: 'probed',
            part: picked.id,
            turn: turn.id,
            verdict: 'refuted',
            output: 'o' + turn.id,
            commit: 'k' + turn.id,
            report: 'Not real',
            verdicts: [],
            positiveControl: r() < 0.8 ? 'caught' : 'missed',
          });
        } else if (roll < 0.35 && picked.id === 'whole') {
          add({
            t: 'probed',
            part: picked.id,
            turn: turn.id,
            verdict: 'reframed',
            output: 'o' + turn.id,
            commit: 'k' + turn.id,
            report: 'Reframed target',
            verdicts: [],
            reframedPromise: 'Solve actual bottleneck ' + seq,
          });
        } else {
          add({
            t: 'probed',
            part: picked.id,
            turn: turn.id,
            verdict: 'verified',
            output: 'o' + turn.id,
            commit: 'k' + turn.id,
            report: 'Real',
            verdicts: [],
          });
        }
      } else if (turn.kind === 'split') {
        const candidatesToKeep = picked.children
          .map((id) => partOf(build, id))
          .filter((c) => c.state === 'done' && !isPruned(build, c) && r() < 0.7);
        const keptIds = new Set(candidatesToKeep.map((c) => c.id));
        const kept = candidatesToKeep.filter((c) => c.needs.every((n) => keptIds.has(n)));
        const hId = `${picked.id}-h${seq++}`;
        const aId = `${picked.id}-a${seq++}`;
        const bId = `${picked.id}-b${seq++}`;
        const useFinding = r() < 0.45 && depthOf(build, picked.id) === 0;
        const fresh = useFinding
          ? [
              {
                id: hId,
                title: hId,
                kind: 'finding' as const,
                promise: 'Test premise',
                needs: [],
                paths: [],
                checks: [{ id: 'ch-' + hId, text: 'Checked' }],
              },
              {
                id: aId,
                title: aId,
                promise: 'Build A',
                needs: [hId],
                paths: [aId],
                checks: [{ id: 'ch-' + aId, text: 'Works' }],
              },
              ...(r() < 0.6
                ? [
                    {
                      id: bId,
                      title: bId,
                      promise: 'Build B',
                      needs: [],
                      paths: [bId],
                      checks: [{ id: 'ch-' + bId, text: 'Works' }],
                    },
                  ]
                : []),
            ]
          : [
              {
                id: aId,
                title: aId,
                promise: 'Build A',
                needs: [],
                paths: [aId],
                checks: [{ id: 'ch-' + aId, text: 'Works' }],
              },
              {
                id: bId,
                title: bId,
                promise: 'Build B',
                needs: [aId],
                paths: [bId],
                checks: [{ id: 'ch-' + bId, text: 'Works' }],
                ...(r() < 0.15 ? { observe: { source: 'reading' as const, description: 'Shadow window' } } : {}),
              },
            ];
        add({
          t: 'planned',
          part: picked.id,
          turn: turn.id,
          keep: undefined as never,
          parts: [...kept.map(({ id, title, kind, promise, needs, paths, checks }) => ({ id, title, kind, promise, needs, paths, checks })), ...fresh],
          fits: [{ id: 'fit-' + seq, text: 'Fits' }],
          summary: '',
        });
      } else if (turn.kind === 'review') {
        add({ t: 'reviewed', part: picked.id, turn: turn.id, pass: r() < 0.85, findings: 'OK' });
      } else if (turn.kind === 'work' || turn.kind === 'join' || turn.kind === 'integrate') {
        add({ t: 'made', part: picked.id, turn: turn.id, output: 'o' + turn.id, commit: 'k' + turn.id, report: '' });
      } else if (turn.kind === 'check') {
        const pass = r() < 0.8;
        add({
          t: 'judged',
          part: picked.id,
          turn: turn.id,
          pass,
          verdicts: picked.checks.map((c) => ({ check: c.id, status: pass ? 'pass' : 'fail', evidence: 'ev', by: 'codex' })),
        });
      }

      // Replay equivalence check
      assert.equal(
        JSON.stringify([...replay(log).parts.entries()]),
        JSON.stringify([...build.parts.entries()]),
        `seed ${seed}: replay divergence`
      );
    }
  }

  assert.ok(refutedCount > 0, 'exercised refutations');
  assert.ok(pivotCount > 0, 'exercised autonomous pivots');
  assert.ok(observedCount > 0, 'exercised world-time observe wakeups');
});

test('multi-cycle Goal lifecycle: syncs Hard Gates to Inbox, wakes observing Claims from Goal measurements, updates Goal metrics/ledger, serves diffs + Studio worktree, and archives past cycles', async (t) => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CODEX_HOME = join(home, 'no-codex-cycle');
  process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { registerGoalRoutes } = await import('../src/goals/routes.js');

  const repo = makeProject('multi-cycle-goal');
  writeFileSync(join(repo, 'latency.txt'), '420\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Baseline latency');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const nowIso = new Date().toISOString();
  const goalId = 'goal-multi-cycle';
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Cut Onboarding Latency',
    brief: 'Bring latency below 250ms',
    status: 'active',
    metricLabel: 'Latency',
    baselineValue: '420',
    currentValue: '420',
    targetValue: '250',
    direction: 'lower',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    ledger: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  } as Goal);

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex', 'agy'],
      taken: () => false,
      async ask(_agent, { schema, prompt }) {
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { prompt, dir }) {
        const targetVal = prompt.includes('Cycle 2') ? '180' : '220';
        writeFileSync(join(dir, 'latency.txt'), targetVal + '\n');
        writeFileSync(join(dir, 'report.PDF'), '%PDF-1.7\n\0ÿ');
        writeFileSync(join(dir, 'wrong.pdf'), '<html>');
        writeFileSync(join(dir, 'plot.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
        return `Reduced latency to ${targetVal}ms.`;
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  registerGoalRoutes(
    app,
    db,
    () => {},
    (id) => parts.remove(id, true),
    (id, measurements, source) => {
      parts.onGoalMeasurement(id, measurements, source);
    }
  );
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  // Launch Cycle 1 with an observation window + quantitative target
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const launch1 = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Cycle 1: cache session lookup and verify post-rollout latency',
      limit: 20,
      flow: 'direct-verify',
      measures: [
        {
          id: 'lat',
          metric: 'Latency',
          command: 'cat latency.txt',
          baseline: 420,
          direction: 'lower',
          target: 250,
        },
      ],
      observe: {
        source: 'reading',
        description: 'Observe production p95 latency after rollout',
        untilAt: futureIso,
      },
    } satisfies GoalPartsCommand,
  });
  assert.equal(launch1.statusCode, 200);

  // 1. Verify Hard Gate #1 (`effect`) surfaces an `open_goal` Inbox item!
  let view!: GoalPartsView;
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.whole.question?.kind, 'effect');
  const gateInbox = db.listOpenInbox().filter((item) => item.goalId === goalId);
  assert.equal(gateInbox.length, 1, 'created Hard Gate Inbox item');
  assert.equal(gateInbox[0].primaryAction, 'open_goal');
  assert.equal(gateInbox[0].categoryLabel, 'External Action Gate');

  // Approve effect gate -> Inbox gate auto-resolves while running/observing!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'answer', part: 'whole', note: 'Rollout approved' } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 300; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'observing') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(view.status, 'observing');
  assert.equal(db.listOpenInbox().filter((item) => item.goalId === goalId).length, 0, 'resolved gate inbox item while observing');

  // 2. Logging a Goal measurement via `/api/goals/:id/measurements` automatically wakes the observing Claim!
  const measureRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/measurements`,
    payload: { values: { Latency: 215 } },
  });
  assert.equal(measureRes.statusCode, 200);
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.equal(view.status, 'ready', 'measurement woke observing claim and settled target');

  // 3. Root settlement sign-off (`ready`) creates a `Goal Ready` Inbox item!
  const readyInbox = db.listOpenInbox().filter((item) => item.goalId === goalId);
  assert.equal(readyInbox.length, 1);
  assert.equal(readyInbox[0].categoryLabel, 'Goal Ready');

  // 4. Inline diff endpoint returns the changed file & unified patch
  const diffRes = await app.inject({ url: `/api/goals/${goalId}/parts/diff` });
  assert.equal(diffRes.statusCode, 200);
  assert.equal(diffRes.json().files[0].path, 'latency.txt');
  assert.match(diffRes.json().patch, /\+220/);

  const preview = (path: string, commit = diffRes.json().headCommit) =>
    app.inject({ url: `/api/goals/${goalId}/parts/diff/preview`, query: { path, commit } });
  const pdf = await preview('report.PDF');
  assert.equal(pdf.statusCode, 200, pdf.body);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.deepEqual(pdf.rawPayload, Buffer.from('%PDF-1.7\n\0ÿ'));
  assert.equal((await preview('plot.png')).headers['content-type'], 'image/png');
  assert.equal((await preview('wrong.pdf')).statusCode, 415);
  assert.equal((await preview('report.PDF', diffRes.json().baseCommit)).statusCode, 409);
  assert.equal((await preview('missing.pdf')).statusCode, 404);
  assert.equal((await preview('../report.PDF')).statusCode, 400);

  // 5. Accept Cycle 1 -> resolves Inbox, updates Goal ledger & metric readings, and opens Studio worktree!
  const accept1 = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'accept' } satisfies GoalPartsCommand,
  });
  assert.equal(accept1.statusCode, 200);
  assert.equal(db.listOpenInbox().filter((item) => item.goalId === goalId).length, 0, 'resolved Goal Ready inbox item on accept');

  const updatedGoal = db.getGoal(goalId)!;
  assert.ok(updatedGoal.ledger.length >= 1, 'appended accepted Claim cycle to Goal ledger');
  assert.equal(updatedGoal.currentValue, '215');

  const studioRes = await app.inject({ method: 'POST', url: `/api/goals/${goalId}/parts/studio` });
  assert.equal(studioRes.statusCode, 200);
  const { runId, worktreePath } = studioRes.json() as { runId: string; worktreePath: string };
  assert.ok(db.getRun(runId), 'created Studio RunRecord for accepted Goal branch');
  assert.equal(readFileSync(join(worktreePath, 'latency.txt'), 'utf8').trim(), '220');

  // 6. Launching Cycle 2 auto-archives Cycle 1 into `goal_part_runs` without data loss!
  const launch2 = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Cycle 2: push latency down to 180ms',
      limit: 20,
      flow: 'direct-verify',
    } satisfies GoalPartsCommand,
  });
  assert.equal(launch2.statusCode, 200);
  const cycle2View = launch2.json() as GoalPartsView;
  assert.equal(cycle2View.pastRuns?.length, 1, 'Cycle 1 archived into pastRuns');
  const archivedId = cycle2View.pastRuns![0].id;

  const archivedViewRes = await app.inject({ url: `/api/goals/${goalId}/parts?run=${archivedId}` });
  assert.equal(archivedViewRes.statusCode, 200);
  assert.equal(archivedViewRes.json().archived, true);
  assert.match(archivedViewRes.json().promise, /Cycle 1/);
});

test('non-Git folder snapshot (`artifact_snapshot`) seeds existing files and recursive `maxDepth: 2` decomposes sub-claims', async (t) => {
  const nonGitDir = join(home, 'non-git-dataset');
  mkdirSync(join(nonGitDir, 'data'), { recursive: true });
  writeFileSync(join(nonGitDir, 'data', 'raw.csv'), 'id,amount\n1,100\n2,250\n');

  const { DatabaseSync } = await import('node:sqlite');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { initialAgents } = await import('@rodeo/protocol');

  const sql = new DatabaseSync(join(home, 'nongit-recursive.db'));
  const goal = { id: 'goal-nongit', projectId: 'p-nongit', title: 'Audit Dataset', status: 'active' } as Goal;
  const db = {
    db: sql,
    getGoal: (id: string) => (id === goal.id ? goal : undefined),
    getProject: () => ({ primaryRepo: nonGitDir }),
    versions: { agents: () => initialAgents },
  };

  let subTries = 0;
  const app = Fastify();
  registerGoalParts(app, db as never, new GitService(), () => {}, {
    rules: { tries: 1, depth: 2, keep: 0.2 },
    agents: {
      connected: () => ['claude', 'codex', 'agy'],
      taken: () => false,
      async ask(_agent, { action, schema, prompt }) {
        if (action === 'split') {
          if (prompt.includes('What has to be delivered:\nReconcile')) {
            // Depth-2 sub-split inside `reports/`!
            return schema.parse({
              question: null,
              summary: 'Split reconciliation into totals and summary.',
              keep: [],
              parts: [
                {
                  id: 'totals',
                  title: 'Totals',
                  promise: 'Sum data/raw.csv into reports/totals.txt.',
                  needs: [],
                  paths: ['reports/totals.txt'],
                  checks: [{ text: 'Has 350', command: 'grep -q 350 reports/totals.txt' }],
                },
                {
                  id: 'digest',
                  title: 'Digest',
                  promise: 'Write executive summary to reports/digest.md.',
                  needs: ['totals'],
                  paths: ['reports/digest.md'],
                  checks: [{ text: 'Digest exists', command: 'test -s reports/digest.md' }],
                },
              ],
              fits: [
                {
                  text: 'Totals and digest agree.',
                  command: 'grep -q 350 reports/totals.txt && grep -q 350 reports/digest.md',
                  between: ['totals', 'digest'],
                },
              ],
            });
          }
          return schema.parse({
            question: null,
            summary: 'Validate raw CSV and produce reconciliation reports.',
            keep: [],
            parts: [
              {
                id: 'validate',
                title: 'Validate CSV',
                kind: 'finding',
                promise: 'Confirm data/raw.csv has 2 rows totaling 350.',
                needs: [],
                paths: [],
                checks: [{ text: 'raw.csv present', command: 'grep -q 250 data/raw.csv' }],
              },
              {
                id: 'reconcile',
                title: 'Reconcile',
                promise: 'Produce reports/totals.txt and reports/digest.md.',
                needs: ['validate'],
                paths: ['reports/'],
                checks: [{ text: 'Reports complete', command: 'test -s reports/totals.txt && test -s reports/digest.md' }],
              },
            ],
            fits: [
              {
                text: 'Validated dataset matches reports.',
                command: 'grep -q 350 reports/digest.md',
                between: ['validate', 'reconcile'],
              },
            ],
          });
        }
        if (action === 'split review') return schema.parse({ ok: true, findings: 'Clean split.' });
        if (action === 'probe') {
          return schema.parse({ verdict: 'verified', report: 'Confirmed raw.csv rows sum to 350.' });
        }
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { prompt, dir }) {
        // Verify existing non-Git file was snapshotted into the agent workspace!
        const csv = readFileSync(join(dir, 'data', 'raw.csv'), 'utf8');
        assert.match(csv, /2,250/);
        if (prompt.includes('Your part has to deliver:\nReconcile\n')) {
          subTries++;
          // Leave reports incomplete on first direct attempt so `reconcile` auto-expands into depth-2 sub-claims!
          return 'Needs sub-decomposition.';
        }
        mkdirSync(join(dir, 'reports'), { recursive: true });
        if (prompt.includes('Your part has to deliver:\nTotals\n')) {
          writeFileSync(join(dir, 'reports', 'totals.txt'), 'total=350\n');
        } else if (prompt.includes('Your part has to deliver:\nDigest\n')) {
          writeFileSync(join(dir, 'reports', 'digest.md'), '# Digest\nVerified total: 350\n');
        }
        return 'Built report artifact.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    sql.close();
  });

  const startRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goal.id}/parts`,
    payload: {
      action: 'build',
      promise: 'Audit data/raw.csv and write reconciliation reports',
      limit: 40,
      flow: 'cherny-flow',
      maxDepth: 2,
    } satisfies GoalPartsCommand,
  });
  assert.equal(startRes.statusCode, 200);

  let view!: GoalPartsView;
  for (let i = 0; i < 400; i++) {
    view = (await app.inject({ url: `/api/goals/${goal.id}/parts` })).json();
    if (view.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(view.status, 'ready');
  assert.equal(subTries, 1);
  const reconcilePart = view.parts.find((p) => p.id === 'reconcile')!;
  assert.equal(reconcilePart.children?.length, 2, 'projected depth-2 sub-claims on parent part');
  assert.deepEqual(reconcilePart.childRows, [['totals'], ['digest']]);

  const acceptRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goal.id}/parts`,
    payload: { action: 'accept' } satisfies GoalPartsCommand,
  });
  assert.equal(acceptRes.statusCode, 200);
  const deliveredFolder = acceptRes.json().result.folder as string;
  assert.equal(readFileSync(join(deliveredFolder, 'data', 'raw.csv'), 'utf8'), 'id,amount\n1,100\n2,250\n');
  assert.equal(readFileSync(join(deliveredFolder, 'reports', 'digest.md'), 'utf8'), '# Digest\nVerified total: 350\n');
});

test('unrelated and guardrail-only measurements leave observing claims waiting until the target metric arrives', async (t) => {
  const repo = makeProject('strict-measurement-match');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { registerGoalRoutes } = await import('../src/goals/routes.js');

  const db = new RodeoDb(repo, repo + '.sqlite');
  db.upsertProject({ ...db.listProjects()[0], id: 'p-strict', name: 'Strict Measure', repos: [repo], primaryRepo: repo });
  const goalId = 'goal-strict-measure';
  db.upsertGoal({
    id: goalId,
    projectId: 'p-strict',
    title: 'Cut p95 Latency',
    brief: 'Lower p95 latency under 250ms.',
    metricLabel: 'Latency',
    baselineValue: '420',
    currentValue: '420',
    targetValue: '250',
    direction: 'lower',
    progressPct: 0,
    trendPoints: [420],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex'],
      taken: () => false,
      async ask(_agent, { schema, prompt }) {
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { dir }) {
        writeFileSync(join(dir, 'metrics.json'), JSON.stringify({ errors: 0, latency: 210 }) + '\n');
        return 'Optimized query cache.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  registerGoalRoutes(
    app,
    db,
    () => {},
    (id) => parts.remove(id, true),
    (id, measurements, source) => {
      parts.onGoalMeasurement(id, measurements, source);
    }
  );
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Cache hot lookups and verify live p95 latency',
      limit: 20,
      flow: 'direct-verify',
      measures: [
        {
          id: 'err-guard',
          metric: 'Error count',
          command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).errors)"`,
          direction: 'lower',
          target: 0,
          guardrail: true,
        },
        {
          id: 'lat-target',
          metric: 'Latency',
          command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).latency)"`,
          baseline: 420,
          direction: 'lower',
          target: 250,
        },
      ],
      observe: {
        source: 'reading',
        description: 'Await live p95 Latency reading',
        untilAt: futureIso,
      },
    } satisfies GoalPartsCommand,
  });

  let view!: GoalPartsView;
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'answer', part: 'whole', note: 'Approved' } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'observing') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.status, 'observing');

  // 1. Unrelated metric and guardrail metric (`Error count = 0`, listed first!) must NOT wake or pass Latency!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/measurements`,
    payload: { values: { 'GitHub stars': 5, 'Error count': 0 } },
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.equal(view.status, 'observing', 'unrelated and guardrail readings left goal waiting');

  // 2. Matching target metric (`Latency = 205`) wakes and completes the claim!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/measurements`,
    payload: { values: { Latency: 205 } },
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.equal(view.status, 'ready');
});

test('a claim that watches a routine wakes on the next result of a command in its goal', async (t) => {
  const repo = makeProject('routine-observe');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const db = new RodeoDb(repo);
  db.upsertProject({ ...db.listProjects()[0], id: 'p-routine', name: 'Routine', repos: [repo], primaryRepo: repo });
  const now = () => new Date().toISOString();
  const goalId = 'goal-routine';
  db.upsertGoal({
    id: goalId, projectId: 'p-routine', title: 'Faster pages', brief: 'Faster pages.', metricLabel: '',
    baselineValue: '', currentValue: '', targetValue: '', direction: 'lower', progressPct: 0, trendPoints: [],
    checklist: [], links: [], status: 'active', ledger: [], createdAt: now(), updatedAt: now(),
  });
  const base = db.listRoutines().find((r) => r.shape === 'command')!;
  const latency = { ...base, id: 'latency', projectId: 'p-routine', goalId, targetRepo: repo };
  db.upsertRoutine(latency);
  db.upsertRoutine({ ...latency, id: 'elsewhere', goalId: undefined });
  const save = (routineId: string, createdAt = now()) =>
    db.saveReading({ id: routineId + createdAt, routineId, summary: 'p95 205', measuredValue: '205', status: 'ok', createdAt });
  save('latency');

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex'],
      taken: () => false,
      ask: async (_agent, { schema, prompt }) => {
        const asked = prompt.split('Judge each of these:\n')[1].split('\n\n')[0];
        const ids = [...asked.matchAll(/^- ([\w-]+): /gm)].map((m) => m[1]);
        return schema.parse({ checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })), blame: [] });
      },
      build: async (_agent, { dir }) => {
        writeFileSync(join(dir, 'cache.txt'), 'on');
        return 'Cached.';
      },
      run: async (_dir, commands) => commands.map(() => ({ status: 'pass', output: '', exitCode: 0, setup: false })),
    },
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });
  const url = `/api/goals/${goalId}/parts`;
  const send = (payload: GoalPartsCommand) => app.inject({ method: 'POST', url, payload });
  const view = async (): Promise<GoalPartsView> => (await app.inject({ url })).json();
  async function until(done: (now: GoalPartsView) => boolean) {
    for (let i = 0; i < 300; i++) {
      if (done(await view())) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail('stuck in ' + (await view()).status);
  }
  await send({
    action: 'build', promise: 'Cache hot pages', limit: 20, flow: 'direct-verify',
    observe: { source: 'routine', description: 'The next latency reading', untilAt: new Date(Date.now() + 3600_000).toISOString() },
  });
  await until((v) => v.whole.question?.kind === 'effect');
  await send({ action: 'answer', part: 'whole', note: 'Approved' });
  await until((v) => v.status === 'observing');
  save('elsewhere', new Date(Date.now() + 5).toISOString());
  parts.runner.tick();
  assert.equal((await view()).status, 'observing', 'an older result and other routines do not count');
  save('latency', new Date(Date.now() + 5).toISOString());
  parts.runner.tick();
  assert.equal((await view()).status, 'ready');
});

test('schema rejection rotates vendor & refunds budget, archives failed cycles, and carries prior goal_runs context into the next cycle', async (t) => {
  const repo = makeProject('run-history-continuity');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');

  const db = new RodeoDb(repo, repo + '.sqlite');
  db.upsertProject({ ...db.listProjects()[0], id: 'p-stars', name: 'Rodeo', repos: [repo], primaryRepo: repo });
  const goalId = 'goal-stars-100';
  db.upsertGoal({
    id: goalId,
    projectId: 'p-stars',
    title: 'Reach 100 GitHub Stars',
    brief: 'Get Rodeo to 100 genuine GitHub stars.',
    metricLabel: 'GitHub stars',
    baselineValue: '1',
    currentValue: '1',
    targetValue: '100',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [1],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Seed a prior `goal_runs` cycle with verified discovery evidence (like Run 1 on Dec 25).
  db.db.exec(`CREATE TABLE IF NOT EXISTS goal_runs (goal TEXT NOT NULL, id TEXT NOT NULL, started TEXT NOT NULL, problem TEXT, finished INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL, PRIMARY KEY (goal, id))`);
  db.db
    .prepare('INSERT INTO goal_runs VALUES (?, ?, ?, NULL, 1, ?)')
    .run(
      goalId,
      'run-1',
      '2026-12-25T01:25:08.932Z',
      JSON.stringify({
        diagnosis: {
          summary: 'Public repo has 1 star and null description/topics; conversion alone cannot yield 99 stars.',
          limitingFactor: 'Reachable external audience size is unmeasured.',
        },
        rankings: [
          {
            outcome: {
              detail: 'Default search for claude and codex misses Rodeo because description and topics are empty.',
            },
          },
        ],
      })
    );

  const splitAgents: string[] = [];
  const checkPrompts: string[] = [];
  const workPrompts: string[] = [];
  let failAllSplits = true;

  const app = Fastify();
  registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['codex', 'claude'],
      taken: () => false,
      async ask(agent, { action, schema, prompt }) {
        if (action === 'split') {
          splitAgents.push(agent);
          if (failAllSplits || agent === 'codex') {
            throw Error('Codex rejected the response schema supplied by Rodeo.');
          }
          return schema.parse({
            question: null,
            summary: 'Check search indexing and draft metadata.',
            keep: [],
            parts: [
              {
                id: 'indexing',
                title: 'Search Indexing',
                kind: 'finding',
                promise: 'Verify GitHub topic indexing gap.',
                needs: [],
                paths: [],
                checks: [{ text: 'Verified.', command: null }],
              },
              {
                id: 'metadata',
                title: 'Metadata Plan',
                promise: 'Write docs/metadata-experiment.md.',
                needs: ['indexing'],
                paths: ['docs/'],
                checks: [{ text: 'Plan written.', command: 'test -s docs/metadata-experiment.md' }],
              },
            ],
            fits: [{ text: 'Plan matches indexing gap.', command: null, between: ['indexing', 'metadata'] }],
          });
        }
        if (action === 'split review') return schema.parse({ ok: true, findings: 'Agreed.' });
        if (action === 'probe') return schema.parse({ verdict: 'verified', report: 'Confirmed.' });
        checkPrompts.push(prompt);
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: failAllSplits ? 'fail' : 'pass', evidence: 'Checked.' })),
          blame: [],
        });
      },
      async build(agent, { prompt, dir }) {
        workPrompts.push(prompt);
        if (agent === 'claude' && prompt.includes('Assigned engineering lens:')) {
          throw Error('Claude VM busy during parallel fanout.');
        }
        mkdirSync(join(dir, 'docs'), { recursive: true });
        writeFileSync(join(dir, 'docs', 'metadata-experiment.md'), '# Metadata experiment\n');
        return 'Prepared metadata experiment.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  // Cycle 1: `compete-select` runs parallel fanout (logs Claude's candidate error), fails check,
  // escalates to `split`, rotates across vendors (`codex` -> `claude`), refunds schema faults, and gates on `lost`.
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Prepare highest-leverage GitHub star experiment locally',
      limit: 12,
      flow: 'compete-select',
    } satisfies GoalPartsCommand,
  });

  let view!: GoalPartsView;
  for (let i = 0; i < 300; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'lost') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.whole.question?.kind, 'lost');
  assert.deepEqual(
    splitAgents.slice(0, 2),
    ['claude', 'codex'],
    'rotated split away from failed builder (codex -> claude) and then away from lost splitter (claude -> codex)'
  );
  assert.equal(view.used, 2, 'refunded all 3 schema-rejection turns so only work + check counted');
  assert.ok(
    workPrompts[0].includes('Public repo has 1 star and null description/topics'),
    'seeded prior goal_runs diagnosis into Claim prompt'
  );
  assert.ok(
    checkPrompts[0].includes('Step verification vs. external outcome:'),
    'separated step completion check from unprobed external GitHub stars target'
  );
  assert.ok(
    view.whole.history.some((h) => h.detail?.includes('Parallel candidate did not finish: Claude:')),
    'surfaced rejected parallel fanout candidate in run history'
  );

  // Archive the failed cycle -> preserved in `pastRuns` with status `failed` and diff intact!
  const archiveRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'archive' } satisfies GoalPartsCommand,
  });
  assert.equal(archiveRes.statusCode, 200);

  const histRes = await app.inject({ url: `/api/goals/${goalId}/parts/history` });
  const pastRuns = histRes.json().pastRuns;
  assert.equal(pastRuns.length, 1);
  assert.equal(pastRuns[0].status, 'failed');
  const failedDiff = (await app.inject({ url: `/api/goals/${goalId}/parts/diff?run=${pastRuns[0].id}` })).json();
  assert.equal(failedDiff.files[0].path, 'docs/metadata-experiment.md', 'preserved draft diff of failed cycle');

  // Cycle 2: Codex still rejects split schema once, Rodeo refunds it and rotates immediately to Claude, which succeeds!
  failAllSplits = false;
  splitAgents.length = 0;
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Decompose discovery and metadata preparation',
      limit: 20,
      flow: 'cherny-flow',
    } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 400; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(view.status, 'ready');
  assert.deepEqual(splitAgents, ['codex', 'claude'], 'rotated from codex schema failure to claude and completed');
});

function depthOf(build: ReturnType<typeof replay>, id: string): number {
  const p = partOf(build, id);
  return p.parent ? 1 + depthOf(build, p.parent) : 0;
}

test('integrate workspace 3-way merges non-conflicting overlapping edits and preserves conflicting hunks instead of clobbering sibling files', async (t) => {
  const repo = makeProject('integrate-3way-merge');
  writeFileSync(
    join(repo, 'shared.ts'),
    [
      'export const serverVersion = 1;',
      '// neutral separator line 1',
      '// neutral separator line 2',
      '// neutral separator line 3',
      '// neutral separator line 4',
      'export const clientVersion = 1;',
      '',
    ].join('\n')
  );
  writeFileSync(join(repo, 'conflict.ts'), 'export const mode = "v0";\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed shared.ts and conflict.ts');

  let seenSharedInIntegrate = '';
  let seenConflictInIntegrate = '';

  const world = await open({
    name: 'integrate-3way-merge',
    repo,
    split: () => ({
      question: null,
      summary: 'Both workstreams edit shared.ts and conflict.ts and reconcile via integrate.',
      reduceMode: 'integrate',
      keep: [],
      parts: [
        {
          id: 'server-work',
          title: 'Server Work',
          promise: 'Bump serverVersion to 2 in shared.ts and set mode to server in conflict.ts.',
          needs: [],
          paths: ['shared.ts', 'conflict.ts'],
          checks: [{ text: 'serverVersion is 2', command: 'grep -q "serverVersion = 2" shared.ts' }],
        },
        {
          id: 'client-work',
          title: 'Client Work',
          promise: 'Bump clientVersion to 2 in shared.ts and set mode to client in conflict.ts.',
          needs: [],
          paths: ['shared.ts', 'conflict.ts'],
          checks: [{ text: 'clientVersion is 2', command: 'grep -q "clientVersion = 2" shared.ts' }],
        },
      ],
      fits: [
        {
          text: 'Both versions bumped and mode is unified.',
          command:
            'grep -q "serverVersion = 2" shared.ts && grep -q "clientVersion = 2" shared.ts && grep -q "server+client" conflict.ts',
          between: ['server-work', 'client-work'],
        },
      ],
    }),
    build: (call, write) => {
      if (call.prompt.includes('Integrate parallel child workstreams')) {
        seenSharedInIntegrate = readFileSync(join(call.dir, 'shared.ts'), 'utf8');
        seenConflictInIntegrate = readFileSync(join(call.dir, 'conflict.ts'), 'utf8');
        // Integrator only resolves conflict.ts and leaves shared.ts as prepared by the 3-way merge!
        write('conflict.ts', 'export const mode = "server+client";\n');
        return 'Resolved conflict.ts while keeping 3-way merged shared.ts.';
      }
      if (call.title === 'Server Work') {
        const cur = readFileSync(join(call.dir, 'shared.ts'), 'utf8');
        write('shared.ts', cur.replace('serverVersion = 1', 'serverVersion = 2'));
        write('conflict.ts', 'export const mode = "server";\n');
        return 'Updated server fields.';
      }
      const cur = readFileSync(join(call.dir, 'shared.ts'), 'utf8');
      write('shared.ts', cur.replace('clientVersion = 1', 'clientVersion = 2'));
      write('conflict.ts', 'export const mode = "client";\n');
      return 'Updated client fields.';
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Upgrade shared.ts and conflict.ts across server and client',
    limit: 30,
    flow: 'cherny-flow',
  });

  const done = await world.until('integrated without losing sibling edits', (now) => now.status === 'ready');
  assert.equal(done.status, 'ready');
  assert.match(seenSharedInIntegrate, /serverVersion = 2/, '3-way merge preserved first sibling edit in shared.ts');
  assert.match(seenSharedInIntegrate, /clientVersion = 2/, '3-way merge preserved second sibling edit in shared.ts');
  assert.match(seenConflictInIntegrate, /"server"/, 'conflicting hunk preserved first sibling lines');
  assert.match(seenConflictInIntegrate, /"client"/, 'conflicting hunk preserved second sibling lines');
});

test('depth-2 sub-splits reject part IDs already owned by sibling or ancestor branches', async () => {
  const { splitMistakes } = await import('../src/goals/parts/plan.js');
  const mistakes = splitMistakes(
    {
      question: null,
      summary: 'Split frontend into types and view',
      keep: [],
      parts: [
        {
          id: 'types',
          title: 'Frontend Types',
          promise: 'Write web/types.ts',
          needs: [],
          paths: ['web/types.ts'],
          checks: [{ text: 'types exist', command: 'test -s web/types.ts', positiveControl: null }],
        },
        {
          id: 'view',
          title: 'Frontend View',
          promise: 'Write web/view.ts',
          needs: ['types'],
          paths: ['web/view.ts'],
          checks: [{ text: 'view exists', command: 'test -s web/view.ts', positiveControl: null }],
        },
      ],
      fits: [{ text: 'types and view align', command: null, positiveControl: null, between: ['types', 'view'] }],
    },
    { current: [], within: ['web'], taken: new Set(['whole', 'backend', 'frontend', 'types']) } as never
  );
  assert.ok(
    mistakes.some((m) => /types.*already used/i.test(m)),
    `expected duplicate global ID error, got: ${JSON.stringify(mistakes)}`
  );

  // Defense-in-depth: replay/apply also refuses a planned/split event that collides with a foreign parent's child.
  const build = replay([]);
  const add = (e: NewEvent) => apply(build, stamp(e, '2026-12-27T00:00:00.000Z'));
  add({ t: 'goal', id: 'whole', title: 'App', promise: 'Full app', limit: 40, flow: 'cherny-flow', maxDepth: 2 });
  add({ t: 'start', part: 'whole', turn: 't1', kind: 'split', cost: 1, agent: 'claude' });
  add({
    t: 'planned',
    part: 'whole',
    turn: 't1',
    parts: [
      { id: 'backend', title: 'Backend', promise: 'API', needs: [], paths: ['api/'], checks: [{ id: 'c1', text: 'ok' }] },
      { id: 'frontend', title: 'Frontend', promise: 'Web', needs: [], paths: ['web/'], checks: [{ id: 'c2', text: 'ok' }] },
    ],
    fits: [{ id: 'f1', text: 'fit', between: ['backend', 'frontend'] }],
    summary: '',
  });
  add({ t: 'start', part: 'whole', turn: 't2', kind: 'review', cost: 1, agent: 'codex' });
  add({ t: 'reviewed', part: 'whole', turn: 't2', pass: true, findings: 'ok' });
  add({ t: 'split', part: 'whole' });

  // Split backend into `types` + `routes`
  add({ t: 'start', part: 'backend', turn: 't3', kind: 'split', cost: 1, agent: 'claude' });
  add({
    t: 'planned',
    part: 'backend',
    turn: 't3',
    parts: [
      { id: 'types', title: 'API Types', promise: 'api/types.ts', needs: [], paths: ['api/types.ts'], checks: [{ id: 'c3', text: 'ok' }] },
      { id: 'routes', title: 'API Routes', promise: 'api/routes.ts', needs: ['types'], paths: ['api/routes.ts'], checks: [{ id: 'c4', text: 'ok' }] },
    ],
    fits: [{ id: 'f2', text: 'fit', between: ['types', 'routes'] }],
    summary: '',
  });
  add({ t: 'start', part: 'backend', turn: 't4', kind: 'review', cost: 1, agent: 'codex' });
  add({ t: 'reviewed', part: 'backend', turn: 't4', pass: true, findings: 'ok' });
  assert.equal(add({ t: 'split', part: 'backend' }), true);

  // Now frontend attempts to hijack `types` via raw events -> must be rejected without corrupting backend's `types`!
  add({ t: 'start', part: 'frontend', turn: 't5', kind: 'split', cost: 1, agent: 'claude' });
  add({
    t: 'planned',
    part: 'frontend',
    turn: 't5',
    parts: [
      { id: 'types', title: 'Web Types', promise: 'web/types.ts', needs: [], paths: ['web/types.ts'], checks: [{ id: 'c5', text: 'ok' }] },
      { id: 'views', title: 'Web Views', promise: 'web/views.ts', needs: ['types'], paths: ['web/views.ts'], checks: [{ id: 'c6', text: 'ok' }] },
    ],
    fits: [{ id: 'f3', text: 'fit', between: ['types', 'views'] }],
    summary: '',
  });
  add({ t: 'start', part: 'frontend', turn: 't6', kind: 'review', cost: 1, agent: 'codex' });
  add({ t: 'reviewed', part: 'frontend', turn: 't6', pass: true, findings: 'ok' });
  assert.equal(add({ t: 'split', part: 'frontend' }), false, 'refused foreign-parent ID collision');
  assert.equal(partOf(build, 'types').parent, 'backend');
  assert.ok(free(build, partOf(build, 'frontend')) >= 0);
});

test('reframed or updated finding forces dependent artifacts to rebuild, join preserves child authorship, and resting verifier waits instead of self-grading', async () => {
  const { seatFor } = await import('../src/goals/parts/seats.js');
  const build = replay([]);
  const add = (e: NewEvent) => apply(build, stamp(e, '2026-12-27T00:00:00.000Z'));
  add({ t: 'goal', id: 'whole', title: 'Goal', promise: 'Fix latency', limit: 40, flow: 'cherny-flow' });
  add({ t: 'start', part: 'whole', turn: 's1', kind: 'split', cost: 1, agent: 'claude' });
  add({
    t: 'planned',
    part: 'whole',
    turn: 's1',
    parts: [
      { id: 'h1', title: 'Cause', kind: 'finding', promise: 'Identify bottleneck', needs: [], paths: [], checks: [{ id: 'hc', text: 'verified', command: 'true' }] },
      { id: 'b1', title: 'Fix A', promise: 'Fix bottleneck', needs: ['h1'], paths: ['a/'], checks: [{ id: 'bc', text: 'built', command: 'true' }] },
      { id: 'b2', title: 'Fix B', promise: 'Update client', needs: [], paths: ['b/'], checks: [{ id: 'b2c', text: 'built', command: 'true' }] },
    ],
    fits: [{ id: 'fit', text: 'fits', between: ['b1', 'b2'] }],
    summary: '',
  });
  add({ t: 'start', part: 'whole', turn: 'r1', kind: 'review', cost: 1, agent: 'codex' });
  add({ t: 'reviewed', part: 'whole', turn: 'r1', pass: true, findings: 'ok' });
  add({ t: 'split', part: 'whole' });

  // h1 settles verified (oH1)
  add({ t: 'start', part: 'h1', turn: 'p1', kind: 'probe', cost: 1, agent: 'claude' });
  add({
    t: 'probed',
    part: 'h1',
    turn: 'p1',
    verdict: 'verified',
    output: 'oH1',
    commit: 'c0',
    report: 'Bottleneck is DB index',
    verdicts: [{ check: 'hc', status: 'pass', evidence: 'ok', by: 'rodeo' }],
  });
  assert.equal(partOf(build, 'h1').state, 'done');

  // b1 builds draft against oH1, and b2 finishes by claude
  add({ t: 'start', part: 'b1', turn: 'w1', kind: 'work', cost: 1, agent: 'claude' });
  add({ t: 'made', part: 'b1', turn: 'w1', output: 'oB1', commit: 'cB1', report: 'Added DB index', by: 'claude' });
  add({ t: 'start', part: 'b2', turn: 'w2', kind: 'work', cost: 1, agent: 'claude' });
  add({ t: 'made', part: 'b2', turn: 'w2', output: 'oB2', commit: 'cB2', report: 'Updated client', by: 'claude' });
  add({ t: 'start', part: 'b2', turn: 'c2', kind: 'check', cost: 1, agent: 'codex' });
  add({ t: 'judged', part: 'b2', turn: 'c2', pass: true, verdicts: [{ check: 'b2c', status: 'pass', evidence: 'ok', by: 'codex' }] });

  // Now h1 changes and settles to a NEW finding oH2! b1's draft (built on oH1) MUST require `work`, NOT rubber-stamp `check`!
  add({ t: 'change', part: 'h1', promise: 'Check queue contention instead' });
  add({ t: 'start', part: 'h1', turn: 'p2', kind: 'probe', cost: 1, agent: 'codex' });
  add({
    t: 'probed',
    part: 'h1',
    turn: 'p2',
    verdict: 'verified',
    output: 'oH2',
    commit: 'c0',
    report: 'Bottleneck is worker queue lock',
    verdicts: [{ check: 'hc', status: 'pass', evidence: 'ok', by: 'rodeo' }],
  });
  assert.deepEqual(
    ready(build, { tries: 3, depth: 1, keep: 0.25 }),
    [{ part: 'b1', kind: 'work' }],
    'dependent artifact must rebuild when upstream finding output changes'
  );

  // Rebuild and verify b1 by claude, then join whole
  add({ t: 'start', part: 'b1', turn: 'w3', kind: 'work', cost: 1, agent: 'claude' });
  add({ t: 'made', part: 'b1', turn: 'w3', output: 'oB1v2', commit: 'cB1v2', report: 'Fixed queue lock', by: 'claude' });
  add({ t: 'start', part: 'b1', turn: 'c3', kind: 'check', cost: 1, agent: 'codex' });
  add({ t: 'judged', part: 'b1', turn: 'c3', pass: true, verdicts: [{ check: 'bc', status: 'pass', evidence: 'ok', by: 'codex' }] });

  add({ t: 'start', part: 'whole', turn: 'j1', kind: 'join', cost: 0 });
  add({ t: 'made', part: 'whole', turn: 'j1', output: 'oWhole', commit: 'cWhole', report: '' });

  // Both children inside `whole` were built by `claude`, so `whole` check MUST pick `codex` (not `claude`)!
  assert.equal(
    seatFor(build, { part: 'whole', kind: 'check' }, { agents: ['claude', 'codex'], connected: ['claude', 'codex'], running: [] } as never),
    'codex',
    'join preserves child authorship so whole is verified by a distinct vendor'
  );
  // And when `codex` is temporarily resting (awake: ['claude'], connected: ['claude', 'codex']), `seatFor` waits instead of self-grading!
  assert.equal(
    seatFor(build, { part: 'whole', kind: 'check' }, { agents: ['claude'], connected: ['claude', 'codex'], running: [] } as never),
    undefined,
    'waits for resting cross-vendor verifier rather than self-grading'
  );
});

test('cross-vendor verifier rejects tautological self-authored positive control, root reframed preserves owner promise, and child reframed obeys maxPivots', async (t) => {
  const repo = makeProject('tautology-control');
  const world = await open({
    name: 'tautology-control',
    repo,
    probe: ({ title, n }) => {
      if (title !== 'Conference') {
        return { verdict: 'verified', report: 'Confirmed retry loop drops transient 503 errors.' };
      }
      return n === 1
        ? {
            verdict: 'refuted',
            report: 'Claiming bug does not exist using an unrelated dummy file tautology.',
            discriminatingCommand: 'test ! -f .dummy_fault',
            plantedFaultCommand: 'touch .dummy_fault',
            reopenIf: 'never',
          }
        : {
            verdict: 'reframed',
            report: 'Bug is real and caused by missing retry backoff.',
            reframedPromise: 'Add exponential backoff to retry loop',
          };
    },
    judge: ({ agent, prompt }) => {
      // Cross-vendor verifier audits the self-authored positive control and catches the tautology!
      if (prompt.includes('.dummy_fault')) {
        assert.notEqual(agent, world.of('probe')[0].agent, 'second vendor audits self-authored positive control');
        return { status: 'fail', evidence: 'Tautological .dummy_fault check does not test checkout retry bug.' };
      }
      return { status: 'pass', evidence: 'Verified.' };
    },
    split: () => ({
      question: null,
      summary: 'Test retry hypothesis and implement backoff.',
      keep: [],
      parts: [
        {
          id: 'h-retry',
          title: 'Retry Hypothesis',
          kind: 'finding',
          promise: 'Confirm retry loop drops errors.',
          needs: [],
          paths: [],
          checks: [{ text: 'Hypothesis settled.', command: null }],
        },
        {
          id: 'impl-retry',
          title: 'Implement Backoff',
          promise: 'Write retry.txt.',
          needs: ['h-retry'],
          paths: ['retry.txt'],
          checks: [{ text: 'retry.txt written', command: 'test -s retry.txt' }],
        },
      ],
      fits: [{ text: 'Retry fix matches finding.', command: 'test -s retry.txt', between: ['h-retry', 'impl-retry'] }],
    }),
    build: (_call, write) => {
      write('retry.txt', 'backoff=exponential\n');
      return 'Added exponential backoff.';
    },
  });
  t.after(world.close);

  const originalPromise = 'Fix dropped checkout requests during transient 503 spikes';
  await world.send({
    action: 'build',
    promise: originalPromise,
    limit: 30,
    flow: 'autonomous-solve',
  });

  const done = await world.until('rejected fake refutation, reframed without erasing root promise, and built fix', (now) => now.status === 'ready');
  assert.notEqual(done.status, 'refuted', 'tautological self-authored positive control was blocked by cross-vendor check');
  assert.equal(done.whole.promise, originalPromise, 'root reframed diagnosis never overwrote owner root promise');

  // Pure unit check: child finding returning endless `reframed` stops at `maxPivots` and gates as `unsure` instead of draining budget.
  const b = replay([]);
  const push = (e: NewEvent) => apply(b, stamp(e, '2026-12-27T00:00:00.000Z'));
  push({ t: 'goal', id: 'whole', title: 'G', promise: 'P', limit: 30, flow: 'direct-verify' }); // direct-verify has maxPivots: 1
  push({ t: 'start', part: 'whole', turn: 's1', kind: 'split', cost: 1, agent: 'claude' });
  push({
    t: 'planned',
    part: 'whole',
    turn: 's1',
    parts: [
      { id: 'f1', title: 'F1', kind: 'finding', promise: 'Initial', needs: [], paths: [], checks: [{ id: 'c', text: 'ok' }] },
      { id: 'a1', title: 'A1', promise: 'Build', needs: ['f1'], paths: ['a/'], checks: [{ id: 'c2', text: 'ok' }] },
    ],
    fits: [{ id: 'fit', text: 'fit', between: ['f1', 'a1'] }],
    summary: '',
  });
  push({ t: 'start', part: 'whole', turn: 'r1', kind: 'review', cost: 1, agent: 'codex' });
  push({ t: 'reviewed', part: 'whole', turn: 'r1', pass: true, findings: 'ok' });
  push({ t: 'split', part: 'whole' });

  for (let i = 1; i <= 3; i++) {
    push({ t: 'start', part: 'f1', turn: 'p' + i, kind: 'probe', cost: 1, agent: 'claude' });
    push({
      t: 'probed',
      part: 'f1',
      turn: 'p' + i,
      verdict: 'reframed',
      output: 'o' + i,
      commit: 'c0',
      report: 'Reframe ' + i,
      verdicts: [],
      reframedPromise: 'Promise ' + i,
    });
  }
  assert.equal(partOf(b, 'f1').pivots, 1, 'capped child finding reframes at flow.maxPivots (1)');
  assert.equal(partOf(b, 'f1').unsure, 2, 'subsequent reframes downgraded to inconclusive');
  assert.deepEqual(due(b, { tries: 3, depth: 1, keep: 0.25 }), { ask: 'f1', kind: 'unsure' });
});

test('evaluateMeasure rejects minDelta without baseline, begin freezes baseline on site.start, and multi-round hill-climb fanout carries part.last forward', async (t) => {
  // 1. Unit check: minDelta without baseline must return 'unknown', NEVER 'pass' on a regression!
  const unbaselined = evaluateMeasure(
    { id: 'tp', metric: 'Throughput', command: 'echo 10', direction: 'higher', minDelta: 20 },
    '10\n',
    0
  );
  assert.equal(unbaselined.status, 'unknown', 'minDelta without baseline cannot falsely pass');

  // 2. Integration check: repo starts at score=50 with NO baseline supplied in command.
  // Rodeo freezes baseline=50 at start; Round 1 reaches 62 (< 50+20=70); Round 2 builds on 62 -> 74 (>= 70)!
  const repo = makeProject('multi-round-hill-climb');
  writeFileSync(join(repo, 'score.txt'), '50\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed score 50');

  const seenStartingScores: number[] = [];
  const world = await open({
    name: 'multi-round-hill-climb',
    repo,
    build: (call, write) => {
      const current = Number(readFileSync(join(call.dir, 'score.txt'), 'utf8').trim());
      seenStartingScores.push(current);
      const gain = call.prompt.includes('First principles:') ? 12 : 8;
      write('score.txt', `${current + gain}\n`);
      return `Improved score from ${current} to ${current + gain}.`;
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Raise throughput score by at least +20 over baseline across hill-climb rounds',
    limit: 20,
    flow: 'hill-climb',
    maxDepth: 0,
    measures: [
      {
        id: 'score',
        metric: 'Throughput',
        command: 'cat score.txt',
        direction: 'higher',
        minDelta: 20,
      },
    ],
  });

  const done = await world.until('multi-round hill-climb converged to >= 70', (now) => now.status === 'ready');
  assert.ok(seenStartingScores.includes(62), `Round 2 fanout must start from Round 1 winner (62), saw: ${seenStartingScores.join(', ')}`);
  assert.equal(done.whole.measureVerdicts?.[0]?.baseline, 50, 'automatically measured and froze baseline=50 on site.start');
  assert.equal(done.whole.measureVerdicts?.[0]?.observed, 74);
  assert.ok(done.used >= 4, `charged real candidate fanout costs instead of 1 per round (used=${done.used})`);
});

test('probe metric provenance updates Goal after manual readings, openStudio creates a tracked SoloSession, and routine header digits are ignored', async (t) => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CODEX_HOME = join(home, 'no-codex-m2-studio');
  process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');

  const repo = makeProject('studio-and-probe-metrics');
  writeFileSync(join(repo, 'latency.txt'), '420\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed latency');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const goalId = 'goal-studio-probe';
  const nowIso = new Date().toISOString();
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Latency & Studio Handoff',
    brief: 'Lower latency under 250ms',
    status: 'active',
    metricLabel: 'Latency',
    baselineValue: '420',
    currentValue: '420',
    targetValue: '250',
    direction: 'lower',
    progressPct: 0,
    trendPoints: [420],
    checklist: [],
    links: [],
    ledger: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  } as Goal);

  // Owner logs a manual baseline reading BEFORE the Claim run (`source: 'manual'`).
  db.logGoalMeasurements(goalId, [{ metricLabel: 'Latency', value: '410' }], 'manual');
  assert.equal(db.getGoal(goalId)!.currentValue, '410');

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex'],
      taken: () => false,
      async ask(_agent, { schema, prompt }) {
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { dir }) {
        writeFileSync(join(dir, 'latency.txt'), '195\n');
        return 'Cut latency to 195ms.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Bring latency under 250ms',
      limit: 15,
      flow: 'direct-verify',
      measures: [{ id: 'lat', metric: 'Latency', command: 'cat latency.txt', baseline: 410, direction: 'lower', target: 250 }],
    } satisfies GoalPartsCommand,
  });

  let view!: GoalPartsView;
  for (let i = 0; i < 600; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(view.status, 'ready');
  assert.equal(
    db.getGoal(goalId)!.currentValue,
    '195',
    'deterministic VM MeasureCriterion (source=probe) updated Goal currentValue despite prior manual reading'
  );

  const acceptRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'accept' } satisfies GoalPartsCommand,
  });
  assert.equal(acceptRes.statusCode, 200);

  const studioRes = await app.inject({ method: 'POST', url: `/api/goals/${goalId}/parts/studio` });
  assert.equal(studioRes.statusCode, 200);
  const { runId, worktreePath } = studioRes.json() as { runId: string; worktreePath: string };
  const run = db.getRun(runId)!;
  assert.ok(run.sessionId, 'Studio RunRecord links to a real SoloSession id');
  assert.ok(db.getSolo(run.sessionId!, false), 'SoloSession row exists so GET /api/sessions/:id does not 404');
  assert.ok(
    db.worktrees.list(projectId).some((wt) => wt.worktreePath === worktreePath),
    'provisioned Goal Studio worktree is tracked in db.worktrees'
  );

  // Digits in the command of a routine (`./smoke.sh -n 300`) are not its result.
  const checkGoalId = 'goal-routine-parse';
  db.upsertGoal({ ...db.getGoal(goalId)!, id: checkGoalId, title: 'Routine Parse' });
  const parkedStart = new Date(Date.now() - 5000).toISOString();
  await app.inject({
    method: 'POST',
    url: `/api/goals/${checkGoalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Ship and watch routine check',
      limit: 15,
      flow: 'direct-verify',
      measures: [{ id: 'lat', metric: 'Latency', command: 'cat latency.txt', baseline: 410, direction: 'lower', target: 250 }],
      observe: { source: 'routine', description: 'Nightly smoke check' },
    } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${checkGoalId}/parts` })).json();
    if (view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await app.inject({
    method: 'POST',
    url: `/api/goals/${checkGoalId}/parts`,
    payload: { action: 'answer', part: 'whole', pass: true, note: 'Approved' } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${checkGoalId}/parts` })).json();
    if (view.status === 'observing') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.status, 'observing');
  const postParkIso = new Date(Date.now() + 2000).toISOString();
  void parkedStart;
  const command = db.listRoutines().find((r) => r.shape === 'command')!;
  db.upsertRoutine({ ...command, id: 'smoke', projectId, goalId: checkGoalId, checkCommand: './smoke.sh -n 300' });
  db.saveReading({
    id: 'smoke-1',
    routineId: 'smoke',
    summary: 'All checks clean without numeric output',
    status: 'ok',
    createdAt: postParkIso,
  });
  parts.runner.tick();
  view = (await app.inject({ url: `/api/goals/${checkGoalId}/parts` })).json();
  // It passed: no bogus `300` that would fail `Latency <= 250`.
  assert.equal(view.status, 'ready', 'routine wakeup ignored the digits in the command');
});

test('observe never false-verifies on empty timeout, enforces guardrails on wakeup, and validates child observe.command', async (t) => {
  const { splitMistakes } = await import('../src/goals/parts/plan.js');
  const badChildObserve = splitMistakes(
    {
      question: null,
      summary: 'Split build and post-release command watch',
      keep: [],
      parts: [
        {
          id: 'patch',
          title: 'Patch',
          promise: 'Write fix.txt',
          needs: [],
          paths: ['fix.txt'],
          checks: [{ text: 'fix exists', command: 'test -s fix.txt', positiveControl: null }],
          observe: null,
        },
        {
          id: 'watch',
          title: 'Watch',
          kind: 'effect',
          promise: 'Run post-deploy check',
          needs: ['patch'],
          paths: [],
          checks: [{ text: 'watch ok', command: null, positiveControl: null }],
          observe: { source: 'command', description: 'Check deploy health' } as never,
        },
      ],
      fits: [{ text: 'Patch and watch align', command: null, positiveControl: null, between: ['patch', 'watch'] }],
    },
    { current: [], within: [] }
  );
  assert.ok(
    badChildObserve.some((m) => /observe.*command/i.test(m)),
    `expected missing observe.command error, got: ${JSON.stringify(badChildObserve)}`
  );

  const repo = makeProject('observe-timeout-and-guardrails');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { registerGoalRoutes } = await import('../src/goals/routes.js');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const goalId = 'goal-obs-guard';
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Safe Rollout',
    brief: 'Lower latency under 250ms with 0 errors',
    status: 'active',
    metricLabel: 'Latency',
    baselineValue: '400',
    currentValue: '400',
    targetValue: '250',
    direction: 'lower',
    additionalMetrics: [{ metricLabel: 'Errors', baselineValue: '0', currentValue: '0', targetValue: '0', direction: 'lower', progressPct: 100, trendPoints: [0] }],
    progressPct: 0,
    trendPoints: [400],
    checklist: [],
    links: [],
    ledger: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as Goal);

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['claude', 'codex'],
      taken: () => false,
      async ask(_agent, { schema, prompt }) {
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified.' })),
          blame: [],
        });
      },
      async build(_agent, { dir }) {
        writeFileSync(join(dir, 'metrics.json'), JSON.stringify({ latency: 210, errors: 0 }) + '\n');
        return 'Shipped fast lookup.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  registerGoalRoutes(
    app,
    db,
    () => {},
    (id) => parts.remove(id, true),
    (id, measurements, source) => {
      parts.onGoalMeasurement(id, measurements, source);
    }
  );
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  // Launch with an ALREADY-PAST `untilAt` on `source: 'reading'` (no external data arrived!)
  const pastIso = new Date(Date.now() - 2000).toISOString();
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Roll out fast lookup safely',
      limit: 20,
      flow: 'direct-verify',
      maxDepth: 0,
      measures: [
        {
          id: 'err-guard',
          metric: 'Errors',
          command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).errors)"`,
          direction: 'lower',
          target: 0,
          guardrail: true,
        },
        {
          id: 'lat',
          metric: 'Latency',
          command: `node -e "console.log(JSON.parse(require('fs').readFileSync('metrics.json','utf8')).latency)"`,
          baseline: 400,
          direction: 'lower',
          target: 250,
        },
      ],
      observe: {
        source: 'reading',
        description: 'Await 24h production telemetry',
        untilAt: pastIso,
      },
    } satisfies GoalPartsCommand,
  });

  // Local build + check runs FIRST, then gates at `effect` before entering `observing`!
  let view!: GoalPartsView;
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.whole.question?.kind, 'effect');
  assert.equal(view.whole.built, true, 'built and verified locally before asking owner to approve external rollout');

  // Verify mobile/iOS Inbox Gate resolution (`approve_resume` on `inb-claim-*`) unblocks the Goal directly!
  const openGateInbox = db.listOpenInbox().find((i) => i.goalId === goalId)!;
  assert.ok(openGateInbox, 'created Inbox item for post-build effect Gate');
  assert.equal(openGateInbox.gateKind, 'effect');
  const resolvedViaInbox = await parts.resolveInboxItem(openGateInbox, {
    action: 'approve_resume',
    note: 'Roll out from iOS Inbox',
  });
  assert.deepEqual(resolvedViaInbox, { ok: true, resumed: true });

  // Because `untilAt` already elapsed with NO external reading, tick() must escalate to `unsure`, NEVER falsely mark `ready`!
  for (let i = 0; i < 100; i++) {
    parts.runner.tick();
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'unsure') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.notEqual(view.status, 'ready', 'never falsely marked verified when observation window expired without external data');
  assert.equal(view.whole.question?.kind, 'unsure');

  // Owner extends observation waiting for live data -> returns to `observing`
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'answer', part: 'whole', note: 'Keep observing live metrics' } satisfies GoalPartsCommand,
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.equal(view.status, 'observing');

  // Now live measurement arrives where Latency=205 PASSES but Errors=5 BREAKS the guardrail!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/measurements`,
    payload: { values: { Latency: 205, Errors: 5 } },
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.notEqual(view.status, 'ready', 'guardrail breach blocked observation settlement despite passing primary metric');

  // After repair rebuilds and hits effect/observing again, clean telemetry (Latency=200, Errors=0) settles to `ready`!
  for (let i = 0; i < 200; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'observing' || view.whole.question?.kind === 'effect') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (view.whole.question?.kind === 'effect') {
    await app.inject({
      method: 'POST',
      url: `/api/goals/${goalId}/parts`,
      payload: { action: 'answer', part: 'whole', pass: true, note: 'Re-rollout' } satisfies GoalPartsCommand,
    });
  }
  for (let i = 0; i < 100; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'observing') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(view.status, 'observing', 'retained observe window after failed observation repair');
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/measurements`,
    payload: { values: { Latency: 200, Errors: 0 } },
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.equal(view.status, 'ready');
});

test('RODEO_QUESTION preserves in-progress worktree files, ignores mid-report mentions, and rejects stale-revision or mismatched-kind effect Gate answers', async (t) => {
  const { questionIn } = await import('../src/goals/parts/turns.js');
  // Mid-report mention of RODEO_QUESTION followed by concluding prose must NOT trigger a false Gate!
  assert.equal(
    questionIn(
      'Audited prompt parser:\nRODEO_QUESTION: {"question":"Example","options":["A","B"]}\nAll checks verified cleanly.'
    ),
    undefined,
    'only a marked final non-empty line triggers a question Gate'
  );

  const repo = makeProject('question-keep-and-gate-rev');
  let sawDraftOnResume = false;
  const world = await open({
    name: 'question-keep-and-gate-rev',
    repo,
    build: (call, write) => {
      if (call.n === 1) {
        write('draft.txt', 'half-built-work\n');
        return 'Saved partial work before asking.\nRODEO_QUESTION: {"question":"Use v1 or v2 header?","options":["v1","v2"]}';
      }
      sawDraftOnResume = readFileSync(join(call.dir, 'draft.txt'), 'utf8') === 'half-built-work\n';
      write('draft.txt', 'half-built-work\nheader=v2\n');
      return 'Finished with v2 header.';
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Write draft.txt with chosen header and observe rollout',
    limit: 20,
    flow: 'direct-verify',
    checks: [{ id: 'c1', text: 'has v2 header', command: 'grep -q "header=v2" draft.txt' }],
    observe: { source: 'reading', description: 'Watch rollout' },
  });

  const asked = await world.until('builder question gate', (now) => now.whole.question?.kind === 'agent');
  // Stale revision must be rejected with 409!
  const staleRes = await world.send({
    action: 'answer',
    part: 'whole',
    note: 'v2',
    revision: asked.revision - 1,
  } as GoalPartsCommand);
  assert.equal(staleRes.status, 409, 'rejected stale Gate revision');

  const okAnswer = await world.send({
    action: 'answer',
    part: 'whole',
    note: 'v2',
    revision: asked.revision,
    expectedKind: 'agent',
  } as GoalPartsCommand);
  assert.equal(okAnswer.status, 200);

  const effectGate = await world.until('post-build effect gate', (now) => now.whole.question?.kind === 'effect');
  assert.equal(sawDraftOnResume, true, 'preserved partial files written before RODEO_QUESTION across putAway');

  // Sending a late `expectedKind: 'agent'` note against an `'effect'` Gate must 409 instead of approving the effect!
  const wrongKindRes = await world.send({
    action: 'answer',
    part: 'whole',
    note: 'Wait, hold on!',
    expectedKind: 'agent',
  } as GoalPartsCommand);
  assert.equal(wrongKindRes.status, 409, 'blocked mismatched question kind from approving effect Gate');
  assert.equal((await world.view()).whole.question?.kind, 'effect');
});

test('recommendClaimFlow prefers direct-verify when a checkCommand exists, autonomous-solve tries direct first when root command check is given, and oversized non-Git snapshots fail loudly', async (t) => {
  const { recommendClaimFlow } = await import('@rodeo/protocol/pro');
  assert.equal(
    recommendClaimFlow({ checkCommand: 'npm test' } as never).key,
    'direct-verify',
    'recommends single-agent direct-verify when a deterministic checkCommand already exists'
  );

  // `autonomous-solve` with an explicit root command check tries `direct` (`work` + cross-vendor `check`) first!
  const repo = makeProject('elastic-autonomous-with-check');
  const world = await open({
    name: 'elastic-autonomous-with-check',
    repo,
    build: (_call, write) => {
      write('fixed.txt', 'resolved\n');
      return 'Fixed directly without unnecessary split.';
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Create fixed.txt to pass the reproducer check',
    limit: 20,
    flow: 'autonomous-solve',
    checks: [{ id: 'repro', text: 'Reproducer passes', command: 'test -s fixed.txt' }],
  });

  const done = await world.until('settled via direct elastic base case', (now) => now.status === 'ready');
  assert.equal(done.status, 'ready');
  assert.equal(world.of('split').length, 0, 'skipped unnecessary multi-agent split when direct attempt passed check');

  // Non-Git `artifact_snapshot` with > 8 MiB file must throw loudly instead of silently skipping the file!
  const { openSite } = await import('../src/goals/parts/files.js');
  const bigSource = join(home, 'oversized-non-git');
  mkdirSync(bigSource, { recursive: true });
  writeFileSync(join(bigSource, 'huge.csv'), Buffer.alloc(9 * 1024 * 1024, 0x61));
  const snapSite = join(home, 'oversized-site');
  await assert.rejects(
    () => openSite(snapSite, { snapshotDir: bigSource }),
    /snapshot refused|exceeds/i,
    'oversized non-Git file failed loudly instead of silently truncating dataset'
  );
});

test('two-way Goal mutual exclusion blocks Claim launch while legacy goals/engine is active, and verified-only Claim memory retires contradicted lessons, tracks interventions, and carries Project Checks across cycles', async (t) => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CODEX_HOME = join(home, 'no-codex-m4');
  process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');

  const repo = makeProject('m4-memory-and-exclusion');
  writeFileSync(join(repo, 'app.txt'), 'ok\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed app.txt');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const goalId = 'goal-m4';
  const nowIso = new Date().toISOString();
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Reliable Goal Runtime',
    brief: 'Keep checks and lessons trustworthy',
    status: 'active',
    metricLabel: '',
    baselineValue: '',
    currentValue: '',
    targetValue: '',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    ledger: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  } as Goal);

  // 1. Set memory capture mode to 'review' AND inject an unverified chat takeaway (`collection` omitted, `author: 'rodeo'`).
  // First insert an unverified automatic chat memory, then switch mode to 'review' to test verified Claim lesson bypass!
  db.memories.capture({ role: 'owner', projectId }, '', [
    { kind: 'fact', text: 'Unverified chat guess about Reliable Goal Runtime app.txt caching.' },
  ]);
  db.memories.captureMode({ role: 'owner', projectId }, 'review');

  let legacyRunning = true;
  let failBuildCheck = false;
  let reportWrong = false;
  const seenWorkPrompts: string[] = [];

  const app = Fastify();
  const parts = registerGoalParts(app, db, new GitService(), () => {}, {
    legacyBusy: (id) => id === goalId && legacyRunning,
    agents: {
      connected: () => ['claude', 'codex'],
      taken: () => false,
      async ask(_agent, { action, schema, prompt }) {
        if (action === 'probe') {
          return schema.parse({
            verdict: 'refuted',
            report: 'Reliable Goal Runtime app.txt race was already fixed in commit 1.',
            discriminatingCommand: 'test -s app.txt',
            plantedFaultCommand: 'rm app.txt',
            reopenIf: 'app.txt writer changes',
          });
        }
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: failBuildCheck ? 'fail' : 'pass', evidence: 'Checked.' })),
          blame: [],
        });
      },
      async build(_agent, { prompt, dir }) {
        seenWorkPrompts.push(prompt);
        writeFileSync(join(dir, 'app.txt'), 'updated\n');
        const lesson = /^- \[([0-9a-f]{8})\] Verified non-issue/m.exec(prompt)?.[1];
        return 'Updated app.txt.' + (reportWrong && lesson ? `\nRODEO_WRONG_LESSON: ${lesson} the race still happens` : '');
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  } as never);
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  // Unverified chat guess must NOT be recalled into Claim DAG prompts!
  assert.equal(
    parts.memory.recallForClaim(projectId, 'Reliable Goal Runtime app.txt caching'),
    undefined,
    'filtered unverified chat memory out of Claim DAG recall'
  );

  // While `legacyRunning === true`, launching a Claim Flow returns 409!
  const blockedRes = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'build', promise: 'Check app.txt race', limit: 15, flow: 'autonomous-solve' } satisfies GoalPartsCommand,
  });
  assert.equal(blockedRes.statusCode, 409, 'blocked Claim launch while legacy goals/engine is active');

  // Clear legacy lock and run Cycle 1 (refuted with positive control -> saves verified Claim lesson even in `review` capture mode!)
  legacyRunning = false;
  const c1Start = await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'build', promise: 'Check Reliable Goal Runtime app.txt race', limit: 15, flow: 'autonomous-solve' } satisfies GoalPartsCommand,
  });
  assert.equal(c1Start.statusCode, 200);
  let view!: GoalPartsView;
  for (let i = 0; i < 600; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'refuted') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(view.status, 'refuted');
  const recalledVerified = parts.memory.recallForClaim(projectId, 'Reliable Goal Runtime app.txt');
  assert.match(recalledVerified ?? '', /Verified non-issue/, 'verified Claim lesson saved as approved even under review mode');

  // Cycle 2: Owner launches with a command check (promoted to reusable Project Check) + 1 owner intervention (`change`),
  // while `failBuildCheck = true` fails turns that recalled the lesson. Only turns that report it false may retire it.
  failBuildCheck = true;
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Update Reliable Goal Runtime app.txt safely',
      limit: 15,
      flow: 'direct-verify',
      maxDepth: 0,
      checks: [{ id: 'owner-app-chk', text: 'app.txt stays non-empty', command: 'test -s app.txt', source: 'owner' }],
    } satisfies GoalPartsCommand,
  });
  // Wait until 2 work+check attempts fail (`turnsUsed >= 4` and 2nd check settled), then flip `failBuildCheck = false` and add an owner check (`1 intervention`)!
  for (let i = 0; i < 600; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.turnsUsed >= 4 && view.whole.turn?.kind !== 'check') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const lessonNow = () =>
    /Verified non-issue/.test(parts.memory.recallForClaim(projectId, 'Reliable Goal Runtime app.txt') ?? '');
  assert.equal(lessonNow(), true, 'failed checks alone do not blame a lesson');
  // The next turn of this cycle and the first turn of Cycle 3 each report it.
  reportWrong = true;

  failBuildCheck = false;
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'change', part: 'whole', check: 'Keep trailing newline in app.txt.' } satisfies GoalPartsCommand,
  });
  for (let i = 0; i < 600; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(view.status, 'ready');
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'accept' } satisfies GoalPartsCommand,
  });

  const stats = parts.memory.listFlowTrackRecords(projectId).find((s) => s.flowKey === 'direct-verify')!;
  assert.ok((stats.interventions ?? 0) >= 1, `recorded human interventions in FlowTrackRecord (${JSON.stringify(stats)})`);
  assert.ok((stats.meanInterventions ?? 0) > 0);

  // Cycle 3: launching a new Goal cycle on the same project WITHOUT passing `checks` automatically inherits saved Project Checks!
  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: { action: 'build', promise: 'Cycle 3 inherits project check', limit: 10, flow: 'direct-verify', maxDepth: 0 } satisfies GoalPartsCommand,
  });
  view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
  assert.ok(
    view.whole.checks.some((c) => c.command === 'test -s app.txt'),
    'Cycle 3 automatically inherited saved project check command'
  );
  for (let i = 0; i < 600 && lessonNow(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(lessonNow(), false, 'retired the lesson once two turns reported it false');
});

test('external-outcome goals enable read-only research in probe/split/finding checks and do not dead-end on inconclusive root probe', async (t) => {
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoalParts } = await import('../src/goals/parts/index.js');

  const repo = makeProject('external-research-goal');
  writeFileSync(join(repo, 'README.md'), '# Engineering Playbooks\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Initial README');

  const db = new RodeoDb(repo, repo + '.sqlite');
  const projectId = db.listProjects()[0].id;
  const goalId = 'goal-external-stars';
  const now = new Date().toISOString();
  db.upsertGoal({
    id: goalId,
    projectId,
    title: 'Reach 10 GitHub Stars',
    brief: 'Reach 10 organic GitHub stars for lsgrep/engineering-playbooks. Investigate discoverability and audiences.',
    metricLabel: 'GitHub stars',
    baselineValue: '0',
    currentValue: '0',
    targetValue: '10',
    direction: 'higher',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    status: 'active',
    ledger: [],
    createdAt: now,
    updatedAt: now,
  } as Goal);

  const probePrompts: string[] = [];
  const splitPrompts: string[] = [];
  const checkCalls: string[] = [];

  const app = Fastify();
  registerGoalParts(app, db, new GitService(), () => {}, {
    agents: {
      connected: () => ['codex', 'claude'],
      taken: () => false,
      async ask(_agent, { action, schema, prompt }) {
        if (action === 'probe') {
          probePrompts.push(prompt);
          if (probePrompts.length === 1) {
            return schema.parse({
              verdict: 'inconclusive',
              report: 'Live traffic stats require owner auth; public repo has 0 stars and no external distribution links.',
              rivalHypothesis: 'Distribution gap vs. unclear README value proposition.',
            });
          }
          return schema.parse({
            verdict: 'verified',
            report: 'Public GitHub search and HN/Reddit review threads show zero backlinks; distribution is the main bottleneck.',
            rivalHypothesis: 'README lacks runnable demo.',
          });
        }
        if (action === 'split') {
          splitPrompts.push(prompt);
          return schema.parse({
            question: null,
            summary: 'Research audience channels first, then prepare a targeted launch draft.',
            keep: [],
            parts: [
              {
                id: 'audience-research',
                title: 'Research target audiences',
                kind: 'finding',
                promise: 'Identify top 2 organic communities where code-review playbooks get stars.',
                needs: [],
                paths: [],
                checks: [{ text: 'Cites concrete public community evidence.', command: null }],
              },
              {
                id: 'launch-draft',
                title: 'Draft launch post',
                kind: 'artifact',
                promise: 'Write docs/launch.md grounded in the verified audience finding.',
                needs: ['audience-research'],
                paths: ['docs/launch.md'],
                checks: [{ text: 'docs/launch.md exists and is non-empty.', command: 'test -s docs/launch.md' }],
              },
            ],
            fits: [{ text: 'Draft reflects audience research.', command: null, between: ['audience-research', 'launch-draft'] }],
          });
        }
        if (action === 'split review') {
          return schema.parse({ ok: true, findings: 'Research precedes artifact cleanly.' });
        }
        checkCalls.push(prompt);
        const askedBlock = prompt.split('Judge each of these:\n')[1]?.split('\n\n')[0] ?? '';
        const ids = askedBlock
          .split('\n')
          .map((line) => /^- ([\w-]+): /.exec(line)?.[1])
          .filter((x): x is string => Boolean(x));
        return schema.parse({
          checks: ids.map((id) => ({ id, status: 'pass', evidence: 'Verified against workspace and public sources.' })),
          blame: [],
        });
      },
      async build(_agent, { dir }) {
        mkdirSync(join(dir, 'docs'), { recursive: true });
        writeFileSync(join(dir, 'docs', 'launch.md'), '# Launch Draft\n');
        return 'Wrote docs/launch.md.';
      },
      async run(dir, commands) {
        const { spawnSync } = await import('node:child_process');
        return commands.map((cmd) => {
          const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
          return { status: r.status === 0 ? 'pass' : 'fail', output: r.stdout + r.stderr, exitCode: r.status, setup: false };
        });
      },
    },
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });

  await app.inject({
    method: 'POST',
    url: `/api/goals/${goalId}/parts`,
    payload: {
      action: 'build',
      promise: 'Reach 10 organic GitHub stars for lsgrep/engineering-playbooks.',
      limit: 25,
      flow: 'autonomous-solve',
      observe: {
        source: 'command',
        description: 'Verify at least 10 total GitHub stars after publication.',
        command: 'echo 0',
      },
    } satisfies GoalPartsCommand,
  });

  let view!: GoalPartsView;
  for (let i = 0; i < 400; i++) {
    view = (await app.inject({ url: `/api/goals/${goalId}/parts` })).json();
    if (view.whole.question?.kind === 'effect' || view.whole.question?.kind === 'unsure') break;
    await new Promise((r) => setTimeout(r, 15));
  }

  assert.notEqual(view.whole.question?.kind, 'unsure', 'inconclusive root probe on external-outcome goal must not dead-end');
  assert.equal(view.whole.question?.kind, 'effect', 'completed research + local build and reached owner effect gate');
  assert.ok(probePrompts[0].includes('Premise probe vs. external outcome:'), 'root probe explains deferred external outcome');
  assert.ok(probePrompts[0].includes('public HTTPS internet access'), 'root probe tells agent it has public HTTPS access');
  assert.ok(splitPrompts[0].includes('Deferred external outcome:'), 'split prompt explains deferred external outcome');
  assert.ok(splitPrompts[0].includes('Rival hypothesis weighed: Distribution gap'), 'probe rivalHypothesis carried into split notes');
  assert.ok(splitPrompts[0].includes('public HTTPS internet access'), 'split prompt tells agent it has public HTTPS access');

  const findingCheck = checkCalls.find((p) => p.includes('audit an epistemic finding'));
  const wholeCheck = checkCalls.find((p) => p.includes('Judge the whole.'));
  assert.ok(findingCheck?.includes('public HTTPS internet access'), 'finding audit prompt advertises public HTTPS access');
  assert.ok(wholeCheck?.includes('public HTTPS internet access'), 'whole check prompt also advertises public HTTPS access');
});

test('retryClaudeSignIn retries transient Claude sign-in failures and AgentSignIn refunds budget without faulting the part', async (t) => {
  const { AgentSignIn, retryClaudeSignIn } = await import('../src/goals/parts/agents.js');
  const ac = new AbortController();
  let attempts = 0;
  const retried: number[] = [];
  const value = await retryClaudeSignIn(
    async () => {
      attempts++;
      if (attempts < 3) throw new Error('Claude needs to sign in. Check the local Claude Code session.');
      return 'recovered';
    },
    { signal: ac.signal, retries: 2, delayMs: 1, onRetry: (n) => retried.push(n) }
  );
  assert.equal(value, 'recovered');
  assert.deepEqual(retried, [1, 2]);

  // When retries are exhausted, AgentSignIn rests Claude and refunds the turn instead of incrementing part.lost.
  const repo = makeProject('claude-signin-refund');
  writeFileSync(join(repo, 'app.txt'), 'ok\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Seed app.txt');

  let failedOnce = false;
  const world = await open({
    name: 'claude-signin-refund',
    repo,
    connected: ['claude', 'codex'],
    restMs: 50,
    build: ({ dir }) => {
      if (!failedOnce) {
        failedOnce = true;
        throw new AgentSignIn('Claude needs to sign in. Check the local Claude Code session.');
      }
      writeFileSync(join(dir, 'app.txt'), 'done\n');
      return 'Updated app.txt';
    },
    judge: () => ({ status: 'pass', evidence: 'Checked.' }),
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Update app.txt',
    limit: 10,
    flow: 'direct-verify',
    maxDepth: 0,
  });

  const settledView = await world.until('codex completes work after claude sign-in refund', (now) => now.status === 'ready');
  assert.equal(settledView.status, 'ready');
  const lostSignIn = world.log().find((e) => e.t === 'lost');
  assert.equal(lostSignIn?.t === 'lost' && lostSignIn.why, 'wait', 'sign-in failure treated as wait, not agent fault');
  assert.equal(lostSignIn?.t === 'lost' && lostSignIn.refund, 1, 'sign-in failure refunds turn cost');
});
