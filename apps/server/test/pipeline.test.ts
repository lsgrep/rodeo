import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

function initGitRepo(repoDir: string) {
  fs.mkdirSync(join(repoDir, 'apps/server'), { recursive: true });
  fs.mkdirSync(join(repoDir, 'apps/web'), { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'test@rodeo.local'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Rodeo Test'], { cwd: repoDir });
  fs.writeFileSync(
    join(repoDir, 'package.json'),
    JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2)
  );
  fs.writeFileSync(join(repoDir, 'solver.ts'), 'export const solve = () => 0;\n');
  fs.writeFileSync(join(repoDir, 'apps/server/api.ts'), 'export const api = 1;\n');
  fs.writeFileSync(join(repoDir, 'apps/web/ui.ts'), 'export const ui = 1;\n');
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'chore: initial baseline'], { cwd: repoDir });
}

test('Unified intake uses semantic AI judgment (any language, no regex false positives on domain words like "pipeline")', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-intake-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  let soloFallbackCalls = 0;

  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    turnRunner: async (params) => {
      if (params.roleLabel === 'Rodeo Execution Architect') {
        if (
          params.prompt.includes('Fix typo in README.md') ||
          params.prompt.includes('tightly coupled 2-line CSS tweak') ||
          params.prompt.includes('proposed pipeline abstractions')
        ) {
          return {
            exitCode: 0,
            text: JSON.stringify({
              route: 'solo',
              title: 'Adjust UI Component',
              reasoning: 'Single focused UI task — fastest with one Solo agent.',
              // Older planners may suggest settings that conflict with Quick Launch.
              solo: { provider: 'codex', useWorktree: false },
            }),
          };
        }
        return {
          exitCode: 0,
          text: JSON.stringify({
            route: 'pipeline',
            title: 'Dynamic Webhook Retry Buildout',
            reasoning: 'Spans server queue, protocol contract, and web dashboard — best as a staged pipeline.',
            pipeline: {
              pattern: 'dynamic',
              strategySummary: 'Discovery → Dynamic Parallel Build → Integrate',
              criteria: ['Retries exponentially', 'Surfaces status in UI'],
              checkCommands: ['git diff --check'],
              stages: [
                {
                  id: 's-discover',
                  title: '1. Map Interfaces & Scope',
                  kind: 'work',
                  workspacePolicy: 'readonly',
                  visibility: 'blinded',
                  gate: 'auto',
                  dynamicExpand: true,
                  tasks: [
                    {
                      id: 't-arch',
                      label: 'Architect',
                      provider: 'claude',
                      instruction: 'Inspect apps/server and apps/web interfaces.',
                    },
                  ],
                },
                {
                  id: 's-build',
                  title: '2. Parallel Build',
                  kind: 'work',
                  workspacePolicy: 'isolated_worktrees',
                  visibility: 'upstream',
                  gate: 'auto',
                  tasks: [
                    {
                      id: 't-placeholder',
                      label: 'Builder',
                      provider: 'codex',
                      instruction: 'Implement discovered workstreams.',
                    },
                  ],
                },
              ],
            },
          }),
        };
      }

      if (params.roleLabel === 'Dynamic Stage Adapter') {
        return {
          exitCode: 0,
          text: JSON.stringify({
            adaptationNote: 'Split Stage 2 into apps/server and apps/web parallel worktrees from Stage 1 findings.',
            downstreamStages: [
              {
                id: 's-build-expanded',
                title: '2. Parallel Server & Web Build',
                kind: 'work',
                workspacePolicy: 'isolated_worktrees',
                visibility: 'upstream',
                gate: 'auto',
                autoRepairOnCheckFail: true,
                tasks: [
                  {
                    id: 't-srv',
                    label: 'Server Worker',
                    provider: 'codex',
                    allowedPaths: ['apps/server/**'],
                    instruction: 'Update apps/server/api.ts',
                  },
                  {
                    id: 't-web',
                    label: 'Web Worker',
                    provider: 'claude',
                    allowedPaths: ['apps/web/**'],
                    instruction: 'Update apps/web/ui.ts',
                  },
                ],
              },
            ],
          }),
        };
      }

      if (params.roleLabel === 'Server Worker') {
        // Leave trailing whitespace on first pass to trigger `git diff --check` failure + auto-repair!
        await writeFile(join(params.cwd, 'apps/server/api.ts'), 'export const api = 2;   \n');
        return {
          exitCode: 0,
          text: 'Initial server update.\nRODEO_APPROACH_JSON: {"summary":"Updated server API","mechanism":"v2","tradeoffs":"none"}',
        };
      }

      if (params.roleLabel === 'Server Worker (Repair)') {
        await writeFile(join(params.cwd, 'apps/server/api.ts'), 'export const api = 2;\n');
        return {
          exitCode: 0,
          text: 'Fixed trailing whitespace.\nRODEO_APPROACH_JSON: {"summary":"Clean server API","mechanism":"v2 clean","tradeoffs":"none"}',
        };
      }

      if (params.roleLabel === 'Web Worker') {
        await writeFile(join(params.cwd, 'apps/web/ui.ts'), 'export const ui = 2;\n');
        return {
          exitCode: 0,
          text: 'Updated web UI.\nRODEO_APPROACH_JSON: {"summary":"Updated web UI","mechanism":"v2","tradeoffs":"none"}',
        };
      }

      return {
        exitCode: 0,
        text: 'Mapped server & web modules.\nRODEO_APPROACH_JSON: {"summary":"Identified apps/server and apps/web boundaries","mechanism":" Frozen contract","tradeoffs":"Clean split"}',
      };
    },
  });

  const app = Fastify();
  registerPipelineRoutes(app, db, orchestrator, async (p) => {
    soloFallbackCalls++;
    const now = new Date().toISOString();
    const solo = {
      id: 'solo-fallback-1',
      provider: p.provider,
      title: p.title,
      summary: p.prompt,
      origin: 'rodeo' as const,
      cwd: p.repoPath,
      leaseMode: 'idle' as const,
      status: 'running' as const,
      diffStat: '',
      updatedAt: now,
    };
    db.upsertSolo(solo);
    return { solo };
  });

  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  // 1. Focused task mentioning "pipeline" as UI subject matter + explicit preferredProvider ('agy') routes to Solo with 'agy'!
  const fastSolo = await orchestrator.intakeRequest({
    objective: 'Need to show the original prompt and proposed pipeline abstractions etc',
    preferredProvider: 'agy',
    useWorktreePreference: false,
    repoPath: repoDir,
  });
  assert.equal(fastSolo.route, 'solo');
  if (fastSolo.route === 'solo') {
    assert.equal(fastSolo.provider, 'agy');
    assert.equal(fastSolo.useWorktree, false);
  }

  // 2. Ambiguous multi-area request where Architect decides Solo is better -> honors Solo!
  const archSolo = await orchestrator.intakeRequest({
    objective:
      'Update the frontend web UI and css view with a tightly coupled 2-line CSS tweak so the button border radius matches the header input',
    repoPath: repoDir,
  });
  assert.equal(archSolo.route, 'solo');
  if (archSolo.route === 'solo') {
    assert.equal(archSolo.provider, db.versions.agents().provider);
    assert.equal(archSolo.useWorktree, true);
  }

  // 3. Complex cross-stack request -> Architect proposes Dynamic Pipeline at Approval Gate (`draft`) + Inbox item!
  const githubIssue = { id: 'github-I_42', reference: 'acme/web#42' };
  const gated = await orchestrator.intakeRequest({
    githubIssue,
    objective:
      'Build end-to-end webhook retry queues across backend server routes, database schema, protocol types, and frontend React UI with tests',
    repoPath: repoDir,
  });
  assert.equal(gated.route, 'pipeline');
  if (gated.route !== 'pipeline') throw new Error('Expected pipeline');
  assert.equal(gated.pipeline.status, 'draft');
  assert.deepEqual(db.getPipeline(gated.pipeline.id)?.githubIssue, githubIssue);
  assert.equal(gated.pipeline.plannerSource, 'ai');
  assert.equal(gated.pipeline.baseCommit, undefined); // Zero worktrees cloned before approval!

  const openInbox = db.listOpenInbox();
  assert.ok(openInbox.some((i) => i.sessionId === gated.pipeline.id && i.kind === 'plan_approval'));
  assert.ok(openInbox.find(i => i.sessionId === gated.pipeline.id)?.summary.includes(githubIssue.reference));

  // 4. Test 1-click "Switch to Solo" escape hatch on a second draft pipeline
  const secondDraft = await orchestrator.intakeRequest({
    objective: 'Compare Claude and Codex on fixing the retry backoff jitter',
    repoPath: repoDir,
  });
  assert.equal(secondDraft.route, 'pipeline');
  if (secondDraft.route === 'pipeline') {
    const switchRes = await app.inject({
      method: 'POST',
      url: `/api/pipelines/${secondDraft.pipeline.id}/switch-to-solo`,
      payload: { provider: 'codex' },
    });
    assert.equal(switchRes.statusCode, 200);
    assert.equal(soloFallbackCalls, 1);
    assert.equal(db.getPipeline(secondDraft.pipeline.id), undefined);
    assert.ok(
      !db.listOpenInbox().some((i) => i.sessionId === secondDraft.pipeline.id)
    );
  }

  // 5. Approve & execute `gated.pipeline`:
  //    - Resolves Inbox Approval Gate item
  //    - Runs Stage 1 (Discovery) -> Dynamically expands Stage 2 into 2 parallel worktree tasks -> pauses for approval!
  const activity: string[] = [];
  orchestrator.onPipelineRunning = (id, pipeline) => {
    assert.equal(id, gated.pipeline.id);
    const stage = pipeline?.stages.find(s => s.id === pipeline.activeStageId);
    activity.push(stage ? stage.tasks.map(t => t.status).join(',') : 'ended');
  };
  let settled = 0;
  orchestrator.onPipelineSettled = () => settled++;
  const afterDiscovery = await orchestrator.execute(gated.pipeline.id);
  assert.ok(activity.includes('running'));
  assert.equal(activity.at(-1), 'ended');
  assert.ok(
    !db.listOpenInbox().some((i) => i.sessionId === gated.pipeline.id)
  );
  assert.equal(afterDiscovery.status, 'paused_at_gate');
  assert.equal(settled, 1);
  assert.equal(afterDiscovery.stages[1].tasks.length, 2);
  assert.match(afterDiscovery.stages[1].dynamicAdaptationNote || '', /Split Stage 2/);

  // 6. Approve dynamically expanded Stage 2 -> runs parallel worktrees + auto-repairs failed `git diff --check`!
  const completed = await orchestrator.execute(gated.pipeline.id, {
    approveGateForStageId: afterDiscovery.stages[1].id,
  });
  assert.equal(completed.status, 'completed');
  assert.equal(settled, 2);
  assert.ok(activity.includes('completed,completed'));
  assert.equal(activity.at(-1), 'ended');
  const srvTask = completed.stages[1].tasks[0];
  const webTask = completed.stages[1].tasks[1];
  assert.equal(srvTask.status, 'completed');
  assert.equal(webTask.status, 'completed');
  assert.equal(srvTask.repairedCount, 1);
  assert.equal(srvTask.checks?.[0]?.status, 'pass');
  assert.equal(srvTask.scopeViolations, undefined);
});

