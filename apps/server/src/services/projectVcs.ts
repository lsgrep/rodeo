import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Project, ProjectVcs } from '@rodeo/protocol';

const exec = promisify(execFile);

// Rebuild a browser URL from the host and repository path only. Clone URLs can
// contain usernames, access tokens, query strings and SSH-only ports.
export function repositoryWebUrl(raw: string): string | undefined {
  const scp = /^(?:([^@/:\s]+)@)?([\w.-]+):\/?([^/].*)$/.exec(raw);
  if (scp && !scp[1] && !scp[2].includes('.')) return;
  try {
    const url = new URL(scp ? `ssh://${scp[2]}/${scp[3]}` : raw);
    const http = url.protocol === 'http:' || url.protocol === 'https:';
    if (!http && !['ssh:', 'git:', 'git+ssh:'].includes(url.protocol)) return;
    const path = url.pathname.replace(/\/$/, '').replace(/\.git$/i, '');
    if (!url.hostname || !/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path)) return;
    const site = http ? url.origin : 'https://' + url.hostname;
    return site + path;
  } catch {
    return undefined;
  }
}

export function githubSlug(raw: string) {
  return repositoryWebUrl(raw)?.match(/^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/i)?.[1];
}

async function inspectCheckout(cwd: string, remotesOnly: boolean): Promise<ProjectVcs[string]> {
  const git = async (...args: string[]) => {
    const { stdout } = await exec('git', args, {
      cwd,
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 3000,
      maxBuffer: 128 * 1024,
    });
    return stdout;
  };

  try {
    const branch = remotesOnly ? undefined : (await git('branch', '--show-current')).trim();
    const commit = remotesOnly ? undefined : (await git('rev-parse', '--verify', '--short=8', 'HEAD').catch(() => '')).trim();
    const config = await git('config', '--local', '--null', '--get-regexp', '^remote\\..+\\.url$')
      .catch(error => {
        if (error.code === 1) return ''; // No configured remotes.
        throw error;
      });
    const remotes = config.split('\0').flatMap(entry => {
      const match = /^remote\.(.+)\.url\n(.+)$/.exec(entry);
      return match ? [{ name: match[1], webUrl: repositoryWebUrl(match[2]) }] : [];
    });
    const remote = remotes.find(r => r.name === 'origin') ?? remotes[0];
    return { kind: 'git', branch: branch || undefined, commit: commit || undefined, remote };
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr;
    return { kind: stderr?.startsWith('fatal: not a git repository') ? 'none' : 'unavailable' };
  }
}

// Read checkouts on demand, never on the frequent dashboard snapshots.
export async function projectVcs(projects: Pick<Project, 'repos'>[], { remotesOnly = false } = {}): Promise<ProjectVcs> {
  const paths = [...new Set(projects.flatMap(p => p.repos))];
  const result: ProjectVcs = Object.create(null);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, async () => {
    while (cursor < paths.length) {
      const repo = paths[cursor++];
      result[repo] = await inspectCheckout(repo, remotesOnly);
    }
  }));
  return result;
}

// Prefer explicit project links if another project also has a checkout of the same repository.
export async function githubProjectLinks(projects: Pick<Project, 'id' | 'githubRemote' | 'repos'>[]) {
  const links = new Map<string, string>();
  const add = (slug: string | undefined, id: string) => {
    const key = slug?.toLowerCase();
    if (key && /^[\w.-]+\/[\w.-]+$/.test(key) && !links.has(key)) links.set(key, id);
  };
  for (const project of projects) add(project.githubRemote, project.id);
  const vcs = await projectVcs(projects, { remotesOnly: true });
  for (const project of projects) {
    for (const repo of project.repos) {
      const info = vcs[repo];
      if (info.kind === 'git' && info.remote?.webUrl) add(githubSlug(info.remote.webUrl), project.id);
    }
  }
  return links;
}
