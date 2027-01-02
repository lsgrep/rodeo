import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import type { WorktreeSetup } from '@rodeo/protocol';
import { registerTargetProcess } from '../adapters/cliRunner.js';
import type { RodeoDb } from '../db/database.js';
import type { ManagedWorktree } from '../db/worktrees.js';
import type { GitService } from '../git/gitService.js';

export interface WorktreeEnvironment {
  env: NodeJS.ProcessEnv;
  redact: (text: string) => string;
}

export function worktreeEnvironment(repo: string, names: string[]): WorktreeEnvironment {
  const env: NodeJS.ProcessEnv = Object.create(null);
  for (const name of ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TERM']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  // npm run adds the launching checkout's dependency binaries to PATH.
  if (env.PATH) env.PATH = env.PATH.split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && !dir.split(path.sep).includes('node_modules')).join(path.delimiter);
  let file: NodeJS.ProcessEnv = {};
  if (names.some(name => process.env[name] === undefined)) {
    const filename = path.join(repo, '.env');
    try {
      const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw Error();
        const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try { file = parseEnv(fs.readFileSync(fd, 'utf8')); }
        finally { fs.closeSync(fd); }
      }
    } catch {
      throw Error('Cannot read the repository .env safely. Use a regular file or set the required variables on the host.');
    }
  }
  const values = new Set<string>();
  for (const name of names) {
    const value = process.env[name] ?? (Object.hasOwn(file, name) ? file[name] : undefined);
    if (!value || value.includes('\0')) throw Error('Missing required environment variable ' + name + '.');
    env[name] = value;
    values.add(value);
  }
  const secrets = [...values].sort((a, b) => b.length - a.length);
  return { env, redact: text => secrets.reduce((s, value) => s.replaceAll(value, '[redacted]'), text) };
}

// Guards the host's own install, which would write through a link into another
// checkout. A launch without setup runs no install, so it does not check.
function checkDependencies(dir: string) {
  const modules = fs.lstatSync(path.join(dir, 'node_modules'), { throwIfNoEntry: false });
  if (modules && !modules.isDirectory()) throw Error('Refusing a linked or invalid node_modules directory.');
}

// Never pipe untrusted setup output into logs or the transcript (even a partial
// line or a transformed secret). Report the step and exit status instead.
function step(target: string, cwd: string, env: NodeJS.ProcessEnv, command: string, label: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-ec', command], { cwd, env, detached: true, stdio: 'ignore' });
    const unregister = registerTargetProcess(target, child);
    let timeout = false;
    const timer = setTimeout(() => {
      timeout = true;
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
    }, 10 * 60_000);
    child.once('error', () => reject(Error(label + ' could not start.')));
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      unregister();
      if (timeout) reject(Error(label + ' timed out after 10 minutes.'));
      else if (code !== 0) reject(Error(label + ' failed (' + (signal || 'exit ' + code) + ').'));
      else resolve();
    });
  });
}

export async function prepareWorktree(
  db: RodeoDb, git: GitService, tree: ManagedWorktree, target: string,
  progress: (setup: WorktreeSetup) => void, stopped: () => boolean
): Promise<WorktreeEnvironment | undefined> {
  const { repoPath, worktreePath, branchName, projectId } = tree;
  const verify = () => {
    if (stopped()) throw Error('Setup stopped before launch.');
    const reason = git.verifyWorktree(repoPath, worktreePath, branchName);
    if (reason) throw Error(reason);
  };
  if (tree.setup?.status === 'removed') throw Error(tree.setup.message);
  if (!tree.setup || tree.setup.status === 'ready') {
    if (!tree.pipelineId && tree.sessionId === target && !stopped()) {
      const reason = await git.restoreMergedBranch(repoPath, worktreePath, branchName, stopped);
      if (reason) throw Error(reason);
      if (stopped()) throw Error('Setup stopped before launch.');
    } else {
      verify();
    }
    return tree.variables && worktreeEnvironment(repoPath, tree.variables);
  }

  const report = (status: WorktreeSetup['status'], message: string) => {
    tree.setup = { status, message };
    db.worktrees.save(tree);
    progress(tree.setup);
  };
  try {
    verify();
    const recipe = db.worktrees.recipe(projectId, repoPath);
    if (recipe) {
      report('running', 'Checking worktree environment…');
      const workspace = worktreeEnvironment(repoPath, recipe.variables);
      if (recipe.install && recipe.install !== git.installPreview(worktreePath).install)
        throw Error('The committed lockfile no longer matches the preview. Review the project recipe.');
      checkDependencies(worktreePath);
      const steps = recipe.commands.map((command, index) => ({ command, label: 'Custom command ' + (index + 1) }));
      if (recipe.install) steps.unshift({ command: recipe.install, label: 'Install dependencies (' + recipe.install + ')' });
      for (const [index, { command, label }] of steps.entries()) {
        report('running', `Setup ${index + 1}/${steps.length} · ${label}`);
        await step(target, worktreePath, { CI: '1', ...workspace.env }, command, label);
        verify();
        checkDependencies(worktreePath);
      }
      tree.variables = recipe.variables;
      tree.launch = undefined;
      report('ready', 'Worktree setup complete.');
      return workspace;
    }
    tree.launch = undefined;
    report('ready', 'Worktree setup disabled.');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not prepare worktree.';
    report('failed', 'Worktree setup failed. ' + message);
    throw Error(tree.setup.message);
  }
}
