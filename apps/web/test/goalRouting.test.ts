import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goalRoute, runSection, runViews, workspacePage } from '../src/routing.ts';

test('the index and individual goals have distinct browser history entries', () => {
  assert.notEqual(workspacePage('#goals'), workspacePage('#goals/g1'));
  assert.notEqual(workspacePage('#goals/g1/problems'), workspacePage('#goals/g2'));
  for (const path of ['problems', 'actions', 'results', 'evidence', 'engine/run-2']) {
    assert.equal(workspacePage('#goals/g1/' + path), workspacePage('#goals/g1'));
  }
  assert.notEqual(workspacePage('#runs/one'), workspacePage('#runs/two'));
  assert.notEqual(workspacePage('#pipelines/one'), workspacePage('#pipelines/two'));
});

test('goal sections and existing run links resolve to the same goal', () => {
  assert.equal(goalRoute().goalId, undefined);
  assert.equal(goalRoute('g1').section, undefined);
  assert.deepEqual(goalRoute('g1/engine/run-2'), {
    goalId: 'g1',
    section: 'engine',
    runId: 'run-2',
    runView: 'Map',
  });
  assert.equal(goalRoute('g1/engine/latest').runId, undefined);
  for (const section of ['problems', 'actions', 'results', 'evidence']) {
    assert.deepEqual(goalRoute('g1/' + section), {
      goalId: 'g1',
      section,
      runId: undefined,
      runView: 'Map',
    });
  }
  assert.equal(goalRoute('default-project/actions').goalId, 'default-project');
});

test('run views preserve the selected run and do not alias goal-wide work', () => {
  for (const run of ['r1', undefined]) {
    for (const view of runViews) {
      const section = runSection(run, view);
      const path = section ? 'g1/' + section : 'g1';
      const route = goalRoute(path);
      assert.equal(route.runId, run);
      assert.equal(route.runView, view);
      assert.equal(route.section, section ? 'engine' : undefined);
      assert.equal(workspacePage('#goals/' + path), '#goals/g1');
    }
  }
  assert.equal(goalRoute('g1/engine/r1/invalid').runView, 'Map');
});
