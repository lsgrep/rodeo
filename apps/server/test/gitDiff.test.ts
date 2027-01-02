import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { GitService } from '../src/git/gitService.js';

function repo(t: TestContext) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-git-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
    });
  const write = (name: string, content: string) => fs.writeFileSync(path.join(cwd, name), content);
  git('init', '-q', '-b', 'main');
  return { cwd, git, write, diff: () => new GitService().getDiffSummary(cwd) };
}

test('workspace diff keeps the leading status column and exact paths, including untracked directories', (t) => {
  const { git, write, cwd, diff } = repo(t);
  write('UserInterfaceState.xcuserstate', '\0old');
  git('add', '.');
  git('commit', '-qm', 'initial');
  write('UserInterfaceState.xcuserstate', '\0new');
  write('Getting past the typical answer.md', 'untracked content');
  fs.mkdirSync(path.join(cwd, 'docs'));
  write('docs/new.md', 'untracked content');
  const summary = diff();
  assert.equal(summary.error, undefined);
  assert.deepEqual(summary.files.map((f) => f.path).sort(), [
    'Getting past the typical answer.md',
    'UserInterfaceState.xcuserstate',
    'docs/',
  ]);
  assert.equal(summary.files.find((f) => f.binary)?.path, 'UserInterfaceState.xcuserstate');
  assert.equal(summary.files.find((f) => f.binary)?.patchIndex, 0);
  assert.equal(summary.files.filter((f) => f.status === '??').length, 2);
  assert.match(summary.rawDiff, /Binary files/);
  assert.doesNotMatch(summary.rawDiff, /untracked content/);
});

