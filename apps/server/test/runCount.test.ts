import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('run count covers every visible run, not just the listed window', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-run-count-'));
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
  const base = {
    projectId: db.listProjects(false)[0].id, provider: 'claude', origin: 'quick_launch', originLabel: 'Quick Launch',
    status: 'completed', repoPath: dir, diffStat: '', outcomeSummary: '', createdAt: now, updatedAt: now,
  };
  const before = db.countRuns();
  for (let i = 0; i < 5; i++)
    db.upsertRun({ ...base, id: `run-${i}`, sessionKind: 'solo', title: `r${i}`, instruction: `r${i}` } as any);
  db.upsertRun({ ...base, id: 'run-pipe', sessionKind: 'pipeline', title: 'p', instruction: 'p' } as any);

  assert.equal(db.listRuns(3).length, 3);
  assert.equal(db.countRuns(), before + 5);
});
