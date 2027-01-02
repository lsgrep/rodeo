import { startIsolatedRun } from '../apple/environment.js';
import { stripVTControlCharacters } from 'node:util';
import { safeLine } from './upgradeContext.js';

export interface Check {
  command: string;
  status: 'pass' | 'fail' | 'unknown';
  exitCode: number | null;
  durationMs: number;
  output: string;
}

export interface CheckRun {
  check: Check;
  setup: boolean;
}

function sanitizeCheckOutput(
  command: string,
  log: string,
  exitCode: number | null,
  durationMs: number,
  timedOut: boolean,
  error: string,
  signal: string | null
): Check {
  const reason = timedOut
    ? 'Stopped after 120 seconds.'
    : error || (signal ? 'Stopped by ' + signal : '');
  const output = stripVTControlCharacters(log)
    .split(/[\n\r]+/)
    .filter((line) => safeLine(line) && !/bearer\s|private key|cookie:|gh[pousr]_|sk-[\w-]{10}/i.test(line))
    .join('\n')
    .trim()
    .slice(-4000);
  return {
    command,
    status: reason || exitCode === null ? 'unknown' : exitCode === 0 ? 'pass' : 'fail',
    exitCode,
    durationMs,
    output: [reason, output].filter(Boolean).join('\n'),
  };
}

export async function executeVmBatch(
  repo: string,
  items: { command: string; bin: string; args: string[] }[],
  changed: () => void,
  signal?: AbortSignal,
  install?: boolean
): Promise<Map<string, CheckRun>> {
  // The deadline covers runner startup and snapshotting as well as installation
  // and the individual two-minute guest checks.
  const deadline = AbortSignal.timeout(600_000 + items.length * 125_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const vm = await startIsolatedRun({
      kind: 'check',
      repo,
      bin: items[0].bin,
      args: items[0].args,
      batch: items,
      install,
      signal: stop,
    });
    vm.child.stdin.end();
    vm.child.stdout.resume();
    vm.child.stderr.resume();
    const finished = await vm.finished;
    stop.throwIfAborted();
    if (!finished.output) throw Error('The isolated runner stopped before returning check results.');
    const parsed = JSON.parse(finished.output.toString('utf8')) as {
      changed: boolean;
      results: {
        command: string;
        setup?: boolean;
        exitCode: number | null;
        signal: string | null;
        timedOut: boolean;
        error: string;
        durationMs: number;
        output: string;
      }[];
    };
    if (parsed.changed) changed();
    const out = new Map<string, CheckRun>();
    for (const r of parsed.results) {
      const check = sanitizeCheckOutput(
        r.command,
        r.output,
        r.exitCode,
        r.durationMs,
        r.timedOut,
        r.error,
        r.signal
      );
      out.set(r.command, { check, setup: !!r.setup });
    }
    return out;
  } catch (error) {
    if (signal?.aborted) throw Error('Verification cancelled.');
    if (deadline.aborted) throw Error('The verification batch timed out during setup or execution.');
    throw error;
  }
}
