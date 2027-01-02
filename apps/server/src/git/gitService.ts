import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { detectCredentialBlockReason } from './credentialFiles.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GitChangedFile, GitDiffSummary } from '@rodeo/protocol';
import { WORKTREES_ROOT } from '../db/database.js';

// An inherited Git hook environment can redirect even a command with an explicit cwd.
export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'])
    delete env[key];
  return env;
}

export const GIT_SAFE_ARGS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

const execFileAsync = promisify(execFile);

function gitOutput(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): string {
  return execFileSync('git', [...GIT_SAFE_ARGS, ...args], {
    cwd, env: gitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
}

async function gitOutputAsync(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync('git', [...GIT_SAFE_ARGS, ...args], {
    cwd, env: gitEnv(),
    encoding: 'utf8',
    maxBuffer,
  });
  return stdout;
}

function runGit(cwd: string, args: string[]): string {
  return gitOutput(cwd, args).trim();
}

async function runGitAsync(cwd: string, args: string[]): Promise<string> {
  return (await gitOutputAsync(cwd, args)).trim();
}

// A task worktree starts at the fetched origin tip, which the local branch may
// trail. Work that either copy of the base holds does not belong to the task.
const baseRefs = (base: string) => ['refs/heads/' + base, 'refs/remotes/origin/' + base];
export const baseTipArgs = (base: string) => ['for-each-ref', '--format=%(refname)', ...baseRefs(base)];
// The listing also matches branches nested under the name. Keep the exact ones.
export const baseTips = (base: string, listing: string) =>
  listing.split('\n').filter(ref => baseRefs(base).includes(ref));

// Background summaries feed prompts and stay small. A person reviewing a
// workspace reads the whole patch, bounded only by what one Git call can return.
const previewLimit = 80_000;
const reviewBuffer = 256 * 1024 * 1024;
const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--numstat', '-z'];

function diffStat(files: GitChangedFile[]) {
  const added = files.reduce((sum, file) => sum + file.additions, 0);
  const deleted = files.reduce((sum, file) => sum + file.deletions, 0);
  if (!files.length) return 'Clean';
  if (added > 0 || deleted > 0) return '+' + added + ' -' + deleted;
  return files.length + (files.length === 1 ? ' file' : ' files');
}

// Never stage a file to obtain its preview. An undefined result means the
// path has no contents to show; "missing" means its preview could not be read.
async function untrackedPreview(repo: string, file: string) {
  try {
    if (detectCredentialBlockReason(repo, file)) return;
    const stat = await fs.promises.lstat(path.join(repo, file));
    if (!stat.isFile()) return;

    // --no-index reports differences with exit status 1. Prefix a dash so
    // a file named "-" is read from disk instead of standard input.
    const result: { code?: unknown; stdout?: string } = await promisify(execFile)('git',
      [...GIT_SAFE_ARGS, ...diffArgs, '--no-index', '--patch', '--', '/dev/null', file === '-' ? './-' : file],
      { cwd: repo, env: gitEnv(), encoding: 'utf8', maxBuffer: reviewBuffer }).catch(error => error);
    if (result.code !== 1 || !result.stdout) return 'missing';
    const boundary = result.stdout.indexOf('\0\0');
    const statLine = /^(\d+|-)\t/.exec(result.stdout);
    if (boundary < 0 || !statLine) return 'missing';
    return {
      additions: Number(statLine[1]) || 0,
      binary: statLine[1] === '-',
      patch: result.stdout.slice(boundary + 2),
    };
  } catch {
    // A file can disappear between status and preview.
    return 'missing';
  }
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

  public installPreview(repo: string): { install?: string; lockfile?: string; warning?: string } {
    // Inspect the committed tree, including for pinned pipeline checkouts. Ignore
    // untracked, staged-only and symlinked lockfiles.
    const commands: Record<string, string> = {
      'npm-shrinkwrap.json': 'npm ci',
      'package-lock.json': 'npm ci',
      'pnpm-lock.yaml': 'pnpm install --frozen-lockfile',
      'yarn.lock': 'yarn install --frozen-lockfile',
      'bun.lock': 'bun install --frozen-lockfile',
      'bun.lockb': 'bun install --frozen-lockfile',
    };
    try {
      const entries = gitOutput(repo, ['ls-tree', '-z', 'HEAD', '--', ...Object.keys(commands)]);
      const files = entries.split('\0').filter(line => /^100[0-7]{3} blob /.test(line)).map(line => line.split('\t')[1]);
      if (!files.length) return { warning: 'No supported lockfile committed at the repository root.' };
      if (new Set(files.map(file => commands[file])).size !== 1)
        return { warning: 'Multiple package managers detected. Specify the install command below.' };
      const lockfile = files[0];
      const install = lockfile === 'yarn.lock' && runGit(repo, ['ls-tree', 'HEAD', '--', '.yarnrc.yml'])
        ? 'yarn install --immutable' : commands[lockfile];
      return { lockfile, install };
    } catch {
      return { warning: 'Cannot read the committed tree. Check the repository and its first commit.' };
    }
  }

  public provisionWorktreeAtCommit(
    repoInputPath: string,
    slug: string,
    baseCommit?: string,
    prefix = 'rodeo/pipeline'
  ): { repoPath: string; worktreePath: string; branchName: string; baseBranch: string; baseCommit?: string; isolated: boolean } {
    const repoRoot = this.getRepoRoot(path.resolve(repoInputPath));
    const pinnedCommit = baseCommit || this.getHeadCommit(repoRoot);
    if (!pinnedCommit || !/^[a-f0-9]{40,64}$/.test(pinnedCommit))
      throw Object.assign(Error('An isolated worktree requires a Git repository with a commit. No agent started.'), { statusCode: 400 });
    const baseBranch = this.getCurrentBranch(repoRoot);
    const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'task';
    const name = cleanSlug + '-' + crypto.randomUUID().slice(0, 8);
    const branchName = prefix + '/' + name;
    const parent = path.join(WORKTREES_ROOT, path.basename(repoRoot));
    const worktreePath = path.join(parent, name);
    try {
      fs.mkdirSync(parent, { recursive: true });
      if (!fs.lstatSync(parent).isDirectory() || !fs.lstatSync(WORKTREES_ROOT).isDirectory())
        throw Error('Unsafe worktree directory');
      runGit(repoRoot, ['worktree', 'add', '-b', branchName, worktreePath, pinnedCommit]);
      return { repoPath: repoRoot, worktreePath, branchName, baseBranch, baseCommit: pinnedCommit, isolated: true };
    } catch {
      throw Object.assign(Error('Could not create an isolated Git worktree. Check Git permissions and disk space. No agent started.'), { statusCode: 409 });
    }
  }

  // Resolve once per new task (or pipeline). Never pull into the user's checkout.
  public async freshWorktreeBase(repo: string) {
    if (!this.isGitRepo(repo) || !runGit(repo, ['remote']).split('\n').includes('origin')) {
      return { baseBranch: this.getCurrentBranch(repo), baseCommit: this.getHeadCommit(repo) };
    }
    const remoteGit = (args: string[]) => promisify(execFile)('git', [...GIT_SAFE_ARGS, ...args], {
      cwd: repo, env: { ...gitEnv(), GIT_TERMINAL_PROMPT: '0' }, timeout: 15_000, encoding: 'utf8',
    });
    try {
      const { stdout } = await remoteGit(['ls-remote', '--symref', 'origin', 'HEAD']);
      const detectedBaseBranch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(stdout)?.[1] || 'main';
      const ref = 'refs/remotes/origin/' + detectedBaseBranch;
      await remoteGit(['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
        'origin', '+refs/heads/' + detectedBaseBranch + ':' + ref]);
      return { baseBranch: detectedBaseBranch, baseCommit: runGit(repo, ['rev-parse', '--verify', ref + '^{commit}']) };
    } catch {
      throw Object.assign(Error('Cannot refresh the default branch from origin. Check connectivity and Git access. No worktree created.'), { statusCode: 409 });
    }
  }

  public async provisionWorktree(repoInputPath: string, slug: string, prefix = 'rodeo/swarm') {
    const base = await this.freshWorktreeBase(repoInputPath);
    return { ...this.provisionWorktreeAtCommit(repoInputPath, slug, base.baseCommit, prefix), ...base };
  }

  // Check both the recorded location and Git's registration before running a
  // recipe again or removing anything. A folder with a matching name is insufficient.
  public verifyWorktree(repo: string, dir: string, branch?: string): string | undefined {
    return this.checkRegistration(repo, dir, branch, true);
  }

  private checkRegistration(repo: string, dir: string, branch: string | undefined, requireBranch: boolean): string | undefined {
    try {
      const root = fs.realpathSync(WORKTREES_ROOT);
      const wt = fs.realpathSync(dir);
      const relative = path.relative(WORKTREES_ROOT, dir);
      if (!fs.lstatSync(WORKTREES_ROOT).isDirectory() || !wt.startsWith(root + path.sep) ||
          wt !== path.join(root, relative) || wt === fs.realpathSync(repo) ||
          !fs.lstatSync(path.join(wt, '.git')).isFile() || !branch?.startsWith('rodeo/'))
        return 'Not an isolated Rodeo worktree.';
      const record = gitOutput(repo, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')
        .map(entry => entry.split('\0')).find(lines => lines[0] === 'worktree ' + wt);
      if (!record || runGit(wt, ['rev-parse', '--show-toplevel']) !== wt ||
          runGit(wt, ['rev-parse', '--path-format=absolute', '--git-common-dir']) !==
            runGit(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
        return 'The worktree registration or branch has changed.';
      if (record.some(line => /^locked( |$)/.test(line))) return 'Git has locked this worktree.';
      if (requireBranch && (!record.includes('branch refs/heads/' + branch) ||
          runGit(wt, ['symbolic-ref', 'HEAD']) !== 'refs/heads/' + branch))
        return 'The worktree registration or branch has changed.';
    } catch {
      return 'The isolated worktree is missing or cannot be verified.';
    }
  }

  // Only session boundaries may recover a checkout. Merge and cleanup stay strict.
  public async restoreMergedBranch(repo: string, dir: string, branch: string, stopped: () => boolean) {
    const reason = this.verifyWorktree(repo, dir, branch);
    if (!reason || stopped() || this.checkRegistration(repo, dir, branch, false)) return reason;
    const ref = 'refs/heads/' + branch;
    const git = (...args: string[]) => runGit(dir, args);
    try {
      const head = git('rev-parse', '--verify', 'HEAD');
      const old = git('show-ref', '--verify', '--hash', ref);
      const current = git('branch', '--show-current');
      if (current.startsWith('rodeo/')) return reason;
      // A new feature branch can hold a draft before its first commit. If both
      // tips match, a normal switch preserves the index and all working files.
      if (old !== head) {
        if (!git('remote').split('\n').includes('origin')) return reason;
        git('merge-base', '--is-ancestor', old, head);
        const { baseCommit } = await this.freshWorktreeBase(repo);
        if (!baseCommit || stopped() || this.checkRegistration(repo, dir, branch, false)) return reason;
        git('merge-base', '--is-ancestor', head, baseCommit);
      }
      if (git('rev-parse', 'HEAD') !== head || git('branch', '--show-current') !== current ||
          git('show-ref', '--verify', '--hash', ref) !== old ||
          git('for-each-ref', '--format=%(worktreepath)', ref))
        return 'Worktree changed or the managed branch is in use. Restore ' + branch + ' before continuing.';
      const operations = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START',
        'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock'];
      const gitDir = git('rev-parse', '--absolute-git-dir');
      if (operations.some(name => fs.existsSync(path.join(gitDir, name))))
        return 'Finish the Git operation before restoring ' + branch + '.';
      if (old !== head) {
        if (git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'))
          return 'Worktree has pending edits. Restore ' + branch + ' before continuing.';
        git('update-ref', '--no-deref', '-m', 'Rodeo: restore merged session branch', ref, head, old);
      }
      git('switch', '--no-guess', '--no-recurse-submodules', '--', branch);
      return this.verifyWorktree(repo, dir, branch);
    } catch {
      return 'Cannot safely restore ' + branch + '. Check the branch and its merge into origin before continuing.';
    }
  }

  public getDiffSummary(targetPath: string, baseBranch = 'main', expandUntracked = false): GitDiffSummary {
    return this.diffSummary(targetPath, baseBranch, expandUntracked, previewLimit);
  }

  public async getDiffSummaryAsync(targetPath: string, baseBranch = 'main', expandUntracked = false): Promise<GitDiffSummary> {
    return this.diffSummaryAsync(targetPath, baseBranch, expandUntracked, previewLimit);
  }

  // The diff a person reviews: the whole patch, and the contents of untracked files.
  public async getReviewDiff(targetPath: string, baseBranch = 'main'): Promise<GitDiffSummary> {
    const summary = await this.diffSummaryAsync(targetPath, baseBranch, true, Infinity, reviewBuffer);
    // Without the full tracked patch, later patches cannot be matched to their files.
    if (!summary.isGitRepo || summary.error || summary.truncated) return summary;
    try {
      const repo = this.getRepoRoot(targetPath);
      const untracked = summary.files.filter(file => file.status === '??' && file.patchIndex == null);
      let patchIndex = summary.files.filter(file => file.patchIndex != null).length;
      // Git runs once per file. Small batches keep a large new directory from starving the host.
      for (let start = 0; start < untracked.length; start += 8) {
        const batch = untracked.slice(start, start + 8);
        const previews = await Promise.all(batch.map(file => untrackedPreview(repo, file.path)));
        previews.forEach((preview, i) => {
          if (!preview) return;
          if (preview === 'missing') {
            summary.truncated = true;
            return;
          }
          Object.assign(batch[i], { binary: preview.binary, additions: preview.additions, patchIndex: patchIndex++ });
          summary.rawDiff += preview.patch;
        });
      }
      return { ...summary, diffStat: diffStat(summary.files) };
    } catch {
      return { ...summary, diffStat: 'Unavailable', rawDiff: '', error: 'Git could not load the workspace diff.' };
    }
  }

  private diffSummary(targetPath: string, baseBranch: string, expandUntracked: boolean, limit: number, maxBuffer?: number): GitDiffSummary {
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
      const status = gitOutput(repo, ['status', '--porcelain=v1', '-z', ...(expandUntracked ? ['--untracked-files=all'] : [])], maxBuffer).split('\0');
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
            // Compare with where the checkout left its base, since the base moves on afterwards.
            const tips = baseTips(baseBranch, runGit(repo, baseTipArgs(baseBranch)));
            ref = tips.length
              ? runGit(repo, ['merge-base', 'HEAD', ...tips])
              : runGit(repo, ['rev-parse', '--verify', '--end-of-options', baseBranch + '^{commit}']);
          } catch {
            // A checkout may use master or another default branch.
          }
        }
      }

      // Request stats and patch in one snapshot. Their order ties each patch to
      // an exact path without parsing ambiguous or escaped "diff --git" headers.
      let output: string;
      let truncated = false;
      try {
        output = gitOutput(repo, [...diffArgs, '--patch', ref, '--'], maxBuffer);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOBUFS') throw error;
        output = gitOutput(repo, [...diffArgs, ref, '--'], maxBuffer);
        truncated = true;
      }
      const boundary = output.indexOf('\0\0');
      const stats = (boundary < 0 ? output : output.slice(0, boundary)).split('\0');
      const patch = boundary < 0 ? '' : output.slice(boundary + 2);
      const rawDiff = patch.slice(0, limit);
      truncated ||= rawDiff.length < patch.length;
      let patchIndex = 0;
      for (let i = 0; i < stats.length && stats[i]; i++) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(stats[i]);
        if (!match) throw new Error('Invalid Git statistics');
        // A rename or copy is followed by two separate NUL-delimited paths.
        const oldPath = match[3] ? undefined : stats[++i];
        const file = match[3] || stats[++i];
        const entry = changed.get(file);
        changed.set(file, {
          path: file,
          oldPath: oldPath || entry?.oldPath,
          status: entry?.status || (oldPath ? 'R' : 'M'),
          additions: Number(match[1]) || 0, deletions: Number(match[2]) || 0, patchIndex: patchIndex++,
          binary: match[1] === '-',
        });
      }

      const files = [...changed.values()];
      return { ...result, diffStat: diffStat(files), files, rawDiff, truncated };
    } catch {
      return { ...result, diffStat: 'Unavailable', files: [...changed.values()], rawDiff: '',
        error: 'Git could not load the workspace diff.' };
    }
  }

  private async diffSummaryAsync(targetPath: string, baseBranch: string, expandUntracked: boolean, limit: number, maxBuffer?: number): Promise<GitDiffSummary> {
    if (!fs.existsSync(targetPath)) {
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
    let repo: string;
    try {
      const inside = await runGitAsync(targetPath, ['rev-parse', '--is-inside-work-tree']);
      if (inside !== 'true') throw new Error('not-git');
      repo = (await runGitAsync(targetPath, ['rev-parse', '--show-toplevel'])) || targetPath;
    } catch {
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

    const branch = await runGitAsync(targetPath, ['symbolic-ref', '--short', 'HEAD']).catch(() => 'HEAD') || 'HEAD';
    const changed = new Map<string, GitChangedFile>();
    const result = { repoPath: targetPath, branch, baseBranch, isGitRepo: true };
    try {
      const status = (await gitOutputAsync(repo, ['status', '--porcelain=v1', '-z', ...(expandUntracked ? ['--untracked-files=all'] : [])], maxBuffer)).split('\0');
      for (let i = 0; i < status.length && status[i]; i++) {
        const code = status[i].slice(0, 2).trim();
        const file = status[i].slice(3);
        const oldPath = /[RC]/.test(code) ? status[++i] : undefined;
        changed.set(file, { status: code, path: file, oldPath, additions: 0, deletions: 0 });
      }

      let ref = '--cached';
      const hasHead = await runGitAsync(repo, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false);
      if (hasHead) {
        ref = 'HEAD';
        if (baseBranch && baseBranch !== branch) {
          try {
            const tips = baseTips(baseBranch, await runGitAsync(repo, baseTipArgs(baseBranch)));
            ref = tips.length
              ? await runGitAsync(repo, ['merge-base', 'HEAD', ...tips])
              : await runGitAsync(repo, ['rev-parse', '--verify', '--end-of-options', baseBranch + '^{commit}']);
          } catch {
            // A checkout may use master or another default branch.
          }
        }
      }

      let output: string;
      let truncated = false;
      try {
        output = await gitOutputAsync(repo, [...diffArgs, '--patch', ref, '--'], maxBuffer);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOBUFS') throw error;
        output = await gitOutputAsync(repo, [...diffArgs, ref, '--'], maxBuffer);
        truncated = true;
      }
      const boundary = output.indexOf('\0\0');
      const stats = (boundary < 0 ? output : output.slice(0, boundary)).split('\0');
      const patch = boundary < 0 ? '' : output.slice(boundary + 2);
      const rawDiff = patch.slice(0, limit);
      truncated ||= rawDiff.length < patch.length;
      let patchIndex = 0;
      for (let i = 0; i < stats.length && stats[i]; i++) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(stats[i]);
        if (!match) throw new Error('Invalid Git statistics');
        const oldPath = match[3] ? undefined : stats[++i];
        const file = match[3] || stats[++i];
        const entry = changed.get(file);
        changed.set(file, {
          path: file,
          oldPath: oldPath || entry?.oldPath,
          status: entry?.status || (oldPath ? 'R' : 'M'),
          additions: Number(match[1]) || 0, deletions: Number(match[2]) || 0, patchIndex: patchIndex++,
          binary: match[1] === '-',
        });
      }

      const files = [...changed.values()];
      return { ...result, diffStat: diffStat(files), files, rawDiff, truncated };
    } catch {
      return { ...result, diffStat: 'Unavailable', files: [...changed.values()], rawDiff: '',
        error: 'Git could not load the workspace diff.' };
    }
  }

  private assertNoOversizedDirtyFiles(worktreePath: string, maxBytes = 100 * 1024 * 1024) {
    const raw = gitOutput(worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    if (!raw) return;
    const entries = raw.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const rel = entry.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') i++;
      if (xy.includes('D')) continue;
      const st = fs.lstatSync(path.join(worktreePath, rel), { throwIfNoEntry: false });
      if (st?.isFile() && st.size > maxBytes) {
        const mib = (st.size / (1024 * 1024)).toFixed(1);
        throw Error(
          `Refusing to stage oversized file "${rel}" (${mib} MiB > 100 MiB limit) into Git objects. Remove or gitignore it first.`
        );
      }
    }
  }

  // Commit a finished task's files so later tasks can branch from them. The
  // caller must stop on failure, since the base commit would lack this work.
  public snapshotWorktree(worktreePath: string, message: string): string {
    if (runGit(worktreePath, ['status', '--porcelain', '--untracked-files=all'])) {
      this.assertNoOversizedDirtyFiles(worktreePath);
      runGit(worktreePath, ['add', '-A']);
      runGit(worktreePath, ['commit', '-m', message]);
    }
    return runGit(worktreePath, ['rev-parse', '--verify', 'HEAD']);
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
    // Never commit in, or merge from, a path the client names unless Git
    // registers it as this repository's Rodeo worktree on that branch.
    const reason = this.verifyWorktree(repoPath, worktreePath, branchName);
    if (reason) return { ok: false, message: reason };
    // HEAD recorded at launch can refer to a different branch by merge time.
    if (typeof baseBranch !== 'string' || !baseBranch || baseBranch === 'HEAD' || baseBranch.startsWith('-'))
      return { ok: false, message: 'Merge requires a named local base branch.' };
    try {
      runGit(repoPath, ['show-ref', '--verify', '--quiet', 'refs/heads/' + baseBranch]);
    } catch {
      return { ok: false, message: 'Could not verify the local base branch.' };
    }
    try {
      this.snapshotWorktree(worktreePath, commitTitle);
      const rootDirty = runGit(repoPath, ['status', '--porcelain', '--untracked-files=all']);
      if (rootDirty) {
        return {
          ok: false,
          message: `Committed changes on branch ${branchName}, but main repo (${repoPath}) has uncommitted edits. Commit or stash there before merging.`,
        };
      }
      const currentRootBranch = this.getCurrentBranch(repoPath);
      let switchedBranch = false;
      if (currentRootBranch !== baseBranch) {
        runGit(repoPath, ['switch', '--no-guess', '--', baseBranch]);
        switchedBranch = true;
      }
      if (runGit(repoPath, ['symbolic-ref', 'HEAD']) !== 'refs/heads/' + baseBranch) {
        if (switchedBranch && currentRootBranch && currentRootBranch !== 'HEAD') {
          try { runGit(repoPath, ['switch', '--no-guess', '--', currentRootBranch]); } catch { /* ignore */ }
        }
        return { ok: false, message: 'The checked out branch does not match the requested base branch.' };
      }
      try {
        runGit(repoPath, ['merge', '--no-ff', '-m', `Merge ${branchName}: ${commitTitle}`, '--', branchName]);
      } catch (mergeErr) {
        try { runGit(repoPath, ['merge', '--abort']); } catch { /* no active merge state */ }
        if (switchedBranch && currentRootBranch && currentRootBranch !== 'HEAD') {
          try { runGit(repoPath, ['switch', '--no-guess', '--', currentRootBranch]); } catch { /* ignore */ }
        }
        throw mergeErr;
      }
      return { ok: true, message: `Merged ${branchName} into ${baseBranch}!` };
    } catch (err: any) {
      return { ok: false, message: err?.message || 'Git merge failed' };
    }
  }

  public pruneMissingWorktree(repoPath: string, worktreePath: string): string | undefined {
    if (worktreePath === repoPath || fs.existsSync(worktreePath)) return 'Worktree directory still exists.';
    try {
      const list = gitOutput(repoPath, ['worktree', 'list', '--porcelain', '-z']);
      const record = list.split('\0\0').filter(Boolean)
        .map(entry => entry.split('\0')).find(lines => lines[0] === 'worktree ' + worktreePath);
      if (record?.some(line => /^locked( |$)/.test(line))) return 'Git has locked this worktree.';
      if (!record) return undefined;
      // Git can unregister an absent worktree by path. Pruning would affect every checkout.
      runGit(repoPath, ['worktree', 'remove', '--', worktreePath]);
      return undefined;
    } catch {
      return 'Git could not prune the missing worktree registration.';
    }
  }

  public removeFinishedWorktree(params: {
    worktreePath: string; repoPath: string; branchName?: string; baseBranch: string;
  }): string | undefined {
    const { repoPath, worktreePath, branchName, baseBranch } = params;
    const reason = this.verifyWorktree(repoPath, worktreePath, branchName);
    if (reason) return reason;
    try {
      // Git status alone may hide edits to assume-unchanged or skip-worktree paths.
      const tracked = gitOutput(worktreePath, ['ls-files', '-v', '-z']);
      if (/(^|\0)[a-zS] /.test(tracked)) return 'Git is configured to hide changes to tracked files.';
      const status = gitOutput(worktreePath, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none']);
      if (status) return 'Uncommitted changes or untracked files.';
      const ignored = gitOutput(worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
      if (ignored.split('\0').some(file => file && !/(^|\/)node_modules\/$/.test(file)))
        return 'Ignored files outside node_modules may contain local changes.';
      if (typeof baseBranch !== 'string' || !baseBranch || baseBranch === 'HEAD' || baseBranch === branchName) return 'Cannot verify the base branch.';
      const base = runGit(repoPath, ['rev-parse', '--verify', '--end-of-options', 'refs/heads/' + baseBranch + '^{commit}']);
      if (runGit(worktreePath, ['merge-base', 'HEAD', base]) !== runGit(worktreePath, ['rev-parse', 'HEAD']))
        return 'Unmerged commits on ' + branchName + ' relative to ' + baseBranch + '.';
      // Let Git independently reject a newly dirty or locked checkout. Keep the branch.
      runGit(repoPath, ['worktree', 'remove', '--', worktreePath]);
    } catch {
      return 'Git could not verify or remove this worktree safely.';
    }
  }

  // Only the separate, explicit permanent-delete action in Problem Trash
  // discards a prototype and its branch.
  public cleanupIsolatedWorktree(params: {
    worktreePath: string; repoPath: string; branchName?: string; baseBranch?: string; force?: boolean;
  }): boolean {
    const { repoPath, worktreePath, branchName } = params;
    if (!params.force || !branchName?.startsWith('rodeo/problem/'))
      return !this.removeFinishedWorktree({ ...params, baseBranch: params.baseBranch || this.getCurrentBranch(repoPath) });
    if (this.verifyWorktree(repoPath, worktreePath, branchName)) return false;
    try {
      runGit(repoPath, ['worktree', 'remove', '--force', '--', worktreePath]);
      runGit(repoPath, ['branch', '-D', '--', branchName]);
      return true;
    } catch {
      return false;
    }
  }
}
