import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function sessionPaths() {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('Rodeo requires a POSIX host with Unix sockets.');
  const home = process.env.RODEO_DATA_DIR || join(homedir(), '.rodeo');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const data = realpathSync(home);
  const owner = lstatSync(data);
  if (owner.uid !== uid || (owner.mode & 0o022)) throw Error('Use a private Rodeo data directory owned by the current user.');
  if (!process.env.RODEO_DATA_DIR && data === home && (owner.mode & 0o077)) chmodSync(data, 0o700);
  // A worktree or npm cache path can exceed the Unix socket path limit on macOS.
  const id = createHash('sha256').update(data).digest('hex').slice(0, 32);
  const dir = '/tmp/rodeo-' + uid + '-' + id;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) {
    throw new Error('Expected a private socket directory owned by the current user at ' + dir);
  }
  return {
    lock: join(data, 'session-host.lock'),
    mesh: join(dir, 'mesh'),
    e2e: join(dir, 'e2e'),
    api: join(dir, 'api'),
    control: join(dir, 'control'),
  };
}
