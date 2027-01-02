import assert from 'node:assert/strict';
import { reapOrphanedAgentProcessGroups } from '../src/adapters/cliRunner.js';
import { oldestCiFailure } from '../src/services/routineEngine.js';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { GoalPartsCommand, InboxItem } from '@rodeo/protocol';
import { RodeoDb } from '../src/db/database.js';
import { GitService } from '../src/git/gitService.js';
import { checkOut, closeSite, openSite } from '../src/goals/parts/files.js';
import { open } from './partsWorld.js';

function initRepo(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
  run('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'app.txt'), 'line-1\n');
  run('add', '.');
  run('commit', '-qm', 'initial');
  return { run };
}

test('mergeWorktree aborts conflict cleanly and restores the previously checked-out branch', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-merge-safe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoDir = path.join(root, 'repo');
  const { run } = initRepo(repoDir);
  const git = new GitService();
  const baseCommit = git.getHeadCommit(repoDir);

  const wt = git.provisionWorktreeAtCommit(repoDir, 'conflict-test', baseCommit, 'rodeo/claude');
  t.after(() => {
    try {
      run('worktree', 'remove', '--force', wt.worktreePath);
    } catch {
      fs.rmSync(wt.worktreePath, { recursive: true, force: true });
    }
  });
  fs.writeFileSync(path.join(wt.worktreePath, 'app.txt'), 'from-worktree\n');

  fs.writeFileSync(path.join(repoDir, 'app.txt'), 'from-main\n');
  run('add', 'app.txt');
  run('commit', '-qm', 'main-diverged');

  run('switch', '-qc', 'feat/active');
  assert.equal(git.getCurrentBranch(repoDir), 'feat/active');

  const res = git.mergeWorktree({
    worktreePath: wt.worktreePath,
    repoPath: repoDir,
    branchName: wt.branchName,
    baseBranch: 'main',
    commitTitle: 'Conflicting worktree commit',
  });
  assert.equal(res.ok, false);

  // User's primary checkout must NOT be left on `main` or in a broken MERGE_HEAD state.
  assert.equal(git.getCurrentBranch(repoDir), 'feat/active');
  assert.equal(run('status', '--porcelain'), '');
  assert.equal(fs.existsSync(path.join(repoDir, '.git', 'MERGE_HEAD')), false);
});

test('snapshotWorktree refuses oversized (>100 MiB) files and freshWorktreeBase fails closed when origin is offline', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-git-guards-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoDir = path.join(root, 'repo');
  const { run } = initRepo(repoDir);
  const git = new GitService();

  const head = git.getHeadCommit(repoDir);
  run('remote', 'add', 'origin', path.join(root, 'unreachable-origin.git'));
  run('update-ref', 'refs/remotes/origin/main', head);
  await assert.rejects(git.freshWorktreeBase(repoDir), /Cannot refresh/);

  const huge = path.join(repoDir, 'core.dump');
  fs.writeFileSync(huge, '');
  fs.truncateSync(huge, 105 * 1024 * 1024);
  assert.throws(() => git.snapshotWorktree(repoDir, 'should refuse huge dump'), /oversized file "core\.dump"/);
});

test('Claim store borrow() preserves unanchored commits across git gc --prune=now without touching user repo refs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-claim-pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoDir = path.join(root, 'repo');
  const { run } = initRepo(repoDir);

  run('switch', '--detach');
  fs.writeFileSync(path.join(repoDir, 'ephemeral.txt'), 'must-survive-gc\n');
  run('add', 'ephemeral.txt');
  run('commit', '-qm', 'ephemeral base');
  const borrowedCommit = run('rev-parse', 'HEAD');
  run('switch', '-q', 'main');

  const siteDir = path.join(root, 'goal-site');
  await openSite(siteDir, { repo: repoDir, commit: borrowedCommit });

  // User repository refs must stay 100% untouched before `accept()`.
  assert.equal(run('for-each-ref', '--format=%(refname)'), 'refs/heads/main');

  run('reflog', 'expire', '--expire=now', '--all');
  run('gc', '--prune=now', '-q');

  const checkoutDir = await checkOut(siteDir, 'turn-1', borrowedCommit);
  assert.equal(fs.readFileSync(path.join(checkoutDir, 'ephemeral.txt'), 'utf8'), 'must-survive-gc\n');
  await closeSite(siteDir);
});

