import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { stripAnsi } from '@rodeo/protocol';

const commandLimitMs = 10 * 60_000;
const half = 512 * 1024;
const signs = /[✖✗✘×]|\b(?:errors?|fail(?:ed|ure|ures|ing|s)?|fatal|exception|denied|not found)\b/i;
const totals = /\b(?:\d+ pass(?:ed|ing)|pass(?:ed)? \d+|0 (?:errors|problems|vulnerabilities))\b/i;

export interface CommandResult {
  ok: boolean;
  output: string;
}

/** Only the exit code decides. Words such as "error" in the output do not. */
export function runCommand(command: string, cwd: string, limitMs = commandLimitMs): Promise<CommandResult> {
  return new Promise((resolve) => {
    // A group of its own, so that stopping it also stops everything it started.
    const child = spawn(command, { cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let head = '';
    let tail = '';
    let stopped = false;
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      stream.on('data', (chunk: Buffer) => {
        const text = decoder.write(chunk);
        const room = half - head.length;
        head += text.slice(0, room);
        tail = (tail + text.slice(room)).slice(-half);
      });
    }
    const timer = setTimeout(() => {
      stopped = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // It has just finished.
      }
    }, limitMs);
    child.once('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, output: 'Could not start in ' + cwd });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      const minutes = Math.round(limitMs / 60_000);
      const note = stopped ? '\nStopped after ' + minutes + (minutes === 1 ? ' minute' : ' minutes') : '';
      resolve({ ok: code === 0 && !stopped, output: ((head + tail).trim() + note).trim() });
    });
  });
}

function lines(output: string) {
  return stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    // npm repeats the script name before it runs.
    .filter((line) => line && !line.startsWith('> '));
}

/** Keeps the start and the end of long output. */
export function clip(output: string) {
  return output.length <= 4000 ? output : output.slice(0, 1500) + '\n…\n' + output.slice(-2490);
}

export function headline(output: string, ok: boolean) {
  const all = lines(output);
  const telling = ok ? all.findLast((line) => totals.test(line)) : all.find((line) => signs.test(line));
  const line = (telling ?? all.slice(0, 3).join(' · ')).replace(/^[✔✓✖✗✘×ℹ]\s*/, '');
  return line.slice(0, 180) || (ok ? 'Passed' : 'Failed without any output');
}

/** Equal for the same failure, whatever its timings, commit IDs or order. */
export function failureKey(output: string) {
  const all = lines(output);
  const telling = all.filter((line) => signs.test(line));
  const same = (telling.length ? telling : all).map((line) => line.replace(/\b[0-9a-f]{7,40}\b|\d+/gi, '#'));
  return createHash('sha1').update([...new Set(same)].sort().join('\n')).digest('hex').slice(0, 16);
}
