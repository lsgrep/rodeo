import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

test('System Upgrades registers a named sibling through preview, apply and restore', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rodeo-register-')));
  process.env.HOME = process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const db = new RodeoDb(root);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const [existing] = db.listProjects(false);
  const parents = [join(root, 'work'), join(root, 'personal')];
  const repos = parents.map(parent => join(parent, 'known'));
  for (const repo of repos) mkdirSync(repo, { recursive: true });
  db.versions.commit('Configure repositories', () => db.upsertProject({ ...existing, primaryRepo: repos[0], repos }));
  const prompt = 'could you add the inferflex as a new project? the folder exists in the same directory as other projects';
  const base = db.versions.current();
  let folder = 'inferflex';
  let proposal: unknown = { addProjects: ['inferflex'] };
  registerUpgradeRoutes(app, db, () => {}, async () => proposal, async input => {
    assert(input.includes('registerFolders'));
    return { registerFolders: [folder] };
  });
  const post = async (route: string, payload: object, status = 200) => {
    const res = await app.inject({ method: 'POST', url: '/api/upgrades/' + route, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  };
  const preview = (promptText = prompt, status = 200) =>
    post('preview', { baseVersion: db.versions.current(), prompt: promptText }, status);
  assert.match((await preview(prompt, 422)).message, /Could not find the folder/);
  const paths = parents.map(parent => join(parent, folder));
  for (const path of paths) mkdirSync(path);
  const ambiguous = await preview(prompt, 422);
  for (const path of paths) assert(ambiguous.message.includes(path));

  folder = paths[0];
  assert.match((await preview(prompt, 422)).message, /Include the folder name or its full path/);
  assert.match((await preview('Register ' + folder + '.v2', 422)).message, /Include the folder name or its full path/);
  const explicit = await preview('Register ' + paths[0] + ' as a new project');
  assert.equal(explicit.changes[0].action, 'added');
  rmSync(paths[1], { recursive: true });
  folder = 'inferflex';
  proposal = { addProjects: ['different-project'] };
  assert.match((await preview(prompt, 422)).message, /verified folders/);
  proposal = { addProjects: ['inferflex'], edits: [{ kind: 'project', id: 'inferflex', patch: { repos } }] };
  assert.match((await preview(prompt, 422)).message, /must use its verified folder/);
  proposal = { addProjects: ['inferflex'], edits: [{ kind: 'project', id: existing.id, patch: { name: 'Wrong' } }] };
  assert.match((await preview(prompt, 422)).message, /out-of-scope/);
  proposal = { addProjects: ['inferflex'] };
  const draft = await preview();
  assert.deepEqual(draft.changes.map((c: { action: string; id: string }) => [c.action, c.id]), [['added', 'inferflex']]);
  assert.equal(draft.projects[0].repos[0].root, paths[0]);
  assert.equal(db.getProject('inferflex'), undefined);
  assert.equal(db.versions.current(), base);
  renameSync(paths[0], paths[0] + '-moved');
  writeFileSync(paths[0], 'no longer a directory');
  await post('apply', { token: draft.token }, 409);
  assert.equal(db.getProject('inferflex'), undefined);
  rmSync(paths[0]);
  renameSync(paths[0] + '-moved', paths[0]);
  await post('apply', { token: (await preview()).token });
  assert.deepEqual(db.getProject('inferflex')?.repos, [paths[0]]);
  assert.equal(db.getProject('inferflex')?.primaryRepo, paths[0]);
  assert.equal(db.versions.current(), base + 1);
  await post('apply', { token: explicit.token }, 409);
  assert.match((await preview(prompt, 422)).message, /already exists/);
  const undo = await post('preview', { baseVersion: base + 1, restoreVersion: base });
  await post('apply', { token: undo.token });
  assert.equal(db.getProject('inferflex'), undefined);
  const redo = await post('preview', { baseVersion: base + 2, restoreVersion: base + 1 });
  await post('apply', { token: redo.token });
  assert.deepEqual(db.getProject('inferflex')?.repos, [paths[0]]);
});
