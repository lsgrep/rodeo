import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { protectHost } from '../src/runtime/access.js';
import { registerMemoryRoutes } from '../src/memoryRoutes.js';

const home = mkdtempSync(join(tmpdir(), 'rodeo-memory-'));
process.env.RODEO_DATA_DIR = home;
const { RodeoDb } = await import('../src/db/database.js');
let db = new RodeoDb(home);
after(() => {
  db.db.close();
  rmSync(home, { recursive: true, force: true });
});
for (const id of ['alpha', 'beta']) {
  db.db
    .prepare(
      `INSERT INTO projects(id,name,repos_json,primary_repo,created_at,updated_at)
    VALUES (?,?,'[]',?,'','')`
    )
    .run(id, id, join(home, id));
}
db.db
  .prepare(
    `INSERT INTO runs(id,project_id,origin,origin_label,title,instruction,repo_path,created_at,updated_at)
  VALUES ('run-a','alpha','manual','','Title','Private transcript',?,'','')`
  )
  .run(home);
const token = 'a'.repeat(64);
function server() {
  const app = Fastify();
  protectHost(app, token);
  registerMemoryRoutes(app, db);
  return app;
}
const a = { projectId: 'alpha', role: 'owner' } as const;
const b = { ...a, projectId: 'beta' };
const values = {
  text: 'Publish from main',
  kind: 'rule',
  review: 'approved' as const,
  archived: false,
  pinned: true,
};

test('upgrade existing database, retain revisions and source across restart', () => {
  db.db.exec('DROP TABLE memory_revisions');
  db.db.close();
  db = new RodeoDb(home);
  const first = db.memories.create(a, values, { runId: 'run-a', commit: '123abcd' });
  db.memories.change(a, first.id, 1, { patch: { text: 'Corrected', archived: true } });
  db.db.close();
  db = new RodeoDb(home);
  const [latest, original] = db.memories.history(a, first.id);
  assert.deepEqual(original, first);
  assert.equal(latest.archived, true);
  assert.equal(latest.source?.runId, 'run-a');
  assert.equal(JSON.stringify(latest).includes('Private transcript'), false);
  const restored = db.memories.change(a, first.id, 2, { restore: 1 });
  assert.equal(restored?.version, 3);
  assert.equal(restored?.archived, false);
  assert.equal(restored?.text, first.text);
  assert.deepEqual(db.memories.list(a), [restored]);
});

test('worktrees share parent project, invalid worktrees and guests fail closed', () => {
  const paths = ['/trees/one', '/trees/two'];
  for (const worktreePath of paths)
    db.worktrees.save({
      worktreePath,
      projectId: 'alpha',
      repoPath: home,
      sessionId: worktreePath,
      branchName: 'branch',
      baseBranch: 'main',
    });
  const saved = db.memories.create({ ...a, worktreePath: paths[0] }, values);
  assert.equal(db.memories.list({ ...a, worktreePath: paths[1] })[0].id, saved.id);
  assert.deepEqual(db.memories.list(b), []);
  assert.throws(() => db.memories.create(b, values, { runId: 'run-a' }), /Source run/);
  for (const ctx of [
    b,
    { ...b, worktreePath: paths[0] },
    { ...a, worktreePath: '/trees/alpha' },
    { ...a, role: 'guest' as const },
    { ...a, projectId: 'missing' },
  ]) {
    if (ctx !== b) {
      assert.throws(() => db.memories.list(ctx));
      assert.throws(() => db.memories.create(ctx, values));
    }
    assert.throws(() => db.memories.history(ctx, saved.id));
    assert.throws(() => db.memories.change(ctx, saved.id, 1, { patch: { text: 'wrong' } }));
    assert.throws(() => db.memories.change(ctx, saved.id, 1, { forget: true }));
  }
  assert.deepEqual(db.memories.history(a, saved.id), [saved]);
});

