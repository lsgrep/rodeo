import { startAppleRun } from '../apple/environment.js';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { requiredChecks, type EvaluationContract, type ProblemEvaluation } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';
import { safeLine } from './upgradeContext.js';
import type { Publish } from './upgradeStream.js';

type Recipe = { file?: string; args: string[] };
const maxManifest = 512 * 1024;
const verificationName = /(?:^|[-:])(test|tests|lint|typecheck|check|verify|eval)(?:$|[-:])/;
const safeName = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/;

function committed(repo: string, ref: string) {
  return execFileSync('git', ['show', ref], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: maxManifest,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

// Reconstruct the command and argv from the original commit on every run.
// The UI and the model can only reference a label in this map.
function recipes(repo: string, baseCommit: string) {
  const result = new Map<string, Recipe>();
  result.set('git diff --check', {
    args: ['git', 'diff', '--no-ext-diff', '--no-textconv', '--check', baseCommit, '--'],
  });
  try {
    const pkg = JSON.parse(committed(repo, baseCommit + ':package.json'));
    const manager = /^(pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1] ?? 'npm';
    for (const name of Object.keys(pkg.scripts ?? {}).sort()) {
      if (!safeName.test(name) || !verificationName.test(name) || typeof pkg.scripts[name] !== 'string')
        continue;
      const args = [manager, 'run', name];
      result.set(args.join(' '), { file: 'package.json', args });
    }
  } catch {
    /* Optional manifest. */
  }
  try {
    for (const match of committed(repo, baseCommit + ':Makefile').matchAll(/^([a-zA-Z0-9_.-]+)\s*:(?!=)/gm)) {
      const name = match[1];
      if (safeName.test(name) && verificationName.test(name))
        result.set('make ' + name, { file: 'Makefile', args: ['make', '-f', 'Makefile', name] });
    }
  } catch {
    /* Optional Makefile. */
  }
  return result;
}

export function requiresObservation(text: string) {
  return /\b(after (?:the )?(?:rollout|release|deployment)|post[- ](?:release|launch|deployment|rollout)|shadow[- ]mode report|real (?:users|turns|traffic))\b/i.test(
    text
  );
}

export function evaluationDraft(repo: string, criteria: string[]) {
  let baseCommit = '';
  try {
    baseCommit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return {};
  }
  const availableChecks = [...recipes(repo, baseCommit).keys()];
  const contract: EvaluationContract = {
    baseCommit,
    rules: criteria.map((text) => {
      if (requiresObservation(text)) return { stage: 'observe', checks: [] };
      const checks = availableChecks.filter((label) => {
        const pattern = label.replace(/^(pnpm|bun|yarn) run /, '$1 ').replaceAll('.', '\\.');
        return new RegExp(
          '(?:^|[^\\w:-])' + pattern.replace(/^(pnpm|bun|yarn) /, '$1 (?:run )?') + '(?![\\w:-])'
        ).test(text);
      });
      return { stage: 'review', checks: checks.slice(0, 4) };
    }),
  };
  return { availableChecks, contract };
}

export function validateContract(contract: EvaluationContract, count: number, options: string[]) {
  if (contract.rules.length !== count || !contract.rules.some((rule) => rule.stage === 'review'))
    fail('Choose at least one criterion for review before observation.');
  for (const rule of contract.rules) {
    if (
      (rule.stage === 'observe' && rule.checks.length) ||
      rule.checks.some((name) => !options.includes(name))
    )
      fail('Choose available project checks for review criteria only.');
  }
}

function unchanged(repo: string, baseCommit: string, file: string) {
  try {
    const path = join(repo, file);
    const stat = lstatSync(path);
    return (
      stat.isFile() &&
      stat.size <= maxManifest &&
      readFileSync(path, 'utf8') === committed(repo, baseCommit + ':' + file)
    );
  } catch {
    return false;
  }
}

type Check = ProblemEvaluation['checks'][number];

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

async function executeHostGit(repo: string, command: string, args: string[]): Promise<Check> {
  const start = Date.now();
  const child = spawn('/usr/bin/git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: repo,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', GIT_TERMINAL_PROMPT: '0' },
  });
  return new Promise((resolve) => {
    let log = '';
    let timedOut = false;
    let error = '';
    const collect = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-16384);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }, 120000);
    child.once('error', () => {
      error = 'Could not launch git. Check the local installation.';
    });
    child.once('close', (exitCode, signal) => {
      clearTimeout(timer);
      resolve(
        sanitizeCheckOutput(command, log, exitCode, Date.now() - start, timedOut, error, signal)
      );
    });
  });
}

