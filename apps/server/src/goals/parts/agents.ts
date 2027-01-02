import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { agentNames, type AgentDefaults } from '@rodeo/protocol';
import { investigators, type Investigator } from '@rodeo/protocol/pro';
import { cancelProcessesForTarget, runHeadlessAgentTurn } from '../../adapters/cliRunner.js';
import { isolatedProviderConfigured } from '../../apple/gateway.js';
import { profileBusy } from '../../apple/profiles.js';
import type { RodeoDb } from '../../db/database.js';
import { agyDesigner } from '../../services/agyDesigner.js';
import { codexDesigner } from '../../services/designComparison.js';
import { executeVmBatch } from '../../services/problemEvaluation.js';
import { claudeSupervisor, supervise, type Completion } from '../../services/problemSupervisor.js';

// How the parts engine reaches agents and containers. Tests replace all of it.

interface Turn {
  // Works on a copy of this checkout, inside a container.
  dir: string;
  prompt: string;
  signal: AbortSignal;
  progress: (headline: string) => void;
}

export interface CommandRun {
  status: 'pass' | 'fail' | 'unknown';
  output: string;
  exitCode: number | null;
  // The project's packages did not install, so the command never ran.
  setup: boolean;
}

export interface PartAgents {
  // Agents that can take a turn, the owner's default first.
  connected(): Investigator[];
  // Other work on this computer has the agent's only seat.
  taken(agent: Investigator): boolean;
  // An answer in a fixed format. Changes nothing.
  ask<T extends z.ZodTypeAny>(
    agent: Investigator,
    turn: Turn & { schema: T; action: 'split' | 'split review' | 'part check' | 'probe' }
  ): Promise<z.output<T>>;
  // Leaves its changes in the checkout and returns what the agent said last.
  build(agent: Investigator, turn: Turn & { id: string }): Promise<string>;
  // Runs check commands on a copy, offline. The answers are in the same order.
  run(dir: string, commands: string[], signal: AbortSignal): Promise<CommandRun[]>;
}

// The agent has used up its allowance for now. That says nothing about the work.
export class AgentLimit extends Error {}

// Claude's container sign-in / OAuth session failed even after immediate retries.
export class AgentSignIn extends Error {}

const limited =
  /(?:reached|hit) (?:a|an|its|your|the) (?!response)(?:[\w-]+ ){0,4}(?:limit|quota)\b|usage limit reached|insufficient AI credits|insufficient_quota|temporarily throttled|\bHTTP 429\b|\b429 Too Many Requests\b|\b529 Overloaded\b|\brate_limit_error\b|\brate limit exceeded\b|\bquota exceeded\b|\bresource_exhausted\b|\boverloaded_error\b/i;
export const asLimit = (error: unknown, said = '') => {
  const message = error instanceof Error ? error.message : said;
  return limited.test(message) ? new AgentLimit(message.slice(0, 300)) : error;
};

const claudeSignIn =
  /claude needs to sign in|check cli sign-in|not logged in|please log ?in|authentication[_\s-]?error|invalid[_\s-]?api[_\s-]?key|\bHTTP 401\b|\b401 Unauthorized\b|oauth.*(?:expired|invalid|failed)/i;
export const isClaudeSignIn = (error: unknown, said = '') => {
  const message = error instanceof Error ? error.message : said;
  return claudeSignIn.test(message);
};

async function sleep(ms: number, signal: AbortSignal) {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retryClaudeSignIn<T>(
  run: () => Promise<T>,
  {
    signal,
    onRetry,
    retries = 2,
    delayMs = 1500,
  }: { signal: AbortSignal; onRetry?: (attempt: number, error: unknown) => void; retries?: number; delayMs?: number }
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (signal.aborted || !isClaudeSignIn(error) || attempt >= retries) throw error;
      onRetry?.(attempt + 1, error);
      await sleep(delayMs * (attempt + 1), signal);
      signal.throwIfAborted();
    }
  }
}

const lockFiles = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

function designer(agent: Investigator, settings: AgentDefaults, dir: string, offline?: boolean): Completion {
  if (agent === 'claude') return claudeSupervisor(settings.claude, dir, undefined, offline);
  if (agent === 'codex') return codexDesigner(settings.codex, undefined, dir, undefined, offline);
  return agyDesigner(settings.agy, undefined, dir, undefined, offline);
}

export function partAgents(db: Pick<RodeoDb, 'versions'>): PartAgents {
  return {
    connected() {
      const { provider } = db.versions.agents();
      const rest = investigators.filter((agent) => agent !== provider);
      return [provider, ...rest].filter(isolatedProviderConfigured);
    },
    taken: (agent) => agent !== 'codex' && profileBusy(agent),
    async ask(agent, { dir, prompt, schema, action, signal, progress }) {
      const complete = designer(agent, db.versions.agents(), dir, false);
      const publish = (event: { title: string }) => progress(event.title);
      const supervisorAction = action === 'probe' ? 'challenge' : action;
      const attempt = () => supervise(complete, schema, prompt, publish, supervisorAction, agentNames[agent], signal);
      try {
        return agent === 'claude'
          ? await retryClaudeSignIn(attempt, {
              signal,
              onRetry: (n) => progress(`Claude sign-in hiccup · retrying (${n}/2)`),
            })
          : await attempt();
      } catch (error) {
        if (agent === 'claude' && isClaudeSignIn(error)) {
          throw new AgentSignIn((error instanceof Error ? error.message : String(error)).slice(0, 300));
        }
        throw asLimit(error);
      }
    },
    async build(agent, { id, dir, prompt, signal, progress }) {
      signal.throwIfAborted();
      const stop = () => cancelProcessesForTarget(id);
      signal.addEventListener('abort', stop, { once: true });
      const attempt = async () => {
        const result = await runHeadlessAgentTurn({
          provider: agent,
          prompt,
          cwd: dir,
          targetId: id,
          settings: db.versions.agents()[agent],
          autonomyMode: 'autonomous',
          isolatedPrototype: true,
          onProgress: ({ headline }) => progress(headline),
        });
        signal.throwIfAborted();
        if (result.exitCode === 0 && !result.interrupted && !result.failure) return result.finalAnswer ?? result.text;
        const said = result.failure ?? result.text.slice(-600);
        throw asLimit(undefined, said) ?? Error(agentNames[agent] + ' stopped before finishing. ' + said.slice(-300));
      };
      try {
        return agent === 'claude'
          ? await retryClaudeSignIn(attempt, {
              signal,
              onRetry: (n) => progress(`Claude sign-in hiccup · retrying (${n}/2)`),
            })
          : await attempt();
      } catch (error) {
        if (agent === 'claude' && isClaudeSignIn(error)) {
          throw new AgentSignIn((error instanceof Error ? error.message : String(error)).slice(0, 300));
        }
        throw error;
      } finally {
        signal.removeEventListener('abort', stop);
      }
    },
    async run(dir, commands, signal) {
      const install = lockFiles.some((file) => existsSync(join(dir, file)));
      const items = commands.map((command, index) => ({ command: String(index), bin: 'sh', args: ['-c', command] }));
      const results = await executeVmBatch(dir, items, () => {}, signal, install);
      return items.map(({ command }): CommandRun => {
        const ran = results.get(command);
        if (!ran) return { status: 'unknown', output: 'This command did not run.', exitCode: null, setup: false };
        const { status, output, exitCode } = ran.check;
        return { status, output: output ?? '', exitCode, setup: ran.setup };
      });
    },
  };
}
