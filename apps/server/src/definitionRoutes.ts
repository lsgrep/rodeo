import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  compileRsiBlueprint,
  initialAgents,
  maxPipelineStages,
  savesReadings,
  type Project,
  type Routine,
  type ServerWsMessage,
} from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import { draftDefinition } from './services/definitionDraft.js';
import { routineChoices } from './services/routineChoices.js';
import { validCron } from './services/routineEngine.js';
import { projectIdForName, projectDefaults } from './services/projectRegistration.js';
import { projectVcs } from './services/projectVcs.js';
import { resolveImmediateProjectIcon } from './services/projectIcons.js';
import { previewAgent } from './services/previewAgent.js';

export function registerDefinitionRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  broadcast: (message: ServerWsMessage) => void,
  complete?: (input: string) => Promise<unknown>,
  routineRunning: (id: string) => boolean = () => false,
  goalsEnabled = true
) {
  app.post('/api/definitions/draft', async (req, reply) => {
    if (!goalsEnabled && typeof req.body === 'object' && req.body !== null && (req.body as { kind?: unknown }).kind === 'goal') {
      return reply.code(404).send({ message: 'Goals are not enabled on this host.', error: 'Not Found', statusCode: 404 });
    }
    const settings = db.versions?.agents() ?? initialAgents;
    return draftDefinition(req.body, complete ?? previewAgent(settings).complete, settings.provider);
  });

  app.get('/api/projects/vcs', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return projectVcs(db.listProjects(false));
  });

  app.post<{ Body: Partial<Project> & { name: string; primaryRepo: string } }>(
    '/api/projects',
    async (req, reply) => {
      if (!req.body.name?.trim() || !req.body.primaryRepo?.trim()) {
        return reply.code(400).send({ error: 'Project name and repository are required.' });
      }
      if (req.body.githubRemote && !/^[\w.-]+\/[\w.-]+$/.test(req.body.githubRemote)) {
        return reply.code(400).send({ error: 'Use owner/repo for the GitHub remote.' });
      }
      const now = new Date().toISOString();
      const base = req.body.id || projectIdForName(req.body.name);
      const existing = db.getProject(base);
      const id = existing ? base : db.availableProjectId(base);
      if (req.body.id && id !== base)
        return reply.code(409).send({ error: 'This project was deleted. Refresh and try again.' });
      if (!req.body.id && existing) {
        return reply
          .code(409)
          .send({ error: 'This project already exists. Use Edit to change it.' });
      }
      const defaults = projectDefaults(req.body.name.trim(), req.body.primaryRepo.trim());
      const repos = req.body.repos?.length ? req.body.repos : defaults.repos;
      const emblem = req.body.emblem || existing?.emblem || defaults.emblem;
      const usedColors = new Set(
        db
          .listProjects(false)
          .flatMap((p) => (p.id !== id && p.icon?.kind === 'vector' ? [p.icon.color.toLowerCase()] : []))
      );
      const icon =
        req.body.icon ??
        existing?.icon ??
        (emblem !== 'rodeo' ? resolveImmediateProjectIcon(req.body.name.trim(), repos, usedColors) : undefined);
      const proj: Project = {
        ...defaults,
        id,
        emblem,
        ...(icon ? { icon } : {}),
        repos,
        githubRemote: req.body.githubRemote ?? existing?.githubRemote,
        ciStatus: req.body.ciStatus || existing?.ciStatus || 'Armed',
        dataSources: req.body.dataSources || existing?.dataSources || defaults.dataSources,
        shipCommands: req.body.shipCommands || existing?.shipCommands || defaults.shipCommands,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      db.versions.commit(`${existing ? 'Updated' : 'Created'} project · ${proj.name}`, () =>
        db.upsertProject(proj)
      );
      db.syncSessionsToRuns();
      broadcast({ type: 'state.updated' });
      return { project: proj };
    }
  );

  // The mobile workspace stream supports POST for mutations but cannot carry DELETE.
  for (const [method, url] of [['DELETE', '/api/projects/:id'], ['POST', '/api/projects/:id/delete']] as const) {
    app.route<{ Params: { id: string }; Querystring: { version?: string } }>({
      method, url,
      handler: async (req, reply) => {
        const { id } = req.params;
        const project = db.getProject(id);
        if (!project) return reply.code(404).send({ error: 'Project not found.' });
        if (Number(req.query.version) !== db.versions.current())
          return reply.code(409).send({ error: 'Configuration changed. Refresh and confirm deletion again.' });
        if (db.listGoals().some(goal => goal.projectId === id))
          return reply.code(409).send({ error: 'Move or delete this project’s goals first.' });
        const routines = db.listRoutines().filter(r => r.projectId === id && r.projectId !== 'all');
        if (db.projectBusy(id) || routines.some(r => routineRunning(r.id)))
          return reply.code(409).send({ error: 'Finish active work and clear queued messages before deleting this project.' });
        db.versions.commit('Deleted project · ' + project.name, () => {
          for (const routine of routines) db.deleteRoutine(routine.id);
          db.deleteProject(project);
        }, Number(req.query.version));
        broadcast({ type: 'state.updated' });
        return { ok: true };
      },
    });
  }

  app.post<{
    Body: Partial<Routine> & { title: string; projectId: string };
  }>('/api/routines', async (req, reply) => {
    const now = new Date().toISOString();
    const existing = req.body.id ? db.getRoutine(req.body.id) : undefined;
    if (req.body.id && !existing) return reply.code(404).send({ error: 'Routine not found' });
    const choices = routineChoices.safeParse(req.body);
    if (!choices.success)
      return reply.code(400).send({ error: choices.error.issues[0].path[0] + ' is not supported here.' });
    const proj =
      req.body.projectId !== 'all' ? db.getProject(req.body.projectId) : db.listProjects(false)[0];
    if (!proj && req.body.projectId !== 'all')
      return reply.code(409).send({ error: 'Project unavailable. Choose another project.' });
    const targetRepo =
      req.body.targetRepo || existing?.targetRepo || proj?.primaryRepo || db.defaultRepoPath;
    const shape = choices.data.shape ?? existing?.shape ?? 'prompt';
    if (shape === 'pipeline' && (req.body.steps?.length ?? existing?.steps?.length ?? 0) > maxPipelineStages)
      return reply.code(400).send({ error: `Pipeline routines support up to ${maxPipelineStages} steps.` });
    const triggerKind = choices.data.triggerKind ?? existing?.triggerKind ?? 'manual';
    const measured = savesReadings({ shape });
    const blueprint = shape === 'blueprint' ? req.body.blueprint || existing?.blueprint : undefined;
    const goalId = (req.body.goalId ?? existing?.goalId) || undefined;
    const cronExpr =
      triggerKind === 'schedule' ? (req.body.cronExpr ?? existing?.cronExpr) : undefined;
    if (triggerKind === 'schedule' && !existing && !validCron(cronExpr)) {
      return reply.code(400).send({ error: 'Enter a valid five-field cron schedule.' });
    }
    const checkCommand =
      shape === 'command' ? (req.body.checkCommand ?? existing?.checkCommand)?.trim() : undefined;
    if (shape === 'command' && !checkCommand)
      return reply.code(400).send({ error: 'Enter a command.' });
    const reportSources =
      shape === 'metrics' ? (choices.data.reportSources ?? existing?.reportSources) : undefined;
    if (shape === 'metrics' && (!reportSources?.length || !db.getProject(req.body.projectId)))
      return reply.code(400).send({ error: 'Choose a project and at least one metric.' });
    const reportPeriod =
      shape === 'metrics' ? (choices.data.reportPeriod ?? existing?.reportPeriod) : undefined;
    const onFail = measured ? (choices.data.onFail ?? existing?.onFail ?? 'inbox') : undefined;
    const changedTrigger =
      triggerKind !== existing?.triggerKind ||
      targetRepo !== existing.targetRepo ||
      req.body.projectId !== existing.projectId ||
      shape !== existing.shape ||
      checkCommand !== existing.checkCommand ||
      reportSources?.join() !== existing.reportSources?.join() ||
      reportPeriod !== existing.reportPeriod;
    if (goalId && !goalsEnabled) {
      return reply.code(404).send({ error: 'Goals are not enabled on this host.' });
    }
    if (goalId && (goalId !== existing?.goalId || req.body.projectId !== existing?.projectId)) {
      const goal = db.getGoal(goalId);
      if (!goal || (req.body.projectId !== 'all' && goal.projectId !== req.body.projectId)) {
        return reply.code(400).send({ error: 'Choose a goal in the selected project.' });
      }
    }
    const promptTemplate =
      shape === 'blueprint' && blueprint
        ? compileRsiBlueprint({ title: req.body.title.trim(), targetRepo }, blueprint)
        : measured
          ? (req.body.promptTemplate?.trim() ?? existing?.promptTemplate ?? '')
          : req.body.promptTemplate?.trim() ||
            existing?.promptTemplate ||
            req.body.description?.trim() ||
            req.body.title.trim();

    const rt: Routine = {
      id: existing?.id || `rt-${crypto.randomUUID().slice(0, 8)}`,
      projectId: req.body.projectId,
      goalId,
      title: req.body.title.trim(),
      description: req.body.description?.trim() || existing?.description || req.body.title.trim(),
      triggerKind,
      eventType: triggerKind === 'event' ? 'github_ci_failure' : undefined,
      cronExpr,
      catchUpOnWake: req.body.catchUpOnWake ?? existing?.catchUpOnWake ?? true,
      checkCommand,
      reportSources,
      reportPeriod,
      reportView: shape === 'metrics' ? (choices.data.reportView ?? existing?.reportView) : undefined,
      onFail,
      // A known failure is news to whoever is told from now on. The CI poll keeps its position here.
      dedupeCursor:
        changedTrigger || (triggerKind !== 'event' && onFail !== existing.onFail)
          ? undefined
          : existing.dedupeCursor,
      lastScheduledSlot:
        changedTrigger || cronExpr !== existing?.cronExpr ? undefined : existing?.lastScheduledSlot,
      shape,
      provider: req.body.provider || existing?.provider || db.versions.agents().provider,
      workspaceMode: req.body.workspaceMode || existing?.workspaceMode || 'worktree',
      gateMode: req.body.gateMode || existing?.gateMode || 'worktree_inbox',
      promptTemplate,
      steps: shape === 'pipeline' ? req.body.steps || existing?.steps : undefined,
      blueprint,
      targetRepo,
      enabled: req.body.enabled ?? existing?.enabled ?? true,
      runCount: existing?.runCount || 0,
      lastRunAt: existing?.lastRunAt,
      lastStatus: (!changedTrigger && existing?.lastStatus) || 'Ready',
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    db.versions.commit(`${existing ? 'Updated' : 'Created'} routine · ${rt.title}`, () => {
      db.upsertRoutine(rt);
      if (existing?.goalId && existing.goalId !== rt.goalId) {
        const previous = db.getGoal(existing.goalId);
        if (previous?.routineId === rt.id) {
          db.upsertGoal({ ...previous, routineId: undefined, updatedAt: now });
        }
      }
    });
    broadcast({ type: 'state.updated' });
    return { routine: rt };
  });

  app.delete<{ Params: { id: string } }>('/api/routines/:id', async (req, reply) => {
    const routine = db.getRoutine(req.params.id);
    if (!routine) return reply.code(404).send({ error: 'Routine not found' });
    db.versions.commit(`Deleted routine · ${routine.title}`, () => db.deleteRoutine(routine.id));
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.put<{
    Params: { id: string };
    Body: { title: string; ruleContent: string; impact: string };
  }>('/api/rules/:id', async (req, reply) => {
    const existing = db.getRule(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Rule not found' });
    const { title, ruleContent, impact } = req.body;
    if (!title?.trim() || !ruleContent?.trim()) {
      return reply.code(400).send({ error: 'Rule title and content are required.' });
    }
    const changed = title !== existing.title || ruleContent !== existing.ruleContent;
    const rule = {
      ...existing,
      title,
      ruleContent,
      impact: impact ?? existing.impact,
      status: changed ? ('proposed' as const) : existing.status,
      syncedAt: changed ? undefined : existing.syncedAt,
    };
    db.versions.commit(`Updated rule · ${title}`, () => db.upsertRule(rule));
    broadcast({ type: 'state.updated' });
    return { rule };
  });
}
