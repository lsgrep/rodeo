import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import Fastify from 'fastify';
import type { LibraryReport, LibraryPreview, LearnedRule } from '@rodeo/protocol';
import { protectHost } from '../src/runtime/access.js';

const home = fs.mkdtempSync(join(tmpdir(), 'rodeo-sharing-'));
process.env.RODEO_DATA_DIR = home;
process.env.HOME = home;
const { RodeoDb } = await import('../src/db/database.js');
const { registerLibrary } = await import('../src/libraryRoutes.js');
const { RuleSyncService } = await import('../src/services/ruleSyncService.js');
const root = join(home, 'repo');
fs.mkdirSync(root);
const db = new RodeoDb(root);
db.db
  .prepare(
    "INSERT INTO projects(id,name,repos_json,primary_repo,created_at,updated_at) VALUES ('share','share',?,?,'','')"
  )
  .run(JSON.stringify([root]), root);
const target = { projectId: 'share', repo: 0 };
const token = 'd'.repeat(64);
function host() {
  const app = Fastify();
  protectHost(app, token);
  registerLibrary(app, db);
  return app;
}
let app = host();
after(async () => {
  await app.close();
  db.db.close();
  fs.rmSync(home, { recursive: true, force: true });
});
const request = (method: string, payload: object, auth = true) =>
  app.inject({
    method: 'POST',
    url: '/api/library/' + method,
    headers: { host: 'localhost', authorization: auth ? 'Bearer ' + token : '' },
    payload,
  });
async function choices() {
  const result = await request('inspect?sharing=1', target);
  assert.equal(result.statusCode, 200, result.body);
  return result.json<LibraryReport>().choices!;
}
async function preview(label: string, undo = false) {
  const choice = (await choices()).find((c) => c.label === label && c.undo === undo);
  assert.ok(choice, label);
  const result = await request('plan', { target, id: choice.id });
  assert.equal(result.statusCode, 200, result.body);
  return result.json<LibraryPreview>();
}
async function apply(plan: LibraryPreview, status = 200) {
  const result = await request('apply', { target, id: plan.planId });
  assert.equal(result.statusCode, status, result.body);
}
function seed(name: string) {
  const rule: LearnedRule = {
    id: name,
    title: name,
    targetRepo: root,
    targets: ['AGENTS.md'],
    source: 'fixture',
    ruleContent: 'Run tests',
    impact: '',
    status: 'proposed',
    createdAt: new Date().toISOString(),
  };
  db.upsertRule(rule);
  return rule;
}
const agents = join(root, 'AGENTS.md');
test('owner-only API rejects arbitrary destinations and never applies a changed preview', async () => {
  const rule = seed('review');
  fs.writeFileSync(agents, 'keep\r\n', { mode: 0o640 });
  fs.chmodSync(agents, 0o640);
  const plan = await preview(rule.title);
  assert.match(plan.files[0].text, /Run tests\r\n/);
  assert.equal(fs.readFileSync(agents, 'utf8'), 'keep\r\n');
  assert.equal((await request('apply', { target, id: plan.planId }, false)).statusCode, 401);
  assert.equal(
    (await request('apply', { target, id: plan.planId, destination: 'bad' })).statusCode,
    400
  );
  fs.appendFileSync(agents, 'local\r\n');
  await apply(plan, 409);
  const updated = await preview(rule.title);
  db.upsertRule({ ...rule, ruleContent: 'changed' });
  await apply(updated, 409);
  assert.equal(fs.readFileSync(agents, 'utf8'), 'keep\r\nlocal\r\n');
});

test('retries are idempotent and undo after restart keeps unrelated edits and modes', async () => {
  const rule = seed('lint');
  const plan = await preview(rule.title);
  await apply(plan);
  await apply(plan);
  assert.equal(fs.readFileSync(agents, 'utf8').split('rodeo:rule:lint:start').length, 2);
  await app.close();
  app = host();
  const undo = await preview(rule.title, true);
  fs.appendFileSync(agents, 'extra\r\n');
  await apply(undo, 409);
  await apply(await preview(rule.title, true));
  assert.equal(fs.readFileSync(agents, 'utf8'), 'keep\r\nlocal\r\nextra\r\n');
  assert.equal(fs.statSync(agents).mode & 0o777, 0o640);
});

