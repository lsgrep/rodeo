import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeFetchedSoloMessages, withLaunch, WorkspaceRefresh } from '../src/workspaceRefresh';

test('a burst during a slow read produces just one follow-up and callers can await it', async () => {
  const queue = new WorkspaceRefresh();
  const reads: Array<() => void> = [];
  const read = () => new Promise<void>(resolve => reads.push(resolve));
  const first = queue.run('snapshot', read);
  const waiting = Array.from({ length: 100 }, () => queue.run('snapshot', read));
  assert.equal(reads.length, 1);
  reads[0]();
  await first;
  assert.equal(reads.length, 2);
  reads[1]();
  await Promise.all(waiting);
  assert.equal(reads.length, 2);
});

test('a different run or leaving the studio cancels the request and discards queued work', async () => {
  const queue = new WorkspaceRefresh();
  const started: AbortSignal[] = [];
  const read = (signal: AbortSignal) => new Promise<void>(resolve => {
    started.push(signal);
    signal.addEventListener('abort', () => resolve());
  });
  const a = queue.run('a', read);
  const queuedA = queue.run('a', read);
  const b = queue.run('b', read);
  assert.equal(started[0].aborted, true);
  assert.equal(started[1].aborted, false);
  const queuedB = queue.run('b', read);
  queue.cancel();
  await Promise.all([a, queuedA, b, queuedB]);
  assert.equal(started.length, 2);
  assert.equal(started[1].aborted, true);
});

test('launch makes the run available during a stalled refresh and preserves newer socket data', async () => {
  const queue = new WorkspaceRefresh();
  const pending = Promise.withResolvers<void>();
  const read = queue.run('snapshot', () => pending.promise);
  const initial = { runs: [], solos: [] } as unknown as Parameters<typeof withLaunch>[0];
  const receipt = {
    ok: true, targetKind: 'solo', targetId: 's',
    run: { id: 'run-s' }, solo: { id: 's', status: 'running' },
  } as Parameters<typeof withLaunch>[1];
  const launched = withLaunch(initial, receipt);
  assert.deepEqual(launched.solos, [receipt.solo]);
  assert.deepEqual(launched.runs, [receipt.run]);
  const newer = { ...launched, solos: [{ ...launched.solos[0], title: 'Updated' }] };
  assert.deepEqual(withLaunch(newer, receipt), newer);
  assert.deepEqual(withLaunch(initial, { ...receipt, solo: undefined }).runs, launched.runs);
  pending.resolve();
  await read;
});

test('a proposed pipeline can open before the first pipeline list arrives', () => {
  const initial = { runs: [], solos: [] } as unknown as Parameters<typeof withLaunch>[0];
  const receipt = {
    ok: true, targetKind: 'pipeline', targetId: 'pipe-a', pipeline: { id: 'pipe-a' },
  } as Parameters<typeof withLaunch>[1];
  assert.deepEqual(withLaunch(initial, receipt).pipelines, [receipt.pipeline]);
});