test('atomic Inbox resolution, durable solo pending_gate_mode, and Claim Inbox stale-gate protection against effect auto-approval', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-inbox-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoDir = path.join(root, 'repo');
  initRepo(repoDir);
  const dbPath = path.join(root, 'rodeo.db');

  const db1 = new RodeoDb(repoDir, dbPath);
  db1.upsertSolo({
    id: 'solo-gate-1',
    provider: 'claude',
    title: 'Durable gate test',
    summary: 'testing',
    origin: 'rodeo',
    cwd: repoDir,
    leaseMode: 'structured',
    status: 'running',
    diffStat: '',
    updatedAt: new Date().toISOString(),
  });
  db1.setSoloPendingGate('solo-gate-1', 'plan_inbox');

  const inb = db1.createInboxItem({
    projectId: 'rodeo',
    kind: 'plan_approval',
    categoryLabel: 'Plan Gate',
    title: 'Approve plan',
    summary: 'Check atomic claim',
    primaryAction: 'approve_resume',
    primaryLabel: 'Approve',
  });
  assert.equal(db1.resolveInboxItem(inb.id, 'resolved'), true);
  assert.equal(db1.resolveInboxItem(inb.id, 'resolved'), false, 'second resolve returns false atomically');
  db1.db.close();

  const db2 = new RodeoDb(repoDir, dbPath);
  t.after(() => db2.db.close());
  assert.equal(db2.getSoloPendingGate('solo-gate-1'), 'plan_inbox');

  const world = await open({
    name: 'stale-inbox-effect-safety',
    repo: repoDir,
    build: (call, write) => {
      if (call.n === 1) {
        return 'Need choice.\nRODEO_QUESTION: {"question":"Choose mode?","options":["safe","fast"]}';
      }
      write('app.txt', 'safe-result\n');
      return 'Built safe-result.';
    },
  });
  t.after(world.close);

  await world.send({
    action: 'build',
    promise: 'Ask question then pause before external effect',
    limit: 15,
    flow: 'direct-verify',
    checks: [{ id: 'c1', text: 'wrote safe-result', command: 'grep -q "safe-result" app.txt' }],
    observe: { source: 'reading', description: 'External rollout gate' },
  });

  const asked = await world.until('builder question gate', (now) => now.whole.question?.kind === 'agent');
  const staleAgentInbox: InboxItem = {
    id: `inb-claim-${world.goal.id}-${asked.revision}`,
    projectId: 'p',
    goalId: world.goal.id,
    kind: 'goal_scorecard',
    categoryLabel: 'Goal Gate',
    title: 'Choose mode?',
    summary: 'Ask question',
    primaryAction: 'open_goal',
    primaryLabel: 'Answer & Resume',
    gatePartId: 'whole',
    gateKind: 'agent',
    gateRevision: asked.revision,
    status: 'open',
    createdAt: new Date().toISOString(),
  };

  // Answer the agent question directly so the Claim advances to the post-build `effect` gate!
  const ans = await world.send({
    action: 'answer',
    part: 'whole',
    note: 'safe',
    revision: asked.revision,
    expectedKind: 'agent',
  } as GoalPartsCommand);
  assert.equal(ans.status, 200);
  await world.until('post-build effect gate', (now) => now.whole.question?.kind === 'effect');

  // Submitting an approval against the stale `agent` gate Inbox item MUST reject with 409
  // rather than silently approving the `effect` gate!
  await assert.rejects(
    async () => {
      await world.parts.resolveInboxItem(staleAgentInbox, { action: 'approve_resume' });
    },
    (err: { statusCode?: number }) => err?.statusCode === 409
  );
  assert.equal((await world.view()).whole.question?.kind, 'effect', 'effect gate remained unapproved');
});

test('missing worktree cleanup preserves other prunable registrations', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-prune-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const { run } = initRepo(repo);
  for (const name of ['one', 'two']) {
    const dir = path.join(root, name);
    run('worktree', 'add', '-q', dir);
    fs.renameSync(dir, dir + '-moved');
  }
  assert.equal(new GitService().pruneMissingWorktree(repo, path.join(root, 'one')), undefined);
  const list = run('worktree', 'list', '--porcelain');
  assert.ok(!list.includes('worktree ' + path.join(root, 'one')));
  assert.ok(list.includes('worktree ' + path.join(root, 'two')));
});

test('CI cursor processes simultaneous failures in order', () => {
  const items = [104, 103, 101, 102].map(databaseId => ({
    databaseId, name: '', headBranch: '', headSha: '', url: '',
    status: 'completed', conclusion: databaseId === 102 ? 'success' : 'failure',
  }));
  assert.equal(oldestCiFailure(items, 101)?.databaseId, 103);
  assert.equal(oldestCiFailure(items, 103)?.databaseId, 104);
  assert.equal(oldestCiFailure(items, 104), undefined);
});

test('a stale marker cannot terminate a reused group ID', { skip: process.platform === 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-marker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'active-pgids');
  fs.mkdirSync(dir);
  const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  t.after(() => { child.kill(); });
  assert.ok(child.pid);
  fs.writeFileSync(path.join(dir, child.pid + '.json'), JSON.stringify({
    pgid: child.pid, hostPid: 2147483647, leaderStart: 'different start',
  }));
  assert.equal(reapOrphanedAgentProcessGroups(root), 0);
  assert.deepEqual(fs.readdirSync(dir), []);

  // A matching marker should still reclaim our detached test process.
  const leaderStart = execFileSync('/bin/ps', ['-p', String(child.pid), '-o', 'lstart='], {
    encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' },
  }).trim();
  fs.writeFileSync(path.join(dir, child.pid + '.json'), JSON.stringify({
    pgid: child.pid, hostPid: 2147483647, leaderStart,
  }));
  assert.equal(reapOrphanedAgentProcessGroups(root), 1);
});
