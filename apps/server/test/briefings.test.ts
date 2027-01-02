import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunRecord } from '@rodeo/protocol';

test('routine reports survive reopen, archive and follow-ups without creating approvals', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-briefings-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  let db = new RodeoDb(root);
  t.after(() => {
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  const run: RunRecord = {
    id: 'run-1', routineId: 'rt-1', projectId: 'rodeo', sessionId: 'session-1',
    sessionKind: 'solo', provider: 'codex', origin: 'routine_cron', originLabel: 'Scheduled',
    title: 'Research', status: 'completed', instruction: 'Find updates', repoPath: root,
    diffStat: '', outcomeSummary: 'Preview', createdAt: now, updatedAt: now,
  };
  const before = db.listOpenInbox();
  db.deliverBriefing({ ...run, origin: 'quick_launch' }, 'Normal chat');
  db.deliverBriefing({ ...run, status: 'error' }, 'Failed');
  db.deliverBriefing({ ...run, status: 'running' }, 'Starting');
  db.deliverBriefing(run, '   ');
  assert.deepEqual(db.listBriefings(), []);
  const body = '# Findings\n\n' + 'Evidence '.repeat(500) + '[source](https://example.org)';
  db.deliverBriefing(run, body);
  const [item] = db.listBriefings();
  assert.equal(item.status, 'unread');
  assert.equal('body' in item, false);
  assert.equal(item.sessionId, run.sessionId);
  db.setBriefingStatus(run.id, 'read');
  assert.equal(db.listBriefings()[0].status, 'read');
  db.setBriefingStatus(run.id, 'archived');
  db.deliverBriefing(run, 'A follow-up');
  db.deliverBriefing({ ...run, id: 'run-2', sessionId: 'session-2', status: 'ready',
    updatedAt: new Date(Date.now() + 1000).toISOString() }, 'Next day');
  db.db.close();
  db = new RodeoDb(root);
  assert.deepEqual(db.listBriefings().map(r => r.status), ['unread', 'archived']);
  assert.equal(db.briefingBody(run.id)?.body, body);
  assert.equal(db.setBriefingStatus('absent', 'read'), 0);
  db.setBriefingStatus(run.id, 'read');
  assert.equal(db.listBriefings()[1].status, 'archived');
  db.setBriefingStatus(run.id, 'restore');
  assert.equal(db.listBriefings()[1].status, 'read');
  db.setBriefingStatus(run.id, 'unread');
  assert.equal(db.listBriefings()[1].status, 'unread');
  assert.deepEqual(db.listOpenInbox(), before);
});

test('upgrade recovers the scheduled answer rather than the latest follow-up', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-history-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  let db = new RodeoDb(root);
  t.after(() => {
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  db.upsertRun({
    id: 'run-original', routineId: 'rt-1', projectId: 'rodeo', sessionId: 'solo-original',
    sessionKind: 'solo', provider: 'codex', origin: 'routine_cron', originLabel: 'Scheduled',
    title: 'Research', status: 'ready', instruction: 'Find updates', repoPath: root,
    diffStat: '', outcomeSummary: 'Follow-up', createdAt: now, updatedAt: now,
  });
  for (const [author, text] of [['You', 'Find updates'], ['Codex', 'Original report'],
    ['You', 'Explain'], ['Codex', 'Follow-up']]) {
    db.addMessage({ author, text, targetId: 'solo-original', provider: 'codex' });
  }
  db.db.close();
  db = new RodeoDb(root);
  assert.equal(db.briefingBody('run-original')?.body, 'Original report');
  db.setBriefingStatus('run-original', 'archived');
  db.db.close();
  db = new RodeoDb(root);
  assert.deepEqual(db.listBriefings().map(item => item.status), ['archived']);
});
