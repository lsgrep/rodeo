import { projectDefaults, projectIdForName } from '../services/projectRegistration.js';
import { dataDirectory } from '../runtime/paths.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  compileRsiBlueprint,
  type LearnedRule,
  type Playbook,
  type Project,
  type Routine,
  type RsiBlueprint,
  type RsiLoop,
} from '@rodeo/protocol';

const HOME = os.homedir();
const USER_SEEDS_PATH =
  process.env.RODEO_SEEDS_PATH || path.join(dataDirectory(), 'seeds.json');

export interface UserSeedsFile {
  workspaceRoots?: string[];
  playbooks?: Playbook[];
  rsiLoops?: RsiLoop[];
  learnedRules?: LearnedRule[];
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
    const m = raw.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
    return m ? m[1] : undefined;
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
    shipCommands,
    createdAt: now,
    updatedAt: now,
  };
}

export function convertRsiLoopToRoutine(
  loop: RsiLoop,
  projectId: string
): Routine {
  const now = new Date().toISOString();
  const cleanTitle = loop.title.replace(/\s+RSI$/i, '').trim();
  const routineId = `rt-${loop.id.replace(/^rsi-/, '')}`;

  // Clean any legacy glab references in promotionGate
  const cleanedBlueprint: RsiBlueprint = {
    ...loop.blueprint,
    promotionGate: (loop.blueprint.promotionGate || '').replace(
      /glab mr create --draft/g,
      'gh pr create --draft'
    ),
  };

  return {
    id: routineId,
    projectId,
    title: `${cleanTitle} Cycle`,
    description: loop.description || loop.blueprint.objective,
    triggerKind: 'manual',
    catchUpOnWake: true,
    shape: 'blueprint',
    provider: loop.provider || 'claude',
    workspaceMode: loop.workspaceMode || 'worktree',
    gateMode: 'worktree_inbox',
    promptTemplate: compileRsiBlueprint(
      { title: cleanTitle, targetRepo: loop.targetRepo },
      cleanedBlueprint
    ),
    blueprint: cleanedBlueprint,
    targetRepo: loop.targetRepo,
    enabled: true,
    runCount: loop.runCount || 0,
    lastRunAt: loop.lastRunAt,
    lastStatus: loop.lastRunAt ? `Last run ${loop.lastRunAt}` : 'Ready (6-pillar blueprint)',
    createdAt: loop.createdAt || now,
    updatedAt: now,
  };
}

export function buildDefaultPlaybooks(fallbackRepo: string): Playbook[] {
  const userSeeds = loadUserSeedsFile();
  if (Array.isArray(userSeeds?.playbooks) && userSeeds.playbooks.length > 0) {
    return userSeeds.playbooks.map((pb) => ({
      ...pb,
      defaultRepoPath: pb.defaultRepoPath || fallbackRepo,
    }));
  }
  return [];
}

export function buildDefaultRsiLoops(fallbackRepo: string): RsiLoop[] {
  const userSeeds = loadUserSeedsFile();
  if (Array.isArray(userSeeds?.rsiLoops) && userSeeds.rsiLoops.length > 0) {
    return userSeeds.rsiLoops.map((loop) => {
      const targetRepo = loop.targetRepo || fallbackRepo;
      const promptTemplate = loop.blueprint
        ? compileRsiBlueprint({ title: loop.title, targetRepo }, loop.blueprint)
        : loop.promptTemplate;
      return { ...loop, targetRepo, promptTemplate };
    });
  }
  return [];
}

export function buildDefaultLearnedRules(fallbackRepo: string): LearnedRule[] {
  const userSeeds = loadUserSeedsFile();
  if (Array.isArray(userSeeds?.learnedRules) && userSeeds.learnedRules.length > 0) {
    return userSeeds.learnedRules.map((rule) => ({
      ...rule,
      targetRepo: rule.targetRepo || fallbackRepo,
    }));
  }
  return [];
}
