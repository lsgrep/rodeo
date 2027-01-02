import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { SoloSession } from '@rodeo/protocol';
import { ContextTracker, contextWindow } from '../src/discovery/contextWindow.js';
import { buildSoloTelemetry, inspectJsonlTelemetry } from '../src/discovery/liveSessionTelemetry.js';

// Reduced CLI captures with text, paths, model names and IDs replaced.
// missing.jsonl also strips per-response fields to exercise legacy hosts.
const fixture = (name: string) => fileURLToPath(new URL('./fixtures/context/' + name + '.jsonl', import.meta.url));
const read = (name: string) => inspectJsonlTelemetry(fixture(name));

test('Codex uses the last response, never adding cached input, reasoning or repeated records', () => {
  const telemetry = read('codex');
  assert.equal(telemetry.model, 'model-a');
  assert.equal(telemetry.contextTokens, 13811);
  assert.deepEqual(telemetry.contextWindow, {
    model: 'model-a', basis: 'response', usedTokens: 13811, maxTokens: 258400, remainingTokens: 244589,
    estimates: { instructions: 2, skills: 12, conversation: 2, toolOutput: 1 }, unknownTokens: 13794,
  });
  assert.doesNotMatch(JSON.stringify(telemetry), /PASS|Use git|skills_instructions/);
});

test('split cache fields count once in the prompt and the latest reply is outside that measurement', () => {
  const claude = read('claude').contextWindow!;
  assert.equal(claude.usedTokens, 23155);
  assert.equal(claude.maxTokens, undefined);
  assert.equal(claude.remainingTokens, undefined);
  assert.equal(claude.basis, 'input');
  assert.deepEqual(claude.estimates, { instructions: 2, skills: 2, files: 4, toolOutput: 1, conversation: 1 });
  assert.equal(claude.unknownTokens, 23145);
  const agy = read('antigravity').contextWindow!;
  assert.equal(agy.usedTokens, 43153);
  assert.equal(agy.remainingTokens, undefined);
  assert.deepEqual(agy.estimates, { conversation: 1, toolOutput: 1, files: 4, skills: 2 });
});

test('Claude requested window and Agy model capacity fill in missing limits for saved runs', () => {
  const claude = read('claude-opus').contextWindow!;
  assert.equal(claude.usedTokens, 24490);
  assert.equal(claude.maxTokens, 1000000);
  assert.equal(claude.remainingTokens, 975510);
  assert.equal(claude.maxSource, 'model');
  const agy = read('agy-carbon').contextWindow!;
  assert.equal(agy.usedTokens, 138499);
  assert.equal(agy.maxTokens, 1048576);
  assert.equal(agy.remainingTokens, 910077);
  assert.equal(agy.maxSource, 'model');
});

test('Claude uses matching catalog input limits, and session reports override fallback capacity', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-catalog-'));
  const original = process.env.CLAUDE_CONFIG_DIR;
  t.after(() => {
    if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = original;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.CLAUDE_CONFIG_DIR = dir;
  const folder = join(dir, 'cache/model-catalog');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'partial-cc.json'), '{');
  writeFileSync(join(folder, 'test-cc.json'), JSON.stringify({
    catalog: { surface: 'cc', config: { models: [
      { id: 'claude-test', runtime: { max_input_tokens: 200000, max_output_tokens: 100 } },
      { id: 'other', runtime: { max_input_tokens: -1 } },
    ] } },
  }));
  const tracker = new ContextTracker();
  const message = (model: string, requestedModel?: string) => tracker.read({
    type: 'assistant', requestedModel, message: { model, usage: { input_tokens: 150 } },
  });
  message('claude-test');
  assert.equal(tracker.snapshot?.remainingTokens, 199850);
  message('claude-test', 'claude-test[1m]');
  assert.equal(tracker.snapshot?.maxTokens, 1000000);
  tracker.read({ type: 'result', modelUsage: { 'claude-test[1m]': { contextWindow: 900000 } } });
  assert.equal(tracker.snapshot?.remainingTokens, 899850);
  assert.equal(tracker.snapshot?.maxSource, undefined);
  message('other', 'claude-test[1m]');
  assert.equal(tracker.snapshot?.maxTokens, undefined);

  const detail = buildSoloTelemetry({
    solo: { id: 's', transcriptPath: fixture('claude-opus') } as SoloSession,
    streamContext: { model: 'claude-opus-5-5', maxTokens: 200000 },
    totalTurns: 2, loadedTurns: 2, hasRodeoPty: false, isRunningHeadless: false, liveClaudeMap: new Map(),
  });
  assert.equal(detail.contextWindow?.remainingTokens, 175510);
  assert.equal(detail.contextWindow?.maxSource, undefined);
});

