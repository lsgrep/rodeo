import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  goalWorkflows,
  type GoalActionState,
  type GoalActionSummary,
  type GoalCycle,
  type GoalResult,
  type WorkSummary,
} from '@rodeo/protocol';
import { goalNextSteps } from '../src/components/goalNextSteps.ts';

const at = '2026-04-01T12:00:00Z';
const problem: WorkSummary = {
  id: 'p',
  projectId: 'project',
  revision: 1,
  title: 'What changed?',
  investigation: 'Partial answer',
};
const origin = { problemId: 'p', title: problem.title, checkedAt: at, passId: 'pass', verified: false };
const observation = {
  planId: 'plan',
  title: 'Compare return visits',
  instruction: 'Read the report',
  criterion: 'Compare two weeks',
  evidence: [],
};
const release = { at, day: at.slice(0, 10), reference: 'launch', workId: 'work' };
const report: GoalResult = {
  id: 'r',
  projectId: 'project',
  goalId: 'goal',
  actionId: 'a',
  actionTitle: 'Trial',
  origin,
  observation: { ...observation, release },
  at,
  kind: 'report',
  source: 'Report',
  evidence: 'No change',
  verdict: 'Unchanged',
  conclusion: 'Try another channel',
};

function cycle(...ids: string[]): GoalCycle {
  return {
    at,
    workflow: goalWorkflows.Prototype,
    events: ids.map((actionId) => ({
      at,
      stage: 'pause',
      problemId: 'p',
      actionId,
      detail: 'Action already exists',
    })),
  };
}
function action(id: string, state: Partial<GoalActionState>): GoalActionSummary {
  return {
    id,
    projectId: 'project',
    title: 'Trial ' + id,
    revision: 1,
    actionPlanId: 'plan',
    actionOrigin: origin,
    plans: [],
    actionState: {
      phase: 'release',
      status: 'approval',
      label: 'Approval',
      completed: 3,
      inconclusive: 0,
      total: 4,
      observation,
      ...state,
    },
  };
}

test('a single run can need both a post and a revision, with one link per action', () => {
  const draft = action('a', { materials: true });
  const patch = action('b', { phase: 'evaluate', evaluation: 'incomplete' });
  const work = { ...problem, id: 'work', origin: { id: 'b', round: 1, actionPlanId: 'plan' } };
  patch.plans = [{ ...work, id: 'old', origin: { ...work.origin, actionPlanId: 'old' } }, work];
  const run = cycle('b', 'a', 'a');
  const { steps, other } = goalNextSteps(run, [problem], [draft, patch, action('c', {})], []);
  assert.deepEqual(
    steps.map((s) => [s.button, s.destination]),
    [
      ['Open draft', 'a/next'],
      ['Review checks', 'work'],
    ]
  );
  assert.equal(steps[0].followUp, observation.title);
  assert.deepEqual(
    other.map((s) => s.id),
    ['c']
  );
  patch.plans.push({ ...work, id: 'another' });
  assert.equal(goalNextSteps(run, [], [patch], []).steps[0].destination, 'b/next');
});

test('draft review, launch and deployment are distinct gates even as the same run advances', () => {
  const run = cycle('a');
  function next(state: Partial<GoalActionState>) {
    return goalNextSteps(run, [], [action('a', state)], []).steps[0];
  }
  assert.equal(next({ phase: 'evaluate', materials: true }).button, 'Review draft');
  assert.equal(next({ phase: 'release', materials: true }).button, 'Open draft');
  assert.equal(next({ phase: 'release' }).button, 'Record release');
  assert.equal(next({ phase: 'evaluate', evaluation: 'ready' }).button, 'Review changes');
  assert.equal(next({ phase: 'acquire' }).button, 'Add evidence');
  assert.equal(next({ phase: 'design' }).button, 'Review proposals');
  assert.equal(next({ status: 'failed', phase: 'planning' }).destination, 'a');
  assert.equal(next({ status: 'blocked' }).kind, 'issue');
});

test('single rechecks do not inherit later work on the same problem', () => {
  const run = { ...cycle(), problemId: 'p' };
  const queue = goalNextSteps(run, [{ ...problem, investigation: 'Input needed' }], [action('a', {})], []);
  assert.deepEqual(
    queue.steps.map((s) => s.id),
    ['p']
  );
  assert.deepEqual(
    queue.other.map((s) => s.id),
    ['a']
  );
  const later = goalNextSteps(run, [problem], [action('a', {})], []);
  assert.equal(later.steps.length, 0);
  assert.equal(goalNextSteps(undefined, [], [action('a', {})], []).steps.length, 1);
});

test('running, waiting and dropped actions are never presented as ready to ship', () => {
  const actions = [
    action('a', { status: 'running' }),
    action('b', { status: 'waiting' }),
    { ...action('c', {}), dropReason: 'Stopped' },
  ];
  assert.deepEqual(goalNextSteps(cycle('a', 'b', 'c'), [], actions, []).steps, []);
});

test('only the current release needs a report and tracked metrics can wait for the next run', () => {
  const done = action('a', { phase: 'complete', status: 'done', observation: { ...observation, release } });
  const old = { ...report, observation: { ...observation, planId: 'prior' } };
  const run = cycle('a');
  assert.equal(goalNextSteps(run, [], [done], [old]).steps[0].destination, '#results/a/new');
  const recorded = goalNextSteps(run, [], [done], [report]);
  assert.equal(recorded.steps.length, 0);
  assert.equal(recorded.outcomes[0].result?.id, 'r');
  const tracking = { metricLabel: 'Visits', direction: 'higher' as const, targetValue: '10' };
  done.actionState.observation = { ...observation, release: { ...release, tracking } };
  const automatic = goalNextSteps(run, [], [done], []);
  assert.equal(automatic.steps.length, 0);
  assert.equal(automatic.outcomes.length, 1);
});

test('each paused result is linked until its source is checked again', () => {
  const run = cycle('a', 'b');
  run.events[0].resultId = 'r';
  run.events[1].resultId = 'other';
  const reports = [report, { ...report, id: 'other', actionId: 'b' }];
  const done = action('a', { phase: 'complete', status: 'done', observation: report.observation });
  const open = goalNextSteps(run, [problem], [done], reports);
  assert.deepEqual(
    open.steps.map((s) => s.destination),
    ['#results/a/r', '#results/b/other']
  );
  assert.equal(open.outcomes.length, 0);
  const closed = goalNextSteps(
    run,
    [{ ...problem, lastCheck: { at, summary: 'Rechecked', hasEarlier: true } }],
    [done],
    reports
  );
  assert.equal(closed.steps.length, 0);
  assert.equal(closed.outcomes.length, 1);
});

test('A replacement clears a failed retry from this run but leaves a later release visible', () => {
  const run = cycle('a');
  run.decisions = [
    {
      at,
      kind: 'prioritize',
      move: 'replace',
      gear: 'design',
      verdict: 'advance',
      rule: 'Impact',
      subject: 'Trial',
      reason: 'Test a different driver',
      actionId: 'a',
    },
  ];
  const failed = action('a', { status: 'failed', phase: 'planning' });
  assert.equal(goalNextSteps(run, [], [failed], []).steps.length, 0);
  const ready = action('a', { status: 'approval', phase: 'release' });
  assert.equal(goalNextSteps(run, [], [ready], []).steps[0].kind, 'release');
});
