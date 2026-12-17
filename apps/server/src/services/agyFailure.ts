import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { WorkRecord } from '@rodeo/protocol';

// Never return provider text. It can contain prompts, credentials and tool traces.
export function agyFailure(text: string) {
  const limited =
    /HTTP 429|code[": ]+429|RESOURCE_?EXHAUSTED|rate.limit exceeded|too many requests|quota exceeded/i.test(
      text
    );
  const code = /HTTP 429|code[": ]+429/i.test(text) ? ' (HTTP 429)' : '';
  if (/credits? balance is too low|insufficient (?:AI )?credits|out of (?:AI )?credits/i.test(text))
    return (
      'Antigravity reported insufficient AI credits' +
      code +
      '. Check the model’s quota in System or choose another model before retrying.'
    );
  if (limited)
    return (
      'Antigravity reached a rate or quota limit' +
      code +
      '. Check usage in System and retry after the limit resets.'
    );
  if (/unauthenticated|not logged in|sign.in required|HTTP 401|invalid_grant/i.test(text))
    return 'Antigravity could not authenticate. Sign in again with the CLI before retrying.';
  if (/model.{0,60}(?:not found|unsupported|not available)|unknown model/i.test(text))
    return 'The selected Antigravity model is unavailable. Choose an available model in System.';
  if (/HTTP 403|PERMISSION_DENIED/i.test(text))
    return 'Antigravity denied access. Check that your account can use this model.';
  if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|network is unreachable|connection refused/i.test(text))
    return 'Antigravity could not reach its service. Check the network connection and retry.';
  if (/HTTP 50[0234]|service unavailable/i.test(text))
    return 'The Antigravity service was unavailable. Retry later.';
}

// Some CLI versions put the final error only in their timestamped local log.
// Require a matching isolated session and an explicit terminal failure. Startup
// warnings can precede successful authentication, even on successful runs.
export async function agyLogFailure(start: number, end: number, cwd?: string, home = homedir()) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
  const reason = await readFailure(new Date(start), start, end, cwd, home);
  // A child process can launch across a second boundary. Only look beyond
  // the exact timestamp when we can verify the unique working directory.
  if (reason || !cwd || Math.floor(start / 1000) === Math.floor(end / 1000)) return reason;
  return readFailure(new Date(start + 1000), start, end, cwd, home);
}

async function readFailure(stamp: Date, start: number, end: number, cwd: string | undefined, home: string) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const file =
    'cli-' +
    stamp.getFullYear() +
    pad(stamp.getMonth() + 1) +
    pad(stamp.getDate()) +
    '_' +
    pad(stamp.getHours()) +
    pad(stamp.getMinutes()) +
    pad(stamp.getSeconds()) +
    '.log';
  try {
    const handle = await open(
      join(home, '.gemini/antigravity-cli/log', file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024 || stat.mtimeMs < start || stat.mtimeMs > end + 1000)
        return;
      const log = await handle.readFile('utf8');
      const sessions = new Set(log.match(/rodeo-agy-[a-zA-Z0-9]{6}\b/g));
      if (sessions.size !== 1 || (cwd && !sessions.has(basename(cwd)))) return;
      if (!cwd && !/Successfully registered JSON schema .*"hypothesis".*"stopIf"/.test(log)) return;
      const reason = log.match(/Print mode: run ended with error and no response: (.+)/)?.[1];
      if (reason) return agyFailure(reason + (log.includes('HTTP 429') ? ' HTTP 429' : ''));
    } finally {
      await handle.close();
    }
  } catch {
    // Missing or rotated logs leave the original diagnostic intact.
  }
}

// Decorate the API response only. Do not change the saved run or active object.
export async function withAgyDiagnostics(item: WorkRecord) {
  const rounds = await Promise.all(
    item.rounds.map(async (round) => {
      const warning = round.activity.find(
        (e) =>
          e.provider === 'agy' &&
          e.kind === 'warning' &&
          e.detail === 'Antigravity could not finish. Check CLI sign-in, model and quota.'
      );
      if (!warning) return round;
      const launch = round.activity.findLast(
        (e) =>
          e.provider === 'agy' &&
          e.elapsedMs <= warning.elapsedMs &&
          e.title.endsWith(' · isolated planning session')
      );
      if (!launch) return round;
      const at = Date.parse(round.at);
      const reason = await agyLogFailure(at + launch.elapsedMs, at + warning.elapsedMs);
      if (!reason) return round;
      return {
        ...round,
        activity: round.activity.map((e) => (e === warning ? { ...e, detail: reason } : e)),
      };
    })
  );
  return { ...item, rounds };
}
