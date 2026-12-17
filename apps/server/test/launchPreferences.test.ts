import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('launch preferences start from defaults and survive a database reopen', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-launch-prefs-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  t.after(() => rm(dir, { recursive: true, force: true }));

  const db = new RodeoDb(dir);
  assert.deepEqual(db.launchPreferences(), {
    projectId: '', provider: '', pipeline: false, gateMode: 'auto', worktree: false, agentOptions: {},
  });
  const saved = {
    projectId: 'p1', provider: 'codex', pipeline: false, gateMode: 'plan_inbox', worktree: true,
    agentOptions: { codex: { model: 'gpt-5.5', effort: 'ultra' } },
  } as const;
  db.saveLaunchPreferences(saved);
  db.db.close();

  const reopened = new RodeoDb(dir);
  t.after(() => reopened.db.close());
  assert.deepEqual(reopened.launchPreferences(), saved);
});
