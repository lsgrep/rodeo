import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { buildPipelinePreset } from '@rodeo/protocol';
import { meshSockets, protectHost } from '../src/runtime/access.js';

const home = mkdtempSync(join(tmpdir(), 'rodeo-snapshots-'));
process.env.HOME = process.env.RODEO_DATA_DIR = home;
process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
const { RodeoDb } = await import('../src/db/database.js');
const { registerSessionFileRoute } = await import('../src/services/filePreview.js');
const { registerFileRoutes, captureOutputs } = await import('../src/services/fileSnapshots.js');
const repo = join(home, 'repo');
const worktree = join(home, 'worktrees', 'branch');
mkdirSync(repo);
mkdirSync(join(worktree, 'docs'), { recursive: true });
const db = new RodeoDb(repo);
const now = new Date().toISOString();
for (const id of ['one', 'two', 'three']) {
  db.upsertSolo({
    id, title: id, provider: 'codex', origin: 'rodeo', cwd: repo, worktreePath: worktree,
    summary: '', leaseMode: 'idle', diffStat: 'Clean', status: 'idle', updatedAt: now, lastUsedAt: now,
  });
}
const app = Fastify();
const token = 'a'.repeat(64);
let mesh = false;
app.addHook('onRequest', async req => { if (mesh) meshSockets.add(req.raw.socket); });
protectHost(app, token);
registerSessionFileRoute(app, db);
registerFileRoutes(app, db);
after(async () => {
  await app.close();
  db.db.close();
  rmSync(home, { recursive: true, force: true });
});

