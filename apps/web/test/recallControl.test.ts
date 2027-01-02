import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MemoryRevision } from '@rodeo/protocol';
import { RecallControl, recallSummary } from '../src/components/RecallControl';

const rows = [
  { id: 'a', version: 2, scope: 'project', pinned: true, text: 'Payments must be idempotent.' },
  { id: 'b', version: 1, scope: 'personal', pinned: false, text: 'Write the failing test first.' },
] as MemoryRevision[];
const data = { rows, pending: 0 };
const idle = { open: false, busy: false, sending: false, onOpen() {}, onEnable() {}, onExclude() {}, onRefresh() {}, onManage() {} };
const closed = (state: Parameters<typeof recallSummary>[0], busy = false) =>
  renderToStaticMarkup(createElement(RecallControl, { ...idle, ...state, busy }));

test('the trigger names how many memories go with the task', () => {
  assert.equal(recallSummary({ enabled: true, data, excluded: [] }).label, '2 memories');
  assert.equal(recallSummary({ enabled: true, data, excluded: [] }).tone, undefined);
  assert.equal(recallSummary({ enabled: true, data, excluded: ['b'] }).label, '1 memory');
  assert.deepEqual(
    [recallSummary({ enabled: true, data, excluded: ['a', 'b'] })].map(({ label, tone }) => [label, tone]),
    [['0 memories', 'quiet']],
  );
});

test('off, unavailable and unmatched memory stay quiet or warn without a count', () => {
  const tone = (state: Parameters<typeof recallSummary>[0]) => [recallSummary(state).label, recallSummary(state).tone];
  assert.deepEqual(tone({ enabled: false, data, excluded: [] }), ['Memory off', 'quiet']);
  assert.deepEqual(tone({ enabled: true, error: 'Memory unavailable.', excluded: [] }), ['Memory unavailable', 'warn']);
  assert.deepEqual(tone({ enabled: true, data: { rows: [], pending: 0 }, excluded: [] }), ['Memory', 'quiet']);
  assert.deepEqual(tone({ enabled: true, excluded: [] }), ['Memory', 'quiet']);
});

test('the composer shows one quiet trigger and keeps memory text out of the page until opened', () => {
  const html = closed({ enabled: true, data: { rows, pending: 3 }, excluded: [] });
  assert.match(html, /^<button[^>]*class="composer-model-trigger recall-trigger"/);
  assert.match(html, /title="2 memories go with this task · 3 waiting for review"/);
  assert.match(html, />2 memories<i aria-hidden="true"><\/i><\/button>$/);
  assert.doesNotMatch(html, /Payments must be idempotent|Use memory|type="checkbox"/);
  assert.doesNotMatch(closed({ enabled: true, data, excluded: [] }), /<i |waiting for review/);
});

test('the trigger marks a lookup in flight and each tone for styling', () => {
  assert.match(closed({ enabled: true, data, excluded: [] }, true), /data-busy="true"/);
  assert.doesNotMatch(closed({ enabled: true, data, excluded: [] }), /data-busy|data-tone/);
  assert.match(closed({ enabled: false, data, excluded: [] }), /data-tone="quiet"[^>]*title="Memory is off for this task"/);
  assert.match(closed({ enabled: true, error: 'Memory unavailable.', excluded: [] }), /data-tone="warn"/);
});
