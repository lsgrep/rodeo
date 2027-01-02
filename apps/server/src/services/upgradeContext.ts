import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { DefinitionRef } from '@rodeo/protocol';
import { fail, keyOf, labelOf, type Config, type Definition } from '../db/systemVersions.js';
import { reportSettings, reportConnections, setupNeeded } from './productReport.js';

const exec = promisify(execFile);
const instructions = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'package.json', 'Makefile'];
export const safeFile = (file: string) =>
  file.length <= 200 &&
  !file
    .split('/')
    .some(
      (part) =>
        !part ||
        part.startsWith('.') ||
        /^(node_modules|dist|build|vendor|coverage|generated|fixtures?|logs?)$/i.test(part)
    ) &&
  !/secret|credentials?|private[-_]?key|password|\.env|token|\.min\./i.test(file) &&
  (instructions.includes(file) ||
    file === 'go.mod' ||
    /\.(md|[cm]?[jt]sx?|py|go|rs|sh|rb|sql|swift|kt|java|scala|gradle|toml|xml|ya?ml)$/i.test(file));
export function safeLine(line: string) {
  return (
    line.length <= 500 &&
    !/BEGIN .*PRIVATE KEY|(?:secret|token|api[_-]?key|password|authorization|credential|service[_-]?role)\b\s*["']?\s*[:=]|:\/\/\S+@|[a-zA-Z0-9_+\/-]{40,}/i.test(
      line
    )
  );
}

export function projectOf(entry: Definition, all: Config): string | undefined {
  if (entry.kind === 'project') return entry.id;
  if (entry.values.projectId && entry.values.projectId !== 'all')
    return String(entry.values.projectId);
  if (entry.kind === 'rule')
    return [...all.values()].find(
      (p) =>
        p.kind === 'project' &&
        (p.values.repos as string[]).includes(String(entry.values.targetRepo))
    )?.id;
}

export function upgradeScope(all: Config, refs?: DefinitionRef[], projectIds: string[] = []) {
  const rows = [...all.values()];
  const projects = rows.filter((e) => e.kind === 'project');
  const direct = new Set(refs?.map(keyOf));
  if (
    refs?.some((ref) => !all.has(keyOf(ref))) ||
    projectIds.some((id) => !all.has('project:' + id))
  )
    fail('A selected item no longer exists. Select it again.', 404);
  const selected = new Set(projectIds);
  // A project selected in the project picker includes its definitions. Individual mentions remain precise.
  const entries = rows.filter((e) => direct.has(keyOf(e)) || selected.has(projectOf(e, all) ?? ''));
  if (!entries.length) fail('Select at least one project or definition.');
  const owners = new Set(entries.map((e) => projectOf(e, all)));
  const required = new Set([
    ...selected,
    ...(refs ?? [])
      .map((r) => projectOf(all.get(keyOf(r))!, all))
      .filter((id): id is string => !!id),
  ]);
  return {
    entries,
    required,
    projects: projects.filter((p) => owners.has(p.id)),
    allowed: new Set(entries.map(keyOf)),
  };
}

interface RepoEvidence {
  root: string;
  available: boolean;
  commands: string[];
  files: Record<string, string>;
  candidates: string[];
}
export interface ProjectContext {
  projectId: string;
  name: string;
  primaryRepo: string;
  dataSources: unknown;
  reportConnections: ReturnType<typeof reportConnections>;
  missingConnections: string[];
  related: { kind: string; id: string; title: string }[];
  repos: RepoEvidence[];
}

export async function safeSourceContents(root: string, file: string) {
  if (!safeFile(file)) return;
  try {
    const path = join(root, file);
    const stat = await lstat(path);
    if (
      !stat.isFile() ||
      stat.size > 256 * 1024 ||
      (await realpath(path)) !== join(await realpath(root), file)
    )
      return;
    const body = await readFile(path, 'utf8');
    if (!body.includes('\0')) return body;
  } catch {
    /* Files may be absent in some projects. */
  }
}

function excerpt(body: string, terms: string[], limit: number) {
  const lines = body.split(/\r?\n/).filter(safeLine);
  const matched = new Set<number>();
  lines.forEach((line, i) => {
    if (terms.some((term) => line.toLowerCase().includes(term)))
      for (const j of [i - 1, i, i + 1]) matched.add(j);
  });
  const selected = lines.filter((_, i) => matched.has(i) || i < 4).join('\n');
  return (selected.length < 200 ? lines.join('\n') : selected).slice(0, limit);
}

