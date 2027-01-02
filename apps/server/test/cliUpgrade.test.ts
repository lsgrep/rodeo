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
  for (const table of ['solo_sessions', 'routines', 'runs']) {
    db.db.exec(`ALTER TABLE ${table} DROP COLUMN goal_id`);
  }
  db.db.exec(`CREATE TABLE inbox_items (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, routine_id TEXT, run_id TEXT, session_id TEXT, kind TEXT NOT NULL,
    category_label TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, primary_action TEXT NOT NULL,
    primary_label TEXT NOT NULL, measured_value TEXT, repo_path TEXT, status TEXT NOT NULL,
    created_at TEXT NOT NULL, resolved_at TEXT)`);
  db.db.prepare(`INSERT INTO inbox_items VALUES ('old', ?, NULL, NULL, NULL, 'review', 'Review', 'Old item', 'Kept',
    'open', 'Open', NULL, NULL, 'open', '2026-01-01T00:00:00Z', NULL)`).run(project.id);
  db.db.close();
  db = new RodeoDb(dir);
  assert.deepEqual(db.listProjects(false), [project]);
  assert.equal(db.versions.current(), version);
  assert.deepEqual(db.listGoals(), []);
  for (const table of ['solo_sessions', 'routines', 'runs']) {
    db.db.prepare(`SELECT goal_id FROM ${table}`).all();
  }
  assert.deepEqual({ ...db.db.prepare("SELECT title, goal_id FROM inbox_entries WHERE id = 'old'").get() },
    { title: 'Old item', goal_id: null });
});