test('A late task or planner response cannot revive a deleted pipeline or override a stop', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-pipe-stop-'));
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);
  process.env.HOME = process.env.RODEO_DATA_DIR = join(root, 'data');
  process.env.RODEO_SEEDS_PATH = join(root, 'data', 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const db = new RodeoDb(repoDir);
  t.after(async () => {
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  for (const during of ['task', 'planner']) {
    for (const action of ['delete', 'stop'] as const) {
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const orchestrator = new PipelineOrchestrator(db, new GitService(), () => {}, {
        turnRunner: async ({ roleLabel }) => {
          const planner = roleLabel === 'Dynamic Stage Adapter';
          if (planner === (during === 'planner')) {
            started.resolve();
            await finish.promise;
          }
          const text = planner
            ? JSON.stringify({ downstreamStages: pipeline.stages.slice(1) })
            : 'Found two independent workstreams.';
          return { exitCode: 0, text };
        },
      });
      orchestrator.onPipelineSettled = () => assert.fail('The owner stopped it and needs no notice');
      const { pipeline, run } = orchestrator.createDraft({
        objective: 'Inspect the modules',
        repoPath: repoDir,
        pattern: 'dynamic',
      });
      const execution = orchestrator.execute(pipeline.id);
      const reached = await Promise.race([started.promise.then(() => true), execution.then(() => false)]);
      assert.ok(reached, `Execution ended before reaching ${during}`);
      orchestrator[action](pipeline.id);
      const stopped = db.getPipeline(pipeline.id);
      finish.resolve();
      const result = await execution;
      assert.equal(orchestrator.isRunning(pipeline.id), false);
      assert.equal(result.status, action === 'delete' ? 'closed' : 'paused_at_gate');
      assert.deepEqual(db.getPipeline(pipeline.id), stopped);
      if (action === 'delete') {
        assert.equal(stopped, undefined);
        assert.equal(db.getRun(run.id), undefined);
      }
    }
  }
});

test('Compare & Judge Pipeline: topology iteration & undo -> isolated concurrent worktrees -> deferred judge -> synthesis & promotion', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-pipeline-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();

  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    turnRunner: async (params) => {
      if (params.roleLabel === 'Pipeline Topology Planner') {
        return {
          exitCode: 0,
          text: JSON.stringify({
            title: '3-Agent Isolated Cache Fix',
            pattern: 'compare',
            objective: 'Fix stale cache invalidation safely',
            rationale: 'Three contenders with deferred judge selection',
            criteria: ['Fixes stale reads', 'Zero regressions'],
            checkCommands: ['git diff --check'],
            stages: [
              {
                id: 's1',
                title: '1. Concurrent Contenders',
                kind: 'work',
                workspacePolicy: 'isolated_worktrees',
                visibility: 'blinded',
                gate: 'auto',
                continueRule: 'min_two_settled',
                tasks: [
                  { id: 't-claude', label: 'Claude Contender', provider: 'claude', instruction: 'Solve via epoch counter' },
                  { id: 't-codex', label: 'Codex Contender', provider: 'codex', instruction: 'Solve via write-through invalidation' },
                  { id: 't-agy', label: 'AGY Contender', provider: 'agy', instruction: 'Solve via TTL lease' },
                ],
              },
              {
                id: 's2',
                title: '2. Blinded Judge',
                kind: 'judge',
                workspacePolicy: 'readonly',
                visibility: 'blinded_anonymized',
                gate: 'pause_before',
                continueRule: 'min_two_settled',
                tasks: [
                  { id: 't-judge', label: 'Judge (Choose Later)', provider: 'deferred', instruction: 'Compare anonymized diffs' },
                ],
              },
            ],
          }),
        };
      }

      if (params.roleLabel.includes('AGY Contender')) {
        return { exitCode: 1, text: '' };
      }

      if (params.roleLabel.includes('Judge')) {
        assert.ok(params.prompt.includes('### Candidate A'));
        assert.ok(params.prompt.includes('### Candidate B'));
        return {
          exitCode: 0,
          text: JSON.stringify({
            comparisonSummary: 'Candidate A used an epoch counter while Candidate B used write-through invalidation.',
            scores: [
              {
                candidateLabel: 'Candidate A',
                verdicts: ['pass', 'pass'],
                rank: 1,
                strengths: 'Atomic invalidation with minimal diff.',
                weaknesses: 'Requires monotonic counter wrap check.',
              },
              {
                candidateLabel: 'Candidate B',
                verdicts: ['pass', 'partial'],
                rank: 2,
                strengths: 'Explicit cache delete path.',
                weaknesses: 'Slightly larger diff surface.',
              },
            ],
            recommendation: {
              action: 'promote',
              winnerLabel: 'Candidate A',
            },
            rationale: 'Candidate A satisfies both criteria with cleaner isolation.',
          }),
        };
      }

      if (params.roleLabel.includes('Synthesizer')) {
        await writeFile(
          join(params.cwd, 'solver.ts'),
          `export const solve = () => 'synthesized-hybrid';\n`
        );
        return {
          exitCode: 0,
          text: 'Combined epoch counter + explicit delete.\nRODEO_APPROACH_JSON: {"summary":"Hybrid epoch + write-through","mechanism":"Combined both","tradeoffs":"Best of both"}',
        };
      }

      await writeFile(
        join(params.cwd, 'solver.ts'),
        `export const solve = () => '${params.provider}-${params.roleLabel}';\n`
      );
      return {
        exitCode: 0,
        text: `Implemented ${params.roleLabel}.\nRODEO_APPROACH_JSON: {"summary":"Solved via ${params.roleLabel}","mechanism":"Updated solver.ts","tradeoffs":"Minimal footprint"}`,
      };
    },
  });

  const app = Fastify();
  registerPipelineRoutes(app, db, orchestrator);

  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const createRes = await app.inject({
    method: 'POST',
    url: '/api/pipelines',
    payload: {
      objective: 'Fix stale cache invalidation across concurrent writers',
      repoPath: repoDir,
      useDynamicArchitect: false,
    },
  });
  assert.equal(createRes.statusCode, 200);
  const created = createRes.json().pipeline;
  assert.equal(created.status, 'draft');

  const iterRes = await app.inject({
    method: 'POST',
    url: `/api/pipelines/${created.id}/iterate`,
    payload: { prompt: 'Run all 3 agents in isolated worktrees and pause before judging', provider: 'claude' },
  });
  assert.equal(iterRes.statusCode, 200);

  const undoRes = await app.inject({
    method: 'POST',
    url: `/api/pipelines/${created.id}/restore`,
    payload: { revision: 1 },
  });
  assert.equal(undoRes.statusCode, 200);
  await orchestrator.restorePlanRevision(created.id, 2);

  const afterStage1 = await orchestrator.execute(created.id);
  assert.equal(afterStage1.status, 'paused_at_gate');

  const claudeTask = afterStage1.stages[0].tasks[0];
  const codexTask = afterStage1.stages[0].tasks[1];
  const agyTask = afterStage1.stages[0].tasks[2];
  assert.equal(claudeTask.status, 'completed');
  assert.equal(codexTask.status, 'completed');
  assert.equal(agyTask.status, 'failed');
  assert.notEqual(claudeTask.worktreePath, codexTask.worktreePath);

  const afterJudge = await orchestrator.runJudgeWithProvider(created.id, {
    provider: 'agy',
    instruction: 'Focus on atomic invalidation safety',
  });
  assert.equal(afterJudge.status, 'awaiting_pick');

  const afterSynth = await orchestrator.appendSynthesisStage(created.id, {
    provider: 'claude',
    sourceTaskIds: [claudeTask.id, codexTask.id],
    autoExecute: true,
  });
  const synthTask = afterSynth.stages[2].tasks[0];
  assert.equal(synthTask.status, 'completed');

  const loserWt = claudeTask.worktreePath!;
  const promoteRes = await app.inject({
    method: 'POST',
    url: `/api/pipelines/${created.id}/promote`,
    payload: { taskId: synthTask.id, cleanupUnselectedWorktrees: true },
  });
  assert.equal(promoteRes.statusCode, 200);
  // Promotion must keep uncommitted contenders, while the failed, untouched
  // contender is safe to remove.
  assert.match(fs.readFileSync(join(loserWt, 'solver.ts'), 'utf8'), /Claude Contender/);
  assert.equal(fs.existsSync(agyTask.worktreePath!), false);
  assert.equal(fs.existsSync(synthTask.worktreePath!), true);
});

