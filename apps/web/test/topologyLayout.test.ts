import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPipelinePreset, type PipelineStage } from '@rodeo/protocol';
import {
  layoutTopology,
  linkCues,
  stageLocked,
  stageNumberless,
} from '../src/components/topologyLayout.ts';

const { stages } = buildPipelinePreset({
  pattern: 'compare',
  objective: 'Compare approaches',
  contenders: ['claude', 'codex', 'agy'],
});

test('lays the brief, every stage and the add slot out left to right', () => {
  const graph = layoutTopology(stages);
  assert.deepEqual(
    graph.boxes.map((b) => b.kind),
    ['brief', 'stage', 'stage', 'add']
  );
  for (let i = 1; i < graph.boxes.length; i++) {
    const prev = graph.boxes[i - 1];
    assert.ok(graph.boxes[i].x > prev.x + prev.width, 'columns never overlap');
    assert.equal(graph.boxes[i].y, 0, 'columns share a top edge');
  }
  assert.equal(graph.boxes[1].id, stages[0].id);
  assert.ok(graph.width >= graph.boxes.at(-1)!.x + graph.boxes.at(-1)!.width);
});

test('a stage with more agents is taller', () => {
  const graph = layoutTopology(stages);
  const contenders = graph.boxes[1];
  const judge = graph.boxes[2];
  assert.ok(contenders.height > judge.height);
  assert.equal(graph.height, Math.max(...graph.boxes.map((b) => b.height)));
});

test('links chain the brief through every stage into the add slot', () => {
  const graph = layoutTopology(stages);
  assert.deepEqual(
    graph.links.map((l) => [l.source, l.target]),
    [
      ['brief', stages[0].id],
      [stages[0].id, stages[1].id],
      [stages[1].id, 'add'],
    ]
  );
});

test('an empty topology still offers the add slot after the brief', () => {
  const graph = layoutTopology([]);
  assert.deepEqual(
    graph.boxes.map((b) => b.kind),
    ['brief', 'add']
  );
  assert.deepEqual(graph.links.map((l) => l.target), ['add']);
});

test('link cues describe what crosses into a stage', () => {
  // Deferred judge pauses before it runs and only sees anonymized candidates.
  assert.deepEqual(linkCues(stages, 1), ['Pause', 'Anonymized']);
  assert.deepEqual(linkCues(stages, 0), []);

  const replanning: PipelineStage[] = [
    { ...stages[0], gate: 'pause_after', dynamicExpand: true },
    { ...stages[1], gate: 'auto', visibility: 'upstream' },
  ];
  assert.deepEqual(linkCues(replanning, 1), ['Pause', 'Re-plans', 'Sees results']);
  assert.deepEqual(linkCues([{ ...stages[1], visibility: 'blinded' }, stages[1]], 1), [
    'Pause',
    'Anonymized',
  ]);
  assert.deepEqual(linkCues([stages[0], { ...stages[1], gate: 'auto', visibility: 'blinded' }], 1), [
    'Blinded',
  ]);
});

test('running and finished stages are locked', () => {
  assert.equal(stageLocked({ ...stages[0], status: 'pending' }), false);
  assert.equal(stageLocked({ ...stages[0], status: 'running' }), true);
  assert.equal(stageLocked({ ...stages[0], status: 'completed' }), true);
});

test('stage titles drop their numeric prefix for the canvas header', () => {
  assert.equal(stageNumberless('2. Blinded Judge & Comparison'), 'Blinded Judge & Comparison');
  assert.equal(stageNumberless('Synthesis'), 'Synthesis');
});
