import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workSignals, type WorkSummary } from '@rodeo/protocol';

const problem: WorkSummary = {
  id: 'question',
  goalId: 'goal',
  title: 'Measure',
  projectId: 'project',
  revision: 1,
  investigation: 'Review',
};
const plan: WorkSummary = {
  id: 'plan',
  goalId: 'goal',
  title: 'Check',
  projectId: 'project',
  revision: 1,
  origin: { id: 'question', round: 1 },
  attemptCount: 1,
  latestSessionId: 'run',
};
test('work indicators distinguish agent activity from decisions and skip inactive records', () => {
  for (const p of [
    { ...problem, investigation: 'Open' as const },
    { ...problem, dropReason: 'Stopped' },
  ]) {
    assert.deepEqual(workSignals([p], []), {});
  }
  assert.equal(workSignals([problem], []).goal.state, 'review');
  assert.equal(workSignals([{ ...problem, investigation: 'Investigating' }], []).goal.state, 'live');
  assert.equal(workSignals([{ ...problem, investigation: 'Retry' }], []).goal.state, 'error');
  assert.equal(workSignals([problem], [], new Map([['goal', 'Finding problems']])).goal.state, 'live');
  const active = { ...problem, id: 'second', investigation: 'Investigating' as const };
  for (const rows of [
    [active, problem],
    [problem, active],
  ]) {
    assert.equal(workSignals(rows, []).goal.state, 'live');
    assert.equal(workSignals(rows, []).question.state, 'review');
  }
});

test('a linked plan rolls up to its problem and goal until acceptance', () => {
  for (const [status, state] of [
    ['running', 'live'],
    ['collaborating', 'live'],
    ['awaiting_approval', 'review'],
    ['idle', 'review'],
    ['error', 'error'],
  ] as const) {
    const signals = workSignals([problem, plan], [{ id: 'run', status }]);
    for (const id of ['plan', 'question', 'goal']) assert.equal(signals[id].state, state);
  }
  const signals = workSignals([problem, plan], [], new Map([['plan', 'Verifying']]));
  assert.equal(signals.goal.label, 'Verifying');
  assert.deepEqual(workSignals([problem, { ...plan, acceptedAt: 'done' }], [{id:'run',status:'running'}]), {});
});
