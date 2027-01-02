import { registerLiveSession } from '../live.js';
import type { FastifyInstance } from 'fastify';
import type { ServerWsMessage } from '@rodeo/protocol';
import { z } from 'zod';
import type { RodeoDb } from '../db/database.js';
import { LiveService, type FetchLike } from './service.js';
import type { LiveAccount } from './managed.js';
import type { LiveActionHandlers } from './commands.js';

const createThreadBody = z
  .object({
    title: z.string().max(120).optional(),
    projectId: z.string().max(120).optional(),
  })
  .strict()
  .optional();

const sendMessageBody = z
  .object({
    text: z.string().min(1).max(8000),
    allowedProjectIds: z.array(z.string().min(1).max(120)).max(100).optional(),
    allowConversationText: z.boolean().optional(),
  })
  .strict();

const openCallBody = z
  .object({
    threadId: z.string().min(1).max(120),
    allowConversationText: z.boolean().optional(),
    allowedProjectIds: z.array(z.string().min(1).max(120)).max(100).optional(),
  })
  .strict();

const delegateCallBody = z
  .object({
    callId: z.string().min(1).max(160),
    question: z.string().min(1).max(4000),
  })
  .strict();

const editProposalBody = z
  .object({
    provider: z.enum(['codex', 'claude', 'agy']).optional(),
    useWorktree: z.boolean().optional(),
    title: z.string().max(200).optional(),
    text: z.string().max(16000).optional(),
    cronExpr: z.string().max(120).optional(),
    enabled: z.boolean().optional(),
    metricLabel: z.string().max(120).optional(),
    targetValue: z.string().max(120).optional(),
  })
  .strict();

const directProposalBody = z
  .object({
    command: z.string().min(1).max(64),
    target_id: z.string().max(200).optional(),
    title: z.string().max(200).optional(),
    text: z.string().max(16000).optional(),
    provider: z.enum(['codex', 'claude', 'agy']).optional(),
    use_worktree: z.boolean().optional(),
    cron_expr: z.string().max(120).optional(),
    enabled: z.boolean().optional(),
    metric_label: z.string().max(120).optional(),
    target_value: z.string().max(120).optional(),
  })
  .strict();

export function registerLiveRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  home: string,
  broadcast: (msg: ServerWsMessage) => void,
  handlers?: LiveActionHandlers,
  request: FetchLike = fetch,
  account?: LiveAccount
) {
  const service = new LiveService(db, home, broadcast, request, handlers, account);

  // Authenticated via protectHost (local and owner mesh sessions; never exposed to guests).
  registerLiveSession(app, () => service.readApiKey(), request);
  app.get('/api/live/status', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return service.getStatus();
  });

  app.post('/api/live/calls', { bodyLimit: 16 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = openCallBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid call binding request.' });
    }
    try {
      return service.openCallHandle(parsed.data);
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 500;
      return reply.code(statusCode).send({
        error: err instanceof Error ? err.message : 'Could not bind call handle.',
      });
    }
  });

  app.post<{ Params: { handle: string } }>(
    '/api/live/calls/:handle/delegate',
    { bodyLimit: 32 * 1024 },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = delegateCallBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'callId and question are required.' });
      }
      try {
        return await service.delegateCallQuestion(
          req.params.handle,
          parsed.data.callId,
          parsed.data.question
        );
      } catch (err) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : 500;
        return reply.code(statusCode).send({
          error: err instanceof Error ? err.message : 'Could not delegate call question.',
        });
      }
    }
  );

  app.delete<{ Params: { handle: string } }>('/api/live/calls/:handle', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { ok: true, closed: service.closeCallHandle(req.params.handle) };
  });

  app.get('/api/live/threads', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { threads: db.live.listThreads(50) };
  });

  app.post('/api/live/threads', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = createThreadBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid thread request.' });
    }
    const thread = db.live.createThread(parsed.data);
    return {
      thread,
      items: [],
      briefing: service.buildBriefing(thread),
    };
  });

  app.get('/api/live/threads/latest', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return service.getOrCreateLatestDetail();
  });

  app.get<{ Params: { id: string } }>('/api/live/threads/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const detail = service.getThreadDetail(req.params.id);
    if (!detail) return reply.code(404).send({ error: 'Live conversation not found.' });
    return detail;
  });

  app.delete<{ Params: { id: string } }>('/api/live/threads/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const deleted = db.live.deleteThread(req.params.id);
    if (!deleted) return reply.code(404).send({ error: 'Live conversation not found.' });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>(
    '/api/live/threads/:id/messages',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = sendMessageBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Message text is required.' });
      }
      try {
        return await service.sendMessage(req.params.id, parsed.data.text, {
          allowConversationText: parsed.data.allowConversationText,
          scope: { allowedProjectIds: parsed.data.allowedProjectIds },
        });
      } catch (err) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : 500;
        return reply.code(statusCode).send({
          error: err instanceof Error ? err.message : 'Live request failed.',
        });
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/live/threads/:id/proposals',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = directProposalBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid proposal request.' });
      }
      try {
        return service.createDirectProposal(req.params.id, parsed.data);
      } catch (err) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : 500;
        return reply.code(statusCode).send({
          error: err instanceof Error ? err.message : 'Could not prepare proposal.',
        });
      }
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/live/proposals/:id/edit',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = editProposalBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid proposal edit payload.' });
      }
      try {
        return service.editProposal(req.params.id, parsed.data);
      } catch (err) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : 500;
        return reply.code(statusCode).send({
          error: err instanceof Error ? err.message : 'Could not update proposal.',
        });
      }
    }
  );

  app.post<{ Params: { id: string } }>('/api/live/proposals/:id/confirm', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      return await service.confirmProposal(req.params.id);
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 500;
      return reply.code(statusCode).send({
        error: err instanceof Error ? err.message : 'Could not confirm proposal.',
      });
    }
  });

  app.post<{ Params: { id: string } }>('/api/live/proposals/:id/cancel', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      return service.cancelProposal(req.params.id);
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 500;
      return reply.code(statusCode).send({
        error: err instanceof Error ? err.message : 'Could not cancel proposal.',
      });
    }
  });

  return service;
}
