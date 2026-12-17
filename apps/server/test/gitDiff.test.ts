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
