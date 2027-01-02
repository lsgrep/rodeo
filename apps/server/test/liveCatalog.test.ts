import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, after } from 'node:test';
import { RodeoDb } from '../src/db/database.js';
import { buildLiveCatalog } from '../src/live/catalog.js';
import {
  runCatalogQuery,
  shutdownWarmCatalogWorker,
  validateReadOnlySql,
} from '../src/live/queryRunner.js';
import { readRecordDetail } from '../src/live/tools.js';

describe('Rodeo Live SQL catalog and isolation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-live-cat-'));
  const dbPath = path.join(tmpDir, 'rodeo.db');
  const db = new RodeoDb(tmpDir, dbPath);

  // Seed sensitive data in excluded tables directly in the real SQLite DB.
  db.db
    .prepare(
      `INSERT OR REPLACE INTO integration_settings (id, json, updated_at)
       VALUES ('secret_token', '{"token":"super-secret-api-key"}', ?)`
    )
    .run(new Date().toISOString());

  const project = db.listProjects(false)[0];
  assert.ok(project, 'default project should exist');

  const now = new Date().toISOString();
  const soloId = db.upsertSolo({
    id: 'solo_test_1',
    title: 'Fix nightly test failures',
    summary: 'Fixed 3 failing tests',
    provider: 'codex',
    cwd: tmpDir,
    projectId: project.id,
    origin: 'rodeo',
    leaseMode: 'rodeo_active',
    status: 'completed',
    diffStat: '3 files changed',
    autonomyMode: 'plan',
    createdAt: now,
    updatedAt: now,
  });
  db.addMessage({
    targetId: soloId,
    author: 'user',
    provider: 'user',
    roleKind: 'user',
    text: 'PRIVATE_CONVERSATION_SECRET_TEXT',
  });
  db.syncSessionsToRuns();

  after(() => {
    shutdownWarmCatalogWorker();
    db.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('allows valid SELECT and WITH queries over allowlisted tables', async () => {
    const catalog = buildLiveCatalog(db);
    const res = await runCatalogQuery(
      catalog,
      "SELECT title, provider, status FROM runs WHERE title LIKE '%nightly%'"
    );
    assert.equal(res.rowCount, 1);
    assert.deepEqual(res.columns, ['title', 'provider', 'status']);
    assert.equal(res.rows[0][0], 'Fix nightly test failures');
    assert.equal(res.truncated, false);
  });

  it('keeps the newest system log entries when the log is longer than the catalog window', () => {
    for (let n = 1; n <= 260; n++) db.activity.record('Server', `catalog window entry ${n}`);
    const log = buildLiveCatalog(db).tables.find((table) => table.name === 'system_log');
    const messages = log?.rows.map((row) => row[3]) ?? [];
    assert.equal(messages.length, 200);
    assert.ok(messages.includes('catalog window entry 260'));
    assert.ok(!messages.includes('catalog window entry 1'));
  });

  it('never exposes excluded tables or secrets via direct queries or sqlite_master', async () => {
    const catalog = buildLiveCatalog(db);

    await assert.rejects(
      () => runCatalogQuery(catalog, 'SELECT * FROM integration_settings'),
      /no such table/i
    );
    await assert.rejects(
      () => runCatalogQuery(catalog, 'SELECT * FROM messages'),
      /no such table/i
    );

    const schema = await runCatalogQuery(
      catalog,
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
    );
    const tableNames = schema.rows.map((r) => String(r[0]));
    assert.ok(tableNames.includes('runs'));
    assert.ok(tableNames.includes('projects'));
    assert.ok(!tableNames.includes('integration_settings'));
    assert.ok(!tableNames.includes('messages'));
    assert.ok(!tableNames.includes('file_snapshots'));
    assert.ok(!tableNames.includes('acp_agents'));
  });

  it('rejects ATTACH, PRAGMA, mutations, and multi-statement SQL', () => {
    assert.equal(validateReadOnlySql(`ATTACH DATABASE '${dbPath}' AS real_db`).ok, false);
    assert.equal(validateReadOnlySql('PRAGMA database_list').ok, false);
    assert.equal(validateReadOnlySql('DELETE FROM runs').ok, false);
    assert.equal(validateReadOnlySql('SELECT 1; SELECT 2').ok, false);
    assert.equal(validateReadOnlySql('-- comment\nSELECT 1;').ok, true);
    assert.equal(validateReadOnlySql('/* block */ WITH c AS (SELECT 1) SELECT * FROM c').ok, true);
  });

  it('kills endless queries within the timeout without hanging the host', async () => {
    const catalog = buildLiveCatalog(db);
    const started = Date.now();
    await assert.rejects(
      () =>
        runCatalogQuery(
          catalog,
          'WITH RECURSIVE x(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM x) SELECT COUNT(*) FROM x',
          { timeoutMs: 400 }
        ),
      /timed out/i
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 2500, `expected quick kill, got ${elapsed}ms`);
  });

  it('enforces row cap and marks result as truncated', async () => {
    const catalog = buildLiveCatalog(db);
    const res = await runCatalogQuery(
      catalog,
      'WITH RECURSIVE x(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM x WHERE n < 50) SELECT n FROM x',
      { maxRows: 5 }
    );
    assert.equal(res.rowCount, 5);
    assert.equal(res.truncated, true);
  });

  it('gates agent conversation text behind allowConversationText', () => {
    const denied = readRecordDetail(db, {
      kind: 'run',
      id: soloId,
      allowConversationText: false,
    });
    assert.equal(denied.conversationExcerpt, undefined);
    assert.ok(typeof denied.conversationNote === 'string');
    assert.ok(!JSON.stringify(denied).includes('PRIVATE_CONVERSATION_SECRET_TEXT'));

    const allowed = readRecordDetail(db, {
      kind: 'run',
      id: soloId,
      allowConversationText: true,
    });
    assert.ok(JSON.stringify(allowed).includes('PRIVATE_CONVERSATION_SECRET_TEXT'));
  });
});
