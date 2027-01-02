import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SoloSession, SwarmMessage } from '@rodeo/protocol';
import { sessionMessages } from '../src/discovery/sessionMessages.js';

test('selected Codex thread tracks WAL changes even with a frozen thread clock and no new rollout file', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-codex-test-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = home;
  process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { HistoricalSearchIndexer } = await import('../src/discovery/historicalIndexer.js');
  const db = new RodeoDb(home);
  mkdirSync(join(home, '.codex'), { recursive: true });
  const hist = new DatabaseSync(join(home, '.codex/thread_history_1.sqlite'));
  t.after(() => {
    hist.close();
    db.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  hist.exec(`PRAGMA journal_mode=WAL; CREATE TABLE thread_items(thread_id TEXT, item_type TEXT, item_json TEXT,
    created_at_ms INTEGER, rollout_ordinal INTEGER, updated_at_ordinal INTEGER)`);
  const append = hist.prepare("INSERT INTO thread_items VALUES('native',?,?,?,?,?)");
  const time = Date.now() - 600000;
  const solo: SoloSession = {
    id: 's',
    provider: 'codex',
    nativeId: 'native',
    title: 'Long task',
    origin: 'rodeo',
    cwd: home,
    summary: 'Starting',
    leaseMode: 'idle',
    diffStat: 'Clean',
    status: 'idle',
    updatedAt: new Date(time).toISOString(),
    lastUsedAt: new Date(time - 10000).toISOString(),
  };
  db.upsertSolo(solo);
  db.syncSessionsToRuns();
  db.addMessage({ targetId: 's', author: 'Codex', provider: 'codex', text: 'Checking\nBoth passed' });
  const index = new HistoricalSearchIndexer(db);
  const read = () => {
    index.refreshSingleSoloFromDisk(db.getSolo('s')!);
    return index.loadIndexedSessionMessages('s', 'codex');
  };
  append.run('userMessage', JSON.stringify({ content: [{ text: 'Check' }] }), time, 1, 1);
  append.run('agentMessage', JSON.stringify({ text: 'Checking', phase: 'commentary' }), time + 1, 2, 2);
  assert.equal(read().at(-1)?.text, 'Checking');
  await t.test('a selected live thread can read context before the batch scanner attaches its rollout', async () => {
    const { buildSoloTelemetry } = await import('../src/discovery/liveSessionTelemetry.js');
    const state = new DatabaseSync(join(home, '.codex/state_5.sqlite'));
    const rollout = join(home, 'rollout.jsonl');
    writeFileSync(rollout, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
      info: { last_token_usage: { total_tokens: 37 }, model_context_window: 100 } } }));
    state.exec('CREATE TABLE threads(id TEXT, rollout_path TEXT)');
    state.prepare('INSERT INTO threads VALUES(?,?)').run('native', rollout);
    state.close();
    const telemetry = buildSoloTelemetry({ solo, totalTurns: 2, loadedTurns: 2,
      hasRodeoPty: false, isRunningHeadless: true, liveClaudeMap: new Map() });
    assert.equal(telemetry.contextWindow?.remainingTokens, 63);
  });
  assert.equal(db.getSolo('s')?.status, 'idle');
  append.run('commandExecution', JSON.stringify({ command: 'wait' }), time + 2, 3, 3);
  assert.equal(read().at(-1)?.text, '$ wait');
  hist.exec(
    `UPDATE thread_items SET updated_at_ordinal=4,item_json='{"command":"wait","aggregatedOutput":"success"}' WHERE rollout_ordinal=3`
  );
  assert.match(read().at(-1)!.text, /success/);
  append.run('commandExecution', JSON.stringify({ command: 'false', exitCode: 1, aggregatedOutput: 'nope' }), time + 3, 4, 5);
  assert.equal(read().at(-1)?.text, '$ false\nExit code 1\nnope');
  append.run(
    'fileChange',
    JSON.stringify({ changes: [{ path: '/repo/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] }),
    time + 4,
    5,
    6
  );
  assert.match(read().at(-1)!.text, /^fileChange \{"changes":\[/);
  append.run('reasoning', JSON.stringify({ summary: ['Weighing options'], content: [] }), time + 5, 6, 7);
  assert.equal(read().at(-1)?.text, '✻ Thinking: Weighing options');
  append.run('webSearch', JSON.stringify({ query: 'codex schema' }), time + 6, 7, 8);
  assert.equal(read().at(-1)?.text, 'web_search {"query":"codex schema"}');
  append.run('mcpToolCall', JSON.stringify({ server: 'github', tool: 'get_pr', arguments: { id: 1 }, error: '403' }), time + 7, 8, 9);
  assert.equal(read().at(-2)?.text, 'mcp__github__get_pr {"id":1}');
  assert.equal(read().at(-1)?.text, 'error: 403');
  append.run('contextCompaction', JSON.stringify({ id: 'c1' }), time + 8, 9, 10);
  assert.equal(read().at(-1)?.text, 'System: Context compacted');
  append.run(
    'agentMessage',
    JSON.stringify({ text: 'Both passed', phase: 'final_answer' }),
    time + 500000,
    10,
    11
  );
  assert.equal(read().at(-1)?.text, 'Both passed');
  db.upsertSolo({ ...solo, id: 'disc-codex-native', origin: 'discovered' });
  db.syncSessionsToRuns();
  assert.equal(db.getRun('s')?.status, 'completed');
  assert.equal(db.getRun('s')?.outcomeSummary, 'Both passed');
  assert.equal(db.getRun('s')?.updatedAt, new Date(time + 500000).toISOString());

  await t.test('a follow-up stays active through terminal handoff and reports a failed launch', async () => {
    const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
    const { GitService } = await import('../src/git/gitService.js');
    const runner = new SessionOrchestrator(db, new GitService(), () => {}, async () => {
      throw new Error('Terminal handoff failed');
    });
    const turn = runner.sendSoloTurn('s', 'Follow up');
    assert.equal(runner.isStartingSolo('s'), true);
    assert.equal(db.getSolo('s')?.status, 'running');
    await turn;
    assert.equal(runner.isStartingSolo('s'), false);
    assert.equal(db.getSolo('s')?.status, 'error');
    assert.match(db.listMessages('s').at(-1)!.text, /Terminal handoff failed/);
  });
});

test('an older Web turn stays visible during index lag without duplicating native replies', () => {
  const createdAt = '2020-01-01T00:00:00Z';
  const msg = (provider: SwarmMessage['provider'], text: string): SwarmMessage => ({
    id: text,
    targetId: 's',
    createdAt,
    provider,
    text,
    author: provider,
    roleKind: provider === 'user' ? 'user' : 'assistant',
  });
  const user = msg('user', 'Check');
  const solo = {
    origin: 'rodeo',
    provider: 'codex',
    messages: [user, msg('codex', 'Checking\nDone')],
  } as SoloSession;
  const rows = [user, msg('codex', 'Checking')];
  const placeholder = { ...msg('codex', '…'), id: 'stream-id' };
  const pending = { ...solo, messages: [user, placeholder] };
  const nativePrompt = { ...user, id: 'native-id' };
  assert.deepEqual(sessionMessages([nativePrompt], pending, true), [nativePrompt, placeholder]);
  assert.deepEqual(sessionMessages([nativePrompt], pending, false), [nativePrompt]);
  assert.deepEqual(sessionMessages(rows, pending, true), rows);
  const next = { ...msg('user', 'Follow up'), createdAt: '2020-01-01T00:00:00.500Z' };
  const queued = { ...solo, messages: [...rows, next, placeholder] };
  assert.deepEqual(sessionMessages(rows, queued, true), [...rows, next, placeholder]);
  const caughtUp = [...rows, { ...next, id: 'next-native-id' }];
  assert.deepEqual(sessionMessages(caughtUp, queued, true), [...caughtUp, placeholder]);
  assert.deepEqual(
    sessionMessages(rows, solo, true).map((m) => m.text),
    ['Check', 'Checking', 'Done']
  );
  assert.deepEqual(
    sessionMessages([...rows, msg('codex', 'Done')], solo, false).map((m) => m.text),
    ['Check', 'Checking', 'Done']
  );
});
