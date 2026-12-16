import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { SystemLog, registerSystemLog } from '../src/db/systemLog.js';

test('logs retain 500 entries, capture transitions only and omit request and error contents', async (t) => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE runs(project_id TEXT,session_kind TEXT,origin TEXT,provider TEXT,status TEXT)'
  );
  const log = new SystemLog(db);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  registerSystemLog(app, log);
  app.post('/api/upgrades/preview', async () => {
    throw Error('private-error');
  });
  for (let i = 0; i < 510; i++) log.record('Server', 'event ' + i);
  assert.equal(log.recent().length, 500);
  const cursor = log.recent()[0].id;
  db.exec(
    "INSERT INTO runs VALUES('alpha','solo','routine_cron','claude','running');UPDATE runs SET status='running';UPDATE runs SET status='error'"
  );
  assert.equal(log.recent(cursor).length, 2);
  assert.equal(log.recent()[0].projectId, 'alpha');
  const result = await app.inject({
    method: 'POST',
    url: '/api/upgrades/preview?token=secret',
    payload: { prompt: 'private-prompt' },
  });
  assert.equal(result.statusCode, 500);
  const page = await app.inject({ url: '/api/system/logs?after=' + cursor });
  assert.equal(page.json().length, 3);
  assert.match(page.json()[0].message, /Upgrade preview failed · HTTP 500/);
  assert.doesNotMatch(page.body, /private|secret/);
  assert.equal(log.recent().length, 500);
  assert.equal(log.recent(page.json()[0].id).length, 0);
});
