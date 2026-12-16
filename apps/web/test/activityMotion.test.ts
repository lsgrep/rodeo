import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runActivity, RunActivity, LoadingScene } from '../src/components/ActivityMotion.tsx';
import { Button } from '../src/components/ui/button.tsx';

test('live run phases override the last snapshot, and inactive runs have no wave', () => {
  const idle = { status: 'idle' } as const;
  assert.equal(runActivity(idle), '');
  assert.equal(runActivity({ status: 'running' }), 'Running');
  assert.equal(runActivity({ status: 'collaborating' }), 'Collaborating');
  assert.equal(runActivity(idle, { phase: 'tool_running' }), 'Using tool');
  assert.equal(runActivity(idle, { phase: 'responding' }), 'Responding');
  assert.equal(runActivity({ status: 'running' }, { phase: 'done' }), '');
  for (const status of ['ready', 'error', 'awaiting_approval', 'merged', 'closed'] as const) {
    assert.equal(runActivity({ status }), '');
  }
});

test('motion is decorative and busy buttons block repeat actions', () => {
  const pending = renderToStaticMarkup(createElement(Button, { busyLabel: 'Starting…' }, 'Run'));
  assert.match(pending, /aria-busy="true"/);
  assert.match(pending, /disabled=""/);
  assert.match(pending, /class="orbit"/);
  assert.match(pending, /Starting…/);
  const ready = renderToStaticMarkup(createElement(Button, { busyLabel: false }, 'Run'));
  assert.doesNotMatch(ready, /orbit|disabled=""|aria-busy/);
  for (const [output, label] of [
    [renderToStaticMarkup(createElement(RunActivity, { label: 'Running' })), 'Running'],
    [renderToStaticMarkup(createElement(LoadingScene, { children: 'Loading…' })), 'Loading…'],
  ]) {
    assert.match(output, /<svg [^>]*aria-hidden="true"/);
    assert.ok(output.includes(label));
  }
});
