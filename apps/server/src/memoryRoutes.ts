import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RodeoDb } from './db/database.js';
import { learnProjectMemoriesNow } from './services/memoryCapture.js';
import { syncMissingEmbeddings } from './services/memoryEmbeddings.js';
import { recallWithEmbeddings } from './services/memoryRecall.js';

const key = z.string().min(1).max(200);
const context = z
  .object({
    projectId: key,
    scope: z.enum(['project', 'personal']).default('project'),
    worktreePath: z.string().min(1).max(4096).optional(),
  })
  .strict();
const version = z.number().int().positive().safe();
const fields = z
  .object({
    text: z.string().trim().min(1).max(16000),
    collection: z.string().trim().max(80).optional(),
    kind: z.string().trim().min(1).max(64).default('note'),
    cues: z.string().trim().max(200).optional(),
    pinned: z.boolean().default(false),
    archived: z.boolean().default(false),
    review: z.enum(['approved', 'pending']).default('approved'),
  })
  .strict();
const create = fields.extend({
  source: z
    .object({
      runId: key.optional(),
      commit: z
        .string()
        .regex(/^[a-f0-9]{7,64}$/i)
        .optional(),
    })
    .strict()
    .refine((value) => value.runId || value.commit)
    .optional(),
});
const change = z.union([
  z.object({ version, patch: fields.partial().refine((value) => Object.keys(value).length > 0) }).strict(),
  z.object({ version, restore: version }).strict(),
]);

function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw Object.assign(new Error('Invalid memory request'), { statusCode: 400 });
  return result.data;
}

// Registered behind protectHost. Neither the role nor author comes from
// request data. Guests use a separate socket with no memory operations.
export function registerMemoryRoutes(app: FastifyInstance, db: RodeoDb) {
  const owner = (query: unknown) => ({ ...parse(context, query), role: 'owner' as const });
  const path = '/api/memories';
  type Item = { Params: { id: string } };
  app.get(path + '/capture', async (req) => {
    const ctx = owner(req.query);
    return { mode: db.memories.captureMode(ctx), queued: db.memories.queuedCount(ctx.projectId) };
  });
  app.put(path + '/capture', async (req) => {
    const { mode } = parse(z.object({ mode: z.enum(['review', 'automatic', 'off']) }).strict(), req.body);
    const ctx = owner(req.query);
    return { mode: db.memories.captureMode(ctx, mode), queued: db.memories.queuedCount(ctx.projectId) };
  });
  app.post(path + '/learn', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ctx = owner(req.query);
    if (ctx.scope !== 'project') throw Object.assign(new Error('Learning is project-scoped'), { statusCode: 400 });
    if (db.memories.captureMode(ctx) === 'off') return { processed: 0, added: 0, updated: 0, archived: 0 };
    return learnProjectMemoriesNow(db, ctx.projectId);
  });
  app.post(path + '/recall', async (req, reply) => {
    const { task } = parse(z.object({ task: z.string().max(100_000) }).strict(), req.body);
    reply.header('Cache-Control', 'no-store');
    const ctx = owner(req.query);
    const rows = await recallWithEmbeddings(db, ctx.projectId, task);
    return { rows, pending: db.memories.pending(ctx) };
  });
  app.get(path, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return db.memories.list(owner(req.query));
  });
  app.get<Item>(path + '/:id/history', async (req) => db.memories.history(owner(req.query), req.params.id));
  app.post(path, async (req, reply) => {
    const { source, ...values } = parse(create, req.body);
    const created = db.memories.create(owner(req.query), values, source);
    void syncMissingEmbeddings(db, 8);
    return reply.code(201).send(created);
  });
  app.patch<Item>(path + '/:id', async (req) => {
    const { version, ...action } = parse(change, req.body);
    const updated = db.memories.change(owner(req.query), req.params.id, version, action);
    void syncMissingEmbeddings(db, 8);
    return updated;
  });
  app.delete<Item>(path + '/:id', async (req, reply) => {
    const { version: expected } = parse(z.object({ version, confirm: z.literal(true) }).strict(), req.body);
    db.memories.change(owner(req.query), req.params.id, expected, { forget: true });
    return reply.code(204).send();
  });
}