test('workspace diff matches text changes to the right files after a rename', (t) => {
  const { git, write, diff } = repo(t);
  write('a.txt', 'old\n');
  write('b', 'contents\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  assert.equal(diff().diffStat, 'Clean');
  write('a.txt', 'updated\n');
  git('mv', 'b', 'c\té.txt');
  write('z file', 'new\n');
  git('add', 'z file');
  const summary = diff();
  assert.equal(summary.files.length, 3);
  const patches = summary.rawDiff.split(/^(?=diff --git )/m);
  assert.equal(patches.length, 3);
  assert.equal(summary.diffStat, '+2 -1');
  const renamed = summary.files.find((f) => f.path === 'c\té.txt')!;
  assert.equal(renamed.oldPath, 'b');
  assert.match(patches[renamed.patchIndex!], /rename from b/);
  assert.match(patches[summary.files.find((f) => f.path === 'a.txt')!.patchIndex!], /\+updated/);
  assert.match(patches[summary.files.find((f) => f.path === 'z file')!.patchIndex!], /\+new/);
});

test('a branch started at the fetched origin tip reports only its own changes', (t) => {
  const { git, write, diff } = repo(t);
  write('base.md', 'one\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  // Rodeo starts a task at origin's tip, which the local branch may trail.
  git('switch', '-qc', 'rodeo/task');
  write('upstream.md', 'a\nb\n');
  git('add', '.');
  git('commit', '-qm', 'upstream');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(diff().diffStat, 'Clean');
  write('base.md', 'one\ntwo\n');
  assert.deepEqual(diff().files.map((f) => f.path), ['base.md']);
  assert.equal(diff().diffStat, '+1 -0');
  git('commit', '-qam', 'work');
  assert.equal(diff().diffStat, '+1 -0');
  // Later commits on the local branch are not deletions made by the task.
  git('switch', '-q', 'main');
  write('local.md', 'x\n');
  git('add', '.');
  git('commit', '-qm', 'local');
  git('switch', '-q', 'rodeo/task');
  assert.deepEqual(diff().files.map((f) => f.path), ['base.md']);
  assert.equal(diff().diffStat, '+1 -0');
});

test('staged content before the first commit and capped previews do not look clean', (t) => {
  const { git, write, diff } = repo(t);
  write('file', 'hello\n');
  git('add', 'file');
  assert.match(diff().rawDiff, /\+hello/);
  git('commit', '-qm', 'initial');
  write('file', 'x'.repeat(90000));
  const summary = diff();
  assert.equal(summary.truncated, true);
  assert.equal(summary.files.length, 1);
  assert.equal(summary.rawDiff.length, 80000);
});

test('SmartShip lists individual files and refuses directories, secrets and unselected staged changes', async t => {
  const { SmartShipService } = await import('../src/services/smartShipService.js');
  const { cwd, git, write } = repo(t);
  const db = { defaultRepoPath: cwd, getProject: () => undefined, listProjects: () => [] };
  const service = new SmartShipService(db as unknown as import('../src/db/database.js').RodeoDb, new GitService(), () => {});
  fs.mkdirSync(path.join(cwd, 'docs'));
  write('docs/.env', 'fixture');
  write('docs/notes.md', 'safe');
  const preview = service.previewCommitAndPush('test');
  assert.ok(preview.files.find(f => f.path === 'docs/.env')?.blockedReason);
  const execute = (file: string) => service.executeCommitAndPush({ projectId: 'test', files: [file], commitMessage: 'test', push: false });
  for (const name of ['.', 'docs/', 'docs/.env']) await assert.rejects(execute(name), /Review the selected files/);
  git('add', 'docs/.env');
  await assert.rejects(execute('docs/notes.md'), /Unstage/);
});

test('SmartShip records a commit whose push failed instead of reporting that nothing happened', async t => {
  const { SmartShipService } = await import('../src/services/smartShipService.js');
  const { cwd, git, write } = repo(t);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  const runs: import('@rodeo/protocol').RunRecord[] = [];
  const resolved: string[] = [];
  const db = {
    defaultRepoPath: cwd, getProject: () => undefined, listProjects: () => [],
    upsertRun: (run: import('@rodeo/protocol').RunRecord) => runs.push(run),
    resolveInboxItem: (id: string) => resolved.push(id),
  };
  const service = new SmartShipService(db as unknown as import('../src/db/database.js').RodeoDb, new GitService(), () => {});
  write('notes.md', 'safe');
  // There is no origin, so the push fails after the commit succeeds.
  await assert.rejects(
    service.executeCommitAndPush({ projectId: 'test', files: ['notes.md'], commitMessage: 'Add notes', inboxId: 'inbox-1' }),
    /Committed on main, but the push failed\. The commit is saved locally\./,
  );
  assert.equal(git('log', '--format=%s').toString().trim(), 'Add notes');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'error');
  assert.match(runs[0].outcomeSummary, /push failed/);
  assert.match(runs[0].instruction, /git commit[\s\S]*git push -u origin main/);
  assert.deepEqual(resolved, []);
});

test('review shows numbered additions for untracked docs without staging them', async t => {
  const { cwd, git, write } = repo(t);
  write('tracked', 'before\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  write('tracked', 'after\n');
  fs.mkdirSync(path.join(cwd, 'docs'));
  write('docs/promotion plan.md', '# Plan\n\nReview me');
  write('docs/.env', 'sensitive');
  write('docs/image.png', '\0binary');
  fs.symlinkSync('.env', path.join(cwd, 'docs/link.md'));
  const before = git('status', '--porcelain', '-uall');
  const summary = await new GitService().getReviewDiff(cwd, 'main');
  assert.equal(summary.error, undefined);
  assert.equal(summary.truncated, false);
  assert.equal(summary.diffStat, '+4 -1');
  const doc = summary.files.find(f => f.path === 'docs/promotion plan.md')!;
  assert.equal(doc.status, '??');
  assert.equal(doc.additions, 3);
  const patches = summary.rawDiff.split(/^(?=diff --git )/m);
  assert.match(patches[doc.patchIndex!], /@@ -0,0 \+1,3 @@\n\+# Plan\n\+\n\+Review me/);
  assert.match(patches[0], /\+after/);
  assert.equal(summary.files.find(f => f.binary)?.path, 'docs/image.png');
  assert.doesNotMatch(summary.rawDiff, /sensitive|link.md/);
  assert.deepEqual(git('status', '--porcelain', '-uall'), before);
});

test('review shows whole patches past the summary cap and every untracked file', async t => {
  const { cwd, git, write } = repo(t);
  write('plan.md', 'x'.repeat(90000));
  const first = await new GitService().getReviewDiff(cwd, 'main');
  assert.equal(first.truncated, false);
  assert.match(first.rawDiff, /\+x{90000}\n/);
  assert.equal(first.files[0].additions, 1);

  git('add', '.');
  git('commit', '-qm', 'initial');
  write('plan.md', 'y'.repeat(90000));
  for (let i = 0; i < 70; i++) write('new-' + i + '.md', 'file ' + i + '\n');
  const summary = await new GitService().getReviewDiff(cwd, 'main');
  assert.equal(summary.error, undefined);
  assert.equal(summary.truncated, false);
  assert.equal(summary.diffStat, '+71 -1');
  const patches = summary.rawDiff.split(/^(?=diff --git )/m);
  assert.equal(patches.length, 71);
  assert.match(patches[summary.files.find(f => f.path === 'plan.md')!.patchIndex!], /\+y{90000}\n/);
  for (let i = 0; i < 70; i++) {
    const file = summary.files.find(f => f.path === 'new-' + i + '.md')!;
    assert.match(patches[file.patchIndex!], new RegExp('\\+file ' + i + '\n'));
  }
  // Summaries that feed prompts keep their cap.
  assert.equal(new GitService().getDiffSummary(cwd).rawDiff.length, 80000);
});
