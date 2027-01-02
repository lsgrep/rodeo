import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectDefaults, projectIdForName } from '../services/projectRegistration.js';
import { githubSlug } from '../services/projectVcs.js';
import type { LearnedRule, Project, Routine } from '@rodeo/protocol';

const HOME = os.homedir();
const USER_SEEDS_PATH =
  process.env.RODEO_SEEDS_PATH || path.join(process.env.RODEO_DATA_DIR || path.join(HOME, '.rodeo'), 'seeds.json');

export interface UserSeedsFile {
  workspaceRoots?: string[];
  learnedRules?: LearnedRule[];
  routines?: Partial<Routine>[];
}

function expandHome(p: string): string {
  if (p.startsWith('~/')) return path.join(HOME, p.slice(2));
  return p;
}

export function loadUserSeedsFile(): UserSeedsFile | null {
  try {
    if (!fs.existsSync(USER_SEEDS_PATH)) return null;
    const raw = fs.readFileSync(USER_SEEDS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as UserSeedsFile;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function detectGithubRemoteSlug(repoDir: string): string | undefined {
  if (!fs.existsSync(repoDir)) return undefined;
  try {
    const raw = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return githubSlug(raw);
  } catch {
    return undefined;
  }
}

function readPackageScripts(repoDir: string): Set<string> {
  try {
    const pkgPath = path.join(repoDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return new Set();
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return new Set(Object.keys(pkg?.scripts || {}));
  } catch {
    return new Set();
  }
}

export function discoverLocalGitRepos(
  defaultRepo?: string
): { name: string; fullPath: string }[] {
  const seen = new Set<string>();
  const repos: { name: string; fullPath: string }[] = [];

  const addRepo = (dir: string) => {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    repos.push({ name: path.basename(resolved), fullPath: resolved });
  };

  const candidateRoots = new Set<string>();
  const envRoots = (process.env.RODEO_WORKSPACE_ROOTS || '')
    .split(/[:,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const r of envRoots) candidateRoots.add(expandHome(r));

  const seeds = loadUserSeedsFile();
  if (Array.isArray(seeds?.workspaceRoots)) {
    for (const r of seeds.workspaceRoots) {
      if (typeof r === 'string' && r.trim()) {
        candidateRoots.add(expandHome(r.trim()));
      }
    }
  }

  const defaultCodeDir = path.join(HOME, 'code');
  if (fs.existsSync(defaultCodeDir)) {
    candidateRoots.add(defaultCodeDir);
  }

  for (const root of candidateRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      if (fs.existsSync(path.join(root, '.git'))) {
        addRepo(root);
        continue;
      }
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const level1 = path.join(root, entry.name);
        if (fs.existsSync(path.join(level1, '.git'))) {
          addRepo(level1);
          continue;
        }
        try {
          for (const sub of fs.readdirSync(level1, { withFileTypes: true })) {
            if (!sub.isDirectory() || sub.name.startsWith('.')) continue;
            const level2 = path.join(level1, sub.name);
            if (fs.existsSync(path.join(level2, '.git'))) {
              addRepo(level2);
            }
            try {
              for (const sub2 of fs.readdirSync(level2, { withFileTypes: true })) {
                if (!sub2.isDirectory() || sub2.name.startsWith('.')) continue;
                const level3 = path.join(level2, sub2.name);
                if (fs.existsSync(path.join(level3, '.git'))) {
                  addRepo(level3);
                }
              }
            } catch {
              // ignore
            }
          }
        } catch {
          // ignore unreadable subdirectories
        }
      }
    } catch {
      // ignore unreadable roots
    }
  }

  if (defaultRepo && fs.existsSync(defaultRepo)) {
    addRepo(defaultRepo);
  }

  return repos;
}

export function workspaceProject(directory: string): Project {
  const primaryRepo = path.resolve(directory);
  const name = path.basename(primaryRepo) || primaryRepo;
  const now = new Date().toISOString();
  const project = projectDefaults(name, primaryRepo);
  const scripts = readPackageScripts(primaryRepo);
  const task = scripts.has('deploy') ? 'deploy' : scripts.has('build') ? 'build' : undefined;
  const shipCommands: Project['shipCommands'] = [...project.shipCommands];
  if (task) {
    shipCommands.push({
      id: task,
      label: task === 'deploy' ? 'Deploy' : 'Build',
      icon: task === 'deploy' ? 'deploy' : 'routine',
      kind: 'shell',
      command: 'npm run ' + task,
      cwd: primaryRepo,
      requireCleanTree: task === 'deploy',
    });
  }
  return {
    ...project,
    id: projectIdForName(name),
    githubRemote: detectGithubRemoteSlug(primaryRepo),
    ciStatus: 'Not checked',
    dataSources: [],
    shipCommands,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildDefaultProjects(fallbackRepo: string): Project[] {
  return [workspaceProject(fallbackRepo)];
}

// A new install starts without routines unless the owner's seed file lists some.
export function buildDefaultRoutines([project]: Project[]): Routine[] {
  const now = new Date().toISOString();
  return (loadUserSeedsFile()?.routines ?? []).map(routine => ({
    projectId: project.id, targetRepo: project.primaryRepo, createdAt: now, updatedAt: now, ...routine,
  }) as Routine);
}

export function buildDefaultLearnedRules(fallbackRepo: string): LearnedRule[] {
  return (loadUserSeedsFile()?.learnedRules ?? []).map(rule => ({ ...rule, targetRepo: rule.targetRepo || fallbackRepo }));
}
