import { runInBackground } from './runtime/work.js';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PipelinePlanPatch, ProviderId, RunRecord, SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import type { PipelineOrchestrator } from './orchestrator/pipelineOrchestrator.js';

const providerSchema = z.enum(['claude', 'codex', 'agy']);
const taskProviderSchema = z.enum(['claude', 'codex', 'agy', 'deferred']);

export type SoloFallbackLauncher = (params: {
  provider: ProviderId;
  title: string;
  prompt: string;
  imagePaths?: string[];
  repoPath: string;
  projectId: string;
  useWorktree: boolean;
}) => Promise<{ solo: SoloSession; run?: RunRecord }>;

export function registerPipelineRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  pipelines: PipelineOrchestrator,
  launchSoloFallback?: SoloFallbackLauncher
) {
  app.get('/api/pipelines', async () => ({
    pipelines: db.listPipelines(),
  }));

  app.get<{ Params: { id: string } }>('/api/pipelines/:id', async (req, reply) => {
    const pipeline = db.getPipeline(req.params.id);
    if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found' });
    const run = db.getRun(`run-${pipeline.id}`) || db.getRun(pipeline.id);
    return { pipeline, run };
  });

  // Always drafts behind Rodeo's Approval Gate (status === 'draft') — never blind-launches!
  app.post('/api/pipelines', async (req, reply) => {
    const schema = z.object({
      projectId: z.string().optional(),
      title: z.string().max(200).optional(),
      objective: z.string().trim().min(1).max(20000),
      repoPath: z.string().optional(),
      pattern: z.enum(['dynamic', 'compare', 'split_integrate', 'sequential', 'custom']).optional(),
      contenders: z.array(providerSchema).min(2).max(6).optional(),
      workspacePolicy: z.enum(['readonly', 'isolated_worktrees']).optional(),
      judgeProvider: taskProviderSchema.optional(),
      criteria: z.array(z.string().trim().min(1).max(600)).max(12).optional(),
      checkCommands: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
      useDynamicArchitect: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid pipeline draft payload.' });
    }
    const proj =
      (parsed.data.projectId && parsed.data.projectId !== 'all'
        ? db.getProject(parsed.data.projectId)
        : undefined) || db.listProjects(false)[0];
    const repoPath = parsed.data.repoPath || proj?.primaryRepo || db.defaultRepoPath;

    if (
      parsed.data.useDynamicArchitect !== false &&
      !parsed.data.pattern &&
      !parsed.data.contenders &&
      !parsed.data.workspacePolicy &&
      !parsed.data.judgeProvider
    ) {
      const intake = await pipelines.intakeRequest({
        projectId: proj?.id,
        title: parsed.data.title,
        objective: parsed.data.objective,
        repoPath,
        forceRoute: 'pipeline',
      });
      if (intake.route === 'pipeline') {
        return {
          ok: true,
          pipeline: db.getPipeline(intake.pipeline.id) || intake.pipeline,
          run: intake.run,
        };
      }
    }

    const { pipeline, run } = pipelines.createDraft({
      projectId: proj?.id,
      title: parsed.data.title,
      objective: parsed.data.objective,
      repoPath,
      pattern: parsed.data.pattern,
      contenders: parsed.data.contenders,
      workspacePolicy: parsed.data.workspacePolicy,
      judgeProvider: parsed.data.judgeProvider,
      criteria: parsed.data.criteria,
      checkCommands: parsed.data.checkCommands,
    });

    return { ok: true, pipeline: db.getPipeline(pipeline.id) || pipeline, run };
  });

  app.put<{ Params: { id: string }; Body: PipelinePlanPatch }>(
    '/api/pipelines/:id/plan',
    async (req, reply) => {
      try {
        const pipeline = pipelines.updatePlan(req.params.id, req.body ?? {});
        return { ok: true, pipeline };
      } catch (err: any) {
        return reply.code(400).send({ error: err?.message || 'Could not update pipeline plan.' });
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { prompt?: string; provider?: ProviderId } }>(
    '/api/pipelines/:id/iterate',
    async (req, reply) => {
      const prompt = String(req.body?.prompt || '').trim();
      if (!prompt) return reply.code(400).send({ error: 'Feedback prompt is required.' });
      const prov = req.body?.provider;
      if (prov && prov !== 'claude' && prov !== 'codex' && prov !== 'agy') {
        return reply.code(400).send({ error: 'Invalid planner provider.' });
      }
      try {
        const pipeline = await pipelines.iteratePlanWithPrompt(req.params.id, prompt, prov);
        return { ok: true, pipeline };
      } catch (err: any) {
        return reply.code(400).send({ error: err?.message || 'Topology iteration failed.' });
      }
    }
  );

  app.post<{ Params: { id: string }; Body: { revision?: number } }>(
    '/api/pipelines/:id/restore',
    async (req, reply) => {
      const revision = Number(req.body?.revision);
      if (!Number.isInteger(revision) || revision < 1) {
        return reply.code(400).send({ error: 'Valid revision number is required.' });
      }
      try {
        const pipeline = pipelines.restorePlanRevision(req.params.id, revision);
        return { ok: true, pipeline };
      } catch (err: any) {
        return reply.code(400).send({ error: err?.message || 'Could not restore revision.' });
      }
    }
  );

  // Approval Gate release: launches an approved draft Pipeline (or resumes a paused stage gate)
  app.post<{
    Params: { id: string };
    Body: {
      approveGateForStageId?: string;
      judgeProvider?: ProviderId;
      judgeInstruction?: string;
    };
  }>('/api/pipelines/:id/execute', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const jp = req.body?.judgeProvider;
    if (jp && jp !== 'claude' && jp !== 'codex' && jp !== 'agy') {
      return reply.code(400).send({ error: 'Invalid judge provider.' });
    }
    runInBackground(db.activity, 'Pipeline execution', pipelines.execute(existing.id, {
      approveGateForStageId: req.body?.approveGateForStageId,
      judgeProvider: jp,
      judgeInstruction: req.body?.judgeInstruction,
    }));
    return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
  });

  // Escape hatch at the Approval Gate: discard draft Pipeline and run directly as a Solo job
  app.post<{
    Params: { id: string };
    Body: { provider?: ProviderId; useWorktree?: boolean };
  }>('/api/pipelines/:id/switch-to-solo', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    if (existing.status !== 'draft') {
      return reply.code(400).send({ error: 'Only unstarted draft pipelines can be switched to Solo.' });
    }
    if (!launchSoloFallback) {
      return reply.code(501).send({ error: 'Solo launcher unavailable.' });
    }
    const prov = req.body?.provider || db.versions.agents().provider;
    if (prov !== 'claude' && prov !== 'codex' && prov !== 'agy') {
      return reply.code(400).send({ error: 'Invalid Solo provider.' });
    }
    pipelines.discardDraft(existing.id);
    const { solo, run } = await launchSoloFallback({
      provider: prov,
      title: existing.title,
      prompt: existing.objective,
      imagePaths: existing.imagePaths,
      repoPath: existing.repoPath,
      projectId: existing.projectId,
      useWorktree: req.body?.useWorktree ?? true,
    });
    return { ok: true, solo, run, targetId: solo.id, targetKind: 'solo' as const };
  });

  app.post<{
    Params: { id: string };
    Body: {
      provider?: ProviderId;
      instruction?: string;
      addAsSecondOpinion?: boolean;
    };
  }>('/api/pipelines/:id/judge', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const prov = req.body?.provider;
    if (prov !== 'claude' && prov !== 'codex' && prov !== 'agy') {
      return reply.code(400).send({ error: 'Select a valid Judge agent (claude, codex, or agy).' });
    }
    runInBackground(db.activity, 'Pipeline review', pipelines.runJudgeWithProvider(existing.id, {
      provider: prov,
      instruction: req.body?.instruction,
      addAsSecondOpinion: Boolean(req.body?.addAsSecondOpinion),
    }));
    return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
  });

  app.post<{
    Params: { id: string };
    Body: { taskId?: string; cleanupUnselectedWorktrees?: boolean };
  }>('/api/pipelines/:id/promote', async (req, reply) => {
    const taskId = String(req.body?.taskId || '').trim();
    if (!taskId) return reply.code(400).send({ error: 'taskId is required.' });
    try {
      const pipeline = pipelines.promoteTask(req.params.id, taskId, {
        cleanupUnselectedWorktrees: req.body?.cleanupUnselectedWorktrees,
      });
      return { ok: true, pipeline };
    } catch (err: any) {
      return reply.code(400).send({ error: err?.message || 'Could not promote task.' });
    }
  });

  app.post<{
    Params: { id: string };
    Body: {
      provider?: ProviderId;
      sourceTaskIds?: string[];
      instruction?: string;
      autoExecute?: boolean;
    };
  }>('/api/pipelines/:id/synthesize', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const prov = req.body?.provider || db.versions.agents().provider;
    if (prov !== 'claude' && prov !== 'codex' && prov !== 'agy') {
      return reply.code(400).send({ error: 'Invalid synthesis provider.' });
    }
    const autoExecute = req.body?.autoExecute !== false;
    if (autoExecute) {
      runInBackground(db.activity, 'Pipeline synthesis', pipelines.appendSynthesisStage(existing.id, {
        provider: prov,
        sourceTaskIds: req.body?.sourceTaskIds,
        instruction: req.body?.instruction,
        autoExecute: true,
      }));
      return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
    }
    const updated = await pipelines.appendSynthesisStage(existing.id, {
      provider: prov,
      sourceTaskIds: req.body?.sourceTaskIds,
      instruction: req.body?.instruction,
      autoExecute: false,
    });
    return { ok: true, pipeline: updated };
  });

  app.get<{
    Params: { id: string; taskId: string };
    Querystring: { path?: string };
  }>('/api/pipelines/:id/tasks/:taskId/file', async (req, reply) => {
    const pipeline = db.getPipeline(req.params.id);
    if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found' });
    const task = pipeline.stages.flatMap((s) => s.tasks).find((t) => t.id === req.params.taskId);
    if (!task) return reply.code(404).send({ error: 'Task not found' });
    const relPath = String(req.query.path || '').trim().replace(/^\/+/, '');
    if (!relPath) return reply.code(400).send({ error: 'File path is required.' });
    const baseName = path.basename(relPath);
    if (baseName === '.env' || baseName.startsWith('.env.')) {
      return reply.code(403).send({ error: 'Environment files cannot be previewed.' });
    }

    const candidateRoots = [
      task.worktreePath,
      pipeline.promotedWorktreePath,
      pipeline.repoPath,
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

    for (const root of candidateRoots) {
      const resolvedRoot = path.resolve(root);
      const resolvedFile = path.resolve(resolvedRoot, relPath);
      if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(resolvedRoot + path.sep)) {
        return reply.code(400).send({ error: 'Invalid relative file path.' });
      }
      if (!fs.existsSync(resolvedFile)) continue;
      const stat = fs.statSync(resolvedFile);
      if (stat.isDirectory()) {
        const entries = fs
          .readdirSync(resolvedFile)
          .filter((n) => !n.startsWith('.'))
          .slice(0, 60)
          .map((n) => path.posix.join(relPath.replace(/\/+$/, ''), n));
        return {
          path: relPath,
          isDirectory: true,
          entries,
          content: '',
          truncated: false,
        };
      }
      const maxBytes = 256 * 1024;
      const fd = fs.openSync(resolvedFile, 'r');
      try {
        const len = Math.min(stat.size, maxBytes);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, 0);
        if (buf.subarray(0, Math.min(len, 4096)).includes(0)) {
          return {
            path: relPath,
            binary: true,
            content: '',
            truncated: false,
          };
        }
        return {
          path: relPath,
          content: buf.toString('utf8'),
          truncated: stat.size > maxBytes,
        };
      } finally {
        fs.closeSync(fd);
      }
    }

    return reply.code(404).send({ error: 'Deliverable file is no longer present on disk.' });
  });

  app.post<{ Params: { id: string } }>('/api/pipelines/:id/stop', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const res = pipelines.stop(existing.id);
    return { ok: true, killed: res.killed, pipeline: res.pipeline };
  });

  app.delete<{ Params: { id: string } }>('/api/pipelines/:id', async (req, reply) => {
    const ok = pipelines.delete(req.params.id);
    if (!ok) return reply.code(404).send({ error: 'Pipeline not found' });
    return { ok: true };
  });
}
