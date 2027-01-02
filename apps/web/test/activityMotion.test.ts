import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runActivity, RunActivity, LoadingScene } from '../src/components/ActivityMotion.tsx';
import { Button } from '../src/components/ui/button.tsx';
import { MachineStatus, RemotePing } from '../src/components/MachineStatus.tsx';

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

test('the remote ping badge uses only the slow wave from the loading scene', () => {
  const waves = (markup: string) => {
    const svg = markup.match(/<svg class="loading-waves"[^>]*aria-hidden="true"[^>]*>(.*?)<\/svg>/s)?.[1] ?? '';
    return Array.from(svg.matchAll(/<path [^>]*\bd="([^"]+)"/g), ([, d]) => d);
  };
  const loading = waves(renderToStaticMarkup(createElement(LoadingScene, { children: 'Loading…' })));
  assert.equal(loading.length, 3);
  const remote = renderToStaticMarkup(createElement(MachineStatus, { device: 'mini' }));
  assert.deepEqual(waves(remote), [loading[0]]);
  assert.match(remote, /Pinging…/);
  const local = renderToStaticMarkup(createElement(MachineStatus, {}));
  assert.deepEqual(waves(local), []);
});

test('retry and recovery have readable labels independent of the animated icons', () => {
  for (const [status, label] of [['reconnecting', 'Reconnecting…'], ['reconnected', 'Reconnected']] as const) {
    const badge = renderToStaticMarkup(createElement(RemotePing, { status }));
    assert.ok(badge.includes(`data-connection="${status}"`));
    assert.match(badge, /role="status"/);
    assert.match(badge, /<svg [^>]*aria-hidden="true"/);
    assert.ok(badge.includes(label));
    assert.doesNotMatch(badge, /loading-waves/);
  }
  const live = renderToStaticMarkup(createElement(RemotePing, { status: { name: null, ms: 42 } }));
  assert.match(live, /loading-waves/);
  assert.match(live, /42 ms/);
  const expired = renderToStaticMarkup(createElement(RemotePing, { status: 'expired' }));
  assert.match(expired, /Back to Devices/);
  assert.doesNotMatch(expired + live, /data-connection|role="status"/);
});
