import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Project } from '@rodeo/protocol';
import { repoRootFor, suggestProjects } from '../src/services/projectSuggestions.js';

test('past sessions suggest one project per uncovered repository, counting worktrees and subfolders', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-suggest-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = (name: string) => join(home, 'code', name);
  for (const name of ['airflow', 'rodeo', 'once', 'hidden'])
    await mkdir(join(repo(name), '.git'), { recursive: true });
  await mkdir(join(repo('airflow'), 'dags'), { recursive: true });
  await writeFile(join(repo('airflow'), '.git', 'config'),
    '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:acme/airflow.git\n');
  const worktree = join(home, 'worktrees', 'airflow', 'fix-dag');
  await mkdir(worktree, { recursive: true });
  await writeFile(join(worktree, '.git'), `gitdir: ${join(repo('airflow'), '.git', 'worktrees', 'fix-dag')}\n`);
  await mkdir(join(home, 'notes'), { recursive: true });

  assert.equal(repoRootFor(worktree), repo('airflow'));
  assert.equal(repoRootFor(join(home, 'notes')), null);

  const at = (day: number) => `2026-12-0${day}T00:00:00.000Z`;
  const sessions = [
    { cwd: repo('airflow'), updatedAt: at(1) },
    { cwd: join(repo('airflow'), 'dags'), updatedAt: at(3) },
    { cwd: home, worktreePath: worktree, updatedAt: at(2) },
    { cwd: repo('rodeo'), updatedAt: at(4) },
    { cwd: repo('rodeo'), updatedAt: at(4) },
    { cwd: repo('once'), updatedAt: at(5) },
    { cwd: repo('hidden'), updatedAt: at(5) },
    { cwd: repo('hidden'), updatedAt: at(6) },
    { cwd: join(home, 'notes'), updatedAt: at(6) },
    { cwd: join(home, 'notes'), updatedAt: at(7) },
  ];
  const projects = [{ repos: [repo('rodeo')] }] as Project[];
  const suggested = suggestProjects(sessions, projects, new Set([repo('hidden')]));
  assert.equal(suggested.length, 1);
  assert.equal(suggested[0].icon?.kind, 'vector');
  const { icon: _icon, ...rest } = suggested[0];
  assert.deepEqual(rest, {
    repoPath: repo('airflow'),
    name: 'airflow',
    githubRemote: 'acme/airflow',
    sessionCount: 3,
    lastActiveAt: at(3),
  });
  assert.deepEqual(suggestProjects(sessions, [...projects, { repos: [repo('airflow')] } as Project], new Set([repo('hidden')])), []);
});

test('adding a suggested project moves its past sessions and runs, but not runs that belong to a goal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-move-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(dir);
  t.after(async () => {
    db.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const airflow = join(dir, 'code', 'airflow');
  await mkdir(join(airflow, '.git'), { recursive: true });
  const fallback = db.matchProjectForCwd(airflow);
  for (const id of ['a', 'b', 'c'])
    db.upsertSolo({
      id: `disc-${id}`, provider: 'claude', title: id, summary: id, origin: 'discovered',
      cwd: id === 'c' ? dir : airflow, leaseMode: 'idle', status: 'idle', diffStat: '',
      updatedAt: new Date().toISOString(),
    });
  db.syncSessionsToRuns();
  const projectOf = (sessionId: string) =>
    (db.db.prepare('SELECT project_id FROM runs WHERE session_id = ?').get(sessionId) as { project_id: string }).project_id;
  assert.equal(projectOf('disc-a'), fallback);
  db.db.prepare("UPDATE runs SET goal_id = 'goal-x' WHERE session_id = 'disc-b'").run();

  const now = new Date().toISOString();
  db.upsertProject({
    id: 'airflow', name: 'airflow', emblem: 'generic', repos: [airflow], primaryRepo: airflow,
    ciBranches: ['main'], ciStatus: 'Armed', dataSources: [], shipCommands: [], createdAt: now, updatedAt: now,
  });
  const roots = new Map<string, string | null>();
  assert.equal(db.moveSessionsToProject('airflow', d => repoRootFor(d, roots) === airflow), 1);
  assert.equal(projectOf('disc-a'), 'airflow');
  assert.equal(projectOf('disc-b'), fallback);
  assert.equal(projectOf('disc-c'), fallback);
  assert.equal(db.getSolo('disc-a', false)?.id, 'disc-a');

  db.dismissProjectSuggestion(airflow);
  assert.deepEqual([...db.dismissedProjectSuggestions()], [airflow]);
});
