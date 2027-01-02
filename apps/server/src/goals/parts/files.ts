import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fail } from '../../db/systemVersions.js';
import { previewImageType } from '../../services/fileMedia.js';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { GoalPartsDiff } from '@rodeo/protocol';
import { eligible } from '../../apple/workspace.js';
import { GIT_SAFE_ARGS, gitEnv } from '../../git/gitService.js';
import { covers } from './plan.js';

// Claims/Parts are built in a private copy next to Rodeo's own data. It borrows the
// project's Git objects, so the project sees nothing until the owner accepts.

// The files one finished part owns, in one commit.
export interface Source {
  commit: string;
  paths: string[];
}

const settings = [
  ...['-c', 'user.name=Rodeo', '-c', 'user.email=rodeo@localhost'],
  ...['-c', 'commit.gpgsign=false', '-c', 'gc.auto=0'],
];
// Paths are names, never patterns: a folder can be called “[slug]”.
const literal = '--literal-pathspecs';
const environment = (extra?: NodeJS.ProcessEnv) => ({
  ...gitEnv(),
  GIT_TERMINAL_PROMPT: '0',
  GIT_LFS_SKIP_SMUDGE: '1',
  ...extra,
});

function git(cwd: string, args: string[], { index, input }: { index?: string; input?: string } = {}) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'git',
      [...GIT_SAFE_ARGS, ...settings, ...args],
      {
        cwd,
        env: environment(index ? { GIT_INDEX_FILE: index } : undefined),
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        timeout: 300_000,
      },
      (error, stdout, stderr) =>
        error ? reject(Error('Git ' + args[0] + ' failed. ' + stderr.trim().split('\n')[0])) : resolve(stdout)
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}
const line = async (cwd: string, ...args: string[]) => (await git(cwd, args)).trim();
const names = (output: string) => output.split('\0').filter(Boolean);

const store = (dir: string) => join(dir, 'store');
const bench = (dir: string, turn: string) => join(dir, 'work', turn);

