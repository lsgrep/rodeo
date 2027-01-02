import { mcpChange } from './db/projectMcp.js';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { LibraryReport } from '@rodeo/protocol';
import { z } from 'zod';
import type { RodeoDb } from './db/database.js';
import { workspaceRoot } from './services/workspaceAccess.js';
import { inspectLibrary } from './services/library.js';
import { LibrarySharing } from './services/librarySharing.js';
import { conflict } from './services/libraryFiles.js';

const target = z
  .object({
    projectId: z.string().min(1).max(200),
    repo: z.number().int().nonnegative(),
    tree: z.string().length(64).optional(),
  })
  .strict();
function resolve(db: RodeoDb, input: z.infer<typeof target>) {
  const project = db.getProject(input.projectId);
  const repo = project?.repos[input.repo];
  if (!project || !repo) throw Object.assign(Error('Unknown repository'), { statusCode: 404 });
  const trees: LibraryReport['trees'] = [];
  let root: string | undefined;
  for (const tree of db.worktrees.list(project.id)) {
    if (tree.repoPath !== repo) continue;
    const id = createHash('sha256').update(tree.worktreePath).digest('hex');
    trees.push({ id, label: tree.branchName || tree.sessionId });
    if (id === input.tree) root = workspaceRoot(db, tree.worktreePath, true);
  }
  if (!input.tree) root = workspaceRoot(db, repo);
  if (!root) conflict('Checkout unavailable');
  return { location: { root, repo, projectId: project.id }, trees };
}

// Host-only, like memory routes. Guests use a separate socket.
export function registerLibrary(app: FastifyInstance, db: RodeoDb) {
  const sharing = new LibrarySharing(db);
  app.post<{ Querystring: { sharing?: string } }>('/api/library/inspect', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z.union([target, z.object({}).strict()]).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid comparison' });
    const input = parsed.data;
    const resolved = 'projectId' in input ? resolve(db, input) : undefined;
    const memory: LibraryReport['memory'] = [];
    if (resolved) {
      for (const scope of ['personal', 'project'] as const) {
        const rows = db.memories
          .list({ role: 'owner', projectId: resolved.location.projectId, scope })
          .filter((m) => !m.archived);
        memory.push({
          scope,
          approved: rows.filter((m) => m.review === 'approved').length,
          pending: rows.filter((m) => m.review === 'pending').length,
        });
      }
    }
    const scan = await inspectLibrary(homedir(), resolved?.location.root);
    const choices =
      resolved && req.query.sharing === '1'
        ? sharing.actions(resolved.location, scan.items, scan.warnings).map((a) => a.choice)
        : undefined;
    const mcp = resolved ? db.projectMcp.report(resolved.location.projectId) : undefined;
    return { ...scan, trees: resolved?.trees ?? [], memory, choices, mcp } satisfies LibraryReport;
  });

  app.post('/api/library/promote', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z
      .object({
        target,
        promotion: z
          .object({
            memory: z
              .object({
                id: z.string().uuid(),
                version: z.number().int().positive().safe(),
                scope: z.enum(['project', 'personal']),
              })
              .strict(),
            provider: z.enum(['claude', 'codex']),
            title: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .regex(/^[^\r\n\0]+$/),
            text: z
              .string()
              .trim()
              .min(1)
              .max(16000)
              .regex(/^[^\0]+$/),
          })
          .strict(),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid instruction draft.' });
    const { location } = resolve(db, parsed.data.target);
    try {
      return sharing.promote(location, parsed.data.promotion);
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 409) throw error;
      return reply.code(409).send({ error: 'Cannot safely preview this instruction file.' });
    }
  });

  app.post('/api/library/mcp', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z
      .object({ target, revision: z.string().length(64), change: mcpChange })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid project MCP assignment.' });
    const { target: input, revision, change } = parsed.data;
    const { location } = resolve(db, input);
    return db.projectMcp.change(location.projectId, revision, change);
  });

  for (const method of ['plan', 'apply'] as const) {
    app.post('/api/library/' + method, async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = z
        .object({ target, id: z.string().min(1).max(80) })
        .strict()
        .safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid Library request' });
      const { target: input, id } = parsed.data;
      const { location } = resolve(db, input);
      try {
        if (method === 'apply') return sharing.apply(location, id);
        const scan = await inspectLibrary(homedir(), location.root);
        const action = sharing.actions(location, scan.items).find((a) => a.choice.id === id);
        if (!action) conflict();
        return sharing.preview(location, action);
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 409) throw error;
        return reply
          .code(409)
          .send({ error: 'Cannot safely access these files. Check permissions and refresh.' });
      }
    });
  }
}
