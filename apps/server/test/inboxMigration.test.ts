import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { DashboardSnapshot } from '@rodeo/protocol';

test('legacy actions and reports migrate together and remain independently addressable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-inbox-'));
  Object.assign(process.env, {
    HOME: root, RODEO_DATA_DIR: root, RODEO_WORKSPACE_ROOTS: '',
    RODEO_SEEDS_PATH: join(root, 'seeds.json'), PATH: '/usr/bin:/bin',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const legacy = new DatabaseSync(join(root, 'rodeo.db'));
  legacy.exec(`
    CREATE TABLE inbox_items AS SELECT 'shared' AS id, 'project' AS project_id,
      NULL AS goal_id, 'rt' AS routine_id, 'shared' AS run_id, 'session' AS session_id,
      'plan_approval' AS kind, 'Plan' AS category_label, 'Review' AS title, 'Plan' AS summary,
      'acknowledge' AS primary_action, 'OK' AS primary_label, NULL AS measured_value, NULL AS repo_path,
      'open' AS status, '2026-01-01' AS created_at, NULL AS resolved_at, '{"gateRevision":3}' AS meta_json;
    CREATE TABLE routine_briefings AS SELECT 'shared' AS id, 'project' AS projectId,
      'rt' AS routineId, 'session' AS sessionId, 'Report' AS title, 'Summary' AS preview,
      '# Original' AS body, '2026-01-02' AS createdAt, 'archived' AS status;
  `);
  legacy.close();

  const { createSessionHost } = await import('../src/index.js');
  const host = await createSessionHost(root, join(root, 'web'));
  try {
    const headers = { host: 'localhost:4310', authorization: 'Bearer ' + readFileSync(join(root, 'auth.token'), 'utf8').trim() };
    const request = async (url: string, payload?: object) => {
      const response = await host.app.inject({ url, headers, method: payload ? 'POST' : 'GET', payload });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    const snapshot: DashboardSnapshot = await request('/api/snapshot');
    assert.ok(!('briefings' in snapshot));
    const entries = snapshot.inbox.filter(entry => entry.id === 'shared');
    assert.deepEqual(entries.map(entry => entry.type), ['briefing', 'action']);
    assert.ok(!('body' in entries[0]));
    assert.equal(entries[0].status, 'archived');
    assert.ok(entries[1].type === 'action' && entries[1].gateRevision === 3);
    assert.deepEqual(await request('/api/inbox/shared/briefing'), { body: '# Original' });
    await request('/api/inbox/shared/briefing', { status: 'restore' });
    await request('/api/inbox/shared/resolve', { action: 'dismiss' });
  } finally {
    await host.close();
  }

  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(root);
  try {
    assert.equal(db.getInboxItem('shared')?.status, 'dismissed');
    assert.equal(db.listBriefings().find(item => item.id === 'shared')?.status, 'read');
    assert.deepEqual(db.db.prepare("SELECT name FROM sqlite_master WHERE name IN ('inbox_items', 'routine_briefings')").all(), []);
    assert.throws(() => db.db.exec("UPDATE inbox_entries SET status='resolved' WHERE type='briefing'"), /CHECK/);
  } finally {
    db.db.close();
  }
});