test('multilingual evaluation routing, safe Solo fallback on architect timeout, per-task progress targetIds, clean branch slugs, and subrun leak prevention', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-pipe-bugs-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  const seenTargetIds: string[] = [];
  let failArchitect = false;

  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    turnRunner: async (params) => {
      if (params.roleLabel === 'Rodeo Execution Architect') {
        if (failArchitect) throw new Error('Simulated architect timeout');
        return {
          exitCode: 0,
          text: JSON.stringify({
            route: 'pipeline',
            title: 'Rodeo 商业化多智能体评估',
            reasoning: '多智能体独立评估产品商业化方向后再由匿名裁判对比最合适。',
            pipeline: {
              pattern: 'compare',
              strategySummary: '3 智能体只读评估 → 匿名裁判对比',
              criteria: ['商业模式清晰可行', '区分核心免费与团队增值'],
              stages: [
                {
                  id: 's1',
                  title: '1. 独立商业化方案评估',
                  kind: 'work',
                  workspacePolicy: 'readonly',
                  visibility: 'blinded',
                  gate: 'auto',
                  tasks: [
                    { id: 's1-t1', label: 'Claude 方案', provider: 'claude', instruction: '评估商业化路径' },
                    { id: 's1-t2', label: 'Codex 方案', provider: 'codex', instruction: '评估商业化路径' },
                  ],
                },
                {
                  id: 's2',
                  title: '2. 匿名对比评审',
                  kind: 'judge',
                  workspacePolicy: 'readonly',
                  visibility: 'blinded_anonymized',
                  gate: 'pause_before',
                  tasks: [{ id: 's2-t1', label: '评审裁判', provider: 'deferred', instruction: '对比优劣' }],
                },
              ],
            },
          }),
        };
      }
      seenTargetIds.push(params.targetId);
      params.onSessionId?.(`native-${params.provider}-12345678`);
      return {
        exitCode: 0,
        text: `Proposal by ${params.roleLabel}\nRODEO_APPROACH_JSON: {"summary":"Tiered Pro add-ons","mechanism":"Local core + team cloud","tradeoffs":"Low friction"}`,
      };
    },
  });

  const app = Fastify();
  registerPipelineRoutes(app, db, orchestrator);

  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  // 1a. Multilingual multi-agent evaluation routes via AI Architect without English regexes
  const zhIntake = await orchestrator.intakeRequest({
    objective: '让多个智能体独立评估一下 Rodeo 作为产品应该怎么商业化，然后对比方案',
    repoPath: repoDir,
  });
  assert.equal(zhIntake.route, 'pipeline');
  if (zhIntake.route !== 'pipeline') throw new Error('Expected pipeline');
  assert.equal(zhIntake.pipeline.pattern, 'compare');
  assert.equal(zhIntake.pipeline.stages[0].workspacePolicy, 'readonly');
  assert.equal(zhIntake.pipeline.stages[1].kind, 'judge');

  // 1b. When AI Architect is offline/times out in auto mode, default safely to Solo instead of regex-guessing
  failArchitect = true;
  const fallbackSolo = await orchestrator.intakeRequest({
    objective: 'Need to show the original prompt and proposed pipeline abstractions etc',
    preferredProvider: 'agy',
    repoPath: repoDir,
  });
  assert.equal(fallbackSolo.route, 'solo');
  if (fallbackSolo.route === 'solo') {
    assert.equal(fallbackSolo.provider, 'agy');
  }

  // 2. Worktree branch names do not duplicate `pipe-xxxx-pipe-xxxx--` and progress targetId matches task.sessionId
  const wtDraft = orchestrator.createDraft({
    objective: 'Compare Claude and Codex fixes in isolated worktrees',
    repoPath: repoDir,
    pattern: 'compare',
    contenders: ['claude', 'codex'],
    workspacePolicy: 'isolated_worktrees',
  });
  const executed = await orchestrator.execute(wtDraft.pipeline.id);
  for (const task of executed.stages[0].tasks) {
    assert.ok(task.sessionId && seenTargetIds.includes(task.sessionId));
    assert.ok(task.branchName && !task.branchName.includes(`${wtDraft.pipeline.id}-${wtDraft.pipeline.id}`));
  }

  // 3. Discovered internal architect prompts and `.rodeo/worktrees` threads never leak into Runs
  const now = new Date().toISOString();
  db.upsertSolo({
    id: 'disc-agy-arch',
    provider: 'agy',
    nativeId: 'arch-1',
    title: "You are Rodeo's Execution Architect. Do NOT run any shell...",
    summary: 'internal',
    origin: 'discovered',
    cwd: repoDir,
    leaseMode: 'idle',
    status: 'idle',
    diffStat: '',
    updatedAt: now,
  });
  db.upsertSolo({
    id: 'disc-codex-wt',
    provider: 'codex',
    nativeId: 'wt-thread-1',
    title: 'Codex Thread 01a27ea2',
    summary: 'worktree thread',
    origin: 'discovered',
    cwd: join(dataDir, '.rodeo', 'worktrees', 'rodeo', 'task-1'),
    leaseMode: 'idle',
    status: 'idle',
    diffStat: '',
    updatedAt: now,
  });
  db.syncSessionsToRuns();
  const leaked = db
    .listRuns(50)
    .filter((r) => r.sessionId === 'disc-agy-arch' || r.sessionId === 'disc-codex-wt');
  assert.equal(leaked.length, 0);

  // 4. DELETE /api/pipelines/:id cleans up the pipeline and its run record
  const delRes = await app.inject({
    method: 'DELETE',
    url: `/api/pipelines/${wtDraft.pipeline.id}`,
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(db.getPipeline(wtDraft.pipeline.id), undefined);
  assert.equal(db.getRun(`run-${wtDraft.pipeline.id}`), undefined);
});

