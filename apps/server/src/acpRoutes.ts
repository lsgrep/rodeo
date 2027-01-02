import { isAcp, type AcpId } from '@rodeo/protocol';
import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import { z } from 'zod';
import { testAcp } from './adapters/acp.js';
import type { RodeoDb } from './db/database.js';

export const runProviderSchema = z.union([z.enum(['claude', 'codex', 'agy']), z.custom<AcpId>(isAcp)]);

const config = z
  .object({
    id: z.custom<AcpId>(isAcp),
    command: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .refine((s) => !/[\0\r\n]/.test(s) && (path.isAbsolute(s) || /^[\w][\w.-]*$/.test(s))),
    args: z
      .array(
        z
          .string()
          .max(4096)
          .refine((s) => !s.includes('\0'))
      )
      .max(64),
    autonomyMode: z.enum(['supervised', 'autonomous']),
  })
  .strict();

export function registerAcpRoutes(app: FastifyInstance, db: RodeoDb, changed: () => void) {
  app.get('/api/system/acp', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    return db.acp.configs();
  });
  app.put('/api/system/acp', async (req, reply) => {
    const parsed = config.safeParse(req.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Check the ACP name, executable and argument list.' });
    try {
      const info = await testAcp(parsed.data);
      db.acp.save(parsed.data, info);
      changed();
      return info;
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Could not connect to the agent.' });
    }
  });
  app.delete<{ Params: { id: string } }>('/api/system/acp/:id', async (req, reply) => {
    if (!isAcp(req.params.id)) return reply.code(400).send({ error: 'Invalid ACP agent.' });
    db.acp.remove(req.params.id);
    changed();
    return { ok: true };
  });
}
