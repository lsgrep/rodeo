import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { sessionCost, TokenHistory } from '../src/discovery/tokenUsage.js';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-tokens-'));
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  function write(name: string, ...rows: object[]) {
    const file = join(home, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'));
    return file;
  }
  return { home, db, history: new TokenHistory(db, home), write };
}

function hourly(hour: number, count: number) {
  const totals = Array<number>(24).fill(0);
  totals[hour] = count;
  return totals;
}

const first = '2026-03-07T23:59:59';
const second = '2026-03-08T00:00:01';
const usage = (input_tokens: number, output_tokens: number, cached_input_tokens = 0) =>
  ({ input_tokens, output_tokens, cached_input_tokens });
const snapshot = (timestamp: string, total: object, last?: object) => ({
  type: 'event_msg', timestamp,
  payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } },
});

test('Claude counts each message once across blocks, replays, and rescans, including cache writes', async t => {
  const { history, db, write, home } = fixture(t);
  const reply = (output_tokens: number) => ({
    type: 'assistant', timestamp: first, message: {
      id: 'msg-one', content: 'PRIVATE',
      usage: { input_tokens: 10, cache_read_input_tokens: 8, cache_creation_input_tokens: 2, output_tokens },
    },
  });
  const file = write('.claude/projects/project/main.jsonl', reply(1), reply(4));
  write('.claude/projects/project/fork.jsonl', reply(4));
  write('.claude/projects/project/main/subagents/agent-2.jsonl',
    { type: 'assistant', timestamp: second, message: { id: 'msg-two', usage: usage(40, 5) } });
  const expected = [
    { provider: 'claude', day: '2026-03-08', inputTokens: 40, cachedInputTokens: 0, outputTokens: 5, hourlyTokens: hourly(0, 45) },
    { provider: 'claude', day: '2026-03-07', inputTokens: 20, cachedInputTokens: 8, outputTokens: 4, hourlyTokens: hourly(23, 24) },
  ];
  const read = history.read();
  assert.equal(history.read(), read);
  assert.deepEqual((await read).days, expected);
  assert.deepEqual((await history.read()).days, expected);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM token_usage_sources').all()), /PRIVATE/);
  appendFileSync(file, '\n' + JSON.stringify({ type: 'assistant', timestamp: second,
    message: { id: 'msg-three', usage: usage(30, 2) } }));
  expected[0].inputTokens += 30;
  expected[0].outputTokens += 2;
  expected[0].hourlyTokens[0] += 32;
  assert.deepEqual((await history.read()).days, expected);
  rmSync(file);
  assert.deepEqual((await new TokenHistory(db, home).read()).days, expected);
});

test('Codex excludes repeated snapshots, fork prefixes and inherited balances, then uses per-response usage', async t => {
  const { history, write } = fixture(t);
  const parent = snapshot(first, usage(100, 12, 80), usage(100, 12, 80));
  const event = {
    type: 'token_usage_record', timestamp: second,
    payload: { thread_id: 'child', response_id: 'r', usage: { ...usage(7, 5, 3), reasoning_output_tokens: 2 } },
  };
  write('.codex/sessions/2026/03/07/rollout-parent.jsonl',
    { type: 'session_meta', payload: { id: 'parent' } }, parent, { ...parent, timestamp: second });
  write('.codex/sessions/rollout-child.jsonl',
    { type: 'session_meta', payload: { id: 'child', forked_from_id: 'parent' } },
    { ...parent, timestamp: second }, snapshot(second, usage(120, 16, 85), usage(20, 4, 5)),
    event, event, snapshot(second, usage(127, 21, 88), usage(7, 5, 3)));
  write('.codex/archived_sessions/rollout-orphan.jsonl',
    { type: 'session_meta', payload: { id: 'orphan', forked_from_id: 'missing' } },
    snapshot(second, usage(100000, 5000), usage(10, 2)));
  write('.codex/sessions/rollout-copy.jsonl', event);
  write('.codex/sessions/rollout-grandchild.jsonl',
    { type: 'session_meta', payload: { id: 'grandchild', forked_from_id: 'child' } },
    event, snapshot(second, usage(127, 21, 88), usage(7, 5, 3)));
  assert.deepEqual((await history.read()).days, [
    { provider: 'codex', day: '2026-03-08', inputTokens: 37, cachedInputTokens: 8, outputTokens: 11, hourlyTokens: hourly(0, 48) },
    { provider: 'codex', day: '2026-03-07', inputTokens: 100, cachedInputTokens: 80, outputTokens: 12, hourlyTokens: hourly(23, 112) },
  ]);
});

