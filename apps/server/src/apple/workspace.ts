import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxPatch = 16 * 1024 * 1024;
const stageConcurrency = 32;

async function mapConcurrent<T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>) {
  if (!items.length) return;
  let next = 0;
  let failure: unknown;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (failure === undefined) {
      const index = next++;
      if (index >= items.length) return;
      try {
        await fn(items[index]);
      } catch (err) {
        if (failure === undefined) failure = err;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failure !== undefined) throw failure;
}

// Never follow a worktree link into the host. Ignored local configuration,
// the Git object store and the linked worktree's .git pointer stay on the host.
export function eligible(file: string) {
  return (
    !!file &&
    !/[\\:\x00-\x1f]/.test(file) &&
    !file
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /^(?:\.git|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.docker|node_modules|id_(rsa|ecdsa|ed25519)|auth\.json|.*(?:credential|service[-_]?account|secret).*\.json|.*\.(?:pem|p12|pfx|key))$/i.test(
            part
          )
      )
  );
}

async function git(repo: string, args: string[]) {
  const { stdout } = await exec('/usr/bin/git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: repo,
    maxBuffer: maxPatch,
    encoding: 'utf8',
  });
  return stdout;
}

export async function snapshot(repo: string, dest: string, requireWorktree: boolean, signal?: AbortSignal) {
  const root = await realpath(repo);
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  if (root !== (await realpath(top))) throw Error('Isolation requires a Git project root.');
  const worktree = (await lstat(join(root, '.git'))).isFile();
  if (requireWorktree && !worktree) throw Error('Implementation requires a separate Rodeo worktree.');
  if (worktree) {
    const dir = (await git(root, ['rev-parse', '--absolute-git-dir'])).trim();
    const common = (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    if (dir === common) throw Error('Implementation requires a separate Rodeo worktree.');
  }
  const list = await git(root, [
    'ls-files',
    '-z',
    '--cached',
    ...(worktree ? ['--others', '--exclude-standard'] : []),
  ]);
  const candidates = [...new Set(list.split('\0'))].filter(eligible);
  const files = new Map<string, number>();
  const executable = new Set<string>();
  let bytes = 0;
  await mapConcurrent(candidates, stageConcurrency, async (file) => {
    signal?.throwIfAborted();
    const source = join(root, file);
    const stat = await lstat(source).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!stat?.isFile() || (await realpath(source)) !== source) return;
    const nextBytes = bytes + stat.size;
    if (nextBytes > 8 * 1024 ** 3 || files.size >= 50000) {
      throw Error('Project snapshot exceeds 8 GiB or 50,000 files.');
    }
    bytes = nextBytes;
    files.set(file, stat.size);
    if (stat.mode & 0o111) executable.add(file);
  });
  // Keep the working copy and its Git object store small for media-heavy
  // projects. The VM links only to immutable *staged copies*, never the host repo.
  const assets: string[] = [];
  if (bytes > 1024 ** 3) {
    for (const [file, size] of files) {
      if (!/\.(png|jpe?g|webp|avif|gif|mp[34]|wav|ogg|mov|webm|m4[av]|flac)$/i.test(file)) continue;
      assets.push(file);
      bytes -= size;
    }
    if (bytes > 1024 ** 3) throw Error('Project snapshot exceeds 1 GiB excluding media.');
  }
  await mkdir(dest);
  // Docker bind mounts preserve host permissions. Normalize only staged copies
  // below the private root so uid 1000 can read even a checkout made with umask 077.
  await chmod(dest, 0o755);
  const dirsByDepth = new Map<number, Set<string>>();
  for (const file of files.keys()) {
    const parts = file.split('/');
    let rel = '';
    for (let depth = 1; depth < parts.length; depth++) {
      rel = rel ? `${rel}/${parts[depth - 1]}` : parts[depth - 1];
      let group = dirsByDepth.get(depth);
      if (!group) {
        group = new Set<string>();
        dirsByDepth.set(depth, group);
      }
      group.add(join(dest, rel));
    }
  }
  for (const depth of [...dirsByDepth.keys()].sort((a, b) => a - b)) {
    await mapConcurrent([...dirsByDepth.get(depth)!], stageConcurrency, async (dir) => {
      signal?.throwIfAborted();
      await mkdir(dir);
      await chmod(dir, 0o755);
    });
  }
  await mapConcurrent([...files.keys()], stageConcurrency, async (file) => {
    signal?.throwIfAborted();
    const source = join(root, file);
    const target = join(dest, file);
    if ((await realpath(source)) !== source) throw Error('Project file changed during snapshot.');
    await copyFile(source, target, constants.COPYFILE_FICLONE);
    await chmod(target, executable.has(file) ? 0o755 : 0o644);
  });
  return { copied: new Set(files.keys()), assets };
}

// Git checks patch context and applies all files atomically. No shell, hooks,
// host-supplied destination or --unsafe-paths. Refuse links and special paths.
export async function applyCandidate(repo: string, patch: Buffer, copied: Set<string>, original: string) {
  if (!patch.length) return;
  if (
    patch.length > maxPatch ||
    /^(?:rename|copy) (?:from|to) /m.test(patch.toString()) ||
    /^(?:new file|new|old|deleted file) mode (?!100(?:644|755)$)/m.test(patch.toString())
  )
    throw Error('Unsafe or oversized implementation patch.');
  const apply = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(
        '/usr/bin/git',
        ['-c', 'core.hooksPath=/dev/null', 'apply', '--whitespace=nowarn', ...args, '-'],
        { cwd: repo, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.stdin.on('error', () => {});
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0
          ? resolve(out)
          : reject(Error('Could not apply VM changes. Check the worktree for conflicts.'))
      );
      child.stdin.end(patch);
    });
  const names = await apply(['--numstat', '-z']);
  for (const entry of names.split('\0').filter(Boolean)) {
    const fields = entry.split('\t');
    if (fields.length !== 3) throw Error('Unexpected VM diff format.');
    const path = fields[2];
    if (!eligible(path)) throw Error('VM tried to edit an excluded path.');
    const target = join(repo, path);
    const stat = await lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!!stat !== copied.has(path) || (stat && !stat.isFile()))
      throw Error('VM cannot overwrite a file outside its snapshot.');
    if (stat) {
      if ((await realpath(target)) !== join(await realpath(repo), path))
        throw Error('Cannot import changes through a link.');
      await exec('/usr/bin/cmp', ['-s', target, join(original, path)]).catch(() => {
        throw Error('The worktree changed during the run. No VM changes were applied.');
      });
    }
  }
  await apply([]);
}
