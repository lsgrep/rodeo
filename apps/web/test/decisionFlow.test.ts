import { researchHistory, type GoalGraph } from '@rodeo/protocol';
import { goalLineage } from '../src/components/goalLineage.ts';
import { investigationNext } from '../src/components/investigationStatus.ts';
import { buildDecisionGraph, bundleSources } from '../src/components/decisionGraph.ts';
import { layoutDecisions } from '../src/components/decisionLayout.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkRecord, SupervisorPass } from '@rodeo/protocol';
import { decisionOutcome, decisionRow, decisionSteps } from '../src/components/decisionFlow.ts';

const data: WorkRecord = {
  id: 'test',
  title: 'Daily users',
  prompt: 'Find active users',
  projectId: 'demo',
  repo: 'demo',
  revision: 1,
  basis: 0,
  rounds: [],
  findings: [],
};
const job: SupervisorPass = {
  id: '1',
  at: '',
  basis: 0,
  round: 0,
  focus: '',
  provider: 'codex',
  status: 'running',
  stage: 'plan',
  sources: [],
  memory: [],
  activity: [],
  loop: { id: 'session', step: 1 },
};
const route: NonNullable<SupervisorPass['route']> = {
  kind: 'measure',
  action: 'analytics',
  argument: '/play',
  question: 'How many?',
  reason: 'Check traffic',
  claim: 'We had visitors',
  stopIf: 'Missing data',
  branches: 0,
};

test('The active card follows planning, reading, and verification without assuming success', () => {
  assert.equal(decisionRow(data, job).action.state, 'live');
  const read: SupervisorPass = { ...job, route, stage: 'collect' };
  assert.equal(decisionRow(data, read).target, '/play');
  assert.equal(decisionRow(data, read).result.state, 'waiting');
  const failed = decisionRow(data, {
    ...read,
    status: 'failed',
    activity: [{ kind: 'error', title: 'No series', elapsedMs: 42 }],
  });
  assert.equal(failed.result.state, 'error');
  assert.equal(failed.result.detail, 'No series');
  const verify = decisionRow(data, {
    ...read,
    stage: 'verify',
    activity: [{ kind: 'step', title: 'Checking', provider: 'claude', elapsedMs: 5 }],
  });
  assert.equal(verify.action.state, 'done');
  assert.equal(verify.result.state, 'live');
  assert.equal(verify.result.by, 'Claude');
});

test('Partial evidence and an exhausted investigation stay distinct from verified answers', () => {
  const partial: SupervisorPass = {
    ...job,
    route,
    status: 'ready',
    stage: 'verify',
    verification: {
      verdict: 'supported',
      conclusion: 'Visits only',
      answersProblem: false,
      limit: 'No gameplay event',
      citations: ['R1'],
      next: 'Check tracking',
      provider: 'claude',
    },
  };
  assert.equal(decisionRow(data, partial).result.title, 'Partial support');
  assert.equal(
    decisionOutcome(data, { ...partial, loop: { ...job.loop!, outcome: 'limit' } })?.state,
    'partial'
  );
  const complete: SupervisorPass = {
    ...partial,
    verification: { ...partial.verification!, answersProblem: true },
  };
  assert.equal(decisionRow(data, complete).result.title, 'Supported');
  assert.equal(decisionRow({ ...data, kind: 'fix' }, complete).result.state, 'partial');
  assert.equal(
    decisionRow(data, { ...partial, verification: { ...partial.verification!, verdict: 'contradicted' } })
      .result.state,
    'error'
  );
});

test('History scopes the diagram to a single automatic loop or standalone step', () => {
  const second = { ...job, id: '2', loop: { id: 'session', step: 2 } };
  const single = { ...job, id: '3', loop: undefined };
  const archive = {
    ...data,
    passes: [job, second, single, { ...job, id: '4', loop: { id: 'other', step: 1 } }],
  };
  assert.deepEqual(decisionSteps(archive, second), [job, second]);
  assert.deepEqual(decisionSteps(archive, single), [single]);
});