async function borrow(dir: string, repo: string, commit: string) {
  const common = await line(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const format = await line(repo, 'rev-parse', '--show-object-format');
  await git(dir, ['init', '-q', '--object-format=' + format, 'store']);
  const own = join(store(dir), '.git');
  await writeFile(join(own, 'objects', 'info', 'alternates'), join(common, 'objects') + '\n');
  await copyFile(join(common, 'shallow'), join(own, 'shallow')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await git(store(dir), ['update-ref', '--no-deref', 'HEAD', commit]);
  // Materialize any objects reachable from `commit` that are not anchored by a branch, tag,
  // or remote ref in `repo` into `store`'s own pack directory so `git gc` in `repo` cannot
  // prune detached base objects — without writing any refs into `repo` before `accept()`.
  const unanchored = await git(repo, [
    'rev-list',
    '--objects',
    commit,
    '--not',
    '--branches',
    '--tags',
    '--remotes',
  ]).catch(() => '');
  if (unanchored.trim()) {
    const oids =
      unanchored
        .split('\n')
        .map((l) => l.split(' ')[0])
        .filter(Boolean)
        .join('\n') + '\n';
    await mkdir(join(own, 'objects', 'pack'), { recursive: true });
    await git(store(dir), ['pack-objects', '-q', join(own, 'objects', 'pack', 'borrowed')], {
      input: oids,
    }).catch(() => {});
  }
  return commit;
}

async function empty(dir: string) {
  await git(dir, ['init', '-q', 'store']);
  const tree = (await git(store(dir), ['mktree'])).trim();
  const commit = await line(store(dir), 'commit-tree', tree, '-m', 'Start');
  await git(store(dir), ['update-ref', '--no-deref', 'HEAD', commit]);
  return commit;
}

// Replace what the index holds under each source's paths with what its commit
// holds. Epistemic `finding` nodes have empty `paths` and touch nothing on disk.
async function take(dir: string, index: string, sources: Source[]) {
  const nonEmpty = sources.filter((s) => s.paths.length > 0);
  if (!nonEmpty.length) return;
  const owned = nonEmpty.flatMap(({ paths }) => paths);
  const [old, ...fresh] = await Promise.all([
    git(store(dir), [literal, 'ls-files', '-z', '--', ...owned], { index }),
    ...nonEmpty.map(({ commit, paths }) =>
      git(store(dir), [literal, 'ls-tree', '-r', '-z', commit, '--', ...paths])
    ),
  ]);
  const zero = '0 ' + '0'.repeat(nonEmpty[0].commit.length) + '\t';
  const input = names(old).map((path) => zero + path + '\0').join('') + fresh.join('');
  await git(store(dir), ['update-index', '-z', '--index-info'], { index, input });
}

// One commit that holds a starting point and each part's own files on top.
export async function compose(dir: string, base: string, sources: Source[], message: string) {
  const nonEmpty = sources.filter((s) => s.paths.length > 0);
  if (!nonEmpty.length) return base;
  const scratch = await mkdtemp(join(tmpdir(), 'rodeo-parts-'));
  const index = join(scratch, 'index');
  try {
    await git(store(dir), ['read-tree', base], { index });
    await take(dir, index, nonEmpty);
    const tree = (await git(store(dir), ['write-tree'], { index })).trim();
    return await line(store(dir), 'commit-tree', tree, '-p', base, '-m', message);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export interface IntegrateChildSource extends Source {
  id: string;
  title: string;
}

// Prepare an `integrate` checkout via true 3-way Git merges over the shared `base`
// commit so non-conflicting edits to the same file combine automatically and
// conflicting hunks preserve both siblings' code with conflict markers + patches.
export async function checkOutIntegrated(
  dir: string,
  turn: string,
  start: string,
  foundations: Source[],
  children: IntegrateChildSource[]
): Promise<{ commit: string; dir: string; patches: { id: string; patch: string }[] }> {
  const base = await compose(dir, start, foundations, 'Integrate base');
  const active = children.filter((c) => c.paths.length > 0);
  if (!active.length) {
    const work = await checkOut(dir, turn, base);
    return { commit: base, dir: work, patches: [] };
  }

  const materialized: { id: string; title: string; commit: string; patch: string }[] = [];
  for (const child of active) {
    const commit = await compose(dir, base, [{ commit: child.commit, paths: child.paths }], child.id);
    const rawPatch = commit === base ? '' : await git(store(dir), ['diff', '--no-color', base, commit]);
    const maxPatch = 8_000;
    const patch = rawPatch.length > maxPatch ? rawPatch.slice(0, maxPatch) + '\n… (patch truncated)' : rawPatch;
    materialized.push({ id: child.id, title: child.title, commit, patch });
  }

  const work = await checkOut(dir, turn, materialized[0].commit);
  for (let i = 1; i < materialized.length; i++) {
    const next = materialized[i];
    if (next.commit === base) continue;
    let conflicted = false;
    try {
      await git(work, ['merge', '--no-commit', '--no-ff', next.commit]);
    } catch {
      conflicted = true;
    }
    for (const meta of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'AUTO_MERGE']) {
      const p = await line(work, 'rev-parse', '--git-path', meta).catch(() => '');
      if (p) await rm(p, { force: true }).catch(() => {});
    }
    if (conflicted || i + 1 < materialized.length) {
      await git(work, ['read-tree', base]);
      await git(work, ['add', '-A']);
      const mergedTree = await line(work, 'write-tree');
      const stepCommit = await line(store(dir), 'commit-tree', mergedTree, '-p', base, '-m', `Merge ${next.id}`);
      await git(work, ['update-ref', '--no-deref', 'HEAD', stepCommit]);
    }
  }
  // Reset index to `base` (leaving working tree files intact) so `keep()` stages cleanly against `base`.
  await git(work, ['read-tree', base]);
  return {
    commit: base,
    dir: work,
    patches: materialized.filter((m) => m.patch.trim().length > 0).map(({ id, patch }) => ({ id, patch })),
  };
}

async function copyEligibleTree(sourceRoot: string, currentDir: string, targetRoot: string, budget = { bytes: 0 }) {
  const maxTotalBytes = 64 * 1024 * 1024;
  const maxSingleFileBytes = 8 * 1024 * 1024;
  const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue;
    const full = join(currentDir, entry.name);
    const rel = relative(sourceRoot, full).split('\\').join('/');
    if (!rel || !eligible(rel)) continue;
    if (entry.isDirectory()) {
      await copyEligibleTree(sourceRoot, full, targetRoot, budget);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => undefined);
      if (!info) continue;
      if (info.size > maxSingleFileBytes) {
        throw Error(
          `Folder snapshot refused: "${rel}" (${(info.size / (1024 * 1024)).toFixed(1)} MiB) exceeds the 8 MiB single-file limit for non-Git folders. Initialize Git or exclude oversized binaries.`
        );
      }
      if (budget.bytes + info.size > maxTotalBytes) {
        throw Error(
          `Folder snapshot refused: folder exceeds the 64 MiB non-Git snapshot limit (at "${rel}"). Initialize Git so large assets stay content-addressed.`
        );
      }
      budget.bytes += info.size;
      const dest = join(targetRoot, rel);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(full, dest);
    }
  }
}

// `artifact_snapshot` workspace driver: snapshot an existing non-Git project directory
// (documents, datasets, reports, reconciliations) into the private content-addressed store.
async function snapshotFolder(dir: string, sourceFolder: string) {
  await git(dir, ['init', '-q', 'store']);
  const stageDir = join(dir, 'work', 'snapshot-stage');
  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(tmpdir(), 'rodeo-snap-'));
  const index = join(scratch, 'index');
  try {
    await copyEligibleTree(sourceFolder, sourceFolder, stageDir);
    await git(store(dir), ['--work-tree=' + stageDir, 'add', '-A'], { index });
    const tree = (await git(store(dir), ['write-tree'], { index })).trim();
    const commit = await line(store(dir), 'commit-tree', tree, '-m', 'Snapshot existing folder');
    await git(store(dir), ['update-ref', '--no-deref', 'HEAD', commit]);
    return commit;
  } finally {
    await Promise.all([
      rm(stageDir, { recursive: true, force: true }).catch(() => {}),
      rm(scratch, { recursive: true, force: true }).catch(() => {}),
    ]);
  }
}