test('Agy checkpoint replaces prior context and model switches invalidate limits', () => {
  const tracker = new ContextTracker();
  const response = (model: string, extra = {}) => tracker.read({
    type: 'PLANNER_RESPONSE', input_tokens: 5000, model, ...extra,
  });
  tracker.read({ type: 'SYSTEM_MESSAGE', content: 'initial instructions' });
  response('gemini-4-carbon-medium');
  assert.equal(tracker.snapshot?.maxTokens, 1048576);
  tracker.read({ type: 'CHECKPOINT', status: 'DONE', input_tokens: 200000, content: 'summary' });
  assert.equal(tracker.snapshot?.usedTokens, undefined);
  response('gemini-4-carbon-medium', { model_context_window: 50000 });
  assert.equal(tracker.snapshot?.remainingTokens, 45000);
  assert.equal(tracker.snapshot?.maxSource, undefined);
  assert.deepEqual(tracker.snapshot?.estimates, { conversation: 2 });
  response('claude-opus-5-5-high');
  assert.equal(tracker.snapshot?.maxTokens, 1000000);
  response('gemini-4-carbon-medium-custom');
  assert.equal(tracker.snapshot?.maxTokens, undefined);
  response('gemini-4-neon-medium', { input_tokens: 2000000 });
  assert.equal(tracker.snapshot?.maxTokens, undefined);
});