test('Comparison shows the actual team, reviewer and owner decision for the linked round', () => {
  const record: WorkRecord = {
    ...data,
    rounds: [
      {
        team: ['claude', 'agy'],
        at: '',
        basis: 0,
        focus: '',
        evidence: [],
        memory: [],
        status: 'ready',
        proposals: [],
        activity: [],
        review: {
          reviewer: 'codex',
          recommendation: 'investigate',
          rationale: 'Need more data',
          objection: 'Missing baseline',
          unknown: 'Traffic',
          changed: '',
          nextStep: 'Check traffic',
          synthesis: null,
        },
        decision: { at: '', choice: 'hold', reason: 'Waiting for measurements' },
      },
    ],
  };
  const comparison: SupervisorPass = {
    ...job,
    route: { ...route, action: 'explore' },
    loop: { ...job.loop!, comparison: 1 },
  };
  const row = decisionRow(record, comparison);
  assert.equal(row.target, 'Claude + Antigravity');
  assert.equal(row.result.by, 'Codex');
  assert.equal(row.result.title, 'Investigate further');
  assert.equal(decisionOutcome(record, comparison)?.detail, 'Waiting for measurements');
});

test('Strategy changes, skipped checks and the optional budget remain visible in history', () => {
  const pivot = 'Switching to Claude. Check a different source.';
  const step: SupervisorPass = {
    ...job,
    route,
    provider: 'claude',
    status: 'ready',
    activity: [{ kind: 'warning', title: 'Already checked', elapsedMs: 100 }],
    loop: { id: 'session', step: 9, pivot, outcome: 'budget', budgetMinutes: 5 },
  };
  const row = decisionRow(data, step);
  assert.equal(row.action.by, 'Claude');
  assert.ok(row.action.detail.startsWith(pivot));
  assert.equal(row.result.title, 'Skipped');
  assert.equal(decisionOutcome(data, step)?.title, 'Time budget reached');
});

test('Attribution conflicts stay visible in the decision graph', () => {
  const row = decisionRow(data, {
    ...job,
    route: { ...route, action: 'attribution' },
    status: 'ready',
    verification: {
      provider: 'claude',
      verdict: 'inconclusive',
      conclusion: 'Session totals differ',
      answersProblem: false,
      citations: ['R1'],
      next: 'Inspect session attribution',
      limit: 'Missing hostname',
      reconciliation: { status: 'conflict', detail: '225 events without sessions', sources: ['R1'] },
    },
  });
  assert.equal(row.action.title, 'Check session attribution');
  assert.equal(row.result.title, 'Evidence conflicts');
  assert.equal(row.result.detail, '225 events without sessions');
});

const reports = { analytics: true, attribution: false, accounts: false, search: true };
function verified(id: string, step: number, ids: string[]): SupervisorPass {
  return {
    ...job,
    id,
    stage: 'verify',
    status: 'ready',
    route,
    loop: { id: 'run', step, tools: reports },
    observation: { id: 'R1', label: 'Reading ' + step, text: 'Raw ' + step, kind: 'report' },
    sources: ids.map((id) => ({ id, label: 'Source ' + id, text: 'Contents ' + id, kind: 'report' })),
    verification: {
      provider: 'claude',
      verdict: 'inconclusive',
      answersProblem: false,
      conclusion: 'More evidence needed',
      next: 'Read the report',
      limit: 'No coverage',
      reconciliation: { status: 'conflict', detail: 'Different populations', sources: ['R1', ...ids] },
      citations: ['R1', ...ids],
    },
  };
}

