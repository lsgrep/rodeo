import fs from 'node:fs';
import path from 'node:path';
import { WORKTREES_ROOT, type RodeoDb } from '../db/database.js';

export const ruleTargets = new Set(['CLAUDE.md', 'AGENTS.md', '.gemini/rules/rodeo-learned.md']);

export function workspaceRoot(db: RodeoDb, input: string, allowWorktree = false): string | undefined {
  try {
    if (typeof input !== 'string' || !path.isAbsolute(input)) return;
    const root = fs.realpathSync(input);
    if (root === path.parse(root).root || !fs.statSync(root).isDirectory()) return;
    const registered = [db.defaultRepoPath, ...db.listProjects(false).flatMap(p => [p.primaryRepo, ...p.repos])];
    if (registered.some(dir => {
      try { return fs.realpathSync(dir) === root; } catch { return false; }
    })) return root;
    if (allowWorktree && root.startsWith(fs.realpathSync(WORKTREES_ROOT) + path.sep)) return root;
  } catch { /* Missing or inaccessible directory. */ }
  return undefined;
}

export function rulePath(root: string, target: string) {
  if (!ruleTargets.has(target)) throw Error('Unsupported rule target');
  let dir = root;
  for (const part of target.split('/').slice(0, -1)) {
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) throw Error('Unsafe rule directory');
  }
  const file = path.join(root, target);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Unsafe rule file');
  return file;
}
