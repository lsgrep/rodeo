import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeLiveStep, summarizeLiveSteps } from '../src/live/activity.js';

const query = (sql: string) =>
  describeLiveStep('query', JSON.stringify({ sql, show_table: false, title: '', time_range: '' }));

describe('Live activity steps', () => {
  it('names what a query looks at from its tables', () => {
    assert.equal(query('SELECT id, title FROM runs WHERE status = "running"').label, 'Checking runs');
    assert.equal(query('select * from inbox').label, 'Checking the inbox');
    assert.equal(
      query('SELECT p.title FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id').label,
      'Checking pipelines'
    );
    assert.equal(
      query('WITH r AS (SELECT * FROM routines) SELECT * FROM r JOIN routine_readings x ON x.routine_id = r.id JOIN goals g ON g.id = r.goal_id').label,
      'Checking routines and goals'
    );
  });

  it('falls back to the workspace when a query names no known table', () => {
    assert.equal(query('SELECT 1').label, 'Checking the workspace');
    assert.equal(query('SELECT constructor, __proto__ FROM x').label, 'Checking the workspace');
    assert.equal(describeLiveStep('read', JSON.stringify({ kind: 'constructor', id: 'x' })).label, 'Reading the record');
    assert.equal(describeLiveStep('query', 'not json').label, 'Checking the workspace');
  });

  it('describes the other tools in plain words', () => {
    assert.equal(describeLiveStep('read', JSON.stringify({ kind: 'pipeline', id: 'p1' })).label, 'Reading the pipeline');
    assert.equal(describeLiveStep('show', JSON.stringify({ cards: [{ kind: 'run', id: 'a' }] })).label, 'Preparing a card');
    assert.equal(
      describeLiveStep('show', JSON.stringify({ cards: [{ kind: 'run', id: 'a' }, { kind: 'run', id: 'b' }] })).label,
      'Preparing 2 cards'
    );
    assert.equal(describeLiveStep('choice', '{}').label, 'Preparing options');
    assert.equal(describeLiveStep('propose', JSON.stringify({ command: 'start_run' })).label, 'Preparing the action');
    assert.equal(describeLiveStep('open', JSON.stringify({ destination: 'inbox' })).label, 'Finding the screen');
    assert.equal(describeLiveStep('mystery', '{}').label, 'Working');
  });

  it('sums a turn up as what was checked and how long it took', () => {
    const steps = [
      query('SELECT * FROM inbox'),
      query('SELECT * FROM pipelines JOIN pipeline_stages USING (pipeline_id)'),
      describeLiveStep('read', JSON.stringify({ kind: 'routine', id: 'r1' })),
      describeLiveStep('show', JSON.stringify({ cards: [{ kind: 'pipeline', id: 'p1' }] })),
    ];
    assert.equal(summarizeLiveSteps(steps, 2210), 'Checked the inbox, pipelines and routines · 2.2s');
  });

  it('keeps a long summary short and a tool-free turn without one', () => {
    const many = query('SELECT * FROM runs, pipelines, routines, goals, projects');
    assert.equal(summarizeLiveSteps([many], 14400), 'Checked runs, pipelines, routines and 2 more · 14s');
    assert.equal(summarizeLiveSteps([], 900), undefined);
    assert.equal(
      summarizeLiveSteps([describeLiveStep('propose', JSON.stringify({ command: 'start_run' }))], 61000),
      'Prepared the action · 1m 1s'
    );
  });
});