test('mergeFetchedSoloMessages preserves newer streamed tokens and newly created tail messages', () => {
  const current = {
    id: 'solo-1',
    title: 'Run',
    status: 'running',
    provider: 'codex',
    cwd: '/repo',
    updatedAt: '2026-12-29T00:00:00Z',
    messages: [
      { id: 'm1', author: 'You', provider: 'user', text: 'Hello' },
      { id: 'm2', author: 'Codex', provider: 'codex', text: 'Streamed newer answer with extra tokens' },
      { id: 'm3', author: 'You', provider: 'user', text: 'Follow-up that arrived via WS' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[0];

  const staleFetch = {
    ...current,
    telemetry: { totalTurns: 3 },
    queuedMessages: [{ id: 'm3', text: 'Follow-up that arrived via WS' }, { id: 'q2', text: 'Still queued' }],
    messages: [
      { id: 'm1', author: 'You', provider: 'user', text: 'Hello' },
      { id: 'm2', author: 'Codex', provider: 'codex', text: 'Streamed' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[1];

  const merged = mergeFetchedSoloMessages(current, staleFetch, true, new Set(['m3']));
  assert.equal(merged.messages?.[1]?.text, 'Streamed newer answer with extra tokens');
  assert.equal(merged.messages?.[2]?.id, 'm3');
  assert.deepEqual(merged.queuedMessages?.map(q => q.id), ['q2']);
  assert.equal(merged.telemetry?.totalTurns, 3);
});

test('mergeFetchedSoloMessages never duplicates turns or leaves trailing ellipsis when native indexed IDs replace streaming UUIDs', () => {
  const current = {
    id: 'solo-claude-1',
    title: 'Investigate API key',
    status: 'running',
    provider: 'claude',
    cwd: '/repo',
    updatedAt: '2026-12-30T03:28:00Z',
    messages: [
      { id: 'solo-claude-1-t-1', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'Prior answer' },
      { id: 'uuid-user-2', author: 'You', provider: 'user', roleKind: 'user', text: 'use proper indentation and ` marks' },
      { id: 'uuid-reply-2', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: '…' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[0];

  const indexedCompleteFetch = {
    ...current,
    status: 'idle',
    messages: [
      { id: 'solo-claude-1-t-1', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'Prior answer' },
      { id: 'solo-claude-1-t-2', author: 'You', provider: 'user', roleKind: 'user', text: 'use proper indentation and ` marks' },
      { id: 'solo-claude-1-t-3', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'Formatted code block reply' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[1];

  // Pre-existing UUID rows (createdIdsSinceFetchStart is empty) were superseded by native indexed turns.
  const merged = mergeFetchedSoloMessages(current, indexedCompleteFetch, true, new Set());
  assert.equal(merged.status, 'idle');
  assert.deepEqual(
    merged.messages?.map(m => [m.id, m.text]),
    [
      ['solo-claude-1-t-1', 'Prior answer'],
      ['solo-claude-1-t-2', 'use proper indentation and ` marks'],
      ['solo-claude-1-t-3', 'Formatted code block reply'],
    ]
  );

  // Even if the user turn was created during a slow fetch that still managed to index and finish it on disk,
  // it must not duplicate the user prompt or append a trailing placeholder after the finished reply.
  const mergedAfterSlowFetch = mergeFetchedSoloMessages(
    current,
    indexedCompleteFetch,
    true,
    new Set(['uuid-user-2', 'uuid-reply-2'])
  );
  assert.equal(mergedAfterSlowFetch.status, 'idle');
  assert.deepEqual(
    mergedAfterSlowFetch.messages?.map(m => [m.id, m.text]),
    [
      ['solo-claude-1-t-1', 'Prior answer'],
      ['solo-claude-1-t-2', 'use proper indentation and ` marks'],
      ['solo-claude-1-t-3', 'Formatted code block reply'],
    ]
  );
});

test('mergeFetchedSoloMessages strips already-indexed assistant prefixes and keeps running status for new WS turns', () => {
  const current = {
    id: 'solo-1',
    title: 'Run',
    status: 'running',
    provider: 'claude',
    cwd: '/repo',
    updatedAt: '2026-12-30T03:28:00Z',
    messages: [
      { id: 'solo-1-t-1', author: 'You', provider: 'user', roleKind: 'user', text: 'Check logs' },
      { id: 'uuid-reply', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'First part.\nSecond part with live delta.' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[0];

  const partialIndexedWithTail = {
    ...current,
    status: 'running',
    messages: [
      { id: 'solo-1-t-1', author: 'You', provider: 'user', roleKind: 'user', text: 'Check logs' },
      { id: 'solo-1-t-2', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'First part.' },
      { id: 'uuid-reply', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'Second part' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[1];

  const mergedSplit = mergeFetchedSoloMessages(current, partialIndexedWithTail, true, new Set());
  assert.deepEqual(
    mergedSplit.messages?.map(m => [m.id, m.text]),
    [
      ['solo-1-t-1', 'Check logs'],
      ['solo-1-t-2', 'First part.'],
      ['uuid-reply', 'Second part with live delta.'],
    ]
  );

  // When a brand-new follow-up + placeholder arrived via WS during an in-flight idle snapshot,
  // keep both and preserve status = 'running' so Transcript renders the live status indicator instead of literal '…'.
  const withNewTurn = {
    ...current,
    messages: [
      { id: 'solo-1-t-1', author: 'You', provider: 'user', roleKind: 'user', text: 'Check logs' },
      { id: 'solo-1-t-2', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'First part.' },
      { id: 'new-user', author: 'You', provider: 'user', roleKind: 'user', text: 'Next follow-up' },
      { id: 'new-placeholder', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: '…' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[0];

  const staleIdleFetch = {
    ...current,
    status: 'idle',
    messages: [
      { id: 'solo-1-t-1', author: 'You', provider: 'user', roleKind: 'user', text: 'Check logs' },
      { id: 'solo-1-t-2', author: 'Claude Code', provider: 'claude', roleKind: 'assistant', text: 'First part.' },
    ],
  } as unknown as Parameters<typeof mergeFetchedSoloMessages>[1];

  const mergedNewTurn = mergeFetchedSoloMessages(
    withNewTurn,
    staleIdleFetch,
    true,
    new Set(['new-user', 'new-placeholder'])
  );
  assert.equal(mergedNewTurn.status, 'running');
  assert.deepEqual(
    mergedNewTurn.messages?.map(m => [m.id, m.text]),
    [
      ['solo-1-t-1', 'Check logs'],
      ['solo-1-t-2', 'First part.'],
      ['new-user', 'Next follow-up'],
      ['new-placeholder', '…'],
    ]
  );
});