test('Auto-repair preserves primary deliverable, upstream Release Audit parses request_changes accurately, and file preview serves worktree docs safely', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-pipe-clarity-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();

  const orchestrator = new PipelineOrchestrator(db, git, () => {}, {
    turnRunner: async (params) => {
      if (params.roleLabel === 'apps/server Workstream') {
        await writeFile(join(params.cwd, 'apps/server/api.ts'), 'export const api = 2;   \n');
        await writeFile(join(params.cwd, 'apps/server/monetization.md'), '# Guided $200 Pilot\n');
        return {
          exitCode: 0,
          text: '**Test a US$200 four-week pilot for engineering teams.**\n\nRODEO_APPROACH_JSON: {"summary":"Test a $200 four-week guided review pilot with engineering leads.","mechanism":"Offer guided multi-agent review on one repo and measure paid renewal.","tradeoffs":"Does not measure solo self-serve sync demand."}',
        };
      }
      if (params.roleLabel === 'apps/server Workstream (Repair)') {
        await writeFile(join(params.cwd, 'apps/server/api.ts'), 'export const api = 2;\n');
        return {
          exitCode: 0,
          text: '`npm run typecheck` now passes.\n\n**Cause:** The worktree had no `node_modules`.\n\nRODEO_APPROACH_JSON:\n```json\n{"status":"fixed","failed_check":"git diff --check","fix":"Removed trailing whitespace"}\n```',
        };
      }
      if (params.roleLabel === 'apps/web Workstream') {
        await writeFile(join(params.cwd, 'apps/web/monetization-web.md'), '# Storefront Audit\n');
        return {
          exitCode: 0,
          text: 'Audited simulated storefront checkout.\n\nRODEO_APPROACH_JSON: {"summary":"Replace simulated localStorage checkout before taking payments.","mechanism":"Wire real entitlement verification.","tradeoffs":"Requires hosted billing endpoint."}',
        };
      }
      if (params.roleLabel === 'Branch Integrator') {
        await writeFile(join(params.cwd, 'apps/server/monetization.md'), '# Integrated Proposal\n');
        return {
          exitCode: 0,
          text: 'Merged both workstreams into a unified proposal.\n\nRODEO_APPROACH_JSON: {"summary":"Reconciled pilot offer and storefront audit into one proposal.","mechanism":"Combined docs and verified checks.","tradeoffs":"Pricing assumptions remain untested."}',
        };
      }
      if (params.roleLabel === 'Release Auditor') {
        return {
          exitCode: 0,
          text: [
            '**Release decision: Request changes.** The $200 pilot is concrete, but compute margins and sign-in policy need correction before release.',
            '### 1. Correctness & Root-Cause Fit — partial pass',
            '- **Pilot measures guided review demand** but not solo sync.',
            '### 2. Architecture & Simplicity — changes required',
            '- **Correct the hosted sign-in rule** and meter purchased hours.',
            '### 3. Verification Evidence — partial pass',
            '- **Capture untracked proposal files** in the release commit.',
            'RODEO_APPROACH_JSON: {"summary":"Request changes. Fix compute margin math and hosted sign-in rules before release.","mechanism":"Align each offer with a paid demand test and meter purchased hours.","tradeoffs":"Typechecks pass; demand remains unverified."}',
          ].join('\n\n'),
        };
      }
      return { exitCode: 0, text: 'Done.' };
    },
  });

  const app = Fastify();
  const { registerFileRoutes } = await import('../src/services/fileSnapshots.js');
  registerFileRoutes(app, db);
  registerPipelineRoutes(app, db, orchestrator);

  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  const draft = orchestrator.createDraft({
    objective: 'Evaluate how we could monetize Rodeo as a product',
    repoPath: repoDir,
    pattern: 'split_integrate',
    checkCommands: ['git diff --check'],
  });

  // Scope Stage 1 to 2 workstreams for fast execution
  const patchedStages = structuredClone(draft.pipeline.stages);
  patchedStages[0].tasks = patchedStages[0].tasks.slice(0, 2);
  orchestrator.updatePlan(draft.pipeline.id, { stages: patchedStages });

  const result = await orchestrator.execute(draft.pipeline.id);

  // 1. Auto-Repair did NOT overwrite Turn 1's substantive deliverable summary or excerpt!
  const serverTask = result.stages[0].tasks[0];
  assert.equal(serverTask.repairedCount, 1);
  assert.match(serverTask.approachCard?.summary || '', /\$200 four-week guided review pilot/);
  assert.doesNotMatch(serverTask.approachCard?.summary || '', /node_modules|passes/i);
  assert.match(serverTask.resultExcerpt || '', /US\$200 four-week pilot/);
  assert.ok(serverTask.repairNote);

  // 2. Upstream Release Audit accurately parsed `request_changes` instead of falsely recommending `promote`!
  const auditTask = result.stages[2].tasks[0];
  assert.equal(auditTask.judgment?.mode, 'audit');
  assert.equal(auditTask.judgment?.verdict, 'request_changes');
  assert.equal(auditTask.judgment?.recommendation.action, 'request_changes');
  assert.deepEqual(auditTask.judgment?.scores[0]?.verdicts, ['partial', 'fail', 'partial']);
  assert.equal(result.status, 'awaiting_pick');
  assert.equal(result.promotedTaskId, undefined);

  // 3. Worktree deliverable file preview serves created Markdown file and blocks .env / path traversal
  const fileRes = await app.inject({
    method: 'GET',
    url: `/api/pipelines/${result.id}/tasks/${serverTask.id}/file?path=apps/server/monetization.md`,
  });
  assert.equal(fileRes.statusCode, 200);
  assert.match(fileRes.json().content, /Guided \$200 Pilot/);

  const envBlock = await app.inject({
    method: 'GET',
    url: `/api/pipelines/${result.id}/tasks/${serverTask.id}/file?path=.env`,
  });
  assert.equal(envBlock.statusCode, 403);

  const traversalBlock = await app.inject({
    method: 'GET',
    url: `/api/pipelines/${result.id}/tasks/${serverTask.id}/file?path=../../outside.txt`,
  });
  assert.equal(traversalBlock.statusCode, 400);

  // The completed task saved its own deliverable, even if another task
  // produced a different file with the same name.
  const files = (task: string) => `/api/pipelines/${result.id}/tasks/${task}/files`;
  const resolved = await app.inject({ method: 'POST', url: files(serverTask.id) + '/resolve',
    payload: { path: 'apps/server/monetization.md' } });
  const preview = '/' + resolved.json().id + '/preview';
  const live = (await app.inject({ url: files(serverTask.id) + preview })).json();
  assert.equal(live.snapshots.length, 1);
  assert.equal((await app.inject({ url: files(auditTask.id) + preview })).statusCode, 404);
  await rm(serverTask.worktreePath!, { recursive: true, force: true });
  const saved = (await app.inject({ url: files(serverTask.id) + preview })).json();
  assert.equal(saved.snapshot, live.snapshots[0].id);
  assert.equal(saved.content, '# Guided $200 Pilot\n');
  db.deletePipeline(result.id);
  assert.equal(db.db.prepare('SELECT id FROM file_snapshots WHERE id=?').get(saved.snapshot), undefined);
});

