import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

test('Antigravity discovery preserves full public turns and hides helper jobs, including old links', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-session-test-'));
  process.env.HOME = home;
  process.env.RODEO_DATA_DIR = home;
  process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { LocalSessionDiscovery } = await import('../src/discovery/localScanner.js');
  const { HistoricalSearchIndexer } = await import('../src/discovery/historicalIndexer.js');
  const { agyPromptMarker } = await import('../src/discovery/antigravity.js');
  const db = new RodeoDb(home);
  t.after(() => {
    db.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const cli = join(home, '.gemini/antigravity-cli');
  const dir = (id: string) => join(cli, 'brain', id, '.system_generated/logs');
  function log(id: string, records: object[], full = false) {
    mkdirSync(dir(id), { recursive: true });
    writeFileSync(
      join(dir(id), full ? 'transcript_full.jsonl' : 'transcript.jsonl'),
      records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    );
  }
  const user = (content: string) => ({ type: 'USER_INPUT', content });
  log('old', [user('HiddenReview prompt')]);
  log('real', [user('Brief truncated')]);
  log('new', [user(agyPromptMarker + '\nReview')], true);
  const scan = new LocalSessionDiscovery(db, () => {});
  const index = new HistoricalSearchIndexer(db);
  scan.scanAll();
  index.indexAllIncremental();
  db.syncSessionsToRuns();
  const cached = db.getSolo('disc-agy-old')!;
  assert.ok(cached);
  assert.equal(db.getSolo('disc-agy-new'), undefined);
  const meta = new DatabaseSync(join(cli, 'conversation_summaries.db'));
  meta.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT)');
  const add = meta.prepare('INSERT INTO conversation_summaries VALUES(?,?,?)');
  const repo = join(home, 'repo with spaces');
  for (const [id, cwd] of [
    ['old', join(tmpdir(), 'rodeo-agy-A3b19z')],
    ['real', repo],
  ])
    add.run(id, 'Review', JSON.stringify([pathToFileURL(cwd).href]));
  meta.close();
  const prompt = 'Verify a claim independently. ' + '中文'.repeat(33000) + ' TailToken';
  log(
    'real',
    [
      user('<USER_REQUEST>' + prompt + '</USER_REQUEST>'),
      {
        type: 'PLANNER_RESPONSE',
        thinking: 'private',
        tool_calls: [{ name: 'read_file', args: { path: 'note.md' } }],
      },
      { type: 'GENERIC', content: 'Result' },
      { type: 'GENERIC', content: 'ran tool', exit_code: 2, media: [{ mime: 'image/png' }] },
      { type: 'ERROR_MESSAGE', error: 'Quota exceeded', error_code: '429' },
      {
        type: 'SYSTEM_MESSAGE',
        content: 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>Context compacted</SYSTEM_MESSAGE>',
      },
      { type: 'PLANNER_RESPONSE', content: 'Final message' },
    ],
    true
  );
  scan.scanAll();
  index.indexAllIncremental();
  db.syncSessionsToRuns();
  const real = db.getSolo('disc-agy-real')!;
  assert.equal(real.cwd, repo);
  assert.equal(db.getRun(real.id)?.repoPath, repo);
  assert.equal(db.getSolo(cached.id)?.isInternalSubrun, true);
  assert.ok(!db.listRuns().some((r) => r.sessionId === cached.id));
  assert.ok(!db.listSolos().some((r) => r.id === cached.id));
  assert.equal(index.search({ query: 'HiddenReview' }).length, 0);
  const messages = index.loadIndexedSessionMessages(real.id, 'agy');
  assert.deepEqual(
    messages.map((m) => m.text),
    [
      prompt,
      '✻ Thinking: private',
      'read_file {"path":"note.md"}',
      'Result',
      'Command exited with code 2.\nran tool\n[Media: 1 attachment]',
      'error: [429] Quota exceeded',
      'System: Context compacted',
      'Final message',
    ]
  );
  assert.deepEqual(
    index.loadIndexedSessionMessages(real.id, 'agy', undefined, 220, false).map((m) => m.text),
    [prompt, 'Final message']
  );
  assert.equal(index.getStats().byProvider.agy, 1);
});
