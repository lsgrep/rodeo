import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import type { PipelineStage, ServerWsMessage, WorktreeRecipe } from '@rodeo/protocol';

test('local worktree recipes, launch gating and cleanup', { timeout: 60_000 }, async t => {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'rodeo-worktrees-')));
  const repo = join(home, 'test project');
  const data = join(home, 'data');
  const secret = 'private-value-with-$-and-spaces 713';
  Object.assign(process.env, {
    HOME: home, RODEO_DATA_DIR: data, RODEO_SEEDS_PATH: join(home, 'seeds.json'),
    SELECTED_HOST: 'selected-value', OTHER_HOST: 'not-allowed',
  });
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (name: string, value: string) => fs.writeFileSync(join(repo, name), value);
  fs.mkdirSync(join(repo, 'lib'), { recursive: true });
  run(repo, 'init', '-q', '-b', 'main');
  run(repo, 'config', 'user.name', 'Test');
  run(repo, 'config', 'user.email', 'test@example.org');
  write('.gitignore', 'node_modules/\n.env\n');
  write('.npmrc', 'offline=true\naudit=false\nfund=false\n');
  write('package.json', JSON.stringify({ name: 'example', dependencies: { fixture: 'file:./lib' } }));
  write('lib/package.json', JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  execFileSync('npm', ['install', '--package-lock-only', '--offline'], { cwd: repo });
  run(repo, 'add', '.');
  run(repo, 'commit', '-qm', 'base');
  const envFile = "SELECTED_FILE='" + secret + "'\nOTHER_FILE=forbidden\n";
  write('.env', envFile);
  fs.mkdirSync(join(repo, 'node_modules'));
  write('node_modules/main', 'unchanged');
  fs.mkdirSync(join(home, '.local/bin'), { recursive: true });
  fs.writeFileSync(join(home, '.local/bin/claude'), `#!/bin/sh
set -eu
test -f node_modules/fixture/package.json
test -f node_modules/setup
test -n "$SELECTED_FILE" && test -n "$SELECTED_HOST"
test -z "\${OTHER_FILE-}\${OTHER_HOST-}"
printf '%s\\n' "$@" >> node_modules/agent
echo "$SELECTED_FILE"
echo "$SELECTED_HOST"
`, { mode: 0o755 });

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerWorktreeRoutes } = await import('../src/worktreeRoutes.js');
  const { meshSockets } = await import('../src/runtime/access.js');
  const db = new RodeoDb(repo);
  const git = new GitService();
  const projectId = 'fixture';
  const now = new Date().toISOString();
  db.upsertProject({
    id: projectId, name: 'Test', primaryRepo: repo, repos: [repo], emblem: 'generic',
    shipCommands: [], dataSources: [], ciStatus: '', createdAt: now, updatedAt: now,
  });
  const events: ServerWsMessage[] = [];
  const broadcast = (e: ServerWsMessage) => { events.push(e); };
  const sessions = new SessionOrchestrator(db, git, broadcast);
  const calls: string[] = [];
  let terminal = '';
  const pipelines = new PipelineOrchestrator(db, git, broadcast, {
    busyWorktree: dir => dir === terminal,
    turnRunner: async params => {
      calls.push(params.cwd);
      return { exitCode: 0, text: 'ok' };
    },
  });
  const app = Fastify();
  registerWorktreeRoutes(app, db, git, sessions, pipelines.cleanup, broadcast);
  t.after(async () => {
    await app.close();
    db.db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const url = '/api/projects/fixture/worktrees';
  const save = (recipe: WorktreeRecipe | null, path = repo) =>
    app.inject({ method: 'PUT', url, payload: { repo: path, recipe } });
  const clean = async (path: string) =>
    (await app.inject({ method: 'POST', url: url + '/cleanup', payload: { path } })).json();
  const launch = (filePaths?: string[]) => sessions.dispatchSolo({
    projectId, repoPath: repo, prompt: 'original request', useWorktree: true, provider: 'claude',
    autonomyMode: 'supervised', filePaths,
  });
  const recipe = {
    install: 'npm ci',
    variables: ['SELECTED_FILE', 'SELECTED_HOST'],
    commands: [
      'test -f node_modules/fixture/package.json && test ! -e .env',
      'test -n "$SELECTED_FILE" && test -n "$SELECTED_HOST" && test -z "${OTHER_HOST-}${OTHER_FILE-}"',
      'echo "$SELECTED_FILE" >&2; echo "$SELECTED_HOST"; echo done > node_modules/setup',
    ],
  };

  await t.test('the preview uses only committed locks and allows owner opt-in over the mesh', async () => {
    write('yarn.lock', 'untracked');
    run(repo, 'add', 'yarn.lock');
    const preview = (await app.inject({ url })).json();
    assert.deepEqual(preview.repositories, [{ repo, lockfile: 'package-lock.json', install: 'npm ci' }]);
    assert.equal((await save({ ...recipe, variables: ['TOKEN=oops'] })).statusCode, 400);
    assert.equal((await save({ ...recipe, install: 'npm install' })).statusCode, 409);
    assert.equal((await save(recipe, home)).statusCode, 400);
    assert.equal(db.worktrees.recipe(projectId, repo), undefined);
    const remote = t.mock.method(meshSockets, 'has', () => true);
    assert.equal((await app.inject({ url })).statusCode, 200);
    assert.equal((await save(recipe)).statusCode, 200);
    remote.mock.restore();
    run(repo, 'commit', '-qm', 'ambiguous');
    assert.match(git.installPreview(repo).warning!, /Multiple/);
    run(repo, 'rm', 'package-lock.json');
    run(repo, 'commit', '-qm', 'yarn');
    assert.equal(git.installPreview(repo).install, 'yarn install --frozen-lockfile');
    run(repo, 'reset', '--hard', 'HEAD~2');
    assert.equal(run(repo, 'status', '--porcelain'), '');
  });

  await t.test('a failed setup step holds the agent and retries the original turn in the same tree', async () => {
    assert.equal((await save({ ...recipe, commands: [...recipe.commands, 'echo "$SELECTED_FILE"; exit 23'] })).statusCode, 200);
    const a = await launch([join(home, 'input-one', 'notes.txt')]);
    const first = a.worktreePath!;
    assert.equal(a.worktreeSetup?.status, 'running');
    await sessions.submitSoloMessage(a, {
      prompt: 'queued request', imagePaths: [], filePaths: [join(home, 'input-two', 'notes.txt')],
    }, 'queued request');
    assert.match((await clean(first)).reason, /Active/);
    await sessions.waitForSolo(a.id);
    assert.equal(db.getRun(a.id)?.status, 'error');
    assert.match(db.getSolo(a.id)!.worktreeSetup!.message, /Custom command 4.*exit 23/);
    assert.equal(fs.existsSync(join(first, 'node_modules/agent')), false);
    await assert.rejects(sessions.sendSoloTurn(a.id, 'bypass setup'), /setup/);
    assert.equal(db.soloQueue.first(a.id)?.prompt, 'queued request');
    assert.match((await clean(first)).reason, /queued messages/);
    assert.equal((await save(recipe)).statusCode, 200);
    const b = await launch();
    const second = b.worktreePath!;
    await sessions.waitForSolo(b.id);
    assert.notEqual(first, second);
    assert.equal(db.getSolo(b.id)!.status, 'completed');
    fs.writeFileSync(join(second, 'node_modules/other-run'), 'intact');
    const retry = () => app.inject({ method: 'POST', url: '/api/solos/' + a.id + '/retry-setup' });
    assert.equal((await retry()).statusCode, 200);
    assert.equal((await retry()).statusCode, 409);
    await sessions.waitForSolo(a.id);
    assert.equal(db.getSolo(a.id)?.worktreePath, first);
    assert.equal(db.getRun(a.id)?.status, 'completed');
    assert.equal(db.getSolo(a.id)?.worktreeSetup?.status, 'ready');
    assert.equal(db.soloQueue.has(a.id), false);
    for (const dir of [first, second]) {
      assert.ok(fs.lstatSync(join(dir, 'node_modules')).isDirectory());
      assert.equal(fs.existsSync(join(dir, '.env')), false);
      const args = fs.readFileSync(join(dir, 'node_modules/agent'), 'utf8');
      assert.match(args, /original request/);
      assert.match(args, /acceptEdits/);
      if (dir === first) {
        assert.match(args, /original request[\s\S]*acceptEdits[\s\S]*queued request/);
        assert.deepEqual(args.match(/--add-dir\n[^\n]+/g), ['--add-dir\n' + join(home, 'input-one'), '--add-dir\n' + join(home, 'input-two')]);
      } else assert.doesNotMatch(args, /--add-dir/);
      assert.equal(run(dir, 'status', '--porcelain'), '');
    }
    assert.equal(fs.readFileSync(join(second, 'node_modules/other-run'), 'utf8'), 'intact');
    assert.equal(fs.readFileSync(join(repo, 'node_modules/main'), 'utf8'), 'unchanged');
    assert.equal(fs.readFileSync(join(repo, '.env'), 'utf8'), envFile);
    assert.equal(run(repo, 'status', '--porcelain'), '');
    const logs = JSON.stringify([db.getSolo(a.id), db.getSolo(b.id), db.listRuns(), db.activity.recent(), events, db.worktrees.list(projectId)]);
    for (const value of [secret, 'selected-value']) assert.ok(!logs.includes(value));
    assert.match(logs, /\[redacted\]/);

    terminal = second;
    assert.match((await clean(second)).reason, /terminal/);
    terminal = '';
    const queued = db.soloQueue.add(b.id, 'resume later', { prompt: 'resume later', imagePaths: [] });
    await sessions.resumeSoloQueue(db.getSolo(b.id)!, queued);
    await sessions.waitForSolo(b.id);
    assert.match(fs.readFileSync(join(second, 'node_modules/agent'), 'utf8'), /original request[\s\S]*acceptEdits[\s\S]*resume later/);
    assert.equal((await clean(first)).removed, true);
    assert.ok(!fs.existsSync(first) && fs.existsSync(second));
    assert.equal(db.getSolo(a.id)?.worktreeSetup?.status, 'removed');
    await assert.rejects(sessions.sendSoloTurn(a.id, 'follow up'), /removed/);
    assert.ok(run(repo, 'branch', '--list', a.branchName!));
    assert.equal((await app.inject({ method: 'POST', url: url + '/cleanup', payload: { path: repo } })).statusCode, 404);
  });

  await t.test('automatic cleanup is opt-in and rechecks inactivity, Git and policy at removal', async () => {
    const policy = (days: number | null) => app.inject({ method: 'PUT', url: url + '/retention', payload: { days } });
    const session = await launch();
    await sessions.waitForSolo(session.id);
    const tree = db.worktrees.get(session.worktreePath!)!;
    const dir = tree.worktreePath;
    const day = 86_400_000;
    const later = Date.now() + 8 * day;
    const sweep = () => pipelines.cleanup.removeExpired(dir, later);
    assert.equal((await app.inject({ url })).json().autoCleanupDays, null);
    assert.equal((await policy(0)).statusCode, 400);
    assert.equal(await sweep(), false);
    assert.equal((await policy(14)).statusCode, 200);
    assert.equal(await sweep(), false);
    await policy(7);
    assert.equal((await app.inject({ url })).json().autoCleanupDays, 7);
    assert.ok(db.worktrees.cleanupPaths().includes(dir));
    assert.equal(await pipelines.cleanup.removeExpired(dir), false);
    terminal = dir;
    assert.equal(await sweep(), false);
    terminal = '';
    fs.writeFileSync(join(dir, '.env'), 'keep');
    assert.equal(await sweep(), false);
    fs.unlinkSync(join(dir, '.env'));
    await policy(null);
    assert.equal(await sweep(), false);
    await policy(7);
    db.db.prepare('UPDATE solo_sessions SET last_used_at=? WHERE id=?').run(new Date(later - day).toISOString(), tree.sessionId);
    assert.equal(await sweep(), false);
    if (process.platform === 'darwin') {
      const previous = process.cwd();
      try {
        process.chdir(join(dir, 'lib'));
        assert.equal(await pipelines.cleanup.removeExpired(dir, later + 8 * day), false);
      } finally {
        process.chdir(previous);
      }
    }
    assert.equal(await pipelines.cleanup.removeExpired(dir, later + 8 * day), true);
    assert.ok(!fs.existsSync(dir) && run(repo, 'branch', '--list', tree.branchName));
    assert.equal(db.getSolo(tree.sessionId)?.worktreeSetup?.status, 'removed');
    assert.ok(!db.worktrees.cleanupPaths().includes(dir));
    await policy(null);
  });

  const stage: PipelineStage = {
    id: 's', title: 'Work', kind: 'work', visibility: 'upstream', gate: 'auto', status: 'pending',
    workspacePolicy: 'shared_worktree', continueRule: 'all_succeeded',
    tasks: ['one', 'two'].map(id => ({ id, label: id, provider: 'claude', instruction: 'implement', status: 'draft' })),
  };
  const draft = (repoPath: string) => pipelines.createDraft({
    projectId, repoPath, objective: 'test', stages: [stage], pattern: 'custom', checkCommands: [],
  }).pipeline;

  await t.test('pipeline retry reuses the checkout, sets up once and never launches on a setup error', async () => {
    await save({ variables: ['MISSING_FOR_TEST'], commands: ['exit 1'] });
    const pipeline = draft(repo);
    const failure = await pipelines.execute(pipeline.id);
    assert.equal(failure.status, 'error');
    assert.match(failure.stages[0].tasks[0].error!, /MISSING_FOR_TEST/);
    const dir = failure.stages[0].tasks[0].worktreePath!;
    assert.deepEqual(calls, []);
    await save({ variables: [], commands: ['echo setup >> ready'] });
    const success = await pipelines.execute(pipeline.id);
    assert.equal(success.status, 'completed');
    assert.deepEqual(calls, [dir, dir]);
    assert.equal(fs.readFileSync(join(dir, 'ready'), 'utf8'), 'setup\n');
    assert.match((await clean(dir)).reason, /untracked/);
    pipelines.delete(pipeline.id);
    assert.ok(fs.existsSync(join(dir, 'ready')));
  });

  await t.test('cleanup rejects untracked, staged, ignored, locked, unmerged and active worktrees', async () => {
    await save(null);
    const { worktreePath: dir, sessionId, branchName } = db.worktrees.list(projectId)
      .find(tree => !tree.pipelineId && tree.setup?.status === 'ready')!;
    fs.writeFileSync(join(dir, 'changes'), 'draft');
    assert.match((await clean(dir)).reason, /untracked/);
    run(dir, 'add', 'changes');
    assert.match((await clean(dir)).reason, /Uncommitted/);
    run(dir, 'commit', '-qm', 'unmerged');
    assert.match((await clean(dir)).reason, /Unmerged/);
    assert.ok(fs.existsSync(dir));
    run(repo, 'merge', '--ff-only', branchName);
    fs.writeFileSync(join(dir, '.env'), 'sensitive');
    assert.match((await clean(dir)).reason, /Ignored/);
    fs.unlinkSync(join(dir, '.env'));
    run(dir, 'update-index', '--assume-unchanged', 'package.json');
    assert.match((await clean(dir)).reason, /hide changes/);
    run(dir, 'update-index', '--no-assume-unchanged', 'package.json');
    run(repo, 'worktree', 'lock', dir);
    assert.match((await clean(dir)).reason, /locked/);
    run(repo, 'worktree', 'unlock', dir);
    const solo = db.getSolo(sessionId)!;
    db.upsertSolo({ ...solo, status: 'running' });
    assert.match((await clean(dir)).reason, /Active/);
    db.upsertSolo(solo);
    assert.ok(git.removeFinishedWorktree({ worktreePath: repo, branchName, baseBranch: 'main', repoPath: repo }));
    assert.equal((await clean(dir)).removed, true);
    assert.ok(fs.existsSync(repo) && !fs.existsSync(dir));
  });

  await t.test('stop cancels setup, and a linked dependency directory blocks retry before npm ci', async () => {
    await save({ commands: ['touch waiting; sleep 20', 'touch launched'], variables: [] });
    const solo = await launch();
    const dir = solo.worktreePath!;
    for (let i = 0; i < 200 && !fs.existsSync(join(dir, 'waiting')); i++) await delay(10);
    assert.ok(fs.existsSync(join(dir, 'waiting')));
    assert.ok(sessions.stopTarget(solo.id) > 0);
    await sessions.waitForSolo(solo.id);
    assert.equal(db.getSolo(solo.id)?.worktreeSetup?.status, 'failed');
    assert.equal(fs.existsSync(join(dir, 'launched')), false);
    fs.symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
    await save(recipe);
    sessions.retrySetup(solo.id);
    await sessions.waitForSolo(solo.id);
    assert.match(db.getSolo(solo.id)!.worktreeSetup!.message, /linked or invalid node_modules/);
    assert.equal(fs.readFileSync(join(repo, 'node_modules/main'), 'utf8'), 'unchanged');
    fs.unlinkSync(join(dir, 'node_modules'));
    fs.unlinkSync(join(dir, 'waiting'));
    assert.equal((await clean(dir)).removed, true);
  });

  await t.test('the current recipe is pinned to its repository and install preview', async () => {
    await save(recipe);
    write('bun.lock', 'new lock');
    run(repo, 'add', 'bun.lock');
    run(repo, 'rm', 'package-lock.json');
    run(repo, 'commit', '-qm', 'change package manager');
    assert.equal(git.installPreview(repo).install, 'bun install --frozen-lockfile');
    const solo = await launch();
    await sessions.waitForSolo(solo.id);
    assert.match(db.getSolo(solo.id)!.worktreeSetup!.message, /no longer matches/);
    assert.equal(fs.existsSync(join(solo.worktreePath!, 'node_modules')), false);
    assert.equal((await clean(solo.worktreePath!)).removed, true);
    await save(null);
    const previous = calls.length;
    const pipe = draft(repo);
    const result = await pipelines.execute(pipe.id);
    assert.equal(result.status, 'completed');
    assert.equal(calls.length, previous + 2);
    assert.equal(fs.existsSync(join(calls.at(-1)!, 'node_modules')), false);
    assert.equal(result.stages[0].tasks[0].worktreeSetup, undefined);
  });

  await t.test('a follow-up still reaches an agent that linked node_modules in a tree without setup', async () => {
    const turns = join(home, 'turns');
    fs.writeFileSync(join(home, '.local/bin/claude'), `#!/bin/sh
set -eu
test -e node_modules || ln -s '${join(repo, 'node_modules')}' node_modules
echo turn >> '${turns}'
`);
    const solo = await launch();
    await sessions.waitForSolo(solo.id);
    const dir = solo.worktreePath!;
    assert.ok(fs.lstatSync(join(dir, 'node_modules')).isSymbolicLink());
    await sessions.sendSoloTurn(solo.id, 'follow up');
    assert.notEqual(db.getRun(solo.id)?.status, 'error');
    assert.equal(fs.readFileSync(turns, 'utf8'), 'turn\nturn\n');
    assert.equal(fs.readFileSync(join(repo, 'node_modules/main'), 'utf8'), 'unchanged');
    fs.unlinkSync(join(dir, 'node_modules'));
  });

  await t.test('a successful agent turn restores its registered branch before recording the result', async () => {
    const remote = join(home, 'origin.git');
    run(home, 'clone', '-q', '--bare', repo, remote);
    run(repo, 'remote', 'add', 'origin', remote);
    fs.writeFileSync(join(home, '.local/bin/claude'), `#!/bin/sh
set -eu
git switch -qc feature/published
git commit --allow-empty -qm article
git push -q origin HEAD:main
`);
    const solo = await launch();
    await sessions.waitForSolo(solo.id);
    const dir = solo.worktreePath!;
    assert.equal(run(dir, 'branch', '--show-current'), solo.branchName);
    assert.equal(db.getRun(solo.id)?.branchName, solo.branchName);
    assert.equal(run(dir, 'rev-parse', 'HEAD'), run(remote, 'rev-parse', 'main'));
    assert.equal(run(dir, 'rev-parse', 'feature/published'), run(dir, 'rev-parse', 'HEAD'));
  });

  await t.test('no fallback or implicit first commit when isolation is requested', async () => {
    const empty = join(home, 'empty');
    run(home, 'init', '-q', empty);
    fs.writeFileSync(join(empty, 'staged'), 'local');
    run(empty, 'add', '.');
    await assert.rejects(sessions.dispatchSolo({
      provider: 'claude', prompt: 'run', useWorktree: true, repoPath: empty,
    }), /commit/);
    const count = calls.length;
    const failed = await pipelines.execute(draft(empty).id);
    assert.equal(failed.status, 'error');
    assert.match(failed.stages[0].tasks[0].error!, /commit/);
    assert.equal(calls.length, count);
    assert.equal(git.hasCommits(empty), false);
    assert.equal(run(empty, 'status', '--porcelain'), 'A  staged');
  });
});
