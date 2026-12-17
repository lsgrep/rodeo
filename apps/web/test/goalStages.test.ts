import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  goalWorkflows,
  applyApproach,
  applyTopologyPreset,
  approachFor,
  builtInApproaches,
  goalEpistemicGear,
  methodFor,
  topologyFor,
  type GoalActionState,
  type GoalActionSummary,
  type GoalCheck,
  type GoalResult,
  type WorkSummary,
} from '@rodeo/protocol';
import {
  phaseSummaries,
  startingPoint,
  stoppingPoint,
  setStoppingPoint,
  workflowSummary,
} from '../src/components/workflowSettings.ts';
import { goalStages } from '../src/components/goalStages.ts';

const problem: WorkSummary = {
  id: 'p',
  title: 'Question',
  projectId: 'project',
  revision: 1,
  suggestionId: 's',
  investigation: 'Partial answer',
  lastCheck: { at: '2026-01-01', summary: 'Some evidence', hasEarlier: false },
};
const origin = { problemId: 'p', passId: 'e', title: 'Question', checkedAt: '2026-01-01', verified: false };
const observation = {
  planId: 'plan',
  title: 'Observe',
  instruction: 'Read the report',
  criterion: 'Compare two windows',
  evidence: [],
};
const check: GoalCheck = {
  cadence: 'manual',
  running: true,
  cycles: [
    {
      at: 'today',
      workflow: goalWorkflows.Prototype,
      events: [{ at: 'today', stage: 'discover', detail: 'Discover' }],
    },
  ],
};
function action(state: Partial<GoalActionState>): GoalActionSummary {
  return {
    id: 'a',
    title: 'An experiment',
    projectId: 'project',
    revision: 1,
    actionOrigin: origin,
    plans: [],
    actionState: {
      phase: 'design',
      status: 'running',
      label: 'Design',
      observation,
      total: 4,
      completed: 0,
      inconclusive: 0,
      ...state,
    },
  };
}

test('Follow discovery and a live recheck ahead of older approvals, then follow the new action', () => {
  const waiting = action({ status: 'approval' });
  const start = goalStages(check, [], [waiting], []);
  assert.equal(start.follow, 'Problems');
  assert.equal(start.phases.Problems.find((p) => p.tone === 'running')?.name, 'Discover');
  const cycle = structuredClone(check);
  const events = cycle.cycles![0].events;
  events.push({ stage: 'investigate', problemId: 'p', at: 'now', detail: 'Checking' });
  const active = goalStages(cycle, [problem], [waiting], []);
  assert.equal(active.follow, 'Problems');
  assert.equal(active.phases.Problems.find((p) => p.tone === 'running')?.name, 'Investigate');
  events.push({ stage: 'compare', problemId: 'p', actionId: 'a', at: 'now', detail: 'Comparing' });
  const design = goalStages(cycle, [problem], [action({ reviewing: true })], []);
  assert.equal(design.follow, 'Actions');
  assert.equal(design.phases.Actions.find((p) => p.tone === 'running')?.name, 'Review');
  assert.equal(design.phases.Problems.at(-1)?.tone, 'partial');
  assert.equal(
    goalStages(undefined, [problem], [waiting], []).phases.Actions.find((p) => p.tone === 'attention')?.name,
    'Review'
  );
});

test('Aggregate repeated evidence checks from the actual plan without inventing delivery steps', () => {
  const a = action({
    phase: 'acquire',
    status: 'approval',
    steps: [
      { kind: 'check', status: 'done', inconclusive: true },
      { kind: 'check', status: 'done' },
      { kind: 'acquire', status: 'approval' },
      { kind: 'investigate', status: 'waiting' },
    ],
  });
  const { phases } = goalStages(undefined, [problem], [a], []);
  assert.deepEqual(
    phases.Actions.map((p) => p.name),
    ['Check', 'Evidence', 'Investigate']
  );
  assert.equal(phases.Actions[0].tone, 'partial');
  assert.equal(phases.Actions[1].tone, 'attention');
});

test('Require acceptance and release before showing measured results, and keep inconclusive readings distinct', () => {
  const approval = action({
    phase: 'evaluate',
    evaluation: 'ready',
    status: 'approval',
    steps: [
      { kind: 'evaluate', status: 'approval' },
      { kind: 'release', status: 'waiting' },
    ],
  });
  const incomplete = action({ ...approval.actionState, evaluation: 'incomplete' });
  const blocked = goalStages(undefined, [problem], [incomplete], []);
  assert.equal(blocked.phases.Actions.find((p) => p.tone === 'attention')?.name, 'Evaluate');
  assert.ok(!blocked.phases.Actions.some((p) => p.name === 'Accept'));
  const pending = goalStages(undefined, [problem], [approval], []);
  assert.equal(pending.phases.Actions.find((p) => p.tone === 'attention')?.name, 'Accept');
  assert.ok(pending.phases.Results.every((p) => !p.tone));
  const deployed = {
    ...observation,
    release: { at: '2026-01-02', day: '2026-01-02', reference: 'release', workId: 'w' },
  };
  const done = action({ phase: 'complete', status: 'done', observation: deployed });
  const measuring = goalStages(undefined, [problem], [done], []);
  assert.equal(measuring.follow, 'Results');
  assert.equal(measuring.phases.Results[0].tone, 'waiting');
  const report: GoalResult = {
    id: 'r',
    projectId: 'project',
    goalId: 'g',
    actionId: 'a',
    actionTitle: 'Experiment',
    origin,
    observation: deployed,
    at: '2026-01-04',
    kind: 'report',
    source: 'Local report',
    verdict: 'Inconclusive',
    evidence: 'One visit',
    conclusion: 'Too early',
  };
  const end = goalStages(
    { cadence: 'manual', workflow: { ...goalWorkflows.Solutions, afterResult: 'pause' } },
    [problem],
    [done],
    [report]
  );
  assert.equal(end.follow, 'Results');
  assert.deepEqual(
    end.phases.Results.map((p) => [p.name, p.tone]),
    [
      ['Measure', 'done'],
      ['Assess', 'partial'],
      ['Review', undefined],
    ]
  );
});

