import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDictationCost, readRelay, relayServers } from '../src/components/relayServers.ts';

test('admin probes both fixed API paths without using the discovery directory', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push(url);
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer test');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    return Response.json({
      collectedAt: new Date().toISOString(), issues: [], runtime: {}, endpoints: [],
      relay: { traffic: {}, recentErrors: [], connectedDevices: url.includes('/us/') ? 0 : 2 },
    });
  });
  const states = await Promise.all(relayServers.map(server => readRelay(server, 'test', true)));
  assert.deepEqual(calls, [
    'https://api.rdo.run/v1/admin/health?probe=1',
    'https://api.rdo.run/v1/admin/relays/us/health?probe=1',
  ]);
  assert.deepEqual(states.map(state => state.data?.relay.connectedDevices), [2, 0]);
});

test('unavailable telemetry stays distinct from zero devices and founder denial', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('us/health')) throw new DOMException('timeout', 'TimeoutError');
    return new Response(null, { status: 403 });
  });
  const states = await Promise.all(relayServers.map(server => readRelay(server, 'test', false)));
  assert.deepEqual(states, [{ status: 403, error: 'HTTP 403' }, { error: 'Timed out' }]);
});

test('GPT Live Transcribe cost uses fractional minutes and preserves small charges', () => {
  assert.equal(formatDictationCost(0), '$0.00');
  assert.equal(formatDictationCost(0.5), '<$0.001');
  assert.equal(formatDictationCost(15), '$0.004');
  assert.equal(formatDictationCost(60), '$0.017');
  assert.equal(formatDictationCost(3600), '$1.02');
  assert.equal(formatDictationCost(NaN), '—');
});
