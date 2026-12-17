import { PassThrough } from 'node:stream';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { parse } from 'partial-json';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { z } from 'zod';
import type { AgentOptions, ExecutionPlan, ProblemStreamEvent, UpgradeActivity } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';
import { requestConfiguration } from './upgradePlanner.js';
import type { Publish } from './upgradeStream.js';

const line = z.string().trim().min(1).max(1200);
export const planSchema = z.object({
  title: line.max(100),
  objective: line,
  approaches: z
    .array(z.object({ name: line.max(100), tradeoff: line }))
    .min(2)
    .max(3),
  steps: z
    .array(z.object({ title: line.max(120), deliverable: line }))
    .min(1)
    .max(10),
  criteria: z.array(line).min(1).max(10),
});
export const reviewSchema = z.object({
  summary: line,
  checks: z.array(z.object({ status: z.enum(['pass', 'fail', 'unknown']), evidence: line })),
  nextStep: z.string().trim().max(1200),
});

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
  noWorkspace?: boolean
): Completion {
  return (prompt, publish, schema, signal) =>
    requestConfiguration(prompt, publish, settings, {
      schema,
      draft: supervisorDraft,
      repo,
      noWorkspace,
      signal,
    });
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
    | 'discovery',
  agent = 'Claude Code',
  signal?: AbortSignal
): Promise<z.output<T>> {
  const format = zodToJsonSchema(schema, { $refStrategy: 'none' });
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
            action === 'discovery') &&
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

export function problemResponse<T extends ExecutionPlan | number>(
  req: FastifyRequest,
  reply: FastifyReply,
  work: (publish: Publish, activity: UpgradeActivity[]) => Promise<T>
) {
  const stream = req.headers.accept?.includes('application/x-ndjson') ? new PassThrough() : undefined;
  const start = Date.now();
  function send(frame: ProblemStreamEvent) {
    if (stream && !stream.destroyed) stream.write(JSON.stringify(frame) + '\n');
  }
  const activity: UpgradeActivity[] = [];
  const publish: Publish = (entry) => {
    const event = { ...entry, elapsedMs: Date.now() - start };
    const previous = event.key ? activity.findIndex((e) => e.key === event.key) : -1;
    if (previous !== -1) activity.splice(previous, 1);
    activity.push(event);
    send({ type: 'activity', event });
  };
  const operation = work(publish, activity);
  if (!stream) return operation;
  reply.type('application/x-ndjson').header('Cache-Control', 'no-store').header('X-Accel-Buffering', 'no');
  void operation
    .then((result) =>
      send(
        typeof result === 'number'
          ? { type: 'discovery', discovery: result }
          : { type: 'problem', problem: result }
      )
    )
    .catch((error) => {
      const message =
        error instanceof Error && 'statusCode' in error
          ? error.message
          : 'Rodeo stopped unexpectedly. Check the server log.';
      if (!(error instanceof Error && 'statusCode' in error)) req.log.error(error);
      publish({ kind: 'error', title: message });
      send({ type: 'error', message });
    })
    .finally(() => stream.end());
  return reply.send(stream);
}
