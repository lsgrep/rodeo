import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLaunchGate } from '../src/services/agyLaunch.js';
import { agyFailure } from '../src/services/agyFailure.js';

test('concurrent starts are spaced and cancellation does not block the next turn', async () => {
  const start = createLaunchGate(40);
  const cancelled = new AbortController();
  const before = performance.now();
  const first = start();
  const second = start(cancelled.signal);
  const third = start();
  await first;
  cancelled.abort();
  await assert.rejects(second, { name: 'AbortError' });
  await third;
  assert.ok(performance.now() - before >= 38);
});

test('distinguishes brief throttling, quota resets, low credits and ambiguous 429s', () => {
  for (const seconds of [0, 1]) {
    const reason = agyFailure('HTTP 429: Your quota will reset after ' + seconds + 's. private');
    assert.match(reason!, /temporarily throttled/);
    assert.doesNotMatch(reason!, /private/);
  }
  assert.match(agyFailure('HTTP 429: Your quota will reset after 1h29m57s')!, /model quota/);
  assert.match(agyFailure('Your quota will reset after 0s.')!, /temporarily throttled/);
  assert.match(agyFailure('HTTP 429: insufficient credits')!, /insufficient AI credits/);
  assert.match(agyFailure('HTTP 429')!, /rate or quota limit/);
});
