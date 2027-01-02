import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('host routes act only on pending approvals and verified worktrees', { timeout: 30000 }, async t => {
  const home = fs.realpathSync(await mkdtemp(join(tmpdir(), 'rodeo-route-guards-')));
  const data = join(home, 'data');
  const repo = join(home, 'repo');
  Object.assign(process.env, {
    HOME: home, RODEO_DATA_DIR: data, RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'trunk');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.org');
  fs.writeFileSync(join(repo, 'README.md'), '# Demo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { createSessionHost } = await import('../src/index.js');
  const tree = await new GitService().provisionWorktree(repo, 'merge');
  git(repo, 'checkout', '-q', '--detach');
  const detached = await new GitService().provisionWorktree(repo, 'detached');
  git(repo, 'checkout', '-qb', 'unrelated');
  const db = new RodeoDb(repo);
  db.worktrees.track({ ...detached, projectId: 'p', sessionId: 'detached' });
  db.worktrees.track({ ...tree, projectId: 'p', sessionId: 's' });
  db.db.close();

  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = (url: string, payload: unknown) => host.app.inject({ method: 'POST', url, headers, payload: payload as object });

  await t.test('a gated command runs once, only for an explicit approval of a pending request', async () => {
    const request = async (name: string) => {
      const created = await post('/api/approvals', {
        targetType: 'solo', targetId: 's', provider: 'codex', agentLabel: 'Test', title: 'Run',
        command: 'echo ran >> ' + join(home, name), cwd: repo,
      });
      assert.equal(created.statusCode, 200, created.body);
      return created.json().approval.id as string;
    };
    const outsideWorkspace = await post('/api/approvals', {
      targetType: 'solo', targetId: 's', provider: 'codex', agentLabel: 'Test', title: 'Escape',
      command: 'echo escaped', cwd: home,
    });
    assert.equal(outsideWorkspace.statusCode, 403);
    const runs = async (name: string) =>
      (await readFile(join(home, name), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
    const answer = (id: string, allow: unknown) => post('/api/approvals/' + id + '/resolve', { allow });
    const inbox = (id: string, action: unknown) => post('/api/inbox/app-inb-' + id + '/resolve', { action });

    // A denial is final. A later or repeated approval must never run the command.
    const denied = await request('denied');
    assert.equal((await answer(denied, false)).statusCode, 200);
    assert.equal((await answer(denied, true)).statusCode, 409);
    assert.equal((await inbox(denied, 'acknowledge')).statusCode, 409);
    assert.equal(await runs('denied'), 0);

    // Only the boolean true approves. Anything else leaves the request pending.
    const strict = await request('strict');
    for (const allow of ['false', 'true', 1, null, undefined])
      assert.equal((await answer(strict, allow)).statusCode, 400);
    assert.equal(await runs('strict'), 0);
    assert.equal((await answer(strict, true)).statusCode, 200);
    assert.equal((await answer(strict, true)).statusCode, 409);
    assert.equal(await runs('strict'), 1);

    // The Inbox approves with its primary action only. Unknown actions never approve.
    const bridged = await request('bridged');
    for (const action of ['typo', 'spawn_fix', 'approve_resume', undefined])
      assert.equal((await inbox(bridged, action)).statusCode, 400);
    assert.equal(await runs('bridged'), 0);
    assert.equal((await inbox(bridged, 'acknowledge')).statusCode, 200);
    assert.equal((await inbox(bridged, 'acknowledge')).statusCode, 409);
    assert.equal(await runs('bridged'), 1);

    const dismissed = await request('dismissed');
    assert.equal((await inbox(dismissed, 'dismiss')).statusCode, 200);
    assert.equal((await answer(dismissed, true)).statusCode, 409);
    assert.equal(await runs('dismissed'), 0);
  });

  await t.test('a detached base cannot merge into the currently checked out branch', async () => {
    const head = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(join(detached.worktreePath, 'draft.txt'), 'draft');
    const result = await post('/api/git/merge', { ...detached, baseBranch: 'trunk' });
    assert.equal(result.json().ok, false);
    assert.match(result.json().message, /base branch/i);
    assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'unrelated');
    assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
    assert.equal(git(detached.worktreePath, 'rev-parse', 'HEAD'), head);
  });

  await t.test('merge uses the recorded repository and base branch of a managed worktree', async () => {
    fs.writeFileSync(join(tree.worktreePath, 'feature.txt'), 'done\n');
    // Mobile clients name the worktree as the repository and assume a main branch.
    const merged = await post('/api/git/merge', {
      worktreePath: tree.worktreePath, repoPath: tree.worktreePath, branchName: 'rodeo/other', baseBranch: 'main',
    });
    assert.equal(merged.statusCode, 200, merged.body);
    assert.equal(merged.json().ok, true, merged.body);
    assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'trunk');
    assert.ok(fs.existsSync(join(repo, 'feature.txt')));

    // A path that Rodeo does not manage keeps its uncommitted files.
    const other = join(home, 'other');
    fs.mkdirSync(other);
    git(other, 'init', '-q', '-b', 'trunk');
    fs.writeFileSync(join(other, 'draft.txt'), 'not for commit\n');
    const refused = await post('/api/git/merge', { worktreePath: other, repoPath: repo, branchName: 'trunk', baseBranch: 'trunk' });
    assert.equal(refused.json().ok, false);
    assert.match(refused.json().message, /Not an isolated Rodeo worktree/);
    assert.equal(git(other, 'status', '--porcelain'), '?? draft.txt');
  });
});
