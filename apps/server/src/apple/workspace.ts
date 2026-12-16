import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxPatch = 16 * 1024 * 1024;

// Never follow a worktree link into the host. Ignored local configuration,
// the Git object store and the linked worktree's .git pointer stay on the Mac.
function eligible(file: string) {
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
  if (root !== (await realpath(top))) throw Error('Apple isolation requires a Git project root.');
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
  const files = new Map<string, number>();
  let bytes = 0;
  for (const file of new Set(list.split('\0'))) {
    signal?.throwIfAborted();
    if (!eligible(file)) continue;
    const source = join(root, file);
    const stat = await lstat(source).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!stat?.isFile() || (await realpath(source)) !== source) continue;
    bytes += stat.size;
    if (bytes > 8 * 1024 ** 3 || files.size >= 50000)
      throw Error('Project snapshot exceeds 8 GiB or 50,000 files.');
    files.set(file, stat.size);
  }
  // Keep the working copy and its Git object store small for media-heavy
  // projects. The VM links only to immutable *staged copies*, never the Mac repo.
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
  const dirs = new Set<string>([dest]);
  for (const file of files.keys()) {
    signal?.throwIfAborted();
    const source = join(root, file);
    const target = join(dest, file);
    const dir = dirname(target);
    if (!dirs.has(dir)) {
      await mkdir(dir, { recursive: true });
      dirs.add(dir);
    }
    if ((await realpath(source)) !== source) throw Error('Project file changed during snapshot.');
    await copyFile(source, target, constants.COPYFILE_FICLONE);
  }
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
