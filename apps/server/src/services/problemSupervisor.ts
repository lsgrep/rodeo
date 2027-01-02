import { parse } from 'partial-json';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { z } from 'zod';
import type { AgentOptions } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';
import { requestConfiguration } from './upgradePlanner.js';
import type { Publish } from './upgradeStream.js';

// Display only public plan/review fields, never private model or tool events.
export function supervisorDraft(text: string) {
  try {
    const draft = parse(text.trimStart().replace(/^`{3}(?:json)?\s*/i, ''));
    const rows: string[] = [];
    function add(...items: unknown[]) {
      const row = items.filter((s): s is string => typeof s === 'string' && !!s).join(' · ');
      if (row) rows.push(row.slice(0, 1500));
    }
    add(draft.title);
    if (Array.isArray(draft.actions)) for (const a of draft.actions) add(a?.kind, a?.title, a?.criterion);
    if (Array.isArray(draft.suggestions))
      for (const s of draft.suggestions.slice(0, 3)) add(s?.kind, s?.title, s?.why);
    add(draft.objective);
    add(draft.summary);
    add(draft.name);
    add(draft.tradeoff);
    for (const key of [
      'question',
      'reason',
      'claim',
      'conclusion',
      'limit',
      'next',
      'hypothesis',
      'experience',
      'risk',
      'test',
      'stopIf',
      'objection',
      'unknown',
      'changed',
    ])
      add(draft[key]);
    if (draft.recommendation) add('Recommendation', draft.recommendation);
    add(draft.rationale);
    if (Array.isArray(draft.assessments))
      for (const assessment of draft.assessments.slice(0, 10))
        add(assessment?.preference, assessment?.reason);
    if (draft.combined) {
      add(draft.combined.name, draft.combined.tradeoff);
      add(draft.combined.fromA, draft.combined.fromB, draft.combined.resolution);
    }
    for (const key of ['approaches', 'steps', 'criteria', 'checks'] as const) {
      if (!Array.isArray(draft[key])) continue;
      draft[key].slice(0, 10).forEach((item: any, i: number) => {
        if (key === 'approaches') add('Design ' + (i + 1), item?.name, item?.tradeoff);
        if (key === 'steps') add('Step ' + (i + 1), item?.title, item?.deliverable);
        if (key === 'criteria') add('Criterion ' + (i + 1), item);
        if (key === 'checks') add('Check ' + (i + 1), item?.status, item?.evidence);
      });
    }
    if (draft.nextStep) add('Next step', draft.nextStep);
    return rows.join('\n\n').slice(0, 32000);
  } catch {
    return '';
  }
}

// Schema-free requests use the preview parser and its narrower public summary.
export type StructuredCompletion = (
  prompt: string,
  publish: Publish,
  schema?: object,
  signal?: AbortSignal
) => Promise<unknown>;
export type Completion = (
  prompt: string,
  publish: Publish,
  schema: object,
  signal?: AbortSignal
) => Promise<unknown>;

export function claudeSupervisor(
  settings: AgentOptions,
  repo?: string,
  noWorkspace?: boolean,
  offline?: boolean
): Completion {
  return (prompt, publish, schema, signal) =>
    requestConfiguration(prompt, publish, settings, {
      schema,
      draft: supervisorDraft,
      repo,
      noWorkspace,
      offline,
      signal,
    });
}

// Normalize Zod-generated JSON Schemas for strict structured-output engines (e.g. OpenAI/Codex
// `--output-schema`), which reject any object schema whose `required` array omits a property.
export function strictJsonSchema<T>(node: T): T {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((item) => strictJsonSchema(item)) as unknown as T;
  const copy = { ...(node as Record<string, unknown>) };
  for (const key of ['items', 'anyOf', 'oneOf', 'allOf', 'definitions', '$defs']) {
    if (key in copy && copy[key] !== undefined) {
      copy[key] = strictJsonSchema(copy[key]);
    }
  }
  if (copy.properties && typeof copy.properties === 'object' && !Array.isArray(copy.properties)) {
    const props = { ...(copy.properties as Record<string, Record<string, unknown>>) };
    const req = new Set(Array.isArray(copy.required) ? (copy.required as string[]) : []);
    for (const [k, rawProp] of Object.entries(props)) {
      const prop = strictJsonSchema(rawProp);
      if (!req.has(k)) {
        const allowsNull =
          prop.type === 'null' ||
          (Array.isArray(prop.type) && prop.type.includes('null')) ||
          (Array.isArray(prop.anyOf) &&
            prop.anyOf.some(
              (branch) =>
                branch && typeof branch === 'object' && (branch as { type?: unknown }).type === 'null'
            ));
        props[k] = allowsNull ? prop : { anyOf: [prop, { type: 'null' }] };
      } else {
        props[k] = prop;
      }
    }
    copy.properties = props;
    copy.required = Object.keys(props);
    copy.additionalProperties = false;
  } else if (copy.type === 'object' && !('additionalProperties' in copy)) {
    copy.additionalProperties = false;
  }
  return copy as T;
}

export async function supervise<T extends z.ZodTypeAny>(
  complete: Completion,
  schema: T,
  prompt: string,
  publish: Publish,
  action:
    | 'plan'
    | 'review'
    | 'design'
    | 'comparison'
    | 'brief'
    | 'investigation'
    | 'challenge'
    | 'clue'
    | 'triage'
    | 'verification'
    | 'actions'
    | 'discovery'
    | 'split'
    | 'split review'
    | 'part check',
  agent = 'Claude Code',
  signal?: AbortSignal
): Promise<z.output<T>> {
  const format = strictJsonSchema(zodToJsonSchema(schema, { $refStrategy: 'none' }));
  let issue = '';
  for (let pass = 1; pass <= 2; pass++) {
    signal?.throwIfAborted();
    publish({
      kind: 'step',
      title:
        agent +
        ' · ' +
        {
          actions: 'Mapping findings to actions',
          triage: 'Choosing the next step',
          verification: 'Testing the claim against the sources',
          discovery: 'Looking for small, testable problems',
          plan: 'Designing the work plan',
          review: 'Checking each acceptance criterion',
          design: 'Proposing an independent design',
          comparison: 'Comparing anonymous designs',
          investigation: 'Exploring a possible explanation',
          clue: 'Checking the evidence and its limits',
          challenge: 'Challenging the proposals and identifying missing evidence',
          brief: 'Setting the objective and shared criteria',
          split: 'Dividing the work into parts',
          'split review': 'Reading the split',
          'part check': 'Judging the work',
        }[action] +
        ' · pass ' +
        pass,
    });
    let answer: unknown;
    try {
      answer = await complete(
        prompt +
          (issue ? '\nRegenerate a complete response. Correct the previous format error: ' + issue : ''),
        publish,
        format,
        signal
      );
    } catch (err) {
      if (!(err instanceof Error && 'statusCode' in err && err.statusCode === 422)) throw err;
      issue = 'The response was not valid JSON.';
    }
    if (answer !== undefined) {
      publish({ kind: 'step', title: 'Validating the ' + action + ' against the requested fields' });
      const valid = schema.safeParse(answer);
      if (valid.success) return valid.data;
      issue = valid.error.issues
        .slice(0, 5)
        // These refinements use fixed instructions. Never echo raw agent output.
        .map((i) =>
          (action === 'verification' ||
            action === 'actions' ||
            action === 'challenge' ||
            action === 'discovery' ||
            action === 'split' ||
            action === 'part check') &&
          i.code === 'custom'
            ? i.message
            : (i.path.join('.') || action) + ' · ' + i.code
        )
        .join(', ');
    } else if (!issue) issue = 'Empty response.';
    publish({
      kind: 'warning',
      title: pass === 1 ? 'Invalid response · retrying automatically' : 'Validation failed',
      detail: issue,
    });
  }
  fail(agent + ' could not produce a valid ' + action + ' after two attempts. ' + issue, 422);
}
