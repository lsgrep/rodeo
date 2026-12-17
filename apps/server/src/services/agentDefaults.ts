import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { agentEfforts, type AgentOptions, type ProviderId } from '@rodeo/protocol';
import { z } from 'zod';

// Allow CLI aliases and model IDs only. Each value is passed as one argv entry.
const model = z
  .string()
  .trim()
  .max(128)
  .regex(
    /^(?:[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?)?$/,
    'Enter a model ID or leave it blank for the CLI default.'
  );
function options(provider: ProviderId) {
  return z.object({ model, effort: z.enum(['', ...agentEfforts[provider]]) }).strict();
}
export const agentSchema = z
  .object({
    provider: z.enum(['claude', 'codex', 'agy']),
    claude: options('claude'),
    codex: options('codex'),
    agy: options('agy'),
  })
  .strict();
export const launchOptionsSchema = options;
export const launchAgentOptionsSchema = z
  .object({
    claude: options('claude').optional(),
    codex: options('codex').optional(),
    agy: options('agy').optional(),
  })
  .strict();

// A launch may choose its own model and effort. Blank fields keep the saved defaults.
// Antigravity model IDs name their effort, so a chosen Antigravity model drops the saved effort.
export function withDefaults(provider: ProviderId, defaults: AgentOptions, launch?: AgentOptions): AgentOptions {
  if (provider === 'agy' && launch?.model) return { model: launch.model, effort: launch.effort };
  return { model: launch?.model || defaults.model, effort: launch?.effort || defaults.effort };
}

export function modelArgs(
  provider: ProviderId,
  settings?: AgentOptions,
  effortOverride?: string
): string[] {
  const args = settings?.model ? ['--model', settings.model] : [];
  const effort = effortOverride || settings?.effort;
  if (effort) {
    if (provider === 'codex') args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
    else args.push('--effort', effort);
  }
  return args;
}

function ids(values: unknown[]) {
  return [...new Set(values.filter((s): s is string => !!s && model.safeParse(s).success))].slice(
    0,
    100
  );
}

export async function modelChoices(agy: string | null): Promise<Record<ProviderId, string[]>> {
  const choices: Record<ProviderId, string[]> = {
    claude: ['opus', 'sonnet', 'haiku', 'fable'],
    codex: [],
    agy: [],
  };
  try {
    const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json');
    const cache = JSON.parse(await readFile(file, 'utf8'));
    choices.codex = ids(
      cache.models
        .filter((m: { visibility: string }) => m.visibility === 'list')
        .map((m: { slug: string }) => m.slug)
    );
  } catch {
    /* Custom IDs remain available without a local catalogue. */
  }
  if (agy) {
    try {
      const { stdout } = await promisify(execFile)(agy, ['models'], {
        cwd: tmpdir(),
        timeout: 6000,
        maxBuffer: 128 * 1024,
      });
      choices.agy = ids(
        stdout
          .split(/\r?\n/)
          .filter((line) => line.includes('\t'))
          .map((line) => line.split('\t')[0])
      );
    } catch {
      /* Listing models may require a signed-in CLI. */
    }
  }
  return choices;
}