test('Pipeline promotion rules reject failed/unknown/missing required checks, failed tasks, and scope violations, and Audit Judge prose FAIL blocks auto-promotion', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rodeo-pipe-promo-'));
  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  initGitRepo(repoDir);

  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;
  process.env.RODEO_SEEDS_PATH = join(dataDir, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');

  const db = new RodeoDb(repoDir);
  const git = new GitService();
  const orchestrator = new PipelineOrchestrator(db, git, () => {});
  const app = Fastify();
  registerPipelineRoutes(app, db, orchestrator);

  t.after(async () => {
    await app.close();
    db.db.close();
    await rm(root, { recursive: true, force: true });
  });

  // 1. Audit Judge prose "Verdict: FAIL" with failed heading must parse as `request_changes` (never default to `approve`)!
  const proseFailJudgment = orchestrator.parseJudgeOutput(
    [
      '## Audit Summary',
      'Verdict: FAIL — candidate drops integration coverage.',
      '### 1. Test Integrity — fail',
      '- **Restore integration suite** before merging.',
    ].join('\n\n'),
    'codex',
    {},
    [{ id: 't1', label: 'Builder', provider: 'claude', instruction: 'Fix', status: 'completed' }],
    1
  );
  assert.equal(proseFailJudgment.verdict, 'request_changes');
  assert.equal(proseFailJudgment.recommendation.action, 'request_changes');

  // 2. All 6 promotion cases from rodeo-product-backlog.md: ONLY the passing control candidate qualifies!
  const now = new Date().toISOString();
  const wtDir = join(root, 'wt-stub');
  fs.mkdirSync(wtDir, { recursive: true });
  db.upsertPipeline({
    id: 'pipe-promo-6',
    projectId: db.listProjects()[0].id,
    title: '6-Case Promotion Gate',
    objective: 'Enforce promotion rules',
    repoPath: repoDir,
    baseBranch: 'main',
    pattern: 'compare',
    status: 'awaiting_pick',
    criteria: ['Passes test'],
    checkCommands: ['npm test'],
    stages: [
      {
        id: 's1',
        title: 'Contenders',
        kind: 'work',
        workspacePolicy: 'isolated_worktrees',
        visibility: 'blinded',
        gate: 'auto',
        tasks: [
          {
            id: 'c-pass',
            label: 'Passing Control',
            provider: 'claude',
            instruction: 'Fix',
            status: 'completed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-pass',
            checks: [{ command: 'npm test', status: 'pass', exitCode: 0, outputSnippet: 'ok' }],
          },
          {
            id: 'c-fail-chk',
            label: 'Failed Check',
            provider: 'codex',
            instruction: 'Fix',
            status: 'completed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-fail-chk',
            checks: [{ command: 'npm test', status: 'fail', exitCode: 1, outputSnippet: 'ERR' }],
          },
          {
            id: 'c-unknown-chk',
            label: 'Unknown Check',
            provider: 'agy',
            instruction: 'Fix',
            status: 'completed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-unknown-chk',
            checks: [{ command: 'npm test', status: 'skipped' as never, exitCode: null, outputSnippet: 'skipped' }],
          },
          {
            id: 'c-missing-chk',
            label: 'Missing Check',
            provider: 'claude',
            instruction: 'Fix',
            status: 'completed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-missing-chk',
            checks: [],
          },
          {
            id: 'c-failed-task',
            label: 'Failed Task',
            provider: 'codex',
            instruction: 'Fix',
            status: 'failed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-failed-task',
            checks: [{ command: 'npm test', status: 'pass', exitCode: 0, outputSnippet: 'ok' }],
          },
          {
            id: 'c-out-of-scope',
            label: 'Out-of-Scope Edit',
            provider: 'agy',
            instruction: 'Fix',
            status: 'completed',
            worktreePath: wtDir,
            branchName: 'rodeo/c-scope',
            checks: [{ command: 'npm test', status: 'pass', exitCode: 0, outputSnippet: 'ok' }],
            scopeViolations: ['README.md'],
          },
        ],
      },
    ],
    createdAt: now,
    updatedAt: now,
  } as never);

  for (const invalidId of ['c-fail-chk', 'c-unknown-chk', 'c-missing-chk', 'c-failed-task', 'c-out-of-scope']) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/pipelines/pipe-promo-6/promote',
      payload: { taskId: invalidId, cleanupUnselectedWorktrees: false },
    });
    assert.equal(res.statusCode, 400, `must reject invalid promotion candidate ${invalidId}`);
  }

  const okRes = await app.inject({
    method: 'POST',
    url: '/api/pipelines/pipe-promo-6/promote',
    payload: { taskId: 'c-pass', cleanupUnselectedWorktrees: false },
  });
  assert.equal(okRes.statusCode, 200, 'promoted passing control candidate');
  assert.equal(okRes.json().pipeline.promotedTaskId, 'c-pass');
});
