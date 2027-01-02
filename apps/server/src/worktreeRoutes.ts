import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ProjectWorktrees, ServerWsMessage } from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import type { GitService } from './git/gitService.js';
import type { SessionOrchestrator } from './orchestrator/sessionOrchestrator.js';
import { scanLiveClaudeProcesses } from './discovery/liveSessionTelemetry.js';
import type { WorktreeCleanup } from './services/worktreeCleanup.js';

const config = z.object({
  repo: z.string(),
  recipe: z.object({
    install: z.string().min(1).max(100).optional(),
    commands: z.array(z.string().trim().min(1).max(4000).regex(/^[^\0\r\n]+$/)).max(24),
    variables: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
      .refine(key => !/^(GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY)|npm_config_prefix)$/i.test(key))).max(100),
  }).strict().nullable(),
}).strict();

export function registerWorktreeRoutes(
  app: FastifyInstance, db: RodeoDb, git: GitService, sessions: SessionOrchestrator,
  cleanup: WorktreeCleanup, broadcast: (message: ServerWsMessage) => void
) {
  // Spread synchronous Git checks across ticks so a large backlog never runs in one request.
  let pending: string[] = [];
  let nextScan = 0;
  const timer = setInterval(async () => {
    try {
      if (!pending.length && Date.now() >= nextScan) {
        nextScan = Date.now() + 3_600_000;
        pending = db.worktrees.cleanupPaths();
      }
      const dir = pending.pop();
      if (dir && await cleanup.removeExpired(dir)) broadcast({ type: 'state.updated' });
    } catch (err) {
      app.log.warn({ err }, 'Automatic worktree cleanup failed');
    }
  }, 15_000).unref();
  app.addHook('onClose', async () => { clearInterval(timer); });

  const url = '/api/projects/:id/worktrees';
  type Params = { Params: { id: string } };
  function repositories(id: string) {
    const project = db.getProject(id);
    if (!project) throw Object.assign(Error('Project not found.'), { statusCode: 404 });
    return [...new Set([project.primaryRepo, ...project.repos])];
  }
  app.get<Params>(url, async (req, reply): Promise<ProjectWorktrees> => {
    reply.header('Cache-Control', 'no-store');
    const id = req.params.id;
    const live = scanLiveClaudeProcesses();
    return {
      autoCleanupDays: db.worktrees.retention(id),
      repositories: repositories(id).map(repo => {
        const root = git.getRepoRoot(repo);
        return { repo, ...git.installPreview(root), recipe: db.worktrees.recipe(id, root) };
      }),
      worktrees: cleanup.candidates(id).map(tree => ({
        path: tree.worktreePath, branch: tree.branchName, reason: cleanup.activeReason(tree, live),
        title: db.getSolo(tree.sessionId, false)?.title || tree.branchName,
      })),
    };
  });

  app.put<Params>(url + '/retention', async (req, reply) => {
    repositories(req.params.id);
    const result = z.object({
      days: z.union([z.literal(7), z.literal(14), z.literal(30)]).nullable(),
    }).strict().safeParse(req.body);
    if (!result.success) return reply.code(400).send({ error: 'Choose 7, 14 or 30 days, or turn cleanup off.' });
    db.worktrees.setRetention(req.params.id, result.data.days);
    nextScan = 0;
    return { ok: true };
  });

  app.put<Params>(url, async (req, reply) => {
    const data = config.safeParse(req.body);
    if (!data.success || !repositories(req.params.id).includes(data.data.repo))
      return reply.code(400).send({ error: 'Use a registered repository, one command per line and variable names only.' });
    const { repo, recipe } = data.data;
    const root = git.getRepoRoot(repo);
    if (recipe) {
      if (!git.hasCommits(root)) return reply.code(400).send({ error: 'Commit the project before enabling setup.' });
      if (recipe.install && recipe.install !== git.installPreview(root).install)
        return reply.code(409).send({ error: 'Lockfile changed. Refresh the preview before saving.' });
      if (!recipe.install && !recipe.commands.length && !recipe.variables.length)
        return reply.code(400).send({ error: 'Select an install, add a command or specify a variable.' });
    }
    db.worktrees.configure(req.params.id, root, recipe);
    return { ok: true };
  });

  app.post<Params & { Body: { path?: string } }>(url + '/cleanup', async (req, reply) => {
    repositories(req.params.id);
    const tree = cleanup.candidates(req.params.id).find(t => t.worktreePath === req.body?.path);
    if (!tree) return reply.code(404).send({ error: 'No matching Rodeo worktree for this project.' });
    const reason = cleanup.remove(tree);
    if (!reason) broadcast({ type: 'state.updated' });
    return { removed: !reason, reason };
  });

  app.post<Params>('/api/solos/:id/retry-setup', async req => {
    sessions.retrySetup(req.params.id);
    return { ok: true };
  });
}