function call(remote: boolean, url: string, payload?: object, method: 'DELETE' | 'GET' | 'POST' = payload ? 'POST' : 'GET') {
  mesh = remote;
  return app.inject({ method, url, payload, headers: remote ? {} : { host: 'localhost', authorization: 'Bearer ' + token } });
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const base = '/api/sessions/one/files';
const resolve = (file: string, parentId?: string) => call(true, base + '/resolve', { key: hash(file), parentId });

test('remote owners resolve recorded file links by digest and follow only actual Markdown links', async () => {
  const path = 'docs/plan #1.md';
  writeFileSync(join(worktree, path), '# Plan\n\n[Code](../main.ts#L2)');
  writeFileSync(join(worktree, 'main.ts'), 'export const value = 1;');
  writeFileSync(join(worktree, 'other.ts'), 'not referenced');
  db.addMessage({ targetId: 'one', provider: 'codex', author: 'Codex',
    text: '[Plan](docs/plan%20%231.md)\n\n`[Example](other.ts)`' });
  assert.equal((await call(true, '/api/sessions/one/file?path=main.ts')).statusCode, 403);
  assert.equal((await call(true, base + '/resolve', { path })).statusCode, 400);
  assert.equal((await resolve('other.ts')).statusCode, 404);
  const { id } = (await resolve(path)).json();
  assert.match(id, /^[\da-f-]{36}$/);
  const preview = await call(true, base + '/' + id + '/preview?path=other.ts');
  assert.equal(preview.json().path, path);
  assert.ok(!preview.body.includes(home));
  assert.equal(preview.json().canManage, true);
  assert.equal(preview.headers['cache-control'], 'no-store');
  assert.equal((await call(true, '/api/sessions/two/files/' + id + '/preview')).statusCode, 404);
  assert.equal((await resolve('docs/../other.ts', id)).statusCode, 404);
  const nested = (await resolve('docs/../main.ts', id)).json();
  assert.equal((await call(true, base + '/' + nested.id + '/preview')).json().path, 'main.ts');
});

test('remote image previews resolve recorded worktree and project images', async () => {
  const path = '.rodeo-previews/footer.png';
  const other = join(repo, 'project.png');
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  mkdirSync(join(worktree, '.rodeo-previews'));
  writeFileSync(join(worktree, path), png);
  writeFileSync(other, png);
  db.addMessage({ targetId: 'one', provider: 'codex', author: 'Codex',
    text: `![Footer](${path}) ![Project][p]\n\n[p]: file://${other}` });
  for (const file of [path, other]) {
    const { id } = (await resolve(file)).json();
    const image = await call(true, base + '/' + id + '/media');
    assert.equal(image.headers['content-type'], 'image/png');
    assert.deepEqual(image.rawPayload, png);
  }
});

test('a managed session without a run can preview its source repo without granting it to other sessions', async () => {
  const id = 'managed';
  db.upsertSolo({ ...db.getSolo('one', false)!, id, cwd: worktree });
  db.worktrees.track({ projectId: 'managed-project', repoPath: repo, worktreePath: worktree,
    sessionId: id, branchName: 'managed', baseBranch: 'main' });
  const path = 'project-only.txt';
  writeFileSync(join(repo, path), 'from project');
  for (const session of [id, 'unrelated']) {
    if (session !== id) db.upsertSolo({ ...db.getSolo(id, false)!, id: session });
    db.addMessage({ targetId: session, provider: 'codex', author: 'Codex', text: '[File](project-only.txt)' });
    const files = '/api/sessions/' + session + '/files';
    const result = await call(true, files + '/resolve', { key: hash(path) });
    if (session !== id) assert.equal(result.statusCode, 404);
    else assert.equal((await call(true, files + '/' + result.json().id + '/preview')).json().content, 'from project');
  }
});

test('a recorded video streams beyond the text limit and supports seeking without becoming a snapshot', async () => {
  const path = 'docs/clip.MP4';
  const bytes = Buffer.concat([Buffer.from('000000106674797069736f6d00000000', 'hex'), Buffer.alloc(300000), Buffer.from('tail')]);
  writeFileSync(join(worktree, path), bytes);
  const text = '[Clip](docs/clip.MP4)';
  db.addMessage({ targetId: 'one', provider: 'codex', author: 'Codex', text });
  captureOutputs(db, { id: 'one' }, text);
  const { id } = (await resolve(path)).json();
  const url = base + '/' + id;
  assert.deepEqual((await call(true, url + '/preview')).json(), {
    id, path, canManage: true, binary: true, mediaType: 'video/mp4', snapshots: [], content: '', truncated: false,
  });
  assert.equal((await call(false, url + '/snapshots', { version: hash('') })).statusCode, 400);
  const media = url + '/media';
  const full = await call(false, media);
  assert.equal(full.statusCode, 200);
  assert.equal(full.headers['content-type'], 'video/mp4');
  assert.equal(full.headers['cache-control'], 'no-store');
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.deepEqual(full.rawPayload, bytes);
  mesh = false;
  assert.equal((await app.inject({ url: media, headers: { host: 'localhost' } })).statusCode, 401);
  assert.equal((await call(true, '/api/sessions/two/files/' + id + '/media')).statusCode, 404);
  mesh = true;
  const head = await app.inject({ url: media, method: 'HEAD' });
  assert.equal(head.headers['content-length'], String(bytes.length));
  assert.equal(head.body, '');
  for (const [range, start, end] of [
    ['bytes=0-1', 0, 1], ['bytes=300016-', 300016, 300019],
    ['bytes=-4', 300016, 300019], ['bytes=300018-999999', 300018, 300019],
  ] as const) {
    const res = await app.inject({ url: media, headers: { range } });
    assert.equal(res.statusCode, 206);
    assert.equal(res.headers['content-range'], `bytes ${start}-${end}/${bytes.length}`);
    assert.equal(res.headers['content-length'], String(end - start + 1));
    assert.deepEqual(res.rawPayload, bytes.subarray(start, end + 1));
  }
  for (const range of ['bytes=300020-', 'bytes=4-3', 'bytes=-0', 'bytes=0-1,4-6']) {
    const res = await app.inject({ url: media, headers: { range } });
    assert.equal(res.statusCode, 416);
    assert.equal(res.headers['content-range'], 'bytes */' + bytes.length);
    assert.equal(res.body, '');
  }
});

test('pipeline images stay scoped to the task and every media read rechecks the target and type', async () => {
  const preset = buildPipelinePreset({ pattern: 'compare', objective: 'Make an image' });
  const task = preset.stages[0].tasks[0];
  task.resultExcerpt = '[Output](output.png)';
  task.worktreePath = worktree;
  db.upsertPipeline({
    ...preset, id: 'pipe', projectId: 'p', title: 'Images', objective: 'Make an image',
    pattern: 'compare', planRevision: 1, repoPath: repo, baseBranch: 'main', status: 'completed',
    checkCommands: [], createdAt: now, updatedAt: now,
  });
  const path = join(worktree, 'output.png');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  writeFileSync(path, png);
  const files = '/api/pipelines/pipe/tasks/' + task.id + '/files';
  const { id } = (await call(true, files + '/resolve', { key: hash('output.png') })).json();
  const url = files + '/' + id;
  assert.equal((await call(true, url + '/preview')).json().mediaType, 'image/png');
  const image = await call(true, url + '/media');
  assert.equal(image.headers['content-type'], 'image/png');
  assert.deepEqual(image.rawPayload, png);
  const other = preset.stages.at(-1)!.tasks[0];
  assert.equal((await call(true, url.replace(task.id, other.id) + '/media')).statusCode, 404);
  writeFileSync(path, '<svg onload="alert(1)"/>');
  assert.equal((await call(true, url + '/preview')).json().mediaType, undefined);
  assert.equal((await call(true, url + '/media')).statusCode, 415);
  rmSync(path);
  writeFileSync(join(home, 'outside.png'), png);
  symlinkSync(join(home, 'outside.png'), path);
  assert.equal((await call(true, url + '/media')).statusCode, 403);
});

test('snapshot capture excludes invalid, private, binary and partial previews and survives cleanup', async () => {
  const file = 'saved.md';
  writeFileSync(join(worktree, file), 'saved text');
  writeFileSync(join(repo, file), 'different checkout');
  writeFileSync(join(worktree, '.env'), 'private');
  writeFileSync(join(worktree, 'binary'), Buffer.from([0, 0]));
  writeFileSync(join(worktree, 'long'), 'a'.repeat(262145));
  const answer = '[Saved](saved.md) [Private](.env) [Binary](binary) [Long](long) [Missing](missing)';
  captureOutputs(db, { id: 'one' }, answer);
  captureOutputs(db, { id: 'one' }, answer);
  assert.equal(db.db.prepare('SELECT COUNT(*) as n FROM file_snapshots').get()?.n, 1);
  const { id } = (await resolve(file)).json();
  const url = base + '/' + id;
  const live = (await call(true, url + '/preview')).json();
  assert.equal(live.content, 'saved text');
  assert.equal(live.snapshots.length, 1);
  writeFileSync(join(worktree, file), 'new text');
  assert.equal((await call(true, url + '/snapshots', { version: live.version })).statusCode, 409);
  const next = (await call(false, url + '/snapshots', { version: hash('new text') })).json();
  assert.ok(next.id);
  rmSync(join(worktree, file));
  const fallback = (await call(true, url + '/preview')).json();
  assert.equal(fallback.snapshot, next.id);
  assert.equal(fallback.content, 'new text');
  assert.equal((await call(true, url + '/preview?snapshot=' + live.snapshots[0].id)).json().content, 'saved text');
  assert.equal((await call(true, url + '/preview?snapshot=live')).statusCode, 404);
  assert.equal((await call(true, url + '/snapshots/' + next.id, undefined, 'DELETE')).statusCode, 200);
});

test('retention keeps recent versions and saves a later return to earlier content', async () => {
  const capture = (value: string) => {
    writeFileSync(join(worktree, 'revision.ts'), value);
    captureOutputs(db, { id: 'two' }, '[Revision][ref]\n\n[ref]: revision.ts\n\n[unused]: other.ts');
  };
  capture('original');
  for (let n = 0; n < 10; n++) capture('revision ' + n);
  capture('revision 8');
  const { id } = (await call(false, '/api/sessions/two/files/resolve', { path: 'revision.ts' })).json();
  const preview = '/api/sessions/two/files/' + id + '/preview';
  rmSync(join(worktree, 'revision.ts'));
  const fallback = (await call(false, preview)).json();
  assert.equal(fallback.snapshots.length, 8);
  assert.equal(fallback.content, 'revision 8');
  assert.equal(db.db.prepare("SELECT id FROM file_snapshots WHERE path='other.ts'").get(), undefined);
});
