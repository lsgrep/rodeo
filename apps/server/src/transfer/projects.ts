import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Project, TransferImport, TransferPreview } from '@rodeo/protocol';
import { projectDefaults } from '../services/projectRegistration.js';
import { projectVcs, repositoryWebUrl } from '../services/projectVcs.js';
import { inspect } from './agentFiles.js';

export const absolute = z.string().max(4096).refine(s =>
  isAbsolute(s) && s !== '/' && !/[\x00-\x1f]/.test(s) && normalize(s) === s && !s.endsWith('/'));

export function localPath(input: string, home: string) {
  const value = input.trim();
  const path = value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value;
  if (!isAbsolute(path) || /[\x00-\x1f]/.test(path)) throw Error('Enter a full path or one starting with ~/.');
  return normalize(path).replace(/\/$/, '');
}

const projectSchema = z.object({
  id: z.string().regex(/^[\w-]{1,150}$/),
  name: z.string().trim().min(1).max(300),
  emblem: z.enum(['overlay', 'segue', 'nuance', 'babylon', 'rodeo', 'generic']),
  repos: z.array(absolute).min(1).max(500),
  primaryRepo: absolute,
  githubRemote: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  dataSources: z.array(z.string().max(512)).max(100),
}).refine(p => p.repos.includes(p.primaryRepo));

export const projectList = z.array(projectSchema).max(2000);
export const remotesSchema = z.record(absolute, z.string().max(2048).refine(url =>
  url.startsWith('https://') && repositoryWebUrl(url) === url));
type LightProject = z.infer<typeof projectSchema>;

export async function exportProjects(projects: Project[]) {
  const vcs = await projectVcs(projects);
  const remotes: Record<string, string> = {};
  for (const [repo, info] of Object.entries(vcs)) {
    const url = info.kind === 'git' ? info.remote?.webUrl : undefined;
    if (url?.startsWith('https://')) remotes[repo] = url;
  }
  // Strip executable shipping commands, generated artwork and transient CI state.
  return { projects: projectList.parse(projects), remotes };
}

export function repoPlan(
  projects: LightProject[], remotes: Record<string, string>, registered: Project[],
  oldHome: string, home: string,
) {
  const byId = new Map(registered.map(p => [p.id, p]));
  const seen = new Set<string>();
  const repos = projects.flatMap(p => p.repos.flatMap(source => {
    if (seen.has(source)) return [];
    seen.add(source);
    const existing = byId.get(p.id);
    const suggested = source.startsWith(oldHome + '/') ? home + source.slice(oldHome.length) : source;
    const existingRepo = existing?.repos[p.repos.indexOf(source)];
    const destination = existing && source === p.primaryRepo
      ? existing.primaryRepo : existingRepo ?? suggested;
    return [{ source, destination, project: p.name, remote: remotes[source], existing: !!existing }];
  }));
  return { repos, projects: projects.map(p => ({ name: p.name, existing: byId.has(p.id) })) };
}

export function destinations(
  plan: TransferPreview, choices: TransferImport['repos'], oldHome: string, home: string,
) {
  const paths = new Map<string, string>();
  const clones: { destination: string; remote: string }[] = [];
  if (plan.repos.length !== choices.length) throw Error('Review all repository destinations.');
  for (const repo of plan.repos) {
    const choice = choices.find(c => c.source === repo.source);
    if (!choice) throw Error('Missing repository destination.');
    const destination = localPath(choice.destination, home);
    if (!absolute.safeParse(destination).success || destination === home) throw Error('Choose a project subfolder.');
    if ([...paths.values()].includes(destination)) throw Error('Use a different folder for each checkout.');
    if (repo.existing && (choice.clone || destination !== repo.destination))
      throw Error('An existing project changed. Preview again.');
    paths.set(repo.source, destination);
    if (choice.clone) {
      if (!repo.remote) throw Error('No HTTPS remote for ' + repo.source);
      clones.push({ destination, remote: repo.remote });
    }
  }
  if (!paths.has(oldHome)) paths.set(oldHome, home);
  const roots = [...paths.keys()].sort((a, b) => b.length - a.length);
  const move = (path: string) => {
    const root = roots.find(r => path === r || path.startsWith(r + '/'));
    return root ? paths.get(root)! + path.slice(root.length) : path;
  };
  return { move, clones: clones.sort((a, b) => a.destination.length - b.destination.length) };
}

export function restoreProject(project: LightProject, move: (path: string) => string): Project {
  const primaryRepo = move(project.primaryRepo);
  const now = new Date().toISOString();
  return {
    ...projectDefaults(project.name, primaryRepo), ...project,
    primaryRepo, repos: project.repos.map(move), ciStatus: 'Armed', createdAt: now, updatedAt: now,
  };
}

export async function cloneMissing({ destination, remote }: { destination: string; remote: string }) {
  const existing = await inspect(destination);
  if (existing?.isDirectory()) return false;
  if (existing) throw Error('Expected a folder at ' + destination);
  await mkdir(dirname(destination), { recursive: true });
  try {
    await promisify(execFile)('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false',
      'clone', '--quiet', '--', remote + '.git', destination,
    ], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https' },
      timeout: 180_000,
    });
  } catch {
    throw Error('Could not clone ' + remote + ' into ' + destination + '. Check Git access or reuse a local checkout.');
  }
  return true;
}
