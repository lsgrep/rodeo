import assert from 'node:assert/strict';
import test from 'node:test';
import { isWorkspaceHash, resolveSurfaceRoute } from '../src/routing.ts';
import { computePingSummary, formatBytes, formatMs, formatUptime } from '../src/components/AdminHealth.tsx';

test('admin route resolves to standalone admin surface and stays out of workspace hashes', () => {
  assert.equal(isWorkspaceHash('#admin'), false);
  assert.deepEqual(resolveSurfaceRoute('/admin', '', ''), {
    surface: 'admin',
  });
});

test('AdminHealth formatters handle bytes, uptime, and milliseconds', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB');
  assert.equal(formatUptime(45), '45s');
  assert.equal(formatUptime(125), '2m 5s');
  assert.equal(formatUptime(3665), '1h 1m');
  assert.equal(formatUptime(90000), '1d 1h');
  assert.equal(formatMs(null), '—');
  assert.equal(formatMs(4.26), '4.3 ms');
  assert.equal(formatMs(42.8), '43 ms');
  assert.equal(formatMs(1250), '1.25 s');
});

test('computePingSummary calculates min, avg, p95, jitter, and packet loss', () => {
  const empty = computePingSummary([]);
  assert.equal(empty.latest, null);
  assert.equal(empty.lossPercent, 0);

  const summary = computePingSummary([
    { at: 1, ms: 20, ok: true },
    { at: 2, ms: 30, ok: true },
    { at: 3, ms: null, ok: false },
    { at: 4, ms: 50, ok: true },
  ]);
  assert.equal(summary.latest, 50);
  assert.equal(summary.min, 20);
  assert.equal(summary.avg, 33.3);
  assert.equal(summary.p95, 50);
  assert.equal(summary.jitter, 15);
  assert.equal(summary.lossPercent, 25);
});
