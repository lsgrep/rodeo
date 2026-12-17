import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  compileRsiBlueprint,
  initialAgents,
  type Project,
  type Routine,
  type ServerWsMessage,
} from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import { draftDefinition } from './services/definitionDraft.js';
import { validCron } from './services/routineEngine.js';
import { projectIdForName, projectDefaults } from './services/projectRegistration.js';
import { resolveImmediateProjectIcon } from './services/projectIcons.js';
import { previewAgent } from './services/previewAgent.js';

export function registerDefinitionRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  broadcast: (message: ServerWsMessage) => void,
  complete?: (input: string) => Promise<unknown>
) {
  app.post('/api/definitions/draft', async (req) => {
    const settings = db.versions?.agents() ?? initialAgents;
    return draftDefinition(req.body, complete ?? previewAgent(settings).complete, settings.provider);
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
      const id = req.body.id || projectIdForName(req.body.name);
      const existing = db.getProject(id);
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
        ciBranches: req.body.ciBranches || existing?.ciBranches || defaults.ciBranches,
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

  app.post<{
    Body: Partial<Routine> & { title: string; projectId: string };
  }>('/api/routines', async (req, reply) => {
    const now = new Date().toISOString();
    const existing = req.body.id ? db.getRoutine(req.body.id) : undefined;
    if (req.body.id && !existing) return reply.code(404).send({ error: 'Routine not found' });
    const proj =
      req.body.projectId !== 'all' ? db.getProject(req.body.projectId) : db.listProjects(false)[0];
    const targetRepo =
      req.body.targetRepo || existing?.targetRepo || proj?.primaryRepo || db.defaultRepoPath;
    const shape = req.body.shape || existing?.shape || 'prompt';
    const triggerKind = req.body.triggerKind || existing?.triggerKind || 'manual';
    const blueprint = shape === 'blueprint' ? req.body.blueprint || existing?.blueprint : undefined;
    const goalId = (req.body.goalId ?? existing?.goalId) || undefined;
    const cronExpr =
      triggerKind === 'schedule' ? (req.body.cronExpr ?? existing?.cronExpr) : undefined;
    if (triggerKind === 'schedule' && !existing && !validCron(cronExpr)) {
      return reply.code(400).send({ error: 'Enter a valid five-field cron schedule.' });
    }
    const checkCommand =
      triggerKind === 'check' || shape === 'saved_check'
        ? (req.body.checkCommand ?? existing?.checkCommand)
        : undefined;
    const changedTrigger =
      triggerKind !== existing?.triggerKind ||
      targetRepo !== existing.targetRepo ||
      req.body.projectId !== existing.projectId ||
      checkCommand !== existing.checkCommand;
    if (goalId && (goalId !== existing?.goalId || req.body.projectId !== existing?.projectId)) {
      const goal = db.getGoal(goalId);
      if (!goal || (req.body.projectId !== 'all' && goal.projectId !== req.body.projectId)) {
        return reply.code(400).send({ error: 'Choose a goal in the selected project.' });
      }
    }
    const promptTemplate =
      shape === 'blueprint' && blueprint
        ? compileRsiBlueprint({ title: req.body.title.trim(), targetRepo }, blueprint)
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
      checkIntervalMin: req.body.checkIntervalMin ?? existing?.checkIntervalMin,
      dedupeCursor: changedTrigger ? undefined : existing?.dedupeCursor,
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
      if (rt.shape === 'saved_check') {
        const series = db
          .listSavedChecks()
          .find((s) => s.routineId === rt.id && s.projectId === rt.projectId);
        if (series) db.upsertSavedCheckSeries({ ...series, command: rt.checkCommand });
      }
    });
    broadcast({ type: 'state.updated' });
    return { routine: rt };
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

  app.put<{
    Params: { id: string };
    Body: { title: string; command: string };
  }>('/api/checks/:id', async (req, reply) => {
    const series = db.listSavedChecks().find((s) => s.id === req.params.id);
    if (!series) return reply.code(404).send({ error: 'Saved check not found' });
    if (series.reportSources)
      return reply.code(400).send({ error: 'Edit report sources in System Upgrades.' });
    const { title, command } = req.body;
    if (!title?.trim() || !command?.trim()) {
      return reply.code(400).send({ error: 'Check title and command are required.' });
    }
    db.versions.commit(`Updated check · ${title}`, () =>
      db.upsertSavedCheckSeries({ ...series, title, command })
    );
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/checks/:id', async (req, reply) => {
    const series = db.listSavedChecks().find((s) => s.id === req.params.id);
    if (!series) return reply.code(404).send({ error: 'Saved check not found' });
    // A linked check routine would recreate this check on its next run.
    const routine = series.routineId ? db.getRoutine(series.routineId) : undefined;
    const linked = routine?.shape === 'saved_check' && routine.projectId === series.projectId;
    db.versions.commit(`Deleted check · ${series.title}`, () => {
      db.deleteSavedCheck(series.id);
      if (linked) db.deleteRoutine(routine.id);
    });
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });
}
