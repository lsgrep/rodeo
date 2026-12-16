import type { DefinitionDraft, ProviderId } from '@rodeo/protocol';
import { z } from 'zod';
import { fail } from '../db/systemVersions.js';
import { validCron } from './routineEngine.js';

const request = z
  .object({
    kind: z.literal('routine'),
    prompt: z.string().trim().min(1).max(6000),
  })
  .strict();
const text = z.string().trim().min(1).max(12000);
const title = z.string().trim().min(1).max(160);
const routine = z
  .object({
    title,
    triggerKind: z.enum(['manual', 'schedule', 'event', 'check']),
    cronExpr: text.nullish(),
    catchUpOnWake: z.boolean().default(true),
    provider: z.enum(['claude', 'codex', 'agy']).optional(),
    shape: z.enum(['prompt', 'saved_check']).default('prompt'),
    checkCommand: text.nullish(),
    promptTemplate: z.string().trim().max(12000).default(''),
  })
  .strict();

const instructions = {
  routine: [
    'Return {title,triggerKind,cronExpr,catchUpOnWake,provider,shape,promptTemplate,checkCommand}.',
    'triggerKind is manual by default, event for GitHub CI failure, schedule for a numeric five-field cronExpr in local time (Sunday 0), or check for a shell failure. Omit cronExpr unless scheduled. catchUpOnWake defaults to true.',
    'Omit provider unless explicitly requested. Use claude, codex or agy (Antigravity) when named. Use shape prompt and a standalone agent instruction for promptTemplate, preserving constraints. Use saved_check only for explicit command snapshots.',
    'Only supply checkCommand for check or saved_check, copying an exact command the user supplied. Never generate shell commands. For blueprints or custom workspace and approval settings, refer the user to Advanced settings.',
  ],
};

// Drafting cannot write a record or choose a repository, approval policy or workspace.
export async function draftDefinition(
  body: unknown,
  complete: (input: string) => Promise<unknown>,
  defaultProvider: ProviderId = 'claude'
): Promise<DefinitionDraft> {
  const parsed = request.safeParse(body);
  if (!parsed.success) fail('Describe a routine in up to 6,000 characters.');
  const { kind, prompt } = parsed.data;
  const raw = await complete(
    [
      'Draft one new Rodeo ' + kind + '. Return only a JSON object. Use a short descriptive title.',
      'Mentions like @[Project · Atlas] are links already handled by Rodeo. Do not return link IDs or include mention syntax in the draft.',
      'Do not perform the task. If ambiguous or unsupported return {"clarification":"one short question or instruction"}.',
      ...instructions[kind],
      'User request: ' + JSON.stringify(prompt),
    ].join('\n')
  );
  const question = z
    .object({ clarification: text.max(500) })
    .strict()
    .safeParse(raw);
  if (question.success) fail(question.data.clarification, 422);
  const result = routine.safeParse(raw);
  if (!result.success)
    fail('Could not draft the routine. Describe when to run and what to do.', 422);
  const { cronExpr, checkCommand, ...values } = result.data;
  const scheduled = values.triggerKind === 'schedule';
  const command = values.triggerKind === 'check' || values.shape === 'saved_check';
  if (scheduled ? !validCron(cronExpr) : !!cronExpr)
    fail('Specify a schedule in local time or choose a manual trigger.', 422);
  if (command ? !checkCommand || !prompt.includes(checkCommand) : !!checkCommand)
    fail('Include the exact shell command or enter it in Advanced settings.', 422);
  if (values.shape === 'prompt' && !values.promptTemplate)
    fail('Describe what the agent should do.', 422);
  return {
    kind,
    ...values,
    provider: values.provider ?? defaultProvider,
    cronExpr: cronExpr ?? undefined,
    checkCommand: checkCommand ?? undefined,
  };
}