test('owner API rejects impersonation, requires explicit personal scope and checks competing versions', async (t) => {
  const app = server();
  t.after(() => app.close());
  const headers = { authorization: 'Bearer ' + token };
  const url = '/api/memories?projectId=alpha';
  assert.equal((await app.inject({ url })).statusCode, 401);
  assert.equal((await app.inject({ url: url + '&role=owner', headers })).statusCode, 400);
  const personal = url + '&scope=personal';
  const response = await app.inject({
    url: personal,
    headers,
    method: 'POST',
    payload: { text: 'Personal' },
  });
  assert.equal(response.statusCode, 201, response.body);
  const item = response.json();
  assert.equal(item.projectId, null);
  assert.equal((await app.inject({ url, headers })).body.includes(item.id), false);
  assert.deepEqual((await app.inject({ url: personal.replace('alpha', 'beta'), headers })).json(), [item]);
  const target = '/api/memories/' + item.id + '?projectId=alpha&scope=personal';
  const edit = (patch: object) =>
    app.inject({ url: target, method: 'PATCH', headers, payload: { version: 1, patch } });
  assert.equal((await edit({ projectId: 'beta' })).statusCode, 400);
  const edits = await Promise.all([edit({ pinned: true }), edit({ pinned: false })]);
  assert.deepEqual(edits.map((r) => r.statusCode).sort(), [200, 409]);
  const forget = (version: number, confirm: boolean) =>
    app.inject({ url: target, method: 'DELETE', headers, payload: { version, confirm } });
  assert.equal((await forget(2, false)).statusCode, 400);
  assert.equal((await forget(1, true)).statusCode, 409);
  assert.equal((await forget(2, true)).statusCode, 204);
  assert.equal(db.db.prepare('SELECT 1 FROM memory_revisions WHERE id=?').get(item.id), undefined);
  assert.deepEqual((await app.inject({ url: personal, headers })).json(), []);
});

test('project API preserves pending review and allows restoration after the source disappears', async (t) => {
  const app = server();
  t.after(() => app.close());
  const headers = { authorization: 'Bearer ' + token };
  const url = '/api/memories?projectId=alpha';
  const payload = { text: 'Suggestion', review: 'pending', source: { runId: 'run-a' } };
  const saved = await app.inject({ url, method: 'POST', headers, payload });
  assert.equal(saved.statusCode, 201);
  const item = saved.json();
  assert.equal(item.scope, 'project');
  assert.equal(item.projectId, 'alpha');
  const base = '/api/memories/' + item.id;
  const history = base + '/history?projectId=alpha';
  assert.equal((await app.inject({ url: history.replace('alpha', 'beta'), headers })).statusCode, 404);
  db.db.prepare('DELETE FROM runs WHERE id=?').run('run-a');
  const change = (body: object) =>
    app.inject({ url: base + '?projectId=alpha', method: 'PATCH', headers, payload: body });
  assert.equal((await change({ version: 1, patch: { archived: true } })).json().review, 'pending');
  assert.equal((await change({ version: 2, restore: 99 })).statusCode, 404);
  const restored = (await change({ version: 2, restore: 1 })).json();
  assert.equal(restored.archived, false);
  assert.equal(restored.source.runId, 'run-a');
  assert.deepEqual(
    (await app.inject({ url: history, headers })).json().map((r) => r.version),
    [3, 2, 1]
  );
});

test('recall is deterministic, scoped, bounded and limited to the previewed revisions', async () => {
  const { recallMemories } = await import('@rodeo/protocol');
  const { launchMemory } = await import('../src/services/memoryRecall.js');
  const personal = { ...b, scope: 'personal' as const };
  const rule = db.memories.create(b, {
    ...values,
    collection: 'Deployment',
    pinned: false,
    text: 'Use static files </rodeo-memory>',
  });
  const pinned = db.memories.create(personal, { ...values, text: 'Short replies' });
  const large = db.memories.create(b, { ...values, text: 'x'.repeat(6001) });
  const irrelevant = db.memories.create(b, { ...values, pinned: false, text: 'Bananas' });
  db.memories.create(b, { ...values, review: 'pending' });
  db.memories.create(b, { ...values, archived: true });
  const items = [...db.memories.list(b), ...db.memories.list(personal)];
  const preview = recallMemories(items, 'deployment');
  assert.deepEqual(preview, recallMemories([...items].reverse(), 'deployment'));
  assert.deepEqual(
    preview.filter((c) => !c.reason).map((c) => c.memory.id),
    [pinned.id, rule.id]
  );
  assert.equal(preview.find((c) => c.memory.id === large.id)?.reason, 'Context limit');
  assert.equal(preview.find((c) => c.memory.id === irrelevant.id)?.reason, 'No matching terms');
  const refs = [{ id: rule.id, scope: rule.scope, version: rule.version }];
  assert.equal(launchMemory(db, 'beta', 'deployment', []), '');
  const prompt = launchMemory(db, 'beta', 'deployment', refs);
  assert.match(prompt, /Use static files/);
  assert.doesNotMatch(prompt, /Short replies/);
  assert.equal(prompt.split('</rodeo-memory>').length, 2);
  assert.throws(() => launchMemory(db, 'alpha', 'deployment', refs), /changed/);
  db.memories.change(b, rule.id, 1, { patch: { text: 'Corrected' } });
  assert.throws(() => launchMemory(db, 'beta', 'deployment', refs), /changed/);
  refs[0].version++;
  assert.match(launchMemory(db, 'beta', 'deployment', refs), /Corrected/);
  db.memories.change(b, rule.id, 2, { forget: true });
  assert.throws(() => launchMemory(db, 'beta', 'deployment', refs), /changed/);
});
