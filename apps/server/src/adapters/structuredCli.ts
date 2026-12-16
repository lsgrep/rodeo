import { startAppleRun } from '../apple/environment.js';
import type { ProviderId } from '@rodeo/protocol';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { buildUnattendedAgentEnv } from './agentBootstrap.js';

// Tool output can dwarf the final answer. Drain the provider stream as it arrives
// and let each decoder keep just its structured result and safe progress events.
export async function runStructuredCli(options: {
  bin: string;
  project?: {
    provider: ProviderId;
    session?: string;
    schema?: string;
    reply?: string;
    noWorkspace?: boolean;
  };
  args: string[];
  cwd: string;
  input: string;
  signal?: AbortSignal;
  timeout?: number;
  line: (line: string) => void;
  diagnostic?: (chunk: string) => void;
}) {
  const vm = options.project
    ? await startAppleRun({
        kind: 'agent',
        repo: options.cwd,
        args: options.args,
        signal: options.signal,
        ...options.project,
      })
    : undefined;
  return new Promise<{ error?: string | number; timedOut: boolean }>((resolve, reject) => {
    const child =
      vm?.child ??
      spawn(options.bin, options.args, {
        cwd: options.cwd,
        env: buildUnattendedAgentEnv(),
        signal: options.signal,
      });
    let timedOut = false;
    const stop = () => {
      if (vm) vm.cancel();
      else child.kill();
    };
    const onAbort = () => stop();
    if (vm) options.signal?.addEventListener('abort', onAbort, { once: true });
    const timeout = options.timeout
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, options.timeout)
      : undefined;
    let failure: string | undefined;
    child.on('error', (error: NodeJS.ErrnoException) => {
      failure = error.code ?? 'unknown';
    });
    child.on('close', async (code, signal) => {
      if (vm) options.signal?.removeEventListener('abort', onAbort);
      clearTimeout(timeout);
      try {
        await vm?.finished;
      } catch (error) {
        reject(error);
        return;
      }
      resolve({
        error: timedOut
          ? 'ETIMEDOUT'
          : (failure ?? (code === 0 ? undefined : (signal ?? code ?? 'unknown'))),
        timedOut: timedOut && !options.signal?.aborted,
      });
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => options.diagnostic?.(chunk));
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      try {
        options.line(line);
      } catch (err) {
        stop();
        reject(err);
      }
    });
    child.stdin.on('error', () => {}).end(options.input);
  });
}
