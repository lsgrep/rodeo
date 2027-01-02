import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { UpgradePreview } from '@rodeo/protocol';

test('System Upgrades creates and restores agent/pipeline/blueprint routines, repo-evidenced commands, goals, and rules', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-full-upgrades-'));
  process.env.HOME = root;
  process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');

  const { RodeoDb } = await import('../src/db/database.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const { planWithEvidence } = await import('../src/services/upgradePlanner.js');
  const { collectContext } = await import('../src/services/upgradeContext.js');

  let db = new RodeoDb(root);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const template = db.listProjects()[0];
  const specs = [
    {
      id: 'inferflex',
      name: 'Inferflex',
      agentsMd: 'Inference and feature enrichment services.\nRun checks with: pytest tests/inference',
      extraFile: ['pyproject.toml', '[project]\nname = "inferflex"\n'],
    },
    {
      id: 'ml-feature-store',
      name: 'ML Feature Store',
      agentsMd: 'Service module: feature-store-service.',
      extraFile: ['build.gradle', 'plugins { id "java" }\n'],
    },
    {
      id: 'awx-ml-platform',
      name: 'AWX ML Platform',
      agentsMd:
        'Spark batch feature sync lives in metric-platform-spark and BigtableBatchFeatureLayout.java.\nVerify batch sync: ./gradlew :metric-platform-spark:test',
      extraFile: ['pom.xml', '<project><artifactId>metric-platform-spark</artifactId></project>\n'],
    },
  ] as const;

  for (const spec of specs) {
    const repo = join(root, spec.id);
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '--quiet'], { cwd: repo });
    writeFileSync(join(repo, 'AGENTS.md'), spec.agentsMd);
    writeFileSync(join(repo, spec.extraFile[0]), spec.extraFile[1]);
    execFileSync('git', ['add', '--', 'AGENTS.md', spec.extraFile[0]], { cwd: repo });
    db.versions.commit('seed ' + spec.id, () =>
      db.upsertProject({
        ...template,
        id: spec.id,
        name: spec.name,
        repos: [repo],
        primaryRepo: repo,
      })
    );
  }

  const userPrompt =
    'Add separate routines to Launch code review sessions for inferflex, mlfeaturestore and batch feature sync in awx-ml-platform spark batch job';

  const multiProjectProposal = {
    projects: [
      {
        projectId: 'inferflex',
        status: 'changed',
        summary: 'Add an agent code review routine for inference and feature enrichment services.',
      },
      {
        projectId: 'ml-feature-store',
        status: 'changed',
        summary: 'Add a two-step review pipeline for feature-store-service.',
      },
      {
        projectId: 'awx-ml-platform',
        status: 'changed',
        summary: 'Add a Spark batch feature sync review blueprint and Gradle verification command.',
      },
    ],
    addRoutines: [
      {
        projectId: 'inferflex',
        title: 'Inferflex code review',
        description: 'Review inference and feature enrichment changes.',
        shape: 'prompt',
        provider: 'codex',
        workspaceMode: 'worktree',
        gateMode: 'plan_inbox',
        promptTemplate:
          'Review recent changes in Inferflex inference and feature enrichment services for latency, schema drift, and error handling.',
      },
      {
        projectId: 'ml-feature-store',
        title: 'ML Feature Store review pipeline',
        description: 'Two-agent review on CI failure for feature-store-service.',
        shape: 'pipeline',
        triggerKind: 'event',
        steps: [
          {
            provider: 'codex',
            role: 'Reviewer',
            instruction: 'Audit feature-store-service storage and online serving changes.',
          },
          {
            provider: 'claude',
            role: 'Verifier',
            instruction: 'Verify findings against backward compatibility and API contracts.',
          },
        ],
      },
      {
        projectId: 'awx-ml-platform',
        title: 'Batch feature sync review loop',
        description: 'Audit metric-platform-spark and BigtableBatchFeatureLayout.java.',
        shape: 'blueprint',
        cronExpr: '0 9 * * 1-5',
        blueprint: {
          objective: 'Catch Bigtable layout and Spark partition regressions in metric-platform-spark.',
          fitnessGates: 'Run ./gradlew :metric-platform-spark:test cleanly.',
        },
      },
      {
        projectId: 'awx-ml-platform',
        title: 'Spark batch sync test suite',
        shape: 'command',
        checkCommand: './gradlew :metric-platform-spark:test',
      },
    ],
  };

  // Verify planWithEvidence prompts neither redirect agent routines to New Routine nor fail completeness review.
  const config = db.versions.read();
  const projectDefs = specs.map((s) => config.get('project:' + s.id)!);
  const contexts = await collectContext(config, projectDefs, userPrompt);
  for (const spec of specs) {
    const repo = contexts.find((c) => c.projectId === spec.id)!.repos[0];
    assert(repo.candidates.includes(spec.extraFile[0]), `expected ${spec.extraFile[0]} in candidates`);
  }

  let plannerCalls = 0;
  const planned = await planWithEvidence(
    userPrompt,
    projectDefs,
    contexts,
    specs.map((s) => s.id),
    async (input) => {
      plannerCalls++;
      if (plannerCalls === 1) {
        assert(!input.includes('starts from New Routine'));
        assert(input.includes('Never refuse agent routines'));
        return multiProjectProposal;
      }
      assert(input.includes('Review a proposed Rodeo upgrade for completeness.'));
      assert(input.includes('Creating agent routines (shape "prompt", "pipeline", or "blueprint")'));
      return { issues: [] };
    }
  );
  assert.equal(plannerCalls, 2);
  assert.deepEqual(planned, multiProjectProposal);

  let answer: unknown = multiProjectProposal;
  registerUpgradeRoutes(
    app,
    db,
    () => {},
    async () => answer,
    async () => ({
      matches: specs.map((s) => ({ key: 'project:' + s.id, reason: 'Matched ' + s.name })),
    })
  );

  const post = async (path: string, payload: object, code = 200) => {
    const res = await app.inject({ method: 'POST', url: '/api/upgrades/' + path, payload });
    assert.equal(res.statusCode, code, res.body);
    return res.json();
  };
  const preview = (payload: object, code = 200): Promise<UpgradePreview> =>
    post('preview', { baseVersion: db.versions.current(), ...payload }, code);
  const apply = (draft: UpgradePreview, code = 200) =>
    post('apply', { token: draft.token }, code);

  // Reject hallucinated command not in prompt, repo.commands, or repo.files.
  answer = {
    ...multiProjectProposal,
    addRoutines: [
      ...multiProjectProposal.addRoutines.slice(0, 3),
      {
        projectId: 'awx-ml-platform',
        title: 'Invented command',
        shape: 'command',
        checkCommand: './gradlew :nonexistent-module:check',
      },
    ],
  };
  assert.match((await preview({ prompt: userPrompt }, 422)).message, /was not found/);

  // Preview and apply all 4 routines across 3 projects in one version.
  answer = multiProjectProposal;
  const vBeforeRoutines = db.versions.current();
  const routinePreview = await preview({ prompt: userPrompt });
  assert.equal(routinePreview.changes.length, 4);
  assert(routinePreview.changes.every((c) => c.action === 'added' && c.kind === 'routine'));
  await apply(routinePreview);

  const promptRt = db.listRoutines().find((r) => r.title === 'Inferflex code review')!;
  assert.equal(promptRt.shape, 'prompt');
  assert.equal(promptRt.provider, 'codex');
  assert.equal(promptRt.gateMode, 'plan_inbox');
  assert.equal(promptRt.onFail, undefined);
  assert.equal(promptRt.triggerKind, 'manual');

  const pipelineRt = db.listRoutines().find((r) => r.title === 'ML Feature Store review pipeline')!;
  assert.equal(pipelineRt.shape, 'pipeline');
  assert.equal(pipelineRt.triggerKind, 'event');
  assert.equal(pipelineRt.eventType, 'github_ci_failure');
  assert.equal(pipelineRt.steps?.length, 2);

  const blueprintRt = db.listRoutines().find((r) => r.title === 'Batch feature sync review loop')!;
  assert.equal(blueprintRt.shape, 'blueprint');
  assert.equal(blueprintRt.triggerKind, 'schedule');
  assert.equal(blueprintRt.cronExpr, '0 9 * * 1-5');
  assert.match(blueprintRt.promptTemplate, /Bigtable layout/);

  const cmdRt = db.listRoutines().find((r) => r.title === 'Spark batch sync test suite')!;
  assert.equal(cmdRt.shape, 'command');
  assert.equal(cmdRt.checkCommand, './gradlew :metric-platform-spark:test');
  assert.equal(cmdRt.onFail, 'save');

  // Selective undo of one created agent routine, then full restore of the version.
  const vWithRoutines = db.versions.current();
  await apply(
    await preview({
      restoreVersion: vBeforeRoutines,
      scope: { kind: 'routine', id: promptRt.id },
    })
  );
  assert.equal(db.getRoutine(promptRt.id), undefined);
  assert.ok(db.getRoutine(pipelineRt.id));
  await apply(await preview({ restoreVersion: vWithRoutines }));
  assert.equal(db.getRoutine(promptRt.id)?.shape, 'prompt');

  // Add goals (metric + qualitative), add shared rule, and convert prompt routine to pipeline.
  answer = {
    projects: [
      { projectId: 'inferflex', status: 'changed', summary: 'Add latency goal, rule, and upgrade review routine.' },
    ],
    addGoals: [
      {
        projectId: 'inferflex',
        title: 'Cut enrichment tail latency',
        brief: 'Keep Inferflex enrichment fast under peak batch load.',
        metricLabel: 'P99 latency ms',
        baselineValue: '120',
        targetValue: '60',
        direction: 'lower',
        additionalMetrics: [
          {
            metricLabel: 'Error rate pct',
            baselineValue: '1.2',
            targetValue: '0.2',
            direction: 'lower',
          },
        ],
      },
      {
        projectId: 'inferflex',
        title: 'Zero silent schema mismatches',
        brief: 'Fail closed on incompatible feature payloads.',
      },
    ],
    addRules: [
      {
        projectId: 'inferflex',
        title: ' Guard feature enrichment timeouts',
        ruleContent: 'Always bound enrichment RPC timeouts and test fallback defaults.',
        impact: 'Prevents cascading latency spikes in Inferflex.',
        targets: ['AGENTS.md', 'CLAUDE.md'],
      },
    ],
    edits: [
      {
        kind: 'routine',
        id: promptRt.id,
        patch: {
          shape: 'pipeline',
          steps: [
            { provider: 'codex', role: 'Latency reviewer', instruction: 'Check RPC timeouts.' },
            { provider: 'claude', role: 'Fallback verifier', instruction: 'Check fallback coverage.' },
          ],
        },
      },
    ],
  };
  const crudPreview = await preview({
    prompt: 'Add latency and schema goals, add timeout rule, and turn Inferflex review into a pipeline',
    projectIds: ['inferflex'],
  });
  assert.equal(crudPreview.changes.length, 4);
  await apply(crudPreview);

  const latencyGoal = db.listGoals().find((g) => g.title === 'Cut enrichment tail latency')!;
  assert.ok(latencyGoal);
  assert.equal(latencyGoal.direction, 'lower');
  assert.equal(latencyGoal.additionalMetrics?.length, 1);

  const qualGoal = db.listGoals().find((g) => g.title === 'Zero silent schema mismatches')!;
  assert.ok(qualGoal);
  assert.equal(qualGoal.metricLabel, '');
  assert.equal(qualGoal.targetValue, '');

  const createdRule = db.listRules().find((r) => r.title === 'Guard feature enrichment timeouts')!;
  assert.ok(createdRule);
  assert.equal(createdRule.status, 'proposed');
  assert.deepEqual(createdRule.targets, ['AGENTS.md', 'CLAUDE.md']);

  const convertedRt = db.getRoutine(promptRt.id)!;
  assert.equal(convertedRt.shape, 'pipeline');
  assert.equal(convertedRt.steps?.length, 2);

  // Link routine to latencyGoal, then delete latencyGoal and createdRule via System Upgrades.
  answer = {
    projects: [{ projectId: 'inferflex', status: 'changed', summary: 'Link routine to goal.' }],
    edits: [{ kind: 'routine', id: promptRt.id, patch: { goalId: latencyGoal.id } }],
  };
  await apply(await preview({ prompt: 'Link review pipeline to latency goal', projectIds: ['inferflex'] }));
  assert.equal(db.getRoutine(promptRt.id)?.goalId, latencyGoal.id);
  const vLinked = db.versions.current();

  answer = {
    projects: [{ projectId: 'inferflex', status: 'changed', summary: 'Remove goal and rule.' }],
    deleteGoals: [latencyGoal.id],
    deleteRules: [createdRule.id],
  };
  const deletePreview = await preview({
    prompt: 'Delete the latency goal and timeout rule',
    projectIds: ['inferflex'],
  });
  await apply(deletePreview);
  assert.equal(db.getGoal(latencyGoal.id), undefined);
  assert.equal(db.getRule(createdRule.id), undefined);
  assert.equal(db.getRoutine(promptRt.id)?.goalId, undefined);

  // Selective restore of the deleted goal re-links its routine; selective restore of rule restores it.
  await apply(
    await preview({
      restoreVersion: vLinked,
      scope: { kind: 'goal', id: latencyGoal.id },
    })
  );
  assert.equal(db.getGoal(latencyGoal.id)?.title, 'Cut enrichment tail latency');
  assert.equal(db.getRoutine(promptRt.id)?.goalId, latencyGoal.id);

  await apply(
    await preview({
      restoreVersion: vLinked,
      scope: { kind: 'rule', id: createdRule.id },
    })
  );
  assert.equal(db.getRule(createdRule.id)?.title, 'Guard feature enrichment timeouts');

  // Verify persistence across database reopen without unexpected startup drift version.
  const vFinal = db.versions.current();
  db.db.close();
  db = new RodeoDb(root);
  assert.equal(db.versions.current(), vFinal);
  assert.equal(db.getRoutine(promptRt.id)?.goalId, latencyGoal.id);
  assert.equal(db.getRule(createdRule.id)?.ruleContent, 'Always bound enrichment RPC timeouts and test fallback defaults.');
});
