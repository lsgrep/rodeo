import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import { promisify } from 'node:util';
import type { SoloSession } from '@rodeo/protocol';
import { WORKTREES_ROOT, type RodeoDb } from '../db/database.js';
import { GIT_SAFE_ARGS, baseTipArgs, baseTips, gitEnv } from './gitService.js';

const exec = promisify(execFile);
const TTL_MS = 15_000;
const CONCURRENCY = 8;
// Cost follows distinct worktrees, not sessions, so older sessions can be included.
const SESSION_LIMIT = 5000;

// Carries what a client needs to list the session even when it is older than the snapshot window.
export interface ChangedSession extends Pick<SoloSession, 'id' | 'title' | 'provider' | 'updatedAt'> {
  /** Files Git reports as modified, staged, or untracked. */
  uncommitted: number;
  /** Commits on the session branch that neither the local base branch nor origin's copy holds. */
  unmerged: number;
}

async function git(cwd: string, args: string[]) {
  const { stdout } = await exec('git', [...GIT_SAFE_ARGS, ...args], { cwd, env: gitEnv(), maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

async function worktreeChanges(path: string, base: string): Promise<Pick<ChangedSession, 'uncommitted' | 'unmerged'> | undefined> {
  if (!existsSync(path)) return;
  try {
    const status = (await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])).split('\0');
    let uncommitted = 0;
    for (let i = 0; i < status.length && status[i]; i++) {
      uncommitted++;
      if (/[RC]/.test(status[i].slice(0, 2))) i++; // Renames and copies add the old path as a second entry.
    }
    // A repository without the base branch cannot be compared. Its uncommitted files still count.
    const tips = baseTips(base, await git(path, baseTipArgs(base)).catch(() => ''));
    const ahead = tips.length ? await git(path, ['rev-list', '--count', 'HEAD', '--not', ...tips]).catch(() => '0') : '0';
    return { uncommitted, unmerged: Number(ahead.trim()) || 0 };
  } catch {
    return;
  }
}

async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Sessions whose isolated worktree still holds work that is not on its base branch.
 * Scans run in the background and are cached briefly because each one runs Git in every worktree.
 */
export class SessionChanges {
  private cached?: { at: number; result: Promise<ChangedSession[]> };

  constructor(private db: Pick<RodeoDb, 'listSolos' | 'worktrees'>) {}

  list(): Promise<ChangedSession[]> {
    if (!this.cached || Date.now() - this.cached.at > TTL_MS) {
      this.cached = { at: Date.now(), result: this.scan() };
    }
    return this.cached.result;
  }

  clear() {
    this.cached = undefined;
  }

  private async scan(): Promise<ChangedSession[]> {
    // Several sessions can share a worktree. The newest one represents it.
    const latest = new Map<string, SoloSession>();
    for (const solo of this.db.listSolos(SESSION_LIMIT)) {
      const path = solo.worktreePath;
      if (!path || solo.isInternalSubrun || !path.startsWith(WORKTREES_ROOT + sep) || latest.has(path)) continue;
      latest.set(path, solo);
    }
    const solos = [...latest.values()];
    const changes = await mapLimit(solos, CONCURRENCY, solo =>
      worktreeChanges(solo.worktreePath!, this.db.worktrees.get(solo.worktreePath!)?.baseBranch || 'main')
    );
    return solos.flatMap((solo, i) => {
      const found = changes[i];
      if (!found || !(found.uncommitted || found.unmerged)) return [];
      return [{ id: solo.id, title: solo.title, provider: solo.provider, updatedAt: solo.updatedAt, ...found }];
    });
  }
}
