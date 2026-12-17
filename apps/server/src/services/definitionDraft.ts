import { targetSchema, extraTargets, validateTargets } from './goalMetrics.js';
import type { DefinitionDraft, ProviderId } from '@rodeo/protocol';
import { z } from 'zod';
import { fail } from '../db/systemVersions.js';
import { validCron } from './routineEngine.js';

const request = z
  .object({
    kind: z.enum(['goal', 'routine']),
    prompt: z.string().trim().min(1).max(6000),
  })
  .strict();
const text = z.string().trim().min(1).max(12000);
const title = z.string().trim().min(1).max(160);
const goal = targetSchema.extend({
  title,
  brief: text,
  additionalMetrics: extraTargets.optional(),
});
const goalList = z
  .object({ title, brief: text, metrics: z.array(targetSchema).max(12) })
  .strict();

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
  goal: [
    'Return {title,brief,metrics:[{metricLabel,baselineValue,targetValue,direction}]}. Use strings for values.',
    'One outcome can have multiple metrics. Include EVERY distinct requested target as its own entry. Never ask the user to choose one or provide current values. Use an empty string for any missing baseline. Do not invent starting values. Preserve units, target windows and constraints. Direction is higher or lower.',
    'For example, reach 2000 accounts and 70 DAU means two metrics (Accounts and DAU), both higher, with empty baselines. For qualitative outcomes return metrics: [] and keep the owner’s wording. Never invent a completion percentage or request a number.',
  ],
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
  if (!parsed.success) fail('Describe a goal or routine in up to 6,000 characters.');
  const { kind, prompt } = parsed.data;
  // Plain lists of count targets need no agent or assumed current values.
  if (kind === 'goal') {
    const counts = countTargets(prompt);
    if (counts) return counts;
  }
  const raw = await complete(
    [
      'Draft one new Rodeo ' + kind + '. Return only a JSON object. Use a short descriptive title.',
      'Mentions like @[Project · Atlas] or @[Goal · Weekly sales] are links already handled by Rodeo. Do not return link IDs or include mention syntax in the draft.',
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
  if (kind === 'goal') {
    const list = goalList.safeParse(raw);
    if (list.success && !list.data.metrics.length) {
      return { kind, title: list.data.title, brief: list.data.brief, metricLabel: '', baselineValue: '', targetValue: '', direction: 'higher' };
    }
    const result = goal.safeParse(
      list.success
        ? {
            title: list.data.title,
            brief: list.data.brief,
            ...list.data.metrics[0],
            additionalMetrics: list.data.metrics.slice(1),
          }
        : raw
    );
    if (!result.success) fail('Could not draft the goal. Try using the text directly.', 422);
    const additionalMetrics = validateTargets(
      result.data.metricLabel,
      result.data.additionalMetrics
    );
    return { kind, ...result.data, additionalMetrics };
  }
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

// Only parse simple, unqualified counts. Leave deadlines, rates, qualifiers,
// decreases and named projects to the natural language planner.
function countTargets(prompt: string): DefinitionDraft | undefined {
  if (!/^reach\s+/i.test(prompt) || prompt.length > 160) return;
  const title = prompt.replace(/[.!]$/, '');
  const parts = title.replace(/^reach\s+/i, '').split(/,?\s+(?:and|&)\s+|,\s+/i);
  if (parts.length < 2 || parts.length > 12) return;
  const targets = [];
  for (const part of parts) {
    const m = part.match(/^(\d{1,3}(?:,\d{3})+|\d+)\s+([a-z][a-z -]*)$/i);
    if (
      !m ||
      /\b(?:from|by|to|before|within|under|less|fewer|below|at|in|or|over|for|per|than|with|without|million|thousand|billion|k|m|b|and|not|each|except|unless)\b/i.test(
        m[2]
      )
    )
      return;
    const label = m[2].trim();
    targets.push({
      metricLabel: label[0].toUpperCase() + label.slice(1),
      baselineValue: '',
      targetValue: m[1],
      direction: 'higher' as const,
    });
  }
  const [first, ...rest] = targets;
  return {
    kind: 'goal',
    title,
    brief: prompt,
    ...first,
    additionalMetrics: validateTargets(first.metricLabel, rest),
  };
}