test('neither legacy sync nor undo overwrites changed managed content', async () => {
  const rule = seed('manual');
  await apply(await preview(rule.title));
  const edited = fs.readFileSync(agents, 'utf8').replace('Run tests', 'local instructions');
  fs.writeFileSync(agents, edited);
  assert.throws(() => new RuleSyncService(db, () => {}).syncRuleToFiles(rule.id), /different version/);
  const undo = (await choices()).find((c) => c.label === rule.title && c.undo)!;
  assert.equal((await request('plan', { target, id: undo.id })).statusCode, 409);
  assert.equal(fs.readFileSync(agents, 'utf8'), edited);
});

function skill(name: string) {
  const source = join(root, '.claude/skills', name);
  fs.mkdirSync(join(source, 'scripts'), { recursive: true });
  fs.writeFileSync(join(source, 'SKILL.md'), 'Review carefully');
  fs.writeFileSync(join(source, 'scripts/check.sh'), 'exit 1', { mode: 0o755 });
  return { source, label: '.claude/skills/' + name, dir: join(root, '.agents/skills', name) };
}

test('skill snapshots include scripts, detect drift, and remove only unchanged copies', async () => {
  const { source, label, dir } = skill('review');
  const plan = await preview(label);
  assert.equal(plan.files.length, 2);
  assert.equal(plan.files.find((f) => f.name === 'scripts/check.sh')?.executable, true);
  assert.ok(!fs.existsSync(dirname(dir)));
  fs.appendFileSync(join(source, 'SKILL.md'), ' updated');
  await apply(plan, 409);
  await apply(await preview(label));
  assert.equal(fs.readFileSync(join(dir, 'SKILL.md'), 'utf8'), 'Review carefully updated');
  const undo = await preview(label, true);
  fs.writeFileSync(join(dir, 'local'), 'mine');
  await apply(undo, 409);
  assert.equal(fs.readFileSync(join(dir, 'local'), 'utf8'), 'mine');
  fs.unlinkSync(join(dir, 'local'));
  await apply(await preview(label, true));
  assert.ok(!fs.existsSync(dir));
  assert.ok(fs.existsSync(source));
});

test('linked sources and pre-existing destinations are never copied or deleted', async () => {
  const { source, label, dir } = skill('unsafe');
  const choice = (await choices()).find((c) => c.label === label)!;
  const link = join(source, 'linked');
  fs.symlinkSync(agents, link);
  assert.equal((await request('plan', { target, id: choice.id })).statusCode, 409);
  fs.unlinkSync(link);
  const plan = await preview(label);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'mine'), 'local');
  await apply(plan, 409);
  assert.equal(fs.readFileSync(join(dir, 'mine'), 'utf8'), 'local');
});

test('restart reconciles an interrupted install without replaying writes', async () => {
  const { label, dir } = skill('interrupted');
  const plan = await preview(label);
  await apply(plan);
  const file = join(dir, 'SKILL.md');
  const inode = fs.statSync(file).ino;
  db.db.prepare("UPDATE library_operations SET state='pending' WHERE id=?").run(plan.planId);
  await app.close();
  app = host();
  const undo = await preview(label, true);
  assert.equal(fs.statSync(file).ino, inode);
  await apply(undo);
  assert.ok(!fs.existsSync(dir));
});

test('a worktree preview cannot be used on the primary checkout', async () => {
  const worktreePath = join(home, 'worktrees', 'isolated');
  fs.mkdirSync(worktreePath, { recursive: true });
  db.worktrees.track({
    projectId: 'share',
    repoPath: root,
    worktreePath,
    sessionId: 'test',
    branchName: 'isolated',
    baseBranch: 'main',
  });
  const rule = seed('isolated');
  const tree = (await request('inspect?sharing=1', target)).json<LibraryReport>().trees[0].id;
  const selected = { ...target, tree };
  const id = (await request('inspect?sharing=1', selected))
    .json<LibraryReport>()
    .choices!.find((c) => c.label === rule.title)!.id;
  const plan = (await request('plan', { target: selected, id })).json<LibraryPreview>();
  await apply(plan, 409);
  const confirm = await request('apply', { target: selected, id: plan.planId });
  assert.equal(confirm.statusCode, 200, confirm.body);
  assert.match(fs.readFileSync(join(worktreePath, 'AGENTS.md'), 'utf8'), /isolated/);
  assert.doesNotMatch(fs.readFileSync(agents, 'utf8'), /isolated/);
});

