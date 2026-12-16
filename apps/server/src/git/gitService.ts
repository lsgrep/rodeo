import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GitChangedFile, GitDiffSummary } from '@rodeo/protocol';
import { WORKTREES_ROOT } from '../db/database.js';

function gitOutput(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 4 * 1024 * 1024,
  });
}

function runGit(cwd: string, args: string[]): string {
  return gitOutput(cwd, args).trim();
}

export class GitService {
  public isGitRepo(dir: string): boolean {
    if (!fs.existsSync(dir)) return false;
    try {
      return runGit(dir, ['rev-parse', '--is-inside-work-tree']) === 'true';
    } catch {
      return false;
    }
  }

  public getRepoRoot(dir: string): string {
    if (!this.isGitRepo(dir)) return dir;
    try {
      return runGit(dir, ['rev-parse', '--show-toplevel']);
    } catch {
      return dir;
    }
  }

  public getCurrentBranch(dir: string): string {
    if (!this.isGitRepo(dir)) return 'none';
    try {
      const b = runGit(dir, ['symbolic-ref', '--short', 'HEAD']);
      return b || 'HEAD';
    } catch {
      return 'HEAD';
    }
  }

  public hasCommits(dir: string): boolean {
    try {
      runGit(dir, ['rev-parse', '--verify', 'HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  public getHeadCommit(dir: string): string | undefined {
    if (!this.isGitRepo(dir)) return undefined;
    try {
      return runGit(dir, ['rev-parse', '--verify', 'HEAD']);
    } catch {
      return undefined;
    }
  }

  public listAvailableChecks(dir: string): string[] {
    const checks: string[] = [];
    const root = this.isGitRepo(dir) ? this.getRepoRoot(dir) : dir;
    if (this.isGitRepo(root)) checks.push('git diff --check');
    const verifyRe = /(?:^|[-:])(test|tests|lint|typecheck|check|verify)(?:$|[-:])/;
    const safeRe = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/;
    try {
      const pkgPath = path.join(root, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const manager = /^(pnpm|yarn|bun)@/.exec(pkg.packageManager ?? '')?.[1] ?? 'npm';
        for (const name of Object.keys(pkg.scripts ?? {}).sort()) {
          if (safeRe.test(name) && verifyRe.test(name) && typeof pkg.scripts[name] === 'string') {
            checks.push(`${manager} run ${name}`);
          }
        }
      }
    } catch {
      // ignore invalid package.json
    }
    try {
      const makePath = path.join(root, 'Makefile');
      if (fs.existsSync(makePath)) {
        const content = fs.readFileSync(makePath, 'utf8');
        for (const m of content.matchAll(/^([a-zA-Z0-9_.-]+)\s*:(?!=)/gm)) {
          if (safeRe.test(m[1]) && verifyRe.test(m[1])) {
            checks.push(`make ${m[1]}`);
          }
        }
      }
    } catch {
      // ignore invalid Makefile
    }
    return checks;
  }

  public provisionWorktreeAtCommit(
    repoInputPath: string,
    slug: string,
    baseCommit?: string,
    prefix = 'rodeo/pipeline'
  ): { repoPath: string; worktreePath: string; branchName: string; baseBranch: string; baseCommit?: string; isolated: boolean } {
    const resolved = path.resolve(repoInputPath);
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    if (!this.isGitRepo(resolved)) {
      return {
        repoPath: resolved,
        worktreePath: resolved,
        branchName: 'local',
        baseBranch: 'local',
        isolated: false,
      };
    }
    const repoRoot = this.getRepoRoot(resolved);
    const baseBranch = this.getCurrentBranch(repoRoot);
    if (!this.hasCommits(repoRoot)) {
      try {
        runGit(repoRoot, ['commit', '--allow-empty', '-m', 'chore: initialize repository for rodeo worktrees']);
      } catch {
        return { repoPath: repoRoot, worktreePath: repoRoot, branchName: baseBranch, baseBranch, isolated: false };
      }
    }
    const pinnedCommit = baseCommit || this.getHeadCommit(repoRoot);
    const cleanSlug =
      slug
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || 'task';
    const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 6);
    const branchName = `${prefix}/${cleanSlug}-${suffix}`;
    const repoName = path.basename(repoRoot);
    const worktreePath = path.join(WORKTREES_ROOT, repoName, `${cleanSlug}-${suffix}`);
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    try {
      runGit(repoRoot, ['worktree', 'add', '-b', branchName, worktreePath, pinnedCommit || 'HEAD']);
      this.linkSharedWorktreeAssets(repoRoot, worktreePath, false);
      return { repoPath: repoRoot, worktreePath, branchName, baseBranch, baseCommit: pinnedCommit, isolated: true };
    } catch {
      return { repoPath: repoRoot, worktreePath: repoRoot, branchName: baseBranch, baseBranch, baseCommit: pinnedCommit, isolated: false };
    }
  }

  private linkSharedWorktreeAssets(repoRoot: string, worktreePath: string, skipEnv: boolean) {
    if (!skipEnv) {
      for (const envFile of ['.env', '.env.local']) {
        const src = path.join(repoRoot, envFile);
        const dst = path.join(worktreePath, envFile);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          try {
            fs.symlinkSync(src, dst);
          } catch {
            // ignore symlink errors
          }
        }
      }
    }

    const nmSrc = path.join(repoRoot, 'node_modules');
    const nmDst = path.join(worktreePath, 'node_modules');
    if (fs.existsSync(nmSrc) && !fs.existsSync(nmDst)) {
      try {
        runGit(repoRoot, ['check-ignore', '-q', 'node_modules']);
        fs.symlinkSync(nmSrc, nmDst, 'dir');
      } catch {
        // only symlink node_modules when gitignored in repoRoot
      }
    }
  }

  public provisionWorktree(
    repoInputPath: string,
    slug: string,
    prefix = 'rodeo/swarm',
    isolatedPrototype = false
  ): { repoPath: string; worktreePath: string; branchName: string; baseBranch: string; isolated: boolean } {
    const resolved = path.resolve(repoInputPath);
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }

    if (!this.isGitRepo(resolved)) {
      return {
        repoPath: resolved,
        worktreePath: resolved,
        branchName: 'local',
        baseBranch: 'local',
        isolated: false,
      };
    }

    const repoRoot = this.getRepoRoot(resolved);
    const baseBranch = this.getCurrentBranch(repoRoot);

    // Ensure at least one commit exists so `git worktree add` succeeds on fresh repos
    if (!this.hasCommits(repoRoot)) {
      try {
        runGit(repoRoot, ['commit', '--allow-empty', '-m', 'chore: initialize repository for rodeo worktrees']);
      } catch {
        return {
          repoPath: repoRoot,
          worktreePath: repoRoot,
          branchName: baseBranch,
          baseBranch,
          isolated: false,
        };
      }
    }

    const cleanSlug = slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'session';
    const suffix = Date.now().toString(36).slice(-4);
    const branchName = `${prefix}/${cleanSlug}-${suffix}`;
    const repoName = path.basename(repoRoot);
    const worktreePath = path.join(WORKTREES_ROOT, repoName, `${cleanSlug}-${suffix}`);

    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    try {
      const config = isolatedPrototype ? ['-c', 'core.hooksPath=/dev/null'] : [];
      runGit(repoRoot, [...config, 'worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
      this.linkSharedWorktreeAssets(repoRoot, worktreePath, isolatedPrototype);
      return { repoPath: repoRoot, worktreePath, branchName, baseBranch, isolated: true };
    } catch {
      return {
        repoPath: repoRoot,
        worktreePath: repoRoot,
        branchName: baseBranch,
        baseBranch,
        isolated: false,
      };
    }
  }

  public getDiffSummary(targetPath: string, baseBranch = 'main', expandUntracked = false): GitDiffSummary {
    if (!fs.existsSync(targetPath) || !this.isGitRepo(targetPath)) {
      return {
        repoPath: targetPath,
        branch: 'non-git',
        baseBranch,
        isGitRepo: false,
        diffStat: 'No git repo',
        files: [],
        rawDiff: '',
      };
    }

    const branch = this.getCurrentBranch(targetPath);
    const changed = new Map<string, GitChangedFile>();
    const repo = this.getRepoRoot(targetPath);
    const result = { repoPath: targetPath, branch, baseBranch, isGitRepo: true };
    try {
      // Porcelain reserves the first two columns for status, including leading spaces.
      // NUL boundaries keep spaces, quotes, tabs and newlines in paths intact.
      const status = gitOutput(repo, ['status', '--porcelain=v1', '-z', ...(expandUntracked ? ['--untracked-files=all'] : [])]).split('\0');
      for (let i = 0; i < status.length && status[i]; i++) {
        const code = status[i].slice(0, 2).trim();
        const file = status[i].slice(3);
        const oldPath = /[RC]/.test(code) ? status[++i] : undefined;
        changed.set(file, { status: code, path: file, oldPath, additions: 0, deletions: 0 });
      }

      let ref = '--cached'; // The index is the only tracked content before the first commit.
      if (this.hasCommits(repo)) {
        ref = 'HEAD';
        if (baseBranch && baseBranch !== branch) {
          try {
            ref = runGit(repo, ['rev-parse', '--verify', '--end-of-options', baseBranch + '^{commit}']);
          } catch {
            // A checkout may use master or another default branch.
          }
        }
      }

      // Request stats and patch in one snapshot. Their order ties each patch to
      // an exact path without parsing ambiguous or escaped "diff --git" headers.
      const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--numstat', '-z'];
      let output: string;
      let truncated = false;
      try {
        output = gitOutput(repo, [...args, '--patch', ref, '--']);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOBUFS') throw error;
        output = gitOutput(repo, [...args, ref, '--']);
        truncated = true;
      }
      const boundary = output.indexOf('\0\0');
      const stats = (boundary < 0 ? output : output.slice(0, boundary)).split('\0');
      const patch = boundary < 0 ? '' : output.slice(boundary + 2);
      const rawDiff = patch.slice(0, 80_000);
      truncated ||= rawDiff.length < patch.length;
      let totalAdd = 0;
      let totalDel = 0;
      let patchIndex = 0;
      for (let i = 0; i < stats.length && stats[i]; i++) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(stats[i]);
        if (!match) throw new Error('Invalid Git statistics');
        // A rename or copy is followed by two separate NUL-delimited paths.
        const oldPath = match[3] ? undefined : stats[++i];
        const file = match[3] || stats[++i];
        const entry = changed.get(file);
        const additions = Number(match[1]) || 0;
        const deletions = Number(match[2]) || 0;
        totalAdd += additions;
        totalDel += deletions;
        changed.set(file, {
          path: file,
          oldPath: oldPath || entry?.oldPath,
          status: entry?.status || (oldPath ? 'R' : 'M'),
          additions, deletions, patchIndex: patchIndex++,
          binary: match[1] === '-',
        });
      }

      const files = [...changed.values()];
      const diffStat =
        files.length === 0
          ? 'Clean'
          : totalAdd > 0 || totalDel > 0
            ? '+' + totalAdd + ' -' + totalDel
            : files.length + (files.length === 1 ? ' file' : ' files');
      return { ...result, diffStat, files, rawDiff, truncated };
    } catch {
      return { ...result, diffStat: 'Unavailable', files: [...changed.values()], rawDiff: '',
        error: 'Git could not load the workspace diff.' };
    }
  }

  public mergeWorktree(params: {
    worktreePath: string;
    repoPath: string;
    branchName: string;
    baseBranch: string;
    commitTitle: string;
  }): { ok: boolean; message: string } {
    const { worktreePath, repoPath, branchName, baseBranch, commitTitle } = params;
    if (worktreePath === repoPath) {
      return { ok: false, message: 'Session runs directly in base checkout (not a separate worktree).' };
    }
    try {
      const dirty = runGit(worktreePath, ['status', '--porcelain']);
      if (dirty) {
        runGit(worktreePath, ['add', '-A']);
        runGit(worktreePath, ['commit', '-m', commitTitle]);
      }
      const rootDirty = runGit(repoPath, ['status', '--porcelain']);
      if (rootDirty) {
        return {
          ok: false,
          message: `Committed changes on branch ${branchName}, but main repo (${repoPath}) has uncommitted edits. Commit or stash there before merging.`,
        };
      }
      const currentRootBranch = this.getCurrentBranch(repoPath);
      if (currentRootBranch !== baseBranch && baseBranch !== 'HEAD') {
        runGit(repoPath, ['checkout', baseBranch]);
      }
      runGit(repoPath, ['merge', '--no-ff', branchName, '-m', `Merge ${branchName}: ${commitTitle}`]);
      return { ok: true, message: `Merged ${branchName} into ${baseBranch}!` };
    } catch (err: any) {
      return { ok: false, message: err?.message || 'Git merge failed' };
    }
  }

  /**
   * Safely removes an isolated Rodeo worktree inside ~/.rodeo-core/worktrees if it has no uncommitted changes
   * (or when force=true during explicit permanent delete). Never touches the user's primary repo checkout.
   */
  public cleanupIsolatedWorktree(params: {
    worktreePath: string;
    repoPath: string;
    branchName?: string;
    force?: boolean;
  }): boolean {
    const { worktreePath, repoPath, branchName, force = false } = params;
    const resolvedWt = path.resolve(worktreePath);
    const resolvedRoot = path.resolve(WORKTREES_ROOT);
    if (
      resolvedWt === path.resolve(repoPath) ||
      !resolvedWt.startsWith(resolvedRoot + path.sep) ||
      !fs.existsSync(resolvedWt)
    ) {
      return false;
    }
    try {
      if (!force && this.isGitRepo(resolvedWt)) {
        const dirty = runGit(resolvedWt, ['status', '--porcelain']);
        if (dirty) return false;
      }
      if (this.isGitRepo(repoPath)) {
        runGit(repoPath, ['worktree', 'remove', '--force', resolvedWt]);
        if (force && branchName?.startsWith('rodeo/')) {
          try {
            runGit(repoPath, ['branch', '-D', branchName]);
          } catch {
            // branch may already be removed or merged
          }
        }
      } else {
        fs.rmSync(resolvedWt, { recursive: true, force: true });
      }
      return true;
    } catch {
      return false;
    }
  }
}
