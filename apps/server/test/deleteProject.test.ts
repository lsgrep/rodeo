import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

test('confirmed project deletion keeps files and history, including after restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-delete-project-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const { registerGoalRoutes } = await import('../src/goals/routes.js');
  let db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let updates = 0;
  let running: string | undefined;
  registerDefinitionRoutes(app, db, () => updates++, undefined, id => id === running);
  registerGoalRoutes(app, db, () => {});
  const create = () => app.inject({
    method: 'POST', url: '/api/projects', payload: { name: 'Scratch', primaryRepo: dir },
  });
  const { project } = (await create()).json();
  const id = project.id;
  const remove = (version: number) =>
    app.inject({ method: 'DELETE', url: '/api/projects/' + id + '?version=' + version });
  const { goal } = (await app.inject({
    method: 'POST', url: '/api/goals', payload: { projectId: id, title: 'Keep' },
  })).json();
  assert.equal((await remove(db.versions.current())).statusCode, 409);
  assert.ok(db.getGoal(goal.id));
  await app.inject({ method: 'DELETE', url: '/api/goals/' + goal.id });
  const other = db.listRoutines();
  const { routine } = (await app.inject({
    method: 'POST', url: '/api/routines', payload: { projectId: id, title: 'Local', promptTemplate: 'Test' },
  })).json();
  const version = db.versions.current();
  const before = updates;
  running = routine.id;
  assert.equal((await remove(version)).statusCode, 409);
  running = undefined;
  db.worktrees.setRetention(id, 7);
  writeFileSync(join(dir, 'important'), 'keep');
  db.db.prepare(`INSERT INTO runs (id, project_id, origin, origin_label, title, instruction,
    status, repo_path, created_at, updated_at) VALUES ('past', ?, 'quick_launch', '', '', '',
    'running', ?, '', '')`).run(id, dir);
  assert.equal((await remove(version)).statusCode, 409);
  db.db.exec("UPDATE runs SET status = 'completed' WHERE id = 'past'");
  assert.equal((await remove(version - 1)).statusCode, 409);
  assert.equal(updates, before);
  assert.ok(db.getRoutine(routine.id));
  const response = await remove(version);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(updates, before + 1);
  assert.equal(db.versions.current(), version + 1);
  assert.equal(db.getProject(id), undefined);
  assert.deepEqual(db.listRoutines(), other);
  assert.equal(db.worktrees.retention(id), null);
  assert.ok(db.dismissedProjectSuggestions().has(dir));
  assert.equal(db.versions.merge('project', db.versions.at(version).get('project:' + id)!).name, 'Scratch');
  assert.equal((await remove(version)).statusCode, 404);
  for (const url of ['/api/goals', '/api/routines']) {
    const result = await app.inject({ method: 'POST', url, payload: { projectId: id, title: 'Stale draft' } });
    assert.equal(result.statusCode, 409);
  }
  const replacement = (await create()).json().project;
  assert.notEqual(replacement.id, id);
  for (const p of db.listProjects()) {
    const result = await app.inject({
      method: 'POST', url: '/api/projects/' + p.id + '/delete?version=' + db.versions.current(), payload: {},
    });
    assert.equal(result.statusCode, 200, result.body);
  }
  db.db.close();
  db = new RodeoDb(dir);
  assert.deepEqual(db.listProjects(), []);
  assert.equal(db.getRun('past')?.projectId, id);
  assert.equal(readFileSync(join(dir, 'important'), 'utf8'), 'keep');
});
