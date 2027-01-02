import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { RodeoDb } from '../db/database.js';
import { exportArchive, withArchive } from './archive.js';
import { importArchive } from './import.js';
import { provider } from './runs.js';

const path = z.string().min(1).max(4096);
const exportOptions = z.object({ folder: path, providers: z.array(provider).max(3), history: z.boolean() });
const importOptions = z.object({
  file: path, fingerprint: z.string().length(64),
  repos: z.array(z.object({ source: path, destination: path, clone: z.boolean() })).max(5000),
});

export function registerTransferRoutes(app: FastifyInstance, db: RodeoDb, refresh: () => void, home = homedir()) {
  let busy = false;
  async function transfer(reply: FastifyReply, work: () => Promise<unknown>) {
    reply.header('Cache-Control', 'no-store');
    if (busy) return reply.code(409).send({ error: 'Another transfer is in progress.' });
    busy = true;
    try {
      return await work();
    } catch (error) {
      const invalid = error instanceof z.ZodError || error instanceof SyntaxError || !(error instanceof Error);
      return reply.code(400).send({ error: invalid ? 'Invalid transfer settings or archive.' : error.message });
    } finally {
      busy = false;
    }
  }
  app.get('/api/system/transfer/downloads', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const files = await readdir(join(home, 'Downloads'), { withFileTypes: true }).catch(() => []);
    return files.filter(f => f.isFile() && /^rodeo-\d{4}-\d{2}-\d{2}-[a-f0-9]{8}\.zip$/.test(f.name))
      .map(f => '~/Downloads/' + f.name).sort().reverse().slice(0, 5);
  });
  app.post('/api/system/transfer/export', (req, reply) =>
    transfer(reply, () => exportArchive(db, home, exportOptions.parse(req.body))));
  app.post('/api/system/transfer/preview', (req, reply) => transfer(reply, () => {
    const { file } = z.object({ file: path }).parse(req.body);
    return withArchive(db, home, file, async archive => archive.preview);
  }));
  app.post('/api/system/transfer/import', (req, reply) => transfer(reply, async () => {
    const options = importOptions.parse(req.body);
    const result = await withArchive(db, home, options.file, archive => importArchive(db, home, archive, options));
    refresh();
    return result;
  }));
}
