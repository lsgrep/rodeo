import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Account = 'claude' | 'agy';
export type Profile = { volume?: string; ready: boolean; issue?: 'quota' };
const dir = () => join(process.env.RODEO_DATA_DIR || join(homedir(), '.rodeo'), 'vm-accounts');
const path = (provider: Account) => join(dir(), provider + '.json');
export const newVolume = (provider: Account) => 'rodeo-' + provider + '-' + randomUUID();

export function assertVolume(provider: Account, volume: string) {
  if (!new RegExp('^rodeo-' + provider + '-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$').test(volume))
    throw Error('Invalid account profile volume.');
}

// Only a volume reference and verification state belong on the host. An explicit
// disconnect or an unreadable record must never switch billing to an API key.
export function profile(provider: Account): Profile | undefined {
  try {
    const data = JSON.parse(readFileSync(path(provider), 'utf8'));
    if (!data.volume) return { ready: false };
    assertVolume(provider, data.volume);
    if (data.ready !== true && data.issue === 'quota')
      return { volume: data.volume, ready: false, issue: 'quota' };
    return { volume: data.volume, ready: data.ready === true };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : { ready: false };
  }
}

export function saveProfile(provider: Account, record: Profile) {
  if (record.volume) assertVolume(provider, record.volume);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = path(provider) + '.' + randomUUID();
  const issue = record.volume && !record.ready && record.issue === 'quota' ? 'quota' : undefined;
  writeFileSync(tmp, JSON.stringify({ volume: record.volume, ready: record.ready, issue }), {
    flag: 'wx',
    mode: 0o600,
  });
  renameSync(tmp, path(provider));
}

// A provider's CLI is the only writer for its profile, even during token rotation.
// Wait for parallel goal turns. Interactive operations must never queue a login.
const tails = new Map<Account, Promise<void>>();
export function profileBusy(provider: Account) {
  return tails.has(provider);
}
export const DEFAULT_ACQUIRE_TIMEOUT_MS = 45 * 60_000;

export async function acquire(
  provider: Account,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_ACQUIRE_TIMEOUT_MS
) {
  signal?.throwIfAborted();
  const previous = tails.get(provider) ?? Promise.resolve();
  let done!: () => void;
  const current = new Promise<void>((resolve) => {
    done = resolve;
  });
  const tail = previous.then(() => current);
  tails.set(provider, tail);
  const release = () => {
    done();
    if (tails.get(provider) === tail) tails.delete(provider);
  };
  let abort!: () => void;
  let timer: NodeJS.Timeout | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal?.reason ?? Error('Timed out waiting for VM account lock.'));
    signal?.addEventListener('abort', abort, { once: true });
    if (timeoutMs > 0) {
      timer = setTimeout(
        () => reject(Error('Timed out waiting for ' + provider + ' VM session.')),
        timeoutMs
      );
      timer.unref();
    }
  });
  try {
    await Promise.race([previous, cancelled]);
    signal?.throwIfAborted();
    return release;
  } catch (e) {
    void previous.then(release);
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