test('Stored tool snapshots, source reuse, pivots and blockers form a graph scoped to one run', () => {
  const first = verified('first', 1, ['S1']);
  const second = verified('second', 2, ['T2', 'S1']);
  second.provider = 'agy';
  second.sources[0] = { ...first.observation!, id: 'T2' };
  second.sources.push({ id: 'S2', label: 'Not cited', kind: 'report', text: 'Extra' });
  second.loop = {
    ...second.loop!,
    pivot: 'Need a different signal',
    outcome: 'blocked',
    reason: 'Missing production access',
  };
  const model = buildDecisionGraph({ ...data, passes: [job, first, second] }, second);
  const nodes = (kind: string) => model.nodes.filter((n) => n.kind === kind);
  assert.equal(nodes('tools').length, 1);
  assert.deepEqual(nodes('tools')[0].tools, ['GA4', 'Search Console']);
  assert.equal(nodes('action').length, 2);
  assert.equal(nodes('source').length, 3);
  assert.equal(nodes('check')[0].card.title, 'Evidence conflicts');
  assert.equal(nodes('pivot')[0].card.title, 'Agent changed');
  assert.equal(nodes('blocker')[0].card.detail, 'Missing production access');
  const reading = nodes('source').find((n) => n.source?.label === 'Reading 1')!;
  assert.deepEqual(
    model.edges.filter((e) => e.source === reading.id).map((e) => e.target),
    nodes('check').map((n) => n.id)
  );
  assert.equal(model.edges.filter((e) => e.relation === 'compares').length, 5);
});

