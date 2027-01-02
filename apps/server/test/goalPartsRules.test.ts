import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PartPlan } from '@rodeo/protocol';
import { apply, replay, stamp } from '../src/goals/parts/apply.js';
import type { NewEvent } from '../src/goals/parts/record.js';
import { partOf, ready } from '../src/goals/parts/rules.js';

// Direct examples. goalPartsRandom.test.ts checks every rule in random goals.

const plan = (id: string, needs: string[] = []): PartPlan => ({
  id,
  title: id,
  promise: 'Deliver ' + id,
  needs,
  paths: [id],
  checks: [{ id: id + '-works', text: 'It works' }],
});

// A goal whose first set of parts was approved.
function approved(parts: PartPlan[]) {
  const build = replay([]);
  let n = 0;
  const add = (event: NewEvent) => apply(build, stamp(event, 'then'));
  const start = (part: string, kind: 'split' | 'review' | 'work' | 'check') => {
    const turn = 't' + n++;
    add({ t: 'start', part, turn, kind, cost: 1, agent: 'claude' });
    return { part, turn };
  };
  const split = (list: PartPlan[], part = 'goal') => {
    add({ t: 'planned', ...start(part, 'split'), parts: list, fits: [], summary: '' });
    add({ t: 'reviewed', ...start(part, 'review'), pass: true, findings: '' });
    add({ t: 'split', part });
  };
  const make = (part: string) => add({ t: 'made', ...start(part, 'work'), output: 'o' + n, commit: 'k' + n, report: '' });
  add({ t: 'goal', id: 'goal', title: 'Goal', promise: 'All of it', limit: 50 });
  split(parts);
  return { build, add, start, split, make };
}

test('a check stops counting when a new split changes what the part stands on', () => {
  const { build, add, start, split, make } = approved([plan('a'), plan('b', ['a'])]);
  make('a');
  add({ t: 'judged', ...start('a', 'check'), pass: true, verdicts: [] });
  make('b');
  const check = start('b', 'check');
  split([plan('a'), plan('b')]);
  assert.equal(partOf(build, 'b').turn, undefined);
  assert.equal(add({ t: 'judged', ...check, pass: true, verdicts: [] }), false);
  assert.deepEqual(ready(build, { tries: 3, depth: 1, keep: 0.25 }), [{ part: 'b', kind: 'check' }]);
});

test('a part you pass as it stands forgets the split it was waiting for', () => {
  const { build, add, start, make } = approved([plan('a'), plan('b')]);
  make('a');
  add({ t: 'judged', ...start('a', 'check'), pass: false, verdicts: [] });
  add({ t: 'planned', ...start('a', 'split'), parts: [plan('a.1'), plan('a.2')], fits: [], summary: '' });
  add({ t: 'ask', part: 'a', question: { kind: 'limit', text: 'Out of turns' } });
  add({ t: 'answer', part: 'a', pass: true });
  assert.equal(partOf(build, 'a').state, 'done');
  assert.deepEqual(ready(build, { tries: 1, depth: 3, keep: 0.25 }), [{ part: 'b', kind: 'work' }]);
});

test('a result says what its agent saw, even when that has been replaced since', () => {
  const { build, add, start, make } = approved([plan('a'), plan('b', ['a'])]);
  const pass = (part: string) => add({ t: 'judged', ...start(part, 'check'), pass: true, verdicts: [] });
  const replaceA = () => {
    add({ t: 'change', part: 'a', promise: 'Something else' });
    make('a');
    pass('a');
    return partOf(build, 'a').output!.id;
  };
  const first = replaceA();
  const building = start('b', 'work');
  const second = replaceA();
  add({ t: 'made', ...building, output: 'b1', commit: 'b1', report: '' });
  assert.equal(partOf(build, 'b').draft?.from.a, first);

  const checking = start('b', 'check');
  assert.notEqual(replaceA(), second);
  add({ t: 'judged', ...checking, pass: true, verdicts: [] });
  assert.equal(partOf(build, 'b').output?.from.a, second);
  assert.deepEqual(ready(build, { tries: 3, depth: 1, keep: 0.25 }), [{ part: 'b', kind: 'check' }]);
});

test('answering a lost or limit gate on an elastic flow repairs the failed split instead of restarting work', () => {
  const build = replay([]);
  const add = (event: NewEvent) => apply(build, stamp(event, 'then'));
  add({ t: 'goal', id: 'whole', title: 'Stars', promise: 'Reach 100 stars', limit: 12, flow: 'hill-climb', gate: 'autonomous' });

  // Direct work attempt fails check once -> elastic flow escalates to `split`.
  add({ t: 'start', part: 'whole', turn: 't1', kind: 'work', cost: 1, agent: 'codex' });
  add({ t: 'made', part: 'whole', turn: 't1', output: 'o1', commit: 'c1', report: 'Prepared README experiment.' });
  add({ t: 'start', part: 'whole', turn: 't2', kind: 'check', cost: 1, agent: 'claude' });
  add({ t: 'judged', part: 'whole', turn: 't2', pass: false, verdicts: [{ check: 'whole', status: 'fail', evidence: 'Still 1 star', by: 'claude' }] });
  assert.deepEqual(ready(build, { tries: 3, depth: 1, keep: 0.25 }), [{ part: 'whole', kind: 'split' }]);

  // Three lost split turns trigger `ask(lost)`. Answering "Try again" must keep `fails === 1` and retry `split`, NOT `work`!
  for (const turn of ['s1', 's2', 's3']) {
    add({ t: 'start', part: 'whole', turn, kind: 'split', cost: 1, agent: 'codex' });
    add({ t: 'lost', part: 'whole', turn, why: 'agent', detail: 'Codex rejected the response schema supplied by Rodeo.', refund: 1 });
  }
  add({ t: 'ask', part: 'whole', question: { kind: 'lost', text: 'Agents could not finish their turns on the whole.' } });
  add({ t: 'answer', part: 'whole', note: 'Retry decomposition' });
  assert.equal(partOf(build, 'whole').fails, 1);
  assert.equal(partOf(build, 'whole').spent, 2, 'schema rejections were refunded');
  assert.deepEqual(ready(build, { tries: 3, depth: 1, keep: 0.25 }), [{ part: 'whole', kind: 'split' }]);

  // Budget top-up on `limit` likewise preserves `fails === 1` and resumes `split`.
  add({ t: 'ask', part: 'whole', question: { kind: 'limit', text: 'Out of turns' } });
  add({ t: 'answer', part: 'whole', turns: 6 });
  assert.equal(partOf(build, 'whole').fails, 1);
  assert.deepEqual(ready(build, { tries: 3, depth: 1, keep: 0.25 }), [{ part: 'whole', kind: 'split' }]);
});