test('Material actions show draft, approval and launch without a code build', () => {
  const prepared = action({
    phase: 'evaluate',
    status: 'approval',
    materials: true,
    steps: [
      { kind: 'design', status: 'done' },
      { kind: 'implement', status: 'done' },
      { kind: 'evaluate', status: 'approval' },
      { kind: 'release', status: 'waiting' },
    ],
  });
  const { phases, follow } = goalStages(undefined, [problem], [prepared], []);
  assert.equal(follow, 'Actions');
  assert.deepEqual(
    phases.Actions.map((p) => p.name),
    ['Propose', 'Review', 'Prepare draft', 'Approve draft', 'Launch']
  );
  assert.equal(phases.Actions.find((p) => p.tone === 'attention')?.name, 'Approve draft');
});

test('Changing an approach only replaces the methodology and phase instructions', () => {
  const existing = {
    ...goalWorkflows.Prototype,
    partial: 'pause' as const,
    focus: 'project direction',
    scope: 'materials' as const,
    entry: 'fresh' as const,
    method: { options: 'custom' },
  };
  assert.equal(approachFor(existing).name, 'Custom approach');
  const method = builtInApproaches[1];
  const next = applyApproach(existing, method);
  assert.equal(approachFor(next).name, method.name);
  assert.equal(methodFor(next, 'options'), method.method.options);
  assert.deepEqual(
    { ...next, approach: undefined, method: existing.method },
    { ...existing, approach: undefined }
  );
  assert.equal(startingPoint(next), 'fresh');
  assert.match(workflowSummary(next), /new questions first.*draft for your approval/);
  assert.match(phaseSummaries(next).Actions, /non-code options for verified answers only/);
  assert.equal(startingPoint({ ...next, discover: false }), 'off');
});
test('Stop choices map to existing routing and preserve manual gates', () => {
  const monitor = goalWorkflows.Monitor;
  assert.equal(stoppingPoint(monitor), 'findings');
  assert.deepEqual(setStoppingPoint(monitor, 'recommend'), goalWorkflows.Solutions);
  assert.deepEqual(setStoppingPoint(monitor, 'prepare'), goalWorkflows.Prototype);
  const gated = { ...goalWorkflows.Prototype, partial: 'pause' as const };
  const off = setStoppingPoint(gated, 'findings');
  assert.equal(off.partial, 'pause');
  assert.equal(off.reviewed, 'approval');
  assert.equal(stoppingPoint(off), 'findings');
  assert.deepEqual(setStoppingPoint(off, 'prepare'), gated);
  assert.equal(stoppingPoint(setStoppingPoint(gated, 'recommend')), 'recommend');
  assert.equal(setStoppingPoint({ ...gated, partial: 'recheck' }, 'recommend').partial, 'recheck');
});

test('Orthogonal topologies inherit their own stage templates, protect partial findings, and resolve epistemic gears', () => {
  const bottleneck = applyTopologyPreset(goalWorkflows.Solutions, 'bottleneck');
  assert.equal(topologyFor(bottleneck), 'bottleneck');
  assert.equal(bottleneck.partial, 'recheck');
  // Overriding one stage on Bottleneck analysis keeps the other 5 Bottleneck stages instead of reverting to levers
  const tunedBottleneck = { ...bottleneck, method: { review: 'Custom bottleneck gate' } };
  assert.equal(methodFor(tunedBottleneck, 'review'), 'Custom bottleneck gate');
  assert.equal(methodFor(tunedBottleneck, 'discovery'), builtInApproaches[1].method.discovery);

  const triage = applyTopologyPreset(goalWorkflows.Prototype, 'triage');
  assert.equal(topologyFor(triage), 'triage');
  assert.equal(triage.partial, 'recheck');
  assert.equal(triage.reviewed, 'prototype');

  // Legacy approach names map cleanly to orthogonal topologies
  assert.equal(
    topologyFor({ ...goalWorkflows.Solutions, approach: { name: 'Hypothesis testing', methodology: 'm' } }),
    'triage'
  );
  assert.equal(
    topologyFor({ ...goalWorkflows.Solutions, approach: { name: 'First principles', methodology: 'm' } }),
    'levers'
  );

  // Automatic epistemic gears follow observable goal maturity
  assert.equal(goalEpistemicGear({ hasMetrics: false }), 'measure');
  assert.equal(goalEpistemicGear({ hasMetrics: true }), 'eliminate');
  assert.equal(goalEpistemicGear({ hasMetrics: true, hasVerifiedFinding: true }), 'design');
  assert.equal(
    goalEpistemicGear({ hasMetrics: true, hasVerifiedFinding: true, hasAwaitingAttribution: true }),
    'attribute'
  );
});
