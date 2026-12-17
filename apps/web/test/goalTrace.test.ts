import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalWorkflows, type GoalCycle, type GoalDecisionStep, type Finding } from '@rodeo/protocol';
import { comparedOptions, elapsed, stopLabel, traceMoves } from '../src/components/goalTrace.ts';

function at(minutes: number) {
  return new Date(Date.UTC(2026, 5, 1, 9, minutes)).toISOString();
}
function choose(minute: number, move: GoalDecisionStep['move']): GoalDecisionStep {
  return {
    kind: 'prioritize',
    move,
    at: at(minute),
    gear: 'design',
    verdict: 'advance',
    subject: 'Reach new users',
    reason: 'Faster feedback',
    rule: 'Impact and effort',
  };
}
function finding(minute: number, problemId = 'p'): Finding {
  return {
    id: 'f' + minute,
    problemId,
    investigationId: 'i',
    passId: 'pass',
    observedAt: at(minute),
    status: 'partial',
    verdict: 'supported',
    answer: 'Reading ' + minute,
    evidence: [],
    limitations: [],
  };
}

test('A historical move links a new question to the finding at the time and keeps a later review hold distinct', () => {
  const cycle: GoalCycle = {
    at: at(0),
    workflow: goalWorkflows.Solutions,
    stoppedBy: 'budget',
    decisions: [
      choose(1, 'suggestion'),
      choose(3, 'design'),
      {
        ...choose(4, undefined),
        kind: 'action_selection',
        verdict: 'hold',
        actionId: 'a',
        reason: 'Need more data',
      },
    ],
    events: [
      { stage: 'pause', at: at(0), problemId: 'other', detail: 'Existing decision' },
      { stage: 'investigate', at: at(1), problemId: 'p', detail: 'Check' },
      { stage: 'design', at: at(3), problemId: 'p', actionId: 'a', detail: 'Compare' },
      { stage: 'review', at: at(4), problemId: 'p', actionId: 'a', detail: 'Need more data' },
      { stage: 'finish', at: at(5), detail: 'Run limit reached.' },
    ],
  };
  const [check, design] = traceMoves(
    cycle,
    [finding(0), finding(2, 'other'), finding(2), finding(3), finding(6)],
    false
  );
  assert.equal(check.problemId, 'p');
  assert.equal(check.actionId, undefined);
  assert.equal(check.outcome?.detail, 'Reading 2');
  assert.equal(check.status, 'Partial');
  assert.equal(check.ranking, undefined);
  assert.equal(design.status, 'On hold');
  assert.equal(design.outcome?.detail, 'Need more data');
  assert.equal(design.actionId, 'a');
  assert.equal(design.events.length, 2);
  assert.equal(stopLabel(cycle), 'Move limit reached');
  assert.equal(traceMoves(cycle, [finding(6)], false)[0].outcome, undefined);
});

test('A discarded comparison cannot become a move. Explicit outcomes win over the latest reading and an agent stop is separate', () => {
  const options = [
    { kind: 'discover' as const, title: 'Find more', why: 'Widen scope', tradeoff: 'Slower' },
    { kind: 'investigate' as const, title: 'Review baseline', why: 'Need a number', effort: 'One hour' },
  ];
  const cycle: GoalCycle = {
    at: at(0),
    workflow: goalWorkflows.Prototype,
    stoppedBy: 'agent',
    budget: { used: 1, limit: 4 },
    decisions: [
      { ...choose(1, 'investigate'), problemId: 'p' },
      { ...choose(5, undefined), verdict: 'stop' },
    ],
    rankings: [
      { at: at(0), eventStart: 0, superseded: true, options },
      {
        at: at(0),
        eventStart: 0,
        eventEnd: 1,
        decisionIndex: 0,
        selected: 1,
        options,
        finishedAt: at(2),
        outcome: { status: 'failed', detail: 'No data' },
      },
      { at: at(3), eventStart: 2, decisionIndex: 1, options, finishedAt: at(5) },
    ],
    events: [
      { stage: 'investigate', at: at(1), detail: 'Checking' },
      { stage: 'pause', at: at(3), detail: 'Independent gate' },
    ],
  };
  const moves = traceMoves(cycle, [finding(2)], false);
  assert.equal(moves.length, 2);
  assert.equal(moves[0].status, 'Failed');
  assert.equal(moves[0].events.length, 1);
  assert.deepEqual(comparedOptions(moves[0].ranking!), [options[0]]);
  assert.equal(moves[1].stop, true);
  assert.deepEqual(comparedOptions(moves[1].ranking!), options);
  assert.equal(elapsed(at(1), moves[0].ranking?.finishedAt), '1m 0s');
});

test('A live dispatch without a final outcome never shows success after interruption', () => {
  const run: GoalCycle = {
    at: at(0),
    workflow: goalWorkflows.Solutions,
    events: [],
    decisions: [choose(1, 'design')],
    rankings: [{ at: at(0), decisionIndex: 0, eventStart: 0, options: [] }],
  };
  assert.equal(traceMoves(run, [], true)[0].status, 'Running');
  run.events.push({ stage: 'finish', at: at(3), detail: 'Interrupted by restart.' });
  run.stoppedBy = 'restart';
  assert.equal(traceMoves(run, [], false)[0].status, 'Interrupted');
  assert.equal(stopLabel(run), 'Interrupted by restart');
});
