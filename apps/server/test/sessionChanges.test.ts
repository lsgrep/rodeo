import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('session changes list worktrees with uncommitted files or unmerged commits', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-session-changes-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  process.env.RODEO_DATA_DIR = join(home, 'data');
  const { WORKTREES_ROOT } = await import('../src/db/database.js');
  const { SessionChanges } = await import('../src/git/sessionChanges.js');

  const repo = join(home, 'repo');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const tree = (name: string) => {
    const path = join(WORKTREES_ROOT, 'repo', name);
    git(repo, 'worktree', 'add', '-q', '-b', name, path);
    return path;
  };
  const clean = tree('clean');
  const dirty = tree('dirty');
  const ahead = tree('ahead');
  const shared = tree('shared');
  await writeFile(join(dirty, 'notes.md'), 'draft');
  await writeFile(join(dirty, 'plan.md'), 'draft');
  git(ahead, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  // A new worktree starts at the fetched origin tip, which the local branch may trail.
  const fetched = tree('fetched');
  git(fetched, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'upstream');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'refs/heads/fetched');
  const fetchedAhead = tree('fetched-ahead');
  git(fetchedAhead, 'reset', '-q', '--hard', 'refs/remotes/origin/main');
  git(fetchedAhead, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  await writeFile(join(shared, 'a.txt'), 'a');
  // The main checkout belongs to no single session, even when one recorded it.
  await writeFile(join(repo, 'main-edit.txt'), 'x');

  // Newest first, like RodeoDb.listSolos.
  const solo = (id: string, worktreePath?: string, extra = {}) =>
    ({ id, title: 'Task ' + id, provider: 'codex', updatedAt: '2026-12-19T12:00:00Z', worktreePath, ...extra });
  const solos = [
    solo('shared-new', shared),
    solo('clean', clean),
    solo('dirty', dirty),
    solo('ahead', ahead),
    solo('fetched', fetched),
    solo('fetched-ahead', fetchedAhead),
    solo('shared-old', shared),
    solo('in-place', repo),
    solo('removed', join(WORKTREES_ROOT, 'repo', 'gone')),
    solo('no-worktree'),
    solo('subrun', dirty, { isInternalSubrun: true }),
  ];
  const db = { listSolos: () => solos, worktrees: { get: () => undefined } };
  const changes = new SessionChanges(db as never);
  const listed = (id: string, uncommitted: number, unmerged: number) => {
    const { worktreePath: _, ...row } = solo(id);
    return { ...row, uncommitted, unmerged };
  };

  assert.deepEqual(await changes.list(), [
    listed('shared-new', 1, 0),
    listed('dirty', 2, 0),
    listed('ahead', 0, 1),
    listed('fetched-ahead', 0, 1),
  ]);

  // Results are cached until cleared, such as after a merge.
  await writeFile(join(clean, 'late.txt'), 'late');
  assert.equal((await changes.list()).some(item => item.id === 'clean'), false);
  changes.clear();
  assert.deepEqual((await changes.list()).find(item => item.id === 'clean'), listed('clean', 1, 0));
});
