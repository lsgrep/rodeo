import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  flowGateModes,
  maxPartsLimit,
  projectClaimsToGoalGraph,
  type GoalPartsCommand,
  type GoalPartsLive,
} from '@rodeo/protocol/pro';
import type { RodeoDb } from '../../db/database.js';
import { fail } from '../../db/systemVersions.js';
import type { ClaimMemory } from './memory.js';
import type { owner } from './owner.js';
import type { PartsRunner } from './runner.js';
import type { PartsStore } from './store.js';
import { partsView } from './view.js';

const promise = z.string().trim().min(1).max(8000);
const words = z.string().trim().min(1).max(2000);
const turns = z.number().int().min(1).max(maxPartsLimit);
const id = z.string().min(1).max(200);

const previewQuery = z.object({
  commit: id,
  path: z.string().max(4096).refine(path =>
    !path.includes('\0') && path.split('/').every(segment => segment && segment !== '.' && segment !== '..')
  ),
});

const partCheckSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(1200),
    command: z.string().trim().min(1).max(500).optional(),
    positiveControl: z
      .object({
        faultCommand: z.string().trim().min(1).max(500),
        description: z.string().trim().max(400).optional(),
      })
      .optional(),
    source: z.enum(['joint', 'owner', 'probe']).optional(),
    between: z.array(id).max(12).optional(),
  })
  .strict();

const measureSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    metric: z.string().trim().min(1).max(120),
    command: z.string().trim().min(1).max(500),
    baseline: z.number().finite().optional(),
    direction: z.enum(['higher', 'lower']),
    target: z.number().finite().optional(),
    minDelta: z.number().finite().optional(),
    guardrail: z.boolean().optional(),
  })
  .strict();

const observeSchema = z
  .object({
    source: z.enum(['command', 'routine', 'reading']),
    description: z.string().trim().min(1).max(600),
    untilAt: z.string().trim().min(1).max(80).optional(),
    command: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

const command = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('build'),
      promise,
      limit: turns,
      flow: z.string().trim().min(1).max(80).optional(),
      gate: z.enum(flowGateModes).optional(),
      maxDepth: z.number().int().min(0).max(3).optional(),
      checks: z.array(partCheckSchema).max(12).optional(),
      measures: z.array(measureSchema).max(12).optional(),
      observe: observeSchema.optional(),
      pipelineId: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  z.object({ action: z.literal('approve'), revision: z.number().int().min(1).optional() }).strict(),
  z.object({ action: z.literal('replan'), note: words, revision: z.number().int().min(1).optional() }).strict(),
  z.object({ action: z.literal('stop') }).strict(),
  z.object({ action: z.literal('continue') }).strict(),
  z
    .object({
      ...{ action: z.literal('answer'), part: id },
      ...{
        note: words.optional(),
        turns: turns.optional(),
        pass: z.boolean().optional(),
        revision: z.number().int().min(1).optional(),
        expectedKind: z.enum(['plan', 'limit', 'stuck', 'unsure', 'lost', 'fit', 'agent', 'effect']).optional(),
      },
    })
    .strict(),
  z
    .object({ action: z.literal('change'), part: id, promise: promise.optional(), check: words.optional() })
    .strict(),
  z
    .object({
      action: z.literal('observe'),
      part: id,
      observed: z.number().finite().optional(),
      pass: z.boolean().optional(),
      evidence: words,
    })
    .strict(),
  z.object({ action: z.literal('accept') }).strict(),
  z.object({ action: z.literal('archive') }).strict(),
  z.object({ action: z.literal('remove') }).strict(),
]) satisfies z.ZodType<GoalPartsCommand>;

export function registerPartRoutes(
  app: FastifyInstance,
  runner: PartsRunner,
  act: ReturnType<typeof owner>,
  deps?: { db?: Pick<RodeoDb, 'getGoal'>; memory?: ClaimMemory; store?: PartsStore }
) {
  const extrasFor = (goalId: string) => {
    const projectId = deps?.db?.getGoal(goalId)?.projectId;
    return {
      pastRuns: deps?.store?.listRuns(goalId),
      trackRecords: projectId ? deps?.memory?.listFlowTrackRecords(projectId) : undefined,
    };
  };
  const show = (goal: string) => partsView(act.find(goal), runner.resting(), extrasFor(goal));

  app.get<{ Params: { id: string }; Querystring: { run?: string } }>('/api/goals/:id/parts', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const goalId = req.params.id;
    const runId = typeof req.query.run === 'string' ? req.query.run : undefined;
    if (runId && deps?.store) {
      const archived = deps.store.getRun(goalId, runId);
      if (!archived) return fail('Archived Claim run not found.', 404);
      const extras = extrasFor(goalId);
      return {
        ...archived.view,
        ...(extras.pastRuns?.length ? { pastRuns: extras.pastRuns } : {}),
        ...(extras.trackRecords?.length ? { trackRecords: extras.trackRecords } : {}),
      };
    }
    return show(goalId);
  });

  app.get<{ Params: { id: string } }>('/api/goals/:id/parts/history', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const goalId = req.params.id;
    const extras = extrasFor(goalId);
    return {
      pastRuns: extras.pastRuns ?? [],
      trackRecords: extras.trackRecords ?? [],
    };
  });

  app.get<{ Params: { id: string }; Querystring: { run?: string } }>('/api/goals/:id/parts/diff', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const runId = typeof req.query.run === 'string' ? req.query.run : undefined;
    return act.diff(req.params.id, runId);
  });

  app.get<{ Params: { id: string } }>('/api/goals/:id/parts/diff/preview', async (req, reply) => {
    const input = previewQuery.safeParse(req.query);
    if (!input.success) fail('Invalid preview request.', 400);
    const { commit, path } = input.data;
    const { type, bytes } = await act.preview(req.params.id, commit, path);
    return reply.header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'attachment')
      .type(type).send(bytes);
  });

  app.post<{ Params: { id: string } }>('/api/goals/:id/parts/studio', async (req) => {
    return act.openStudio(req.params.id);
  });

  app.get<{ Params: { id: string } }>('/api/goals/:id/parts/live', async (req, reply): Promise<GoalPartsLive> => {
    reply.header('Cache-Control', 'private, no-store');
    const turns = [...act.find(req.params.id).running];
    return Object.fromEntries(turns.flatMap(([turn, { headline }]) => (headline ? [[turn, headline]] : [])));
  });

  // Strangler-fig projection: expose unified Claim graph as a read-compatible GoalGraph
  // plus Flow empirical track records for the project.
  app.get<{ Params: { id: string } }>('/api/goals/:id/claims/graph', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const goalId = req.params.id;
    const view = show(goalId);
    const projectId = deps?.db?.getGoal(goalId)?.projectId ?? 'default';
    return {
      graph: projectClaimsToGoalGraph(goalId, projectId, view),
      trackRecords: deps?.memory?.listFlowTrackRecords(projectId) ?? [],
    };
  });

  app.post<{ Params: { id: string } }>('/api/goals/:id/parts', async (req) => {
    const goal = req.params.id;
    const input = command.safeParse(req.body);
    if (!input.success) return fail('Rodeo does not understand this request for the parts of a goal.');
    const { data } = input;
    if (data.action === 'remove') {
      act.find(goal);
      act.remove(goal);
      return { ok: true };
    }
    if (data.action === 'archive') {
      await act.archive(goal);
      return { ok: true };
    }
    if (data.action === 'build') await act.begin(goal, data);
    else if (data.action === 'accept') await act.accept(goal);
    else act.send(goal, data);
    return show(goal);
  });
}
