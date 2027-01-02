import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Claude image scaling notes stay out of chat, previews and session titles', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-claude-'));
  const env = { HOME: process.env.HOME, RODEO_DATA_DIR: process.env.RODEO_DATA_DIR };
  process.env.HOME = home;
  process.env.RODEO_DATA_DIR = join(home, '.rodeo');
  t.after(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const { RodeoDb } = await import('../src/db/database.js');
  const { HistoricalSearchIndexer } = await import('../src/discovery/historicalIndexer.js');
  const { LocalSessionDiscovery } = await import('../src/discovery/localScanner.js');
  const db = new RodeoDb(home);
  t.after(() => db.db.close());
  const index = new HistoricalSearchIndexer(db);
  const dir = join(home, '.claude/projects/project');
  mkdirSync(dir, { recursive: true });
  const note = '[Image: original 2720x1700, displayed at 2000x1250. Multiply coordinates by 1.36 to map to original image.]';
  const prompt = 'Compare these screenshots';
  const rows = [
    { type: 'user', message: { content: [{ type: 'text', text: prompt }, { type: 'text', text: note }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'read output' }, { type: 'text', text: note }] } },
    { type: 'user', message: { content: note } },
    { type: 'user', isMeta: true, message: { content: 'Internal scaling instructions' } },
    { type: 'user', isMeta: true, message: { content: [
      { type: 'text', text: 'Internal scaling instructions' },
      { type: 'tool_result', content: 'second read' },
    ] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', is_error: true, content: 'permission denied' },
    ] } },
    { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' },
    { type: 'assistant', message: { content: note } },
  ];
  writeFileSync(join(dir, 'example.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(
    join(dir, 'large-image.jsonl'),
    [
      { type: 'user', message: { content: 'Inspect screenshot' } },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              content: [
                { type: 'text', text: 'screenshot captured' },
                { type: 'image', source: { type: 'base64', data: 'A'.repeat(400_000) } },
              ],
            },
          ],
        },
      },
    ].map(row => JSON.stringify(row)).join('\n') + '\n'
  );
  index.indexAllIncremental();
  const solo = db.getSolo('disc-claude-example');
  assert.ok(solo);
  assert.equal(solo.title, prompt);
  assert.deepEqual(index.loadIndexedSessionMessages(solo.id, 'claude').map(m => [m.roleKind, m.text]), [
    ['user', prompt],
    ['tool', 'read output'],
    ['tool', 'second read'],
    ['tool', 'error: permission denied'],
    ['tool', 'System: Conversation compacted'],
    ['assistant', note],
  ]);
  const large = db.getSolo('disc-claude-large-image');
  assert.ok(large);
  assert.deepEqual(index.loadIndexedSessionMessages(large.id, 'claude').map(m => [m.roleKind, m.text]), [
    ['user', 'Inspect screenshot'],
    ['tool', 'screenshot captured\n[Image output]'],
  ]);
  assert.equal(index.search({ query: 'instructions' }).length, 0);
  const scanner = new LocalSessionDiscovery(db, () => {});
  assert.deepEqual(scanner.loadTranscriptPreview(solo).map(m => m.text), [prompt, note]);
});
