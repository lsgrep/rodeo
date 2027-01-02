import { targetSchema, extraTargets, validateTargets } from './goalMetrics.js';
import type { DefinitionDraft, ProviderId } from '@rodeo/protocol';
import { z } from 'zod';
import { fail } from '../db/systemVersions.js';
import { onFail, reportSources, triggerKind } from './routineChoices.js';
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
    shape: z.enum(['prompt', 'command', 'metrics']).default('prompt'),
    triggerKind,
    cronExpr: text.nullish(),
    catchUpOnWake: z.boolean().default(true),
    checkCommand: text.nullish(),
    reportSources: reportSources.nullish(),
    onFail: onFail.nullish(),
    provider: z.enum(['claude', 'codex', 'agy']).optional(),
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
    'Return {title,shape,triggerKind,cronExpr,catchUpOnWake,checkCommand,reportSources,onFail,provider,promptTemplate}.',
    'shape is what the routine does. Use prompt to ask an agent, with a standalone instruction in promptTemplate that preserves constraints. This is the default. Use command only when the user supplied an exact shell command and copy it into checkCommand. Never generate shell commands. Use metrics only to read numbers from these reportSources: supabase (accounts and signups), ga4 (visitors and sessions), searchConsole (Google Search clicks and impressions), chatSessions (sessions with chat).',
    'triggerKind is manual by default, schedule for a numeric five-field cronExpr in local time (Sunday 0), or event when an agent should start after a GitHub CI failure. Omit cronExpr unless scheduled. catchUpOnWake defaults to true.',
    'onFail is for command and metrics only: save (only keep the result), inbox (tell the user) or agent (ask an agent to fix it). Omit it unless the user says what a failure should lead to. With agent, put their instructions for the fix in promptTemplate. Otherwise omit promptTemplate for command and metrics.',
    'Omit provider unless explicitly requested. Use claude, codex or agy (Antigravity) when named. For blueprints or custom workspace and approval settings, refer the user to Advanced settings.',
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
  const { cronExpr, checkCommand, reportSources: sources, onFail: asked, promptTemplate, ...values } = result.data;
  const agent = values.shape === 'prompt';
  if (values.triggerKind === 'schedule' ? !validCron(cronExpr) : !!cronExpr)
    fail('Say when it should run, in local time, or run it by hand.', 422);
  if (values.triggerKind === 'event' && !agent)
    fail('Only an agent can start when CI fails. Choose a schedule or run it by hand.', 422);
  if (values.shape === 'command' ? !checkCommand || !prompt.includes(checkCommand) : !!checkCommand)
    fail('Include the exact shell command, or choose Run a command and enter it.', 422);
  if ((values.shape === 'metrics') !== !!sources)
    fail('Name the numbers to read, or choose Read metrics.', 422);
  if (agent && !promptTemplate) fail('Describe what the agent should do.', 422);
  const onFailure = agent ? undefined : (asked ?? 'inbox');
  return {
    kind,
    ...values,
    provider: values.provider ?? defaultProvider,
    cronExpr: cronExpr ?? undefined,
    checkCommand: checkCommand ?? undefined,
    reportSources: sources ?? undefined,
    onFail: onFailure,
    promptTemplate: agent || onFailure === 'agent' ? promptTemplate : '',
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
