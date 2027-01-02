import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalReferences } from '../src/goals/references.js';
import { initialAgents } from '@rodeo/protocol';
import { launchReferences, resolveLaunchContext } from '../src/services/launchReferences.js';

const noSnapshot = () => assert.fail('Compact references should stay inline');

function catalog(withGoals = true) {
  const db = {
    listProjects: () => [
      { id: 'a', name: 'Alpha', repos: ['/demo'] },
      { id: 'b', name: 'Beta', repos: [] },
    ],
    listGoals: () =>
      ['a', 'b'].map((id) => ({
        id,
        projectId: id,
        title: 'Growth',
        brief: 'Plan for ' + id,
        metricLabel: 'DAU',
        targetValue: '50',
      })),
    listRoutines: () => [
      { id: 'funnel', projectId: 'b', title: 'Funnel', shape: 'metrics', reportSources: ['ga4'], promptTemplate: '' },
      { id: 'agent', projectId: 'b', title: 'Review', shape: 'prompt', promptTemplate: 'Review it' },
    ],
    listReadings: (id: string) =>
      id === 'funnel'
        ? [{ id: 'e', createdAt: '2026-12-01', summary: '16 visits', status: 'ok', rawOutput: 'raw-secret' }]
        : [],
    listOpenInbox: () => [],
    listRules: () => [],
    listRuns: () => [],
    listPipelineLabels: () => [],
    versions: { agents: () => initialAgents },
  };
  const store = db as unknown as Parameters<typeof launchReferences>[0];
  const source = withGoals ? goalReferences(store) : undefined;
  return launchReferences(store, source);
}

test('references expand only selected current workspace data, including duplicate titles across projects', () => {
  const choices = catalog();
  const goals = choices.filter((r) => r.kind === 'goal');
  assert.notEqual(goals[0].token, goals[1].token);
  const report = choices.find((r) => r.kind === 'report')!;
  const text = 'Compare ' + goals[1].token + ' with ' + report.token;
  const result = resolveLaunchContext(text, [{ ...goals[1], details: 'fake' }, report], choices, noSnapshot);
  assert.match(result, /Plan for b/);
  assert.match(result, /16 visits/);
  assert.match(result, /DAU/);
  assert.doesNotMatch(result, /Plan for a|raw-secret|fake/);
  assert(!JSON.stringify(choices).includes('Plan for b'));
});

test('a mention of a routine tells what it does, with its latest result', () => {
  const choices = catalog();
  const context = (id: string) => {
    const ref = choices.find((r) => r.id === id)!;
    return resolveLaunchContext('Explain ' + ref.token, [ref], choices, noSnapshot);
  };
  assert.match(context('funnel'), /"sources":\["ga4"\].*"summary":"16 visits"/);
  assert.doesNotMatch(context('funnel'), /raw-secret/);
  assert.match(context('agent'), /Review it/);
});

test('missing, mismatched, or unrequested records fail before dispatch', () => {
  const choices = catalog();
  const goal = choices.find((r) => r.kind === 'goal')!;
  const text = 'Review ' + goal.token;
  assert.match(resolveLaunchContext(text, [goal], choices, noSnapshot), /Plan for a/);
  assert.throws(() => resolveLaunchContext(text, [goal], [], noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, [{ ...goal, id: 'other' }], choices, noSnapshot), {
    statusCode: 409,
  });
  assert.throws(() => resolveLaunchContext('Review', [goal], choices, noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, undefined, choices, noSnapshot), { statusCode: 400 });
  assert.throws(() => resolveLaunchContext(goal.token, [goal], choices, noSnapshot), { statusCode: 400 });
  assert.equal(resolveLaunchContext('Inspect @scope/ui', undefined, [], noSnapshot), 'Inspect @scope/ui');
});

test('Core references work without Goals and omit goal details from project mentions', () => {
  const entries = catalog(false);
  assert.ok(entries.some((e) => e.kind === 'report'));
  assert.ok(!entries.some((e) => e.kind === 'goal'));
  const project = entries.find((e) => e.kind === 'project')!;
  assert.doesNotMatch(resolveLaunchContext('Review ' + project.token, [project], entries, noSnapshot), /Growth/);
  const extended = catalog();
  assert.match(resolveLaunchContext('Review ' + project.token, [project], extended, noSnapshot), /Growth/);
});

test('Claim DAG findings and built parts index into @mention launch references', () => {
  const db = {
    listProjects: () => [{ id: 'a', name: 'Alpha', repos: ['/demo'] }],
    listGoals: () => [{ id: 'g1', projectId: 'a', title: 'Checkout Reliability', brief: 'Zero duplicate orders' }],
    listOpenInbox: () => [],
    listRoutines: () => [],
    listRules: () => [],
    listRuns: () => [],
    listPipelineLabels: () => [],
    versions: { agents: () => initialAgents },
  };
  const parts = {
    views: () => [
      {
        goalId: 'g1',
        status: 'building',
        whole: { id: 'whole', title: 'Checkout Reliability', promise: 'Zero duplicate orders' },
        parts: [
          {
            id: 'h-queue',
            title: 'Invite Queue Starvation',
            kind: 'finding',
            state: 'done',
            resolution: 'verified',
            promise: 'Verify queue delay',
            report: 'p95 queue wait is 45 minutes under batching.',
            built: true,
          },
          {
            id: 'fix-worker',
            title: 'Immediate Worker Dispatch',
            state: 'done',
            promise: 'Switch worker to immediate dispatch',
            paths: ['src/worker.ts'],
            files: ['src/worker.ts'],
            report: 'Replaced batch cron with event trigger.',
            built: true,
          },
        ],
      },
    ],
  };
  const choices = launchReferences(
    db as unknown as Parameters<typeof launchReferences>[0],
    goalReferences(
      db as unknown as Parameters<typeof goalReferences>[0],
      parts as unknown as Parameters<typeof goalReferences>[1]
    )
  );
  const findingRef = choices.find((r) => r.id === 'claim:g1/h-queue')!;
  const actionRef = choices.find((r) => r.id === 'claim:g1/fix-worker')!;
  assert.ok(findingRef);
  assert.ok(actionRef);
  const expanded = resolveLaunchContext(
    `Follow up on ${findingRef.token} and ${actionRef.token}`,
    [findingRef, actionRef],
    choices,
    noSnapshot
  );
  assert.match(expanded, /45 minutes under batching/);
  assert.match(expanded, /Replaced batch cron with event trigger/);
});