test('billing-only, malformed and missing measurements never imply an empty or full window', () => {
  const missing = read('missing').contextWindow!;
  assert.equal(missing.model, 'model-d');
  assert.equal(missing.usedTokens, undefined);
  assert.equal(missing.unknownTokens, undefined);
  assert.equal(inspectJsonlTelemetry().contextWindow, undefined);
  const tracker = new ContextTracker();
  tracker.read({ type: 'result', usage: { input_tokens: 89000 }, modelUsage: { other: { contextWindow: 80000 } } });
  assert.equal(tracker.snapshot, undefined);
  for (const value of [-2, 1.2, null, '500', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    tracker.read({ type: 'PLANNER_RESPONSE', input_tokens: value, cache_read_tokens: 10, model_context_window: value });
    assert.equal(tracker.snapshot?.usedTokens, undefined);
    assert.equal(tracker.snapshot?.maxTokens, undefined);
  }
  assert.equal(contextWindow({ usedTokens: 0, maxTokens: 20 }).remainingTokens, 20);
  assert.equal(contextWindow({ usedTokens: 50, maxTokens: 20 }).remainingTokens, 0);
});

test('a growing rollout replaces the snapshot after compaction and model switches', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-window-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'rollout.jsonl');
  copyFileSync(fixture('codex'), file);
  const append = (row: object) => {
    appendFileSync(file, JSON.stringify(row) + '\n');
    return inspectJsonlTelemetry(file).contextWindow!;
  };
  const tokens = (total_tokens: number) => ({ type: 'event_msg', payload: { type: 'token_count', info: {
    last_token_usage: { total_tokens }, total_token_usage: { total_tokens: 9999999 },
  } } });
  const compacted = append({ type: 'compacted', payload: { replacement_history: [
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Keep' }] },
  ] } });
  assert.equal(compacted.usedTokens, undefined);
  assert.equal(compacted.estimates, undefined);
  const replay = tokens(13811);
  Object.assign(replay.payload.info.last_token_usage, { input_tokens: 13695, cached_input_tokens: 12649, output_tokens: 116 });
  assert.equal(append(replay).usedTokens, undefined);
  const fresh = append(tokens(42));
  assert.equal(fresh.remainingTokens, 258358);
  assert.deepEqual(fresh.estimates, { instructions: 1 });
  const switched = append({ type: 'turn_context', payload: { model: 'new', effort: 'high' } });
  assert.equal(inspectJsonlTelemetry(file).effort, 'high');
  assert.equal(switched.model, 'new');
  assert.equal(switched.maxTokens, undefined);
  assert.equal(switched.usedTokens, undefined);
  assert.equal(append(tokens(42)).usedTokens, undefined);
  append({ type: 'event_msg', payload: { type: 'task_started', model_context_window: 8000 } });
  append({ type: 'turn_context', payload: { model: 'small' } });
  assert.equal(inspectJsonlTelemetry(file).effort, undefined);
  const updated = append({ type: 'token_usage_record', payload: { model: 'small',
    usage: { input_tokens: 120, cached_input_tokens: 90, output_tokens: 4, reasoning_output_tokens: 2 } } });
  assert.equal(updated.remainingTokens, 7876);
  assert.equal(updated.unknownTokens, 124);
  assert.deepEqual(append({ type: 'token_usage_record', payload: { thread_id: 'other', usage: { total_tokens: 100 } } }), updated);
  writeFileSync(file, 'x'.repeat(3_000_000) + '\ninvalid\n' + JSON.stringify(tokens(123)) + '\n{"type":');
  assert.equal(inspectJsonlTelemetry(file).contextTokens, 123);
});

test('Claude result metadata supplies only the matching limit, and a boundary clears stale estimates', () => {
  const tracker = new ContextTracker();
  tracker.read({ type: 'user', message: { content: 'test' } });
  tracker.read({ type: 'assistant', message: { model: 'main', usage: { input_tokens: 10 } } });
  tracker.read({ type: 'result', modelUsage: { other: { contextWindow: 50 }, main: { contextWindow: 100, inputTokens: 9999 } } });
  assert.equal(tracker.snapshot?.remainingTokens, 90);
  tracker.read({ type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 999 } });
  assert.equal(tracker.snapshot?.usedTokens, undefined);
  tracker.read({ type: 'assistant', message: { model: 'main', usage: { input_tokens: 2 } } });
  assert.equal(tracker.snapshot?.remainingTokens, 98);
  assert.equal(tracker.snapshot?.unknownTokens, 2);
  tracker.read({ type: 'assistant', message: { model: 'other', usage: { input_tokens: 3 } } });
  assert.equal(tracker.snapshot?.maxTokens, undefined);
});

test('session detail uses stream-only reports and never mixes a limit from a different model', () => {
  const detail = (model: string, transcriptPath?: string, isRunningHeadless = false) => buildSoloTelemetry({
    solo: { id: 'solo', transcriptPath } as SoloSession,
    streamContext: contextWindow({ usedTokens: 1, maxTokens: 100000, model, basis: 'reported' }),
    totalTurns: 2, loadedTurns: 2, hasRodeoPty: false, isRunningHeadless, liveClaudeMap: new Map(),
  });
  assert.equal(detail('acp').contextWindow?.remainingTokens, 99999);
  assert.equal(detail('model-b', fixture('claude')).contextWindow?.remainingTokens, 76845);
  assert.equal(detail('other', fixture('claude')).contextWindow?.remainingTokens, undefined);
  const active = detail('other', fixture('claude'), true);
  assert.equal(active.model, 'other');
  assert.equal(active.contextTokens, 1);
  assert.equal(active.contextWindow?.estimates, undefined);
});
