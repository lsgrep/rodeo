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
    listSavedChecks: () => [
      {
        id: 'check',
        projectId: 'b',
        title: 'Funnel',
        entries: [{ id: 'e', createdAt: '2026-12-01', summary: '16 visits', rawOutput: 'raw-secret' }],
      },
    ],
    listOpenInbox: () => [],
    listPlaybooks: () => [],
    listMonitors: () => [],
    listRsiLoops: () => [],
    listRoutines: () => [],
    listRules: () => [],
    listRuns: () => [],
    listPipelineLabels: () => [],
    versions: { agents: () => initialAgents },
  };
  const problems = {
    list: () => [{ id: 'p', title: 'Activation', projectId: 'a', investigation: 'Open' }],
    suggestions: () => [],
    investigation: () => ({
      id: 'p',
      title: 'Activation',
      prompt: 'What blocks activation?',
      rounds: [],
      findings: [
        { id: 'c', kind: 'observation', text: 'Users drop off early' },
        { id: 'old', kind: 'observation', text: 'Retired note', retiredAt: '2026-12-12' },
      ],
    }),
  };
  const store = db as unknown as Parameters<typeof launchReferences>[0];
  const source = withGoals
    ? goalReferences(store, problems as unknown as Parameters<typeof goalReferences>[1])
    : undefined;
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
  assert(!choices.some((r) => r.title === 'Retired note'));
  assert(!JSON.stringify(choices).includes('Plan for b'));
});

test('missing, mismatched, or unrequested records fail before dispatch', () => {
  const choices = catalog();
  const problem = choices.find((r) => r.kind === 'problem')!;
  const text = 'Review ' + problem.token;
  assert.match(resolveLaunchContext(text, [problem], choices, noSnapshot), /What blocks activation/);
  assert.throws(() => resolveLaunchContext(text, [problem], [], noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, [{ ...problem, id: 'other' }], choices, noSnapshot), {
    statusCode: 409,
  });
  assert.throws(() => resolveLaunchContext('Review', [problem], choices, noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, undefined, choices, noSnapshot), { statusCode: 400 });
  assert.throws(() => resolveLaunchContext(problem.token, [problem], choices, noSnapshot), { statusCode: 400 });
  assert.equal(resolveLaunchContext('Inspect @scope/ui', undefined, [], noSnapshot), 'Inspect @scope/ui');
});

test('Core references work without Goals and omit goal details from project mentions', () => {
  const entries = catalog(false);
  assert.ok(entries.some(e => e.kind === 'report'));
  assert.ok(!entries.some(e => e.kind === 'goal' || e.kind === 'problem'));
  const project = entries.find(e => e.kind === 'project')!;
  assert.doesNotMatch(resolveLaunchContext('Review ' + project.token, [project], entries, noSnapshot), /Growth/);
  const extended = catalog();
  assert.match(resolveLaunchContext('Review ' + project.token, [project], extended, noSnapshot), /Growth/);
});
