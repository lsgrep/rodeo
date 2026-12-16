import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Project, ProjectIcon, ProjectSuggestion } from '@rodeo/protocol';
import { resolveImmediateProjectIcon } from './projectIcons.js';

export const minSuggestionSessions = 2;

// Find the main repository for a folder. A linked worktree has a `.git` file that points into the main repository.
export function repoRootFor(dir: string, cache = new Map<string, string | null>()): string | null {
  const start = path.resolve(dir);
  if (cache.has(start)) return cache.get(start)!;
  let root: string | null = null;
  for (let current = start; ; current = path.dirname(current)) {
    const dotGit = path.join(current, '.git');
    if (existsSync(dotGit)) {
      root = current;
      if (statSync(dotGit).isFile()) {
        const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
        const marker = gitdir && path.resolve(current, gitdir).split(`${path.sep}.git${path.sep}worktrees${path.sep}`);
        if (marker && marker.length === 2) root = marker[0];
      }
      break;
    }
    if (path.dirname(current) === current) break;
  }
  cache.set(start, root);
  return root;
}

export function githubRemoteFor(root: string) {
  try {
    const config = readFileSync(path.join(root, '.git', 'config'), 'utf8');
    const origin = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(config)?.[1];
    return origin && /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin)?.[1];
  } catch {
    return undefined;
  }
}

function inside(child: string, parent: string) {
  return child === parent || child.startsWith(parent + path.sep);
}

export function isCovered(root: string, projects: Project[]) {
  return projects.some(p => p.repos.some(repo => {
    const resolved = path.resolve(repo);
    return inside(root, resolved) || inside(resolved, root);
  }));
}

// Group past sessions by git repository and suggest each repository that has no project yet.
const suggestionIconCache = new Map<string, ProjectIcon>();

export function suggestProjects(
  sessions: { cwd: string; worktreePath?: string; updatedAt: string }[],
  projects: Project[],
  dismissed: Set<string>,
  cache = new Map<string, string | null>(),
): ProjectSuggestion[] {
  const groups = new Map<string, { sessionCount: number; lastActiveAt: string }>();
  for (const s of sessions) {
    const root = repoRootFor(s.worktreePath || s.cwd, cache);
    if (!root || dismissed.has(root) || isCovered(root, projects)) continue;
    const group = groups.get(root) ?? { sessionCount: 0, lastActiveAt: s.updatedAt };
    group.sessionCount += 1;
    if (s.updatedAt > group.lastActiveAt) group.lastActiveAt = s.updatedAt;
    groups.set(root, group);
  }
  const usedColors = new Set<string>(
    projects.flatMap(p => (p.icon?.kind === 'vector' ? [p.icon.color.toLowerCase()] : []))
  );
  return [...groups]
    .filter(([, g]) => g.sessionCount >= minSuggestionSessions)
    .map(([repoPath, g]) => {
      const name = path.basename(repoPath);
      let icon = suggestionIconCache.get(repoPath);
      if (!icon) {
        icon = resolveImmediateProjectIcon(name, [repoPath], usedColors);
        suggestionIconCache.set(repoPath, icon);
      }
      return {
        repoPath,
        name,
        githubRemote: githubRemoteFor(repoPath) || undefined,
        icon,
        ...g,
      };
    })
    .sort((a, b) => b.sessionCount - a.sessionCount || b.lastActiveAt.localeCompare(a.lastActiveAt));
}
