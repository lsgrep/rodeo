import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('fresh and upgraded schemas converge without losing pipeline details or membership records', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-schema-'));
  Object.assign(process.env, {
    HOME: root, RODEO_DATA_DIR: root, RODEO_SEEDS_PATH: join(root, 'seeds.json'),
    RODEO_WORKSPACE_ROOTS: '', PATH: '/usr/bin:/bin',
  });
  const { RodeoDb } = await import('../src/db/database.js');
  let db = new RodeoDb(root);
  t.after(() => {
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const removed = {
    projects: ['ci_branches_json'],
    routines: ['check_interval_min'],
    runs: ['cost_usd'],
    pipelines: ['goal_id', 'problem_id', 'repo_path'],
    memory_reflected_runs: ['reflected_at'],
    project_suggestion_dismissals: ['dismissed_at'],
  };
  const columns = (table: string) =>
    db.db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name).sort();
  const tables = Object.keys(removed);
  const fresh = tables.map(columns);
  for (const [table, names] of Object.entries(removed)) {
    for (const name of names) {
      assert.ok(!columns(table).includes(name));
      db.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT 'old'`);
    }
  }
  db.db.exec(`
    INSERT INTO project_suggestion_dismissals (repo_path) VALUES ('/existing');
    INSERT INTO memory_reflected_runs (run_id) VALUES ('seen');
    INSERT INTO pipelines (id, project_id, title, pattern, status, body_json, created_at, updated_at)
    VALUES ('p', 'project', 'Example', 'compare', 'completed',
      '{"id":"p","goalId":"g","problemId":"problem","repoPath":"/repo","status":"completed","stages":[]}', '2026', '2026');
  `);
  db.db.close();
  db = new RodeoDb(root);
  assert.deepEqual(tables.map(columns), fresh);
  const pipeline = db.getPipeline('p')!;
  assert.deepEqual([pipeline.goalId, pipeline.problemId, pipeline.repoPath], ['g', 'problem', '/repo']);
  assert.ok(db.dismissedProjectSuggestions().has('/existing'));
  assert.ok(db.db.prepare("SELECT 1 FROM memory_reflected_runs WHERE run_id='seen'").get());
  assert.deepEqual(db.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
});
