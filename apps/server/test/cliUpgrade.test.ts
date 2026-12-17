import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('upgrading a 2.1 database retains workspace data and restores goal associations', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-upgrade-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  let db = new RodeoDb(dir);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const [project] = db.listProjects(false);
  const version = db.versions.current();
  db.db.exec('DROP TABLE goals');
  for (const table of ['solo_sessions', 'pipelines', 'routines', 'runs', 'inbox_items']) {
    db.db.exec(`ALTER TABLE ${table} DROP COLUMN goal_id`);
  }
  db.db.exec('ALTER TABLE pipelines DROP COLUMN problem_id');
  db.db.close();
  db = new RodeoDb(dir);
  assert.deepEqual(db.listProjects(false), [project]);
  assert.equal(db.versions.current(), version);
  assert.deepEqual(db.listGoals(), []);
  for (const table of ['solo_sessions', 'pipelines', 'routines', 'runs', 'inbox_items']) {
    db.db.prepare(`SELECT goal_id FROM ${table}`).all();
  }
  db.db.prepare('SELECT problem_id FROM pipelines').all();
});