test('Codex falls back to deltas for cumulative-only counters, handles resets and archive moves', async t => {
  const { history, write, home } = fixture(t);
  const file = write('.codex/sessions/rollout-old.jsonl',
    snapshot(first, usage(40, 7, 20)), snapshot(second, usage(52, 9, 31)), snapshot(second, usage(2, 1)));
  const expected = [
    { provider: 'codex', day: '2026-03-08', inputTokens: 14, cachedInputTokens: 11, outputTokens: 3, hourlyTokens: hourly(0, 17) },
    { provider: 'codex', day: '2026-03-07', inputTokens: 40, cachedInputTokens: 20, outputTokens: 7, hourlyTokens: hourly(23, 47) },
  ];
  assert.deepEqual((await history.read()).days, expected);
  mkdirSync(join(home, '.codex/archived_sessions'));
  renameSync(file, join(home, '.codex/archived_sessions/rollout-old.jsonl'));
  assert.deepEqual((await history.read()).days, expected);
});

test('a Codex fork starting with only an inherited balance establishes a baseline', async t => {
  const { history, write } = fixture(t);
  for (const id of ['zero', 'missing']) {
    write('.codex/sessions/rollout-' + id + '.jsonl',
      { type: 'session_meta', payload: { id, forked_from_id: 'parent' } },
      snapshot(first, usage(900000, 500, 800000), id === 'zero' ? { ...usage(0, 0), total_tokens: 30000 } : undefined),
      snapshot(second, usage(900010, 502, 800007)));
  }
  assert.deepEqual((await history.read()).days, [
    { provider: 'codex', day: '2026-03-08', inputTokens: 20, cachedInputTokens: 14, outputTokens: 4, hourlyTokens: hourly(0, 24) },
  ]);
});

test('Antigravity prefers the full log and falls back to the legacy log without counting tool results', async t => {
  const { history, write } = fixture(t);
  const log = (id: string) => '.gemini/antigravity-cli/brain/' + id + '/.system_generated/logs/transcript';
  const step = { type: 'PLANNER_RESPONSE', created_at: second, step_index: 0, ...usage(10, 3), cache_read_tokens: 4 };
  write(log('one') + '.jsonl', { ...step, input_tokens: 900 });
  write(log('one') + '_full.jsonl', step, step, { ...step, type: 'TOOL_RESULT' });
  write(log('two') + '.jsonl', step);
  write(log('two') + '_full.jsonl');
  assert.deepEqual((await history.read()).days, [
    { provider: 'agy', day: '2026-03-08', inputTokens: 28, cachedInputTokens: 8, outputTokens: 6, hourlyTokens: hourly(0, 34) },
  ]);
});

test('missing logs, invalid records and oversized lines do not invent counts or hide later usage', async t => {
  const { history, write } = fixture(t);
  assert.deepEqual((await history.read()).days, []);
  const file = write('.codex/sessions/rollout-long.jsonl',
    { type: 'response_item', content: 'x'.repeat(3_000_000) },
    { type: 'event_msg', payload: { type: 'token_count', info: null } },
    snapshot('bad', usage(99, 10)), snapshot(first, { input_tokens: -10, output_tokens: 2.5 }));
  appendFileSync(file, '\n{"token_count":\n' + JSON.stringify(snapshot(second, usage(12, 8))) + '\n');
  assert.deepEqual((await history.read()).days, [
    { provider: 'codex', day: '2026-03-08', inputTokens: 12, cachedInputTokens: 0, outputTokens: 8, hourlyTokens: hourly(0, 20) },
  ]);
});

test('Claude estimates cache reads, 5m and 1h writes once and preserves unpriced tokens', async t => {
  const { history, write, db } = fixture(t);
  const reply = (output_tokens: number) => ({
    type: 'assistant', timestamp: first, message: {
      id: 'msg', model: 'claude-sonnet-4-5-20250929',
      usage: {
        input_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 3000,
        cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 1000 }, output_tokens,
      },
    },
  });
  write('.claude/projects/project/session.jsonl', reply(100), reply(500),
    { type: 'cost-state', timestamp: first, totalCostUSD: 100 },
    { type: 'assistant', timestamp: first, message: { id: 'custom', model: 'PRIVATE', usage: usage(30, 2) } });
  const [day] = (await history.read()).days;
  assert.equal(day.hourlyTokens[23], 6532);
  // $3 input + $0.60 reads + $7.50 short writes + $6 long writes + $7.50 output per thousand such requests.
  assert.deepEqual(day.hourlyCosts, { 23: { usd: 0.0246, pricedTokens: 6500 } });
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT usage FROM token_usage_sources').all()), /PRIVATE/);
});