export type SiteOrigin =
  | { repo: string; commit: string; snapshotDir?: undefined }
  | { snapshotDir: string; repo?: undefined; commit?: undefined };

export async function openSite(dir: string, from?: SiteOrigin) {
  await mkdir(join(dir, 'work'), { recursive: true, mode: 0o700 });
  if (from && 'repo' in from && from.repo) return borrow(dir, from.repo, from.commit);
  if (from && 'snapshotDir' in from && from.snapshotDir) return snapshotFolder(dir, from.snapshotDir);
  return empty(dir);
}

// Resolve only a changed regular file in this review. Never read a client-supplied Git revision.
export async function diffPreview(dir: string, base: string, head: string, path: string) {
  const cwd = store(dir);
  const raw = await git(cwd, [literal, 'diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, head, '--', path]);
  const [entry, name] = names(raw);
  const [, mode, , oid] = entry?.split(' ') ?? [];
  if (name !== path || !/^100(644|755)$/.test(mode)) fail('File unavailable in this diff.', 404);
  const limit = 25 * 1024 * 1024;
  if (Number(await line(cwd, 'cat-file', '-s', oid)) > limit) fail('Preview exceeds 25 MB.', 413);
  const { stdout } = await promisify(execFile)('git', [...GIT_SAFE_ARGS, 'cat-file', 'blob', oid], {
    cwd, env: environment(), encoding: 'buffer', maxBuffer: limit, timeout: 30_000,
  });
  const type = /\.pdf$/i.test(path) && stdout.toString('latin1', 0, 5) === '%PDF-'
    ? 'application/pdf'
    : previewImageType(path, stdout);
  if (!type) fail('Unsupported preview format.', 415);
  return { type, bytes: stdout };
}

export async function diffCommits(dir: string, base: string, head: string): Promise<GoalPartsDiff> {
  if (base === head) {
    return { baseCommit: base, headCommit: head, stat: 'No file changes', files: [], patch: '' };
  }
  const [nameStatusRaw, statRaw, patchRaw] = await Promise.all([
    git(store(dir), ['diff', '--name-status', '--no-renames', '-z', base, head]),
    git(store(dir), ['diff', '--shortstat', base, head]),
    git(store(dir), ['diff', '--no-color', base, head]),
  ]);
  const tokens = names(nameStatusRaw);
  const files: { path: string; status: string }[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    files.push({ status: tokens[i], path: tokens[i + 1] });
  }
  const maxPatch = 120_000;
  const truncated = patchRaw.length > maxPatch;
  return {
    baseCommit: base,
    headCommit: head,
    stat: statRaw.trim() || `${files.length} files changed`,
    files,
    patch: truncated ? patchRaw.slice(0, maxPatch) + '\n… (diff truncated)' : patchRaw,
    ...(truncated ? { truncated: true } : {}),
  };
}

// A checkout for one turn. Containers copy it, so nothing here runs in place.
export async function checkOut(dir: string, turn: string, commit: string) {
  await git(store(dir), ['worktree', 'add', '-q', '--detach', '--', bench(dir, turn), commit]);
  return bench(dir, turn);
}

export async function putAway(dir: string, turn: string) {
  await rm(bench(dir, turn), { recursive: true, force: true });
  await git(store(dir), ['worktree', 'prune']);
}

// Nothing from before a restart is still being worked on.
export async function sweep(dir: string) {
  await rm(join(dir, 'work'), { recursive: true, force: true });
  await mkdir(join(dir, 'work'), { recursive: true, mode: 0o700 });
  await git(store(dir), ['worktree', 'prune']);
}

// Save a try. Scoped parts keep only their own files; unrestricted root `direct`
// or `integrate` turns (`allowAll = true`) keep all eligible tracked/new files.
export async function keep(
  dir: string,
  turn: string,
  base: string,
  paths: string[],
  message: string,
  allowAll = false
) {
  const work = bench(dir, turn);
  const maxSingleBytes = 100 * 1024 * 1024;
  const dirtyRaw = await git(work, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (dirtyRaw) {
    const entries = dirtyRaw.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const rel = entry.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') i++;
      if (xy.includes('D')) continue;
      const info = await stat(join(work, rel)).catch(() => undefined);
      if (info?.isFile() && info.size > maxSingleBytes) {
        const mib = (info.size / (1024 * 1024)).toFixed(1);
        throw Error(
          `Refusing to commit oversized output file "${rel}" (${mib} MiB > 100 MiB limit) into Claim store.`
        );
      }
    }
  }
  await git(work, ['add', '-A']);
  const changed = names(await git(work, ['diff', '--cached', '--name-only', '--no-renames', '-z', base]));
  const tree = await line(work, 'write-tree');
  if (allowAll && !paths.length) {
    const commit = await line(store(dir), 'commit-tree', tree, '-p', base, '-m', message);
    await hold(dir, turn, commit);
    return { commit, files: changed, dropped: [] as string[] };
  }
  const mine = (file: string) => paths.some((path) => covers(path, file));
  const commit = await compose(dir, base, [{ commit: tree, paths }], message);
  await hold(dir, turn, commit);
  return { commit, files: changed.filter(mine), dropped: changed.filter((file) => !mine(file)) };
}

// Git may clean up what nothing points to.
export const hold = (dir: string, turn: string, commit: string) =>
  git(store(dir), ['update-ref', 'refs/rodeo/' + turn, commit]);

// Of these paths, the ones this checkout ignores as a file or as a folder.
export function ignoredPaths(work: string, paths: string[]): string[] {
  if (!paths.length) return [];
  const asked = paths.flatMap((path) => [path, path + '/file']);
  let output = '';
  try {
    output = execFileSync('git', [...GIT_SAFE_ARGS, 'check-ignore', '-z', '--stdin'], {
      cwd: work,
      env: environment(),
      encoding: 'utf8',
      input: asked.join('\0') + '\0',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    // Git answers 1 when it ignores none of them.
  }
  const ignored = new Set(names(output));
  return paths.filter((path) => ignored.has(path) || ignored.has(path + '/file'));
}

// The accepted result as a history somebody can review: one commit per disjoint part,
// or one integrated commit when finished whole via elastic `direct` / `integrate`.
async function history(
  dir: string,
  start: string,
  checked: string,
  parts: (Source & { message: string })[],
  wholeMessage: string
) {
  const tree = (commit: string) => line(store(dir), 'rev-parse', commit + '^{tree}');
  const activeParts = parts.filter((p) => p.paths.length > 0);
  if (!activeParts.length) {
    const startTree = await tree(start);
    const checkedTree = await tree(checked);
    if (checkedTree === startTree) return start;
    return line(store(dir), 'commit-tree', checkedTree, '-p', start, '-m', wholeMessage);
  }
  let head = start;
  for (const { message, ...source } of activeParts) {
    const next = await compose(dir, head, [source], message);
    if ((await tree(next)) !== (await tree(head))) head = next;
  }
  if ((await tree(head)) !== (await tree(checked))) {
    // Fallback for `integrate` mode where overlapping child edits were reconciled on the parent.
    const checkedTree = await tree(checked);
    return line(store(dir), 'commit-tree', checkedTree, '-p', start, '-m', wholeMessage);
  }
  return head;
}

export interface Delivery {
  checked: string;
  parts: (Source & { message: string })[];
  name: string;
  wholeMessage?: string;
  // Asked last, right before anything is written outside Rodeo's own copy.
  confirm: () => void;
}

export async function deliver(
  dir: string,
  { start, repo }: { start: string; repo?: string },
  { checked, parts, name, wholeMessage, confirm }: Delivery
): Promise<{ commit: string; branch?: string; folder?: string }> {
  const commit = await history(dir, start, checked, parts, wholeMessage ?? name);
  confirm();
  const accepted = 'accepted-' + commit.slice(0, 12);
  await hold(dir, accepted, commit);
  if (repo) {
    const branch = 'rodeo/goal/' + name + '-' + commit.slice(0, 7);
    const existing = await line(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/' + branch).catch(() => '');
    if (existing !== commit) {
      const to = 'refs/rodeo/' + accepted + ':refs/heads/' + branch;
      await git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', store(dir), to]);
    }
    return { commit, branch };
  }
  const folder = join(dir, 'result-' + commit.slice(0, 7));
  const pack = join(tmpdir(), 'rodeo-result-' + randomUUID() + '.tar');
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await git(store(dir), ['archive', '--format=tar', '-o', pack, commit]);
    await new Promise<void>((resolve, reject) => {
      execFile('tar', ['-xf', pack, '-C', folder], (error) => (error ? reject(error) : resolve()));
    });
  } finally {
    await rm(pack, { force: true });
  }
  return { commit, folder };
}

const clear = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

export async function closeSite(dir: string, keepResults = false) {
  await (keepResults ? Promise.all([clear(store(dir)), clear(join(dir, 'work'))]) : clear(dir));
}
