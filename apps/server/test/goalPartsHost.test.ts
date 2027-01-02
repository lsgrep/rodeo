import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import type { Goal, ServerWsMessage } from '@rodeo/protocol';
import { clean, eventually, home, makeProject } from './partsWorld.js';

after(clean);

test('a goal in parts pauses its ordinary runs, shows in the dashboard and leaves nothing when deleted', async (t) => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CODEX_HOME = join(home, 'no-codex');
  process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { registerGoals } = await import('../src/goals/index.js');
  const { openSite } = await import('../src/goals/parts/files.js');
  const { partsStore } = await import('../src/goals/parts/store.js');
  const { stamp } = await import('../src/goals/parts/apply.js');

  const repo = makeProject('host');
  const db = new RodeoDb(repo);
  const projectId = db.listProjects()[0].id;
  const at = new Date().toISOString();
  const add = async (id: string) => {
    db.upsertGoal({
      ...{ id, projectId, title: 'Conference', brief: 'Conference', status: 'active' },
      ...{ metricLabel: '', baselineValue: '', currentValue: '', targetValue: '', direction: 'higher', progressPct: 0 },
      ...{ trendPoints: [], checklist: [], links: [], ledger: [], createdAt: at, updatedAt: at },
    } as Goal);
    const dir = join(home, 'data', 'goal-files', id);
    mkdirSync(dir, { recursive: true });
    const first = stamp({ t: 'goal', id: 'whole', title: 'Conference', promise: 'A conference.', limit: 60 });
    partsStore(db.db).create({ goal: id, dir, start: await openSite(dir) }, first);
    return dir;
  };
  const dir = await add('goal-host');
  const held = join(await add('goal-held'), 'held');

  const app = Fastify();
  const sent: ServerWsMessage[] = [];
  const goals = registerGoals({
    ...{ app, db, git: new GitService() },
    broadcast: (event) => sent.push(event),
    orchestrator: {} as Parameters<typeof registerGoals>[0]['orchestrator'],
    refreshReport: (() => assert.fail()) as unknown as Parameters<typeof registerGoals>[0]['refreshReport'],
  });
  t.after(async () => {
    await app.close();
    db.db.close();
  });
  await delay(100);
  const post = async (path: string, payload: object) => {
    const response = await app.inject({ method: 'POST', url: '/api/goals/goal-host/' + path, payload });
    return { status: response.statusCode, message: response.json().message as string };
  };

  db.upsertGoal({ ...db.getGoal('goal-host')!, id: 'unplanned' });
  const empty = await app.inject({ url: '/api/goals/unplanned/graph' });
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.headers['cache-control'], 'private, no-store');
  assert.deepEqual(empty.json(), {
    goalId: 'unplanned', problems: [], investigations: [], findings: [], actions: [],
    results: [], approaches: [], decisions: [],
  });

  const live = (await app.inject({ url: '/api/goals/goal-host/parts' })).json();
  partsStore(db.db).archiveRun('goal-host', {
    id: 'prior', status: 'stopped', promise: live.promise, summary: 'Prior cycle',
    turnsUsed: 0, startedAt: at, finishedAt: at,
  }, { ...live, whole: { ...live.whole, kind: 'finding', title: 'Archived finding' } });
  const graph = '/api/goals/goal-host/graph';
  assert.deepEqual((await app.inject({ url: graph })).json().problems, []);
  const archived = await app.inject({ url: graph + '?run=prior' });
  assert.equal(archived.json().problems[0].title, 'Archived finding');
  assert.equal((await app.inject({ url: graph + '?run=missing' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/goals/unplanned/graph?run=prior' })).statusCode, 404);

  const shown = (id: string) => goals.snapshot([]).goalParts?.[id];
  const summary = shown('goal-host');
  const nothing = { done: 0, total: 0, working: 0, used: 0, asks: 0 };
  assert.deepEqual(summary, { status: 'planning', ...nothing, limit: 60, revision: 1 });
  const waiting = { state: 'waiting', label: 'Waiting for an agent' };
  assert.deepEqual(goals.snapshot([]).workSignals?.['goal-host'], waiting);
  assert.equal(goals.busy(), false, 'no agent is connected, so nothing runs');
  assert.equal((await post('parts', { action: 'fly' })).status, 400);
  assert.equal((await post('parts', { action: 'change', part: 'hotel', check: 'It has beds.' })).status, 404);

  // Files that cannot be deleted must not take Rodeo down.
  mkdirSync(held);
  writeFileSync(join(held, 'file'), '');
  chmodSync(held, 0o555);
  t.after(() => chmodSync(held, 0o755));
  const complaints = t.mock.method(console, 'error', () => {});
  for (const id of ['goal-host', 'goal-held']) {
    const deleted = await app.inject({ method: 'DELETE', url: '/api/goals/' + id });
    assert.equal(deleted.statusCode, 200);
    assert.equal(shown(id), undefined);
  }
  await eventually('the files of one goal are gone', () => !existsSync(dir));
  await eventually('Rodeo says that it could not delete the others', () => complaints.mock.callCount() > 0);
  assert.equal(complaints.mock.calls[0].arguments[0], 'Goal parts:');
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM goal_part_events').get()?.n, 0);
  assert.ok(sent.length > 0);
});

test('upgrading a database with V3 decisions preserves prior evidence across restarts', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { RodeoDb } = await import('../src/db/database.js');
  const repo = makeProject('upgrade');
  const path = join(home, 'upgrade.db');
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE goal_approach_versions (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE goal_decisions (
      goal TEXT NOT NULL, id TEXT PRIMARY KEY, version TEXT NOT NULL REFERENCES goal_approach_versions(id),
      body TEXT NOT NULL
    );
    CREATE TABLE goal_runs (
      goal TEXT NOT NULL, id TEXT NOT NULL, started TEXT NOT NULL, problem TEXT,
      finished INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(goal,id)
    );
    INSERT INTO goal_approach_versions VALUES ('v', '{}');
    INSERT INTO goal_decisions VALUES ('g', 'd', 'v', '{}');
    INSERT INTO goal_runs VALUES ('g', 'r', '2026-12-01', NULL, 1, '{"diagnosis":{"summary":"Prior evidence"}}');
  `);
  legacy.close();
  for (let boot = 0; boot < 2; boot++) {
    const { db } = new RodeoDb(repo, path);
    try {
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(db.prepare('SELECT version FROM goal_decisions WHERE id = ?').get('d')?.version, 'v');
      const row = db.prepare('SELECT body FROM goal_runs WHERE goal = ?').get('g');
      assert.equal(JSON.parse(String(row?.body)).diagnosis.summary, 'Prior evidence');
    } finally {
      db.close();
    }
  }
});