test('Codex uses the current turn model for legacy usage and the response model for modern usage', async t => {
  const { history, write } = fixture(t);
  const event = {
    type: 'token_usage_record', timestamp: second,
    payload: { response_id: 'one', model: 'gpt-6.3-astra', usage: {
      ...usage(300000, 1000, 200000), cache_write_input_tokens: 40000, reasoning_output_tokens: 800,
    } },
  };
  write('.codex/sessions/rollout-models.jsonl',
    { type: 'turn_context', payload: { model: 'gpt-5.4-2026-03-05' } },
    snapshot(first, usage(100000, 1000, 80000)),
    { type: 'turn_context', payload: { model: 'gpt-5.5' } },
    snapshot(first, usage(200000, 2000, 160000)), event, event,
    snapshot(second, usage(500000, 3000, 360000)));
  const [modern, legacy] = (await history.read()).days;
  assert.equal(legacy.hourlyCosts?.[23]?.pricedTokens, 202000);
  assert.ok(Math.abs(legacy.hourlyCosts![23]!.usd - (0.085 + 0.17)) < 1e-10);
  // Long context applies to the entire request, including reads and writes.
  assert.deepEqual(modern.hourlyCosts, { 0: { usd: 1.98, pricedTokens: 301000 } });
});

test('Antigravity prices each model separately and keeps unknown variants out of the estimate', async t => {
  const { history, write } = fixture(t);
  const step = (step_index: number, model: string) => ({
    type: 'PLANNER_RESPONSE', created_at: second, step_index, model, ...usage(10000, 1000), cache_read_tokens: 20000,
  });
  write('.gemini/antigravity-cli/brain/one/.system_generated/logs/transcript.jsonl',
    step(0, 'gemini-4-carbon-medium'), step(1, 'claude-opus-5-5-high'), step(2, 'gemini-4-carbon-unknown'));
  const [day] = (await history.read()).days;
  assert.equal(day.hourlyTokens[0], 93000);
  assert.deepEqual(day.hourlyCosts, { 0: { usd: 0.128, pricedTokens: 62000 } });
});

test('existing logs are reindexed for pricing while cleaned-up token history stays unpriced', async t => {
  const { history, write, db } = fixture(t);
  const file = write('.codex/sessions/available.jsonl',
    { type: 'turn_context', payload: { model: 'gpt-5.5' } }, snapshot(first, usage(100, 10)));
  const { size, mtimeMs } = statSync(file);
  for (const name of ['available.jsonl', 'removed.jsonl']) {
    const event = { at: Date.parse(first), inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 };
    db.prepare('INSERT INTO token_usage_sources VALUES (?, ?, ?, ?)').run(
      'codex', name, `v1:${name}:${size}:${mtimeMs}`, JSON.stringify({ events: [['line-1', event]] }));
  }
  const [day] = (await history.read()).days;
  assert.equal(day.hourlyTokens[23], 220);
  assert.deepEqual(day.hourlyCosts, { 23: { usd: 0.0008, pricedTokens: 110 } });
});

test('session cost prices only the requested transcript and flags unknown rates', async t => {
  const { write } = fixture(t);
  const model = { type: 'turn_context', payload: { model: 'gpt-5.5' } };
  const unknown = { type: 'turn_context', payload: { model: 'custom' } };
  const event = snapshot(first, usage(100, 10));
  const other = write('other.jsonl', unknown, event);
  const file = write('session.jsonl', model, event, event);
  assert.deepEqual(await sessionCost(file, 'codex'), { usd: 0.0008, partial: false });
  assert.deepEqual(await sessionCost(other, 'codex'), {});
  write('session.jsonl', model, event, unknown, snapshot(second, usage(200, 20)));
  assert.deepEqual(await sessionCost(file, 'codex'), { usd: 0.0008, partial: true });
});
