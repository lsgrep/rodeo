import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Project } from '@rodeo/protocol';
import { fail, labelOf, type Config, type Definition } from '../db/systemVersions.js';
import { githubRemoteFor } from './projectSuggestions.js';

export function projectIdForName(name: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (slug === 'all') return 'project-all';
  return slug || 'proj-' + randomUUID().slice(0, 6);
}

export function projectDefaults(name: string, primaryRepo: string) {
  return {
    name,
    primaryRepo,
    repos: [primaryRepo],
    emblem: 'generic',
    ciBranches: ['main', '*'],
    dataSources: ['GitHub Actions CI'],
    shipCommands: [{
      id: 'commit-push',
      label: 'Commit & Push',
      icon: 'ship',
      kind: 'git_commit_push',
      command: 'git commit && git push origin HEAD',
      cwd: primaryRepo,
    }],
  } satisfies Partial<Project>;
}

export async function canonicalDirectory(candidate: string) {
  try {
    const path = await realpath(candidate);
    if ((await stat(path)).isDirectory()) return path;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      fail('Could not inspect ' + candidate + '. Check folder access or give its full path.', 422);
  }
}

export async function resolveProjectRegistration(
  config: Config,
  folder: string,
  prompt: string
): Promise<Definition> {
  const literal = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match a whole name or path. A sentence can end with a period after the folder name.
  const folderPattern = new RegExp(
    '(?<![\\p{L}\\p{N}_./~-])' + literal + '(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}_-])',
    'iu'
  );
  const namedFolder = folderPattern.exec(prompt)?.[0];
  if (!namedFolder)
    fail('Include the folder name or its full path in the request.', 422);

  const projects = [...config.values()].filter(p => p.kind === 'project');
  const repos = projects.flatMap(p => p.values.repos as string[]);
  const path = namedFolder.startsWith('~/') ? join(homedir(), namedFolder.slice(2)) : namedFolder;
  let candidates: string[];
  if (isAbsolute(path)) {
    candidates = [path];
  } else {
    if (basename(path) !== path || path.startsWith('.'))
      fail('Use a folder name or its full path.', 422);
    const parents = new Set(repos.map(repo => dirname(resolve(repo))));
    candidates = [...parents].map(parent => join(parent, path));
  }
  const found = new Set<string>();
  for (const candidate of candidates) {
    const directory = await canonicalDirectory(candidate);
    if (directory) found.add(directory);
  }
  if (!found.size)
    fail('Could not find the folder “' + namedFolder + '”. Include its full path in the request.', 422);
  if (found.size > 1)
    fail('Which folder should Rodeo register? Include one of these paths: ' + [...found].join(', '), 422);
  const [primaryRepo] = found;
  const name = basename(path);
  if (!name) fail('Give the project folder a name.', 422);
  const id = projectIdForName(name);
  for (const project of projects) {
    if (project.id === id || labelOf(project).toLowerCase() === name.toLowerCase())
      fail('A project named ' + name + ' already exists.', 422);
    for (const repo of project.values.repos as string[]) {
      if ((await realpath(repo).catch(() => resolve(repo))) === primaryRepo)
        fail('This folder is already registered in ' + labelOf(project) + '.', 422);
    }
  }
  const githubRemote = githubRemoteFor(primaryRepo);
  return {
    kind: 'project',
    id,
    values: { ...projectDefaults(name, primaryRepo), ...(githubRemote && { githubRemote }) },
  };
}