test('promotion is private, requires a fresh approved source and a separate apply, and can be undone', async () => {
  const ctx = { role: 'owner', projectId: 'share', scope: 'personal' } as const;
  const source = db.memories.create(
    ctx,
    {
      text: 'Private details for the team',
      pinned: false,
      archived: false,
      review: 'approved',
      kind: 'note',
    },
    { commit: 'abc1234' }
  );
  const memory = { id: source.id, scope: source.scope, version: source.version };
  const promotion = {
    memory,
    title: 'Testing',
    text: 'Run focused tests before shipping.',
    provider: 'claude',
  };
  const file = join(root, 'CLAUDE.md');
  const original = 'Existing guidance\n';
  fs.writeFileSync(file, original);
  const body = { target, promotion };
  assert.equal((await request('promote', body, false)).statusCode, 401);
  assert.equal((await request('promote', { ...body, destination: 'private' })).statusCode, 400);
  assert.equal(
    (
      await request('promote', {
        target,
        promotion: { ...promotion, memory: { ...memory, scope: 'project' } },
      })
    ).statusCode,
    409
  );
  const response = await request('promote', body);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['cache-control'], 'no-store');
  const plan = response.json<LibraryPreview>();
  assert.equal(plan.destination, 'CLAUDE.md');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.doesNotMatch(response.body, /Private details|abc1234|personal/);
  await apply(plan);
  const applied = fs.readFileSync(file, 'utf8');
  const journal = db.db.prepare('SELECT body FROM library_operations WHERE id=?').get(plan.planId);
  assert.doesNotMatch(String(journal?.body), /Existing guidance|Private details|abc1234/);
  assert.equal(applied, original + plan.files[0].text);
  assert.match(applied, /Run focused tests/);
  assert.ok(!applied.includes(memory.id));
  assert.doesNotMatch(applied, /Private details|abc1234|personal/);
  assert.equal((await request('promote', body)).statusCode, 409);
  const linked = async () => (await choices()).find((item) => item.linkedMemory?.id === memory.id);
  assert.equal((await linked())?.linkedMemory?.needsReview, false);
  db.memories.change(ctx, memory.id, 1, { patch: { text: 'Corrected private details' } });
  await app.close();
  app = host();
  assert.equal((await linked())?.linkedMemory?.needsReview, true);
  assert.equal(fs.readFileSync(file, 'utf8'), applied);
  db.memories.change(ctx, memory.id, 2, { forget: true });
  assert.equal((await linked())?.linkedMemory?.needsReview, true);
  await apply(await preview('Testing', true));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(await linked(), undefined);
});

test('changed, archived, pending, foreign and forgotten memories cannot be promoted', async () => {
  const ctx = { role: 'owner', projectId: 'share', scope: 'project' } as const;
  const fields = {
    text: 'Private',
    pinned: false,
    archived: false,
    review: 'approved',
    kind: 'note',
  } as const;
  const start = (source: { id: string; version: number }) =>
    request('promote', {
      target,
      promotion: {
        memory: { id: source.id, version: source.version, scope: 'project' },
        title: 'Review',
        text: 'Keep this safe',
        provider: 'codex',
      },
    });
  db.db
    .prepare(
      "INSERT INTO projects(id,name,repos_json,primary_repo,created_at,updated_at) VALUES ('foreign','foreign','[]',?,'','')"
    )
    .run(home);
  assert.equal(
    (await start(db.memories.create({ ...ctx, projectId: 'foreign' }, fields))).statusCode,
    409
  );
  assert.equal((await start(db.memories.create(ctx, { ...fields, review: 'pending' }))).statusCode, 409);
  const source = db.memories.create(ctx, fields);
  const before = fs.readFileSync(agents, 'utf8');
  const response = await start(source);
  assert.equal(response.statusCode, 200, response.body);
  const plan = response.json<LibraryPreview>();
  const archived = db.memories.change(ctx, source.id, 1, { patch: { archived: true } })!;
  await apply(plan, 409);
  assert.equal((await start(archived)).statusCode, 409);
  db.memories.change(ctx, source.id, 2, { forget: true });
  await apply(plan, 409);
  assert.equal(fs.readFileSync(agents, 'utf8'), before);
});