test('Evidence bundles preserve distinct consumers and original sources for expansion', () => {
  const first = verified('first', 1, ['S1', 'S2', 'S3', 'S4']);
  const second = verified('second', 2, ['S1', 'S2', 'S3', 'S4']);
  second.sources[3].text = 'New reading';
  second.loop!.tools = { ...reports, accounts: true };
  const model = buildDecisionGraph({ ...data, passes: [first, second] }, second);
  const compact = bundleSources(model);
  assert.equal(model.nodes.filter((n) => n.source).length, 7);
  assert.equal(model.nodes.filter((n) => n.kind === 'tools').length, 2);
  const bundle = compact.nodes.find((n) => n.members)!;
  assert.deepEqual(
    bundle.members!.map((n) => n.source!.id),
    ['S1', 'S2', 'S3']
  );
  assert.equal(compact.edges.filter((e) => e.source === bundle.id).length, 2);
  assert.equal(compact.nodes.filter((n) => n.source?.id === 'S4').length, 2);
  for (const m of [model, compact])
    for (const vertical of [true, false]) {
      const { nodes, edges, width, height } = layoutDecisions(m, vertical);
      assert.ok(width > 0 && height > 0);
      const byId = new Map(nodes.map((n) => [n.id, n]));
      assert.equal(byId.size, nodes.length);
      for (const e of edges) {
        const from = byId.get(e.source)!,
          to = byId.get(e.target)!;
        assert.ok(
          vertical
            ? from.position.y + from.height < to.position.y
            : from.position.x + from.width < to.position.x
        );
        assert.ok(e.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
      }
      for (const [i, a] of nodes.entries())
        for (const b of nodes.slice(i + 1)) {
          assert.ok(
            a.position.x + a.width <= b.position.x ||
              b.position.x + b.width <= a.position.x ||
              a.position.y + a.height <= b.position.y ||
              b.position.y + b.height <= a.position.y
          );
        }
    }
});

test('An incomplete parallel comparison only forwards successful proposal branches to review', () => {
  const pass = {
    ...job,
    route: { ...route, action: 'explore' as const },
    loop: { ...job.loop!, comparison: 1 },
  };
  const round: WorkRecord['rounds'][number] = {
    at: '',
    basis: 0,
    status: 'running',
    team: ['agy', 'codex', 'claude'],
    focus: '',
    evidence: [],
    memory: [],
    activity: [
      {
        provider: 'agy',
        key: 'proposal-failure/agy',
        kind: 'warning',
        title: 'Agent unavailable',
        elapsedMs: 9,
      },
    ],
    proposals: [
      {
        author: 'codex',
        strategy: {
          name: 'Try visits',
          test: '',
          steps: [],
          checks: [],
          sources: [],
          experience: '',
          risk: '',
          hypothesis: '',
          stopIf: '',
        },
      },
    ],
  };
  const graph = buildDecisionGraph({ ...data, passes: [pass], rounds: [round] }, pass);
  const agents = graph.nodes.filter((n) => n.kind === 'proposal');
  assert.deepEqual(
    agents.map((n) => n.card.state),
    ['error', 'done', 'live']
  );
  assert.deepEqual(
    graph.edges.filter((e) => e.relation === 'reviews').map((e) => e.source),
    [agents[1].id]
  );
  assert.equal(
    graph.nodes.some((n) => n.kind === 'tools'),
    false
  );
});

import { buildActionGraph, progressFor } from '../src/components/actionGraph.ts';
import type { ActionPlan, FindingAction } from '@rodeo/protocol';
test('Action graph follows arbitrary branches and rejoins. Missing inputs gate only their descendants', () => {
  const task = (id: string, kind: FindingAction['kind'], dependsOn: string[]): FindingAction => ({
    id,
    kind,
    dependsOn,
    agent: kind === 'acquire' ? 'owner' : 'codex',
    title: id,
    criterion: id,
    instruction: id,
    evidence: ['C1/R1'],
    attempts: [],
  });
  const plan: ActionPlan = {
    id: 'plan',
    passId: job.id,
    head: job.id,
    focus: '',
    basis: 0,
    round: 0,
    verified: false,
    at: '',
    provider: 'codex',
    status: 'idle',
    answer: 'Test',
    sources: [],
    activity: [],
    actions: [
      task('visits', 'investigate', []),
      task('report', 'acquire', []),
      task('check', 'investigate', ['report']),
      task('compare', 'design', ['visits', 'check']),
    ],
  };
  const graph = buildActionGraph(data, plan, job);
  assert.deepEqual(
    graph.edges.map((e) => [e.source, e.target]),
    [
      ['plan', 'plan/visits'],
      ['plan', 'plan/report'],
      ['plan/report', 'plan/check'],
      ['plan/visits', 'plan/compare'],
      ['plan/check', 'plan/compare'],
    ]
  );
  const { states } = progressFor(data, plan);
  assert.deepEqual([...states.values()], ['ready', 'approval', 'waiting', 'waiting']);
  for (const vertical of [false, true]) {
    const map = layoutDecisions(graph, vertical);
    const axis = vertical ? 'y' : 'x';
    for (const edge of map.edges)
      assert.ok(
        map.nodes.find((n) => n.id === edge.source)!.position[axis] <
          map.nodes.find((n) => n.id === edge.target)!.position[axis]
      );
  }
});

test('A read without usable evidence is visible but does not inflate progress', () => {
  const plan: ActionPlan = {
    id: 'run',
    passId: job.id,
    head: job.id,
    focus: '',
    basis: 0,
    round: 0,
    verified: true,
    at: '',
    provider: 'codex',
    status: 'idle',
    answer: 'Known',
    sources: [],
    activity: [],
    actions: [
      {
        kind: 'check',
        id: 'check',
        dependsOn: [],
        agent: 'codex',
        read: { action: 'events', argument: '2026-01-01 2026-01-07 /entry' },
        title: 'Measure visits',
        criterion: 'Check volume',
        instruction: 'Compare',
        evidence: [],
        attempts: [{ at: '', status: 'done', unavailable: true, result: 'No rows' }],
      },
      {
        kind: 'design',
        id: 'design',
        dependsOn: ['check'],
        agent: 'codex',
        title: 'Reconsider',
        criterion: 'Revisit',
        instruction: 'Compare',
        evidence: [],
        attempts: [],
      },
    ],
  };
  const graph = buildActionGraph(data, plan, job);
  const progress = progressFor(data, plan);
  assert.equal(progress.count, 0);
  assert.equal(progress.inconclusive, 1);
  assert.equal(progress.next?.id, 'design');
  assert.equal(graph.nodes[1].badge, 'Inconclusive');
  assert.equal(graph.nodes[1].card.state, 'partial');
  assert.equal(graph.nodes[2].card.state, 'ready');
});

import { buildWorkflowGraph } from '../src/components/actionGraph.ts';
import { buildRunGraph } from '../src/components/decisionGraph.ts';
test('One canvas links a finding to a comparison, its review and the follow-up check', () => {
  const pass = verified('origin', 1, ['S1']);
  const round: WorkRecord['rounds'][number] = {
    at: '',
    basis: 0,
    status: 'ready',
    team: ['codex'],
    focus: '',
    memory: [],
    evidence: [],
    activity: [],
    proposals: [
      {
        author: 'codex',
        strategy: {
          name: 'Try visits',
          test: '',
          steps: [],
          checks: [],
          sources: [],
          experience: '',
          risk: '',
          hypothesis: '',
          stopIf: '',
        },
      },
    ],
    review: {
      reviewer: 'claude',
      recommendation: 'investigate',
      synthesis: null,
      rationale: 'Need data',
      objection: '',
      unknown: '',
      nextStep: '',
      changed: '',
    },
  };
  const record = { ...data, rounds: [round], passes: [pass] };
  const comparison: SupervisorPass = {
    ...pass,
    round: 0,
    status: 'ready',
    loop: { id: 'review', step: 1, comparison: 1, outcome: 'review' },
  };
  assert.equal(investigationNext({ ...record, passes: [comparison] })?.label, 'View review');
  const check: FindingAction = {
    id: 'more',
    kind: 'check',
    dependsOn: ['compare'],
    title: 'Check',
    agent: 'codex',
    criterion: '',
    instruction: '',
    evidence: [],
    attempts: [],
  };
  const plan: ActionPlan = {
    id: 'plan',
    passId: pass.id,
    head: pass.id,
    focus: '',
    basis: 0,
    round: 1,
    verified: false,
    at: '',
    provider: 'codex',
    status: 'idle',
    answer: 'Test',
    sources: [],
    activity: [],
    actions: [
      {
        ...check,
        id: 'compare',
        title: 'Compare',
        kind: 'comparison',
        dependsOn: [],
        attempts: [{ at: '', status: 'done', result: '', round: 1 }],
      },
      check,
    ],
  };
  const action = {
    ...record,
    actionOrigin: {
      problemId: 'source',
      passId: pass.id,
      verified: false,
      title: 'Question',
      checkedAt: pass.at,
    },
  };
  const detached = buildWorkflowGraph(action, pass, plan);
  assert.equal(detached.nodes[0].caption, 'Source finding');
  assert.ok(detached.nodes.some((n) => n.page === 'review'));
  assert.ok(!detached.nodes.some((n) => n.kind === 'action'));
  assert.ok(!buildWorkflowGraph({ ...record, rounds: [] }, pass).nodes.some((n) => n.task));
  const graph = buildWorkflowGraph(record, pass, plan);
  const page = graph.nodes.find((n) => n.page === 'review')!;
  assert.equal(page.round, 1);
  assert.equal(graph.nodes.find((n) => n.page === 'codex')?.caption, 'Proposal A');
  assert.ok(graph.edges.some((e) => e.source === page.id && e.target === 'plan/more'));
  assert.equal(graph.nodes.find((n) => n.page === 'codex')?.card.detail, 'Try visits');
  assert.equal(graph.nodes.filter((n) => n.kind === 'action').length, 1);
  assert.ok(layoutDecisions(graph).width > 0);
  assert.deepEqual(
    buildRunGraph(record, 1).nodes.map((n) => n.page),
    ['investigation', 'codex', 'review']
  );
  assert.deepEqual(
    buildRunGraph(data, 0).nodes.map((n) => n.page),
    ['investigation']
  );
});

test('Overview and canvas share one next action for live, paused, review and answered checks', () => {
  const next = (pass: SupervisorPass) => investigationNext({ ...data, passes: [pass] })?.label;
  assert.equal(next(job), 'Live activity');
  const paused: SupervisorPass = {
    ...job,
    route,
    status: 'ready',
    loop: { ...job.loop!, outcome: 'blocked' },
  };
  assert.equal(next(paused), 'Give direction');
  const partial: SupervisorPass = {
    ...paused,
    observation: { id: 'R1', kind: 'report', label: 'Visits', text: '2 users' },
    verification: {
      provider: 'claude',
      verdict: 'supported',
      conclusion: 'Two visits',
      answersProblem: false,
      limit: 'Visits only',
      next: 'Check starts',
      citations: ['R1'],
    },
  };
  assert.equal(next(partial), 'Give direction');
  const blocked = investigationNext({ ...data, passes: [partial] });
  assert.ok(blocked?.action === 'respond' && blocked.kind === 'blocked');
  assert.equal(blocked.detail, 'Check starts');
  assert.equal(next({ ...partial, loop: { ...job.loop!, outcome: 'input' } }), 'Reply to Rodeo');
  const verified: SupervisorPass = {
    ...partial,
    verification: { ...partial.verification!, answersProblem: true },
    loop: { ...job.loop!, outcome: 'answer' },
  };
  assert.equal(next(verified), 'Review answer');
  assert.equal(investigationNext({ ...data, dropReason: 'Archived', passes: [verified] }), undefined);
  assert.equal(
    investigationNext({
      ...data,
      basis: 1,
      findings: [{ id: 'E1', kind: 'analysis', source: 'Verified check', text: 'Two visits', at: '' }],
      passes: [{ ...verified, recorded: { resolved: true, at: '', note: 'Saved', findingId: 'E1' } }],
    })?.label,
    'Plan next steps'
  );
});

test('Only a current blocker or question asks the owner to step in', () => {
  const pass: SupervisorPass = {
    ...job,
    status: 'ready',
    loop: { ...job.loop!, outcome: 'blocked', reason: 'No new lead' },
    verification: {
      provider: 'claude',
      verdict: 'inconclusive',
      conclusion: 'Unknown',
      answersProblem: false,
      limit: 'Unavailable',
      next: 'Check again',
      citations: [],
      assessment: {
        answer: 'Unknown',
        gap: 'Missing logs',
        needs: 'live-site',
        impact: 'unchanged',
        next: 'Check the deployed page.',
      },
    },
  };
  const item = { ...data, passes: [pass] };
  const request = investigationNext(item);
  assert.ok(request?.action === 'respond');
  assert.equal(request.title, 'Live site required');
  assert.equal(request.detail, 'Check the deployed page.');
  const end = buildDecisionGraph(item, pass).nodes.at(-1)!;
  assert.equal(end.caption, 'Your turn');
  assert.equal(end.card.title, request.title);
  assert.equal(buildDecisionGraph({ ...item, basis: 1 }, pass).nodes.at(-1)!.caption, 'Paused');
  const change = (patch: Partial<SupervisorPass>) =>
    investigationNext({ ...data, passes: [{ ...pass, ...patch }] });
  const question = change({
    route: { ...route, action: 'ask', argument: 'Count guest visits?' },
    loop: { ...job.loop!, outcome: 'input' },
  });
  assert.ok(question?.action === 'respond' && question.kind === 'input');
  assert.equal(question.detail, 'Count guest visits?');
  const missing = change({ verification: undefined });
  assert.ok(missing?.action === 'respond');
  assert.equal(missing.detail, 'No new lead');
  for (const outcome of ['budget', 'stopped', 'changed', 'answer'] as const)
    assert.notEqual(change({ loop: { ...job.loop!, outcome } })?.action, 'respond');
  assert.notEqual(change({ status: 'running' })?.action, 'respond');
  assert.notEqual(investigationNext({ ...item, basis: 1 })?.action, 'respond');
  assert.notEqual(investigationNext({ ...item, dropReason: 'Archived' })?.action, 'respond');
});

test('A single session shows individual reads feeding one review and a partial finding', () => {
  const source = { id: 'R1', label: 'Project activity', kind: 'report' as const, text: 'Seven users' };
  const first: SupervisorPass = {
    ...job,
    stage: 'collect',
    status: 'ready',
    route,
    observation: source,
    loop: { ...job.loop!, session: true },
  };
  const second: SupervisorPass = {
    ...job,
    id: '2',
    stage: 'verify',
    status: 'ready',
    route: { ...route, action: 'answer', claim: 'Seven users' },
    loop: { ...job.loop!, step: 2, session: true, outcome: 'blocked' },
    sources: [{ ...source, id: 'T1' }],
    verification: {
      provider: 'claude',
      verdict: 'supported',
      answersProblem: false,
      conclusion: 'Seven users',
      limit: 'Chat only',
      next: 'Measure app users',
      citations: ['T1'],
      assessment: {
        answer: 'Seven chat users',
        gap: 'Whole app unknown',
        next: 'Measure app users',
        impact: 'narrows',
        needs: 'external-report',
      },
    },
  };
  const item = { ...data, passes: [first, second] };
  const graph = buildDecisionGraph(item, second);
  assert.equal(graph.nodes.filter((n) => n.kind === 'check').length, 1);
  assert.equal(graph.nodes.filter((n) => n.kind === 'source').length, 1);
  assert.equal(graph.nodes.find((n) => n.kind === 'source')?.caption, 'T1 · Cited');
  assert.equal(graph.nodes.find((n) => n.kind === 'source')?.source?.id, 'T1');
  assert.equal(graph.nodes.at(-1)?.card.title, 'Partial answer');
  assert.equal(graph.nodes.at(-1)?.card.detail, 'Seven chat users');
  assert.equal(investigationNext(item)?.label, 'Review findings');
});

test('The canvas shows the simulated download separately from the baseline and its observation', () => {
  const first = verified('first', 1, []);
  const second = verified('second', 2, []);
  first.route = { ...route, action: 'browser', argument: '/play/' };
  second.route = { ...route, action: 'browser', argument: '/play/ block game.wasm' };
  second.observation = { ...second.observation!, browserSummary: 'Progress 25% · 32s observed' };
  const model = buildDecisionGraph({ ...data, passes: [first, second] }, second);
  const actions = model.nodes.filter((n) => n.kind === 'action');
  assert.deepEqual(
    actions.map((n) => n.card.title),
    ['Check live page', 'Simulate download failure']
  );
  assert.match(actions[1].card.detail, /game\.wasm/);
  const reading = model.nodes.find((n) => n.source?.browserSummary)!;
  assert.equal(reading.card.detail, second.observation.browserSummary);
  assert.ok(model.edges.some((e) => e.source === actions[1].id && e.target === reading.id));
});

test('The action canvas joins supporting findings and branches to dated results only for its own release', () => {
  const source = {
    problemId: 'original',
    title: 'Reach',
    checkedAt: '2026-12-01',
    passId: job.id,
    verified: true,
  };
  const action = { ...data, actionOrigin: source };
  const plan: ActionPlan = {
    id: 'delivery',
    passId: job.id,
    head: job.id,
    basis: 0,
    round: 0,
    focus: '',
    verified: true,
    at: '',
    provider: 'codex',
    status: 'idle',
    answer: 'Little traffic',
    sources: [],
    activity: [],
    supporting: [{ ...source, problemId: 'other', passId: 'other-reading', answer: 'Low retention' }],
    resultPlan: {
      title: 'Assess retention',
      instruction: 'Compare cohorts',
      criterion: 'Compare return visits',
      evidence: [],
    },
    actions: (['design', 'implement', 'evaluate', 'release'] as const).map((kind, i, kinds) => ({
      id: kind,
      kind,
      agent: 'codex',
      title: kind,
      criterion: kind,
      instruction: kind,
      evidence: [],
      attempts: [],
      dependsOn: i ? [kinds[i - 1]] : [],
    })),
  };
  const before = buildActionGraph(action, plan, job);
  assert.ok(
    before.edges.some((e) => e.source === 'delivery/finding/other-reading' && e.target === 'delivery/design')
  );
  assert.equal(before.nodes.filter((n) => n.task).at(-1)?.task?.kind, 'release');
  assert.ok(!before.nodes.some((n) => n.resultId));
  const link = before.nodes.find((n) => n.kind === 'resultPlan');
  assert.equal(link?.badge, 'Awaiting release');
  assert.equal(link?.card.detail, plan.resultPlan!.title);
  assert.ok(before.edges.some((e) => e.source === 'delivery/release' && e.target === link?.id));
  assert.ok(!link?.task);
  assert.ok(
    !buildActionGraph(action, { ...plan, resultPlan: undefined }, job).nodes.some(
      (n) => n.kind === 'resultPlan'
    )
  );
  const result: import('@rodeo/protocol').GoalResult = {
    id: 'first',
    at: '2026-12-04',
    kind: 'report',
    goalId: 'goal',
    projectId: data.projectId,
    actionId: data.id,
    actionTitle: data.title,
    origin: source,
    observation: { ...plan.resultPlan!, planId: plan.id },
    verdict: 'Inconclusive',
    source: 'Counts',
    evidence: 'Few visits',
    conclusion: 'Check again',
    window: { start: '2026-12-02', end: '2026-12-04' },
  };
  const graph = buildActionGraph(action, plan, job, [
    result,
    { ...result, id: 'second', verdict: 'Regressed' },
    { ...result, id: 'other', observation: { ...result.observation, planId: 'earlier' } },
  ]);
  assert.deepEqual(
    graph.edges
      .filter((e) => e.source === 'delivery/release')
      .map((e) => e.target)
      .sort(),
    ['result/first', 'result/second']
  );
  assert.ok(!graph.nodes.some((n) => n.kind === 'resultPlan'));
  assert.equal(graph.nodes.find((n) => n.resultId === 'second')?.card.state, 'error');
  for (const vertical of [false, true])
    assert.equal(layoutDecisions(graph, vertical).nodes.length, graph.nodes.length);
});

test('One investigation groups related steps, filters context and never promotes notes to findings', () => {
  const first = verified('one', 1, ['S1']);
  first.sources[0].kind = 'context';
  first.verification!.citations = ['S1', 'unknown'];
  const second = verified('two', 2, ['S1']);
  second.sources.push({ id: 'S1', label: 'Duplicate', kind: 'report', text: 'Copy' });
  const legacy = verified('old', 1, []);
  delete legacy.loop;
  const history = researchHistory({
    ...data,
    findings: [{ id: 'note', source: 'Owner', kind: 'direction', text: 'Check it', at: '' }],
    passes: [legacy, first, second],
  });
  assert.deepEqual(
    history.investigations.map((i) => i.passIds),
    [['old'], ['one', 'two']]
  );
  assert.deepEqual(
    history.findings.map((f) => f.passId),
    ['old', 'two']
  );
  const finding = history.findings[1];
  assert.deepEqual(
    finding.evidence.map((e) => e.id),
    ['S1', 'R1']
  );
  assert.equal(finding.status, 'disputed');
  assert.ok(finding.limitations.includes('Different populations'));
  assert.deepEqual(history.investigations[1].findingIds, [finding.id]);
  assert.equal(finding.investigationId, history.investigations[1].id);
});

test('Default view shows the latest check and the historical check that informed an action', () => {
  const passes = ['first', 'second', 'third'].map((id) => {
    const p = verified(id, 1, []);
    p.loop!.id = id;
    return p;
  });
  const { problem, investigations, findings } = researchHistory({ ...data, passes });
  const graph: GoalGraph = {
    goalId: 'goal',
    problems: [problem],
    investigations,
    findings,
    results: [],
    decisions: [],
    approaches: [],
    actions: [
      {
        id: 'action',
        title: 'Trial',
        projectId: 'demo',
        origin: {
          problemId: problem.id,
          passId: 'first',
          title: problem.title,
          checkedAt: '',
          verified: false,
        },
        plans: [{ id: 'plan', findingIds: [findings[0].id], executionPlanIds: [] }],
      },
    ],
  };
  const view = goalLineage(graph, false);
  assert.deepEqual(view.investigations, [investigations[0], investigations[2]]);
  assert.deepEqual(view.findings, [findings[0], findings[2]]);
  assert.deepEqual([...view.inputs.get('action')!], [findings[0].id]);
  assert.deepEqual(goalLineage(graph, true).findings, findings);
});
