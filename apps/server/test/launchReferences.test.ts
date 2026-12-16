import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialAgents } from '@rodeo/protocol';
import { launchReferences, resolveLaunchContext } from '../src/services/launchReferences.js';

const noSnapshot = () => assert.fail('Compact references should stay inline');

function catalog() {
  const db = {
    listProjects: () => [
      { id: 'a', name: 'Alpha', repos: ['/demo'] },
      { id: 'b', name: 'Beta', repos: [] },
    ],
    listRoutines: () =>
      ['a', 'b'].map((id) => ({
        id,
        projectId: id,
        title: 'Growth',
        description: 'Plan for ' + id,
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
    listRules: () => [],
    listRuns: () => [],
    listPipelineLabels: () => [],
    versions: { agents: () => initialAgents },
  };
  const store = db as unknown as Parameters<typeof launchReferences>[0];
  return launchReferences(store);
}

test('references expand only selected current workspace data, including duplicate titles across projects', () => {
  const choices = catalog();
  const routines = choices.filter((r) => r.kind === 'routine');
  assert.notEqual(routines[0].token, routines[1].token);
  const report = choices.find((r) => r.kind === 'report')!;
  const text = 'Compare ' + routines[1].token + ' with ' + report.token;
  const result = resolveLaunchContext(text, [{ ...routines[1], details: 'fake' }, report], choices, noSnapshot);
  assert.match(result, /Plan for b/);
  assert.match(result, /16 visits/);
  assert.doesNotMatch(result, /Plan for a|raw-secret|fake/);
  assert(!JSON.stringify(choices).includes('Plan for b'));
});

test('missing, mismatched, or unrequested records fail before dispatch', () => {
  const choices = catalog();
  const project = choices.find((r) => r.kind === 'project')!;
  const text = 'Review ' + project.token;
  assert.match(resolveLaunchContext(text, [project], choices, noSnapshot), /demo/);
  assert.throws(() => resolveLaunchContext(text, [project], [], noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, [{ ...project, id: 'other' }], choices, noSnapshot), {
    statusCode: 409,
  });
  assert.throws(() => resolveLaunchContext('Review', [project], choices, noSnapshot), { statusCode: 409 });
  assert.throws(() => resolveLaunchContext(text, undefined, choices, noSnapshot), { statusCode: 400 });
  assert.throws(() => resolveLaunchContext(project.token, [project], choices, noSnapshot), { statusCode: 400 });
  assert.equal(resolveLaunchContext('Inspect @scope/ui', undefined, [], noSnapshot), 'Inspect @scope/ui');
});

test('project mentions omit routine details', () => {
  const entries = catalog();
  assert.ok(entries.some(e => e.kind === 'report'));
  const project = entries.find(e => e.kind === 'project')!;
  assert.doesNotMatch(resolveLaunchContext('Review ' + project.token, [project], entries, noSnapshot), /Growth/);
});