// Keep the full tracked inventory local. Only ranked candidates go to the model.
const tracked = new WeakMap<RepoEvidence, Set<string>>();
async function inspectRepo(root: string, terms: string[], budget: number): Promise<RepoEvidence> {
  const repo: RepoEvidence = { root, available: false, commands: [], files: {}, candidates: [] };
  try {
    if (!(await lstat(root)).isDirectory()) return repo;
    repo.available = true;
    const { stdout } = await exec('git', ['-c', 'core.fsmonitor=false', 'ls-files', '-z'], {
      cwd: root,
      timeout: 4000,
      maxBuffer: 6000000,
    });
    const files = stdout.split('\0').filter(safeFile);
    tracked.set(repo, new Set(files));
    const ranked = files
      .filter((file) => !instructions.includes(file))
      .map((file) => {
        const lowered = file.toLowerCase();
        const words = lowered.split(/[^\p{L}\d]+/u);
        const score =
          terms.reduce((n, t) => n + (words.includes(t) ? 4 : lowered.includes(t) ? 1 : 0), 0) +
          (words.includes('analytics') && terms.includes('analytics') ? 3 : 0) -
          (words.includes('test') && !terms.includes('test') ? 2 : 0);
        return { file, score };
      })
      .filter(
        ({ file, score }) =>
          score ||
          /^(docs|scripts|tools)\//.test(file) ||
          /^(pyproject\.toml|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|go\.mod)$/i.test(file)
      )
      .sort((a, b) => b.score - a.score || a.file.length - b.file.length);
    repo.candidates = ranked.slice(0, 55).map((r) => r.file);
  } catch {
    /* Still collect root instructions and manifests for non-git folders. */
  }
  const files = [...instructions, ...repo.candidates.slice(0, 4)];
  const snippets = await Promise.all(files.map((file) => safeSourceContents(root, file)));
  for (const [i, file] of files.entries()) {
    const body = snippets[i];
    if (!body) continue;
    if (file === 'package.json') {
      try {
        const pkg = JSON.parse(body);
        const runner =
          /^(pnpm|yarn|bun|npm)@/.exec(pkg.packageManager)?.[1] ??
          ((await lstat(join(root, 'pnpm-lock.yaml')).then(
            () => true,
            () => false
          ))
            ? 'pnpm'
            : (await lstat(join(root, 'yarn.lock')).then(
                  () => true,
                  () => false
                ))
              ? 'yarn'
              : 'npm');
        const scripts = Object.entries(pkg.scripts ?? {}).filter(
          ([name, value]) =>
            /^[a-zA-Z0-9][\w.:-]*$/.test(name) && typeof value === 'string' && safeLine(value)
        );
        for (const [name] of scripts) repo.commands.push(runner + ' run ' + name);
        repo.files[file] = excerpt(
          scripts.map(([k, v]) => k + ' = ' + v).join('\n'),
          terms,
          budget
        );
      } catch {
        continue;
      }
    } else {
      if (file === 'Makefile') {
        for (const m of body.matchAll(/^([\w][\w-]*):(?:\s|$)/gm))
          repo.commands.push('make ' + m[1]);
      }
      repo.files[file] = excerpt(body, terms, budget);
    }
  }
  repo.commands.sort(
    (a, b) => Number(terms.some((t) => b.includes(t))) - Number(terms.some((t) => a.includes(t)))
  );
  repo.commands = repo.commands.slice(0, 100);
  return repo;
}

export async function collectContext(all: Config, projects: Definition[], prompt: string) {
  const terms = [...new Set(prompt.toLowerCase().match(/[\p{L}\d_-]{3,}/gu) ?? [])].filter(
    (t) =>
      ![
        'the',
        'and',
        'for',
        'with',
        'from',
        'project',
        'add',
        'that',
        'this',
        'need',
        'what',
        'show',
        'have',
        'fetch',
        'check',
        'checks',
        'routine',
        'routines',
        'product',
        'etc',
        'status',
        ...projects.map((p) => labelOf(p).toLowerCase()),
      ].includes(t)
  );
  if (/\b(ga|ga4|signups?|visits?)\b/i.test(prompt)) terms.push('analytics', 'metrics');
  const contexts: ProjectContext[] = projects.map((p) => {
    const config = reportSettings(p.id, {
      name: labelOf(p),
      primaryRepo: String(p.values.primaryRepo),
      dataSources: p.values.dataSources as string[],
    });
    return {
      projectId: p.id,
      name: labelOf(p),
      primaryRepo: String(p.values.primaryRepo),
      dataSources: p.values.dataSources,
      reportConnections: reportConnections(config),
      missingConnections: setupNeeded(config, ['supabase', 'ga4', 'searchConsole', 'chatSessions']),
      related: [...all.values()]
        .filter((e) => e.kind !== 'project' && projectOf(e, all) === p.id)
        .map((e) => ({ kind: e.kind, id: e.id, title: labelOf(e) })),
      repos: [],
    };
  });
  const jobs = projects.flatMap((project, i) =>
    (project.values.repos as string[]).map((root, j) => ({ i, j, root }))
  );
  const budget = Math.max(350, Math.min(1900, Math.floor(72000 / Math.max(1, jobs.length * 9))));
  // Limit concurrent git processes, and reserve space for every repository.
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, jobs.length) }, async () => {
      while (cursor < jobs.length) {
        const { i, j, root } = jobs[cursor++];
        contexts[i].repos[j] = await inspectRepo(root, terms.slice(0, 80), budget);
      }
    })
  );
  return contexts;
}

export async function readEvidence(
  contexts: ProjectContext[],
  requests: { projectId: string; root: string; file: string }[],
  allowPartial = false
) {
  const unavailable: number[] = [];
  for (const [index, request] of requests.entries()) {
    const repos = contexts.find((c) => c.projectId === request.projectId)?.repos ?? [];
    const root = request.root.replace(/\/+$/, '');
    const matches = repos.filter((r) => r.root === root || basename(r.root) === root);
    const repo = matches.length === 1 ? matches[0] : undefined;
    const file = (
      repo && request.file.startsWith(repo.root + '/')
        ? request.file.slice(repo.root.length + 1)
        : request.file
    ).replace(/^\.\//, '');
    if (repo && safeFile(file)) {
      if (Object.hasOwn(repo.files, file) && instructions.includes(file)) continue;
      if (file !== 'package.json' && tracked.get(repo)?.has(file)) {
        const body = await safeSourceContents(repo.root, file);
        if (body) {
          repo.files[file] = body.split(/\r?\n/).filter(safeLine).join('\n').slice(0, 5500);
          continue;
        }
      }
    }
    if (!allowPartial) fail('Project file unavailable or outside the selected repository.', 422);
    unavailable.push(index + 1);
  }
  return unavailable;
}
