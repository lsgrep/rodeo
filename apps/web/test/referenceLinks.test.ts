import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardRoute, referenceHref, routineFor } from '../src/routing.ts';

test('list links round-trip to focusable cards, including saved reports and shared rules', () => {
  for (const [kind, view, target] of [
    ['routine', 'routines', 'routines'],
    ['project', 'projects', 'projects'],
    ['rule', 'projects', 'rules'],
    ['report', 'routines', 'reports'],
    ['inbox', 'inbox', 'inbox'],
    ['provider', 'system', 'system'],
  ] as const) {
    const id = 'item #1/é';
    const href = referenceHref({ kind, id })!;
    const card = cardRoute(href);
    assert.equal(card?.view, view);
    assert.equal(card?.target, target + '-' + id);
    assert.equal(card?.hash, href);
  }
  for (const hash of ['#routines', '#routines/%ef', '#goals/g1', '#projects/reports/1', '#inbox/a/b'])
    assert.equal(cardRoute(hash), undefined);
});

test('child references open the workspace that owns them and claim nodes link to their goal', () => {
  assert.equal(referenceHref({ kind: 'repo', id: 'atlas//work/atlas' }), '#projects/atlas');
  assert.equal(referenceHref({ kind: 'metric', id: 'g1/ms per request' }), '#goals/g1');
  assert.equal(referenceHref({ kind: 'finding', id: 'claim:g1/p1' }), '#goals/g1');
  assert.equal(referenceHref({ kind: 'action', id: 'claim:g1/p2' }), '#goals/g1');
  assert.equal(referenceHref({ kind: 'finding', id: 'claim:g1/whole' }), '#goals/g1');
  assert.equal(referenceHref({ kind: 'suggestion', id: 's', details: { goalId: 'g1' } }), '#goals/g1');
  assert.equal(referenceHref({ kind: 'run', id: 'run/1' }), '#runs/run%2F1');
});

test('incomplete references and items without a workspace page keep a preview only', () => {
  assert.equal(referenceHref({ kind: 'pipeline' }), undefined);
  assert.equal(referenceHref({ kind: 'goal', id: ' ' }), undefined);
  assert.equal(referenceHref({ kind: 'result', id: 'r1' }), undefined);
  assert.equal(referenceHref({ kind: 'monitor', id: 'm1' }), undefined);
});

test('an address names a routine directly or by one of its results', () => {
  const lint = { id: 'lint', readings: [] };
  const report = { id: 'report', readings: [{ id: 'e1' }] };
  const routines = [lint, report] as unknown as Parameters<typeof routineFor>[0];
  assert.equal(routineFor(routines, 'lint'), lint);
  assert.equal(routineFor(routines, 'e1'), report);
  assert.equal(routineFor(routines, 'gone'), undefined);
  assert.equal(routineFor(routines, null), undefined);
});