async function executeVmBatch(
  repo: string,
  items: { command: string; bin: string; args: string[] }[],
  changed: () => void,
  signal?: AbortSignal
): Promise<Map<string, Check>> {
  if (signal?.aborted) throw new Error('Verification cancelled.');
  const vm = await startAppleRun({
    kind: 'check',
    repo,
    bin: items[0].bin,
    args: items[0].args,
    batch: items,
  });
  const onAbort = () => vm.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) vm.cancel();
  vm.child.stdin.end();
  vm.child.stdout.resume();
  vm.child.stderr.resume();
  // Allow up to 10m for initial dependency bootstrap + 120s per check command
  const totalBudgetMs = 600_000 + items.length * 125_000;
  const timer = setTimeout(() => vm.cancel(), totalBudgetMs);
  timer.unref();
  try {
    const finished = await vm.finished;
    if (!finished.output) throw Error('No check results returned from VM.');
    const parsed = JSON.parse(finished.output.toString('utf8')) as {
      changed: boolean;
      results: {
        command: string;
        exitCode: number | null;
        signal: string | null;
        timedOut: boolean;
        error: string;
        durationMs: number;
        output: string;
      }[];
    };
    if (parsed.changed) changed();
    const out = new Map<string, Check>();
    for (const r of parsed.results) {
      out.set(
        r.command,
        sanitizeCheckOutput(
          r.command,
          r.output,
          r.exitCode,
          r.durationMs,
          r.timedOut,
          r.error,
          r.signal
        )
      );
    }
    return out;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(timer);
  }
}

export async function runEvaluation(
  repo: string,
  contract: EvaluationContract,
  evidenceId: string,
  publish: Publish,
  signal?: AbortSignal
): Promise<ProblemEvaluation> {
  const allowed = recipes(repo, contract.baseCommit);
  const commands = requiredChecks(contract);

  const startedAt = new Date().toISOString();
  const precomputed = new Map<string, Check>();
  const vmBatch: { command: string; bin: string; args: string[] }[] = [];
  let invalidated = false;

  for (const command of commands) {
    const recipe = allowed.get(command);
    if (!recipe || (recipe.file && !unchanged(repo, contract.baseCommit, recipe.file))) {
      precomputed.set(command, {
        command,
        status: 'unknown',
        exitCode: null,
        durationMs: 0,
        output:
          'The check definition changed or is unavailable. Restore the original manifest to run it.',
      });
    } else if (recipe.args[0] !== 'git') {
      const [bin, ...args] = recipe.args;
      vmBatch.push({ command, bin, args });
    }
  }

  let vmResults: Map<string, Check> | undefined;
  let vmError: string | undefined;
  if (vmBatch.length) {
    publish({
      kind: 'step',
      title:
        vmBatch.length === 1
          ? 'Running ' + vmBatch[0].command
          : `Running ${vmBatch.length} verification checks in isolated VM`,
    });
    vmResults = await executeVmBatch(
      repo,
      vmBatch,
      () => {
        invalidated = true;
      },
      signal
    ).catch((err) => {
      vmError = err instanceof Error ? err.message : undefined;
      return undefined;
    });
  }

  const checks: Check[] = [];
  for (const command of commands) {
    const recipe = allowed.get(command);
    let result = precomputed.get(command);
    if (!result) {
      if (recipe?.args[0] === 'git') {
        publish({ kind: 'step', title: 'Running ' + command });
        result = await executeHostGit(repo, command, recipe.args.slice(1));
      } else {
        result = vmResults?.get(command) ?? {
          command,
          status: 'unknown',
          exitCode: null,
          durationMs: 0,
          output: vmError || 'Apple VM check unavailable. Check Apple Container and run npx rdo.run setup:apple.',
        };
      }
    }
    checks.push(result);
    publish({
      kind: result.status === 'pass' ? 'evidence' : 'warning',
      title: command + ' · ' + result.status + ' · ' + result.durationMs + ' ms',
      detail: result.output,
    });
  }
  if (invalidated)
    publish({
      kind: 'warning',
      title: 'A check changed its VM copy. Review the check before accepting this result.',
    });
  return {
    invalidated: invalidated || undefined,
    id: randomUUID(),
    startedAt,
    finishedAt: new Date().toISOString(),
    evidenceId,
    checks,
  };
}
