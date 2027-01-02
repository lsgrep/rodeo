import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const agyPermissionFailure =
  'Antigravity blocked a tool that needed approval. Retry in Live TUI to review the request, or change Permissions for future messages.';

export function agyAutoDenied(text: string) {
  return /^(?:jetski: )?no output produced [—-] a tool required the "[^"\n]+" permission that headless mode cannot prompt for/im.test(text);
}

// Never return provider text. It can contain prompts, credentials and tool traces.
export function agyFailure(text: string) {
  const limited =
    /HTTP 429|code[": ]+429|RESOURCE_?EXHAUSTED|rate.limit exceeded|too many requests|quota exceeded|individual quota reached|quota will reset after/i.test(
      text
    );
  const code = /HTTP 429|code[": ]+429/i.test(text) ? ' (HTTP 429)' : '';
  if (/credits? balance is too low|insufficient (?:AI )?credits|out of (?:AI )?credits/i.test(text))
    return (
      'Antigravity reported insufficient AI credits' +
      code +
      '. Check the model’s quota in System or choose another model before retrying.'
    );
  if (limited && /quota will reset after [01]s\b/i.test(text))
    return 'Antigravity temporarily throttled this model' + code +
      '. Wait a few seconds and try fewer simultaneous runs.';
  if (limited && /individual quota reached|quota will reset after \d+[hms]/i.test(text))
    return 'Antigravity reached the model quota' + code +
      '. Check the reset time in System or choose a model with remaining quota.';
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
  const log = await readCliLog(stamp, start, end, home);
  if (!log) return;
  const sessions = new Set(log.match(/rodeo-agy-[a-zA-Z0-9]{6}\b/g));
  if (sessions.size !== 1 || (cwd && !sessions.has(basename(cwd)))) return;
  if (!cwd && !/Successfully registered JSON schema .*"hypothesis".*"stopIf"/.test(log)) return;
  const reason = log.match(/Print mode: run ended with error and no response: (.+)/)?.[1];
  if (reason) return agyFailure(reason + (log.includes('HTTP 429') ? ' HTTP 429' : ''));
}

// With partial output, agy can exit 0 without the usual "no output" diagnostic.
// Only use a print log for this turn, never a previous denial in the conversation.
export async function agyLogDenied(start: number, end: number, nativeId: string, home = homedir()) {
  for (const time of [start, start + 1000]) {
    if (Math.floor(time / 1000) > Math.floor(end / 1000)) break;
    const log = await readCliLog(new Date(time), start, end, home);
    if (!log) continue;
    const turns = [...log.matchAll(/Print mode: conversation=([^,\s]+), sending message/g)];
    if (turns.length !== 1 || turns[0][1] !== nativeId) continue;
    return /Print mode: soft-denying tool confirmation /.test(log.slice(turns[0].index));
  }
  return false;
}

async function readCliLog(stamp: Date, start: number, end: number, home: string) {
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
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    // Missing or rotated logs leave the original diagnostic intact.
  }
}
