import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('review runs stay linked to their merge request, newest first, and the run links back to the MR', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-links-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(dir);
  t.after(async () => {
    db.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  for (const id of ['run-a', 'run-b'])
    db.upsertRun({
      id, projectId: db.listProjects(false)[0].id, sessionKind: 'solo', provider: 'claude', origin: 'quick_launch',
      originLabel: 'Quick Launch', title: id, instruction: id, status: 'running', repoPath: dir, diffStat: '',
      outcomeSummary: '', createdAt: now, updatedAt: now,
    } as any);
  db.linkWorkItemRun('g/p!7', 'run-a');
  await new Promise(resolve => setTimeout(resolve, 5));
  db.linkWorkItemRun('g/p!7', 'run-b');
  db.linkWorkItemRun('g/p!8', 'run-a');
  const links = db.workItemRuns();
  assert.deepEqual(links.get('g/p!7')!.map(l => l.runId), ['run-b', 'run-a']);
  assert.deepEqual(links.get('g/p!8')!.map(l => l.runId), ['run-a']);

  assert.equal(db.workItemForRun('run-b'), 'g/p!7');
  assert.equal(db.workItemForRun('missing'), undefined);
  const before = links.get('g/p!7')![1].startedAt;
  await new Promise(resolve => setTimeout(resolve, 5));
  db.touchWorkItemRun('run-a');
  const after = db.workItemRuns();
  assert.deepEqual(after.get('g/p!7')!.map(l => l.runId), ['run-a', 'run-b']);
  assert.ok(after.get('g/p!7')![0].startedAt > before);

  db.setRunPrUrl('run-b', 'https://git.example.com/g/p/-/merge_requests/7');
  const ticket = { id: 'github-I_42', source: 'github' as const, reference: 'acme/web#42', url: 'https://github.com/acme/web/issues/42' };
  db.setRunTicket('run-b', ticket);
  assert.equal(db.workItemForRun('run-b'), 'g/p!7');
  assert.deepEqual(db.getRun('run-b')?.ticket, ticket);
  db.touchWorkItemRun('run-b');
  assert.equal(db.workItemRuns().get(ticket.id)?.[0].startedAt, now);
  const moved = { ...ticket, reference: 'acme/site#42', url: 'https://github.com/acme/site/issues/42' };
  db.refreshTickets([moved]);
  assert.deepEqual(db.getRun('run-b')?.ticket, moved);
  db.setRunTicket('run-b', null);
  assert.equal(db.workItemForRun('run-b'), 'g/p!7');
  assert.equal(db.getRun('run-b')!.prUrl, 'https://git.example.com/g/p/-/merge_requests/7');
});
