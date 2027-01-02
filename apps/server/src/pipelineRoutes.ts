import { runProviderSchema as providerSchema } from './acpRoutes.js';
import { workspaceRoot } from './services/workspaceAccess.js';
import { runInBackground } from './runtime/work.js';
import { previewFile } from './services/filePreview.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { maxPipelineStages } from '@rodeo/protocol';
import type { AgentOptions, Pipeline, PipelinePlanPatch, RunProvider, ProviderId, RunRecord, SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import type { PipelineOrchestrator } from './orchestrator/pipelineOrchestrator.js';

const taskProviderSchema = providerSchema.or(z.literal('deferred'));
const agentOptionsSchema = z
  .object({
    model: z.string().max(128).default(''),
    effort: z.string().max(32).default(''),
  })
  .optional();

export type SoloFallbackLauncher = (params: {
  provider: RunProvider;
  title: string;
  prompt: string;
  imagePaths?: string[];
  repoPath: string;
  projectId: string;
  ticket?: RunRecord['ticket'];
  goalId?: string;
  useWorktree: boolean;
  settings?: AgentOptions;
}) => Promise<{ solo: SoloSession; run?: RunRecord }>;

export function registerPipelineRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  pipelines: PipelineOrchestrator,
  launchSoloFallback?: SoloFallbackLauncher,
  beforeStart?: (pipeline: Pipeline, req: FastifyRequest) => Promise<void>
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
      sourceRunId: z.string().optional(),
      goalId: z.string().optional(),
      problemId: z.string().optional(),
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
    // Re-planning carries over the local association, never a GitHub write.
    const ticket = parsed.data.sourceRunId ? db.getRun(parsed.data.sourceRunId)?.ticket : undefined;
    const proj =
      parsed.data.projectId && parsed.data.projectId !== 'all'
        ? db.getProject(parsed.data.projectId)
        : db.listProjects(false)[0];
    if (parsed.data.projectId && parsed.data.projectId !== 'all' && !proj)
      return reply.code(409).send({ error: 'Project unavailable. Choose another project.' });
    const repoPath = workspaceRoot(db, parsed.data.repoPath || proj?.primaryRepo || db.defaultRepoPath);
    if (!repoPath) return reply.code(403).send({ error: 'Choose a registered repository.' });

    if (
      parsed.data.useDynamicArchitect !== false &&
      !parsed.data.pattern &&
      !parsed.data.contenders &&
      !parsed.data.workspacePolicy &&
      !parsed.data.judgeProvider
    ) {
      const intake = await pipelines.intakeRequest({
        projectId: proj?.id,
        ticket,
        goalId: parsed.data.goalId,
        problemId: parsed.data.problemId,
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
      ticket,
      goalId: parsed.data.goalId,
      problemId: parsed.data.problemId,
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
      const stageSchema = z.object({
        id: z.string().min(1).max(120),
        title: z.string().min(1).max(200),
        kind: z.enum(['work', 'verify', 'judge', 'integrate', 'synthesize']),
        workspacePolicy: z.enum(['readonly', 'isolated_worktrees', 'shared_worktree', 'integration_worktree']),
        visibility: z.enum(['blinded', 'upstream', 'blinded_anonymized']),
        gate: z.enum(['auto', 'pause_before', 'pause_after']),
        continueRule: z.enum(['all_succeeded', 'min_two_settled']),
        tasks: z.array(z.object({
          id: z.string().min(1).max(120),
          label: z.string().min(1).max(200),
          provider: taskProviderSchema.optional(),
          agentOptions: agentOptionsSchema,
          instruction: z.string().max(50000),
        }).passthrough()).min(1).max(12),
      }).passthrough();
      const patchSchema = z.object({
        title: z.string().max(200).optional(),
        objective: z.string().max(20000).optional(),
        pattern: z.enum(['dynamic', 'compare', 'split_integrate', 'sequential', 'custom']).optional(),
        strategySummary: z.string().max(500).optional(),
        criteria: z.array(z.string().max(600)).max(20).optional(),
        checkCommands: z.array(z.string().max(200)).max(15).optional(),
        stages: z.array(stageSchema).min(1).max(maxPipelineStages).optional(),
        note: z.string().max(500).optional(),
      });
      const parsed = patchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid pipeline plan patch.' });
      }
      try {
        const pipeline = pipelines.updatePlan(req.params.id, parsed.data as PipelinePlanPatch);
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
      judgeProvider?: RunProvider;
      judgeAgentOptions?: AgentOptions;
      judgeInstruction?: string;
    };
  }>('/api/pipelines/:id/execute', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const jp = req.body?.judgeProvider;
    if (jp && !providerSchema.safeParse(jp).success) {
      return reply.code(400).send({ error: 'Invalid judge provider.' });
    }
    const judgeOpts = agentOptionsSchema.safeParse(req.body?.judgeAgentOptions);
    if (!judgeOpts.success) {
      return reply.code(400).send({ error: 'Invalid judge model options.' });
    }
    if (beforeStart) await beforeStart(existing, req);
    runInBackground(db.activity, 'Pipeline execution', pipelines.execute(existing.id, {
      approveGateForStageId: req.body?.approveGateForStageId,
      judgeProvider: jp,
      judgeAgentOptions: judgeOpts.data,
      judgeInstruction: req.body?.judgeInstruction,
    }));
    return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
  });

  // Escape hatch at the Approval Gate: discard draft Pipeline and run directly as a Solo job
  const switchingToSolo = new Set<string>();
  const stageMutating = new Set<string>();

  app.post<{
    Params: { id: string };
    Body: { provider?: RunProvider; useWorktree?: boolean; agentOptions?: AgentOptions };
  }>('/api/pipelines/:id/switch-to-solo', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    if (existing.status !== 'draft') {
      return reply.code(400).send({ error: 'Only unstarted draft pipelines can be switched to Solo.' });
    }
    if (switchingToSolo.has(existing.id)) {
      return reply.code(409).send({ error: 'This draft is already being switched to Solo.' });
    }
    if (!launchSoloFallback) {
      return reply.code(501).send({ error: 'Solo launcher unavailable.' });
    }
    const prov = req.body?.provider || db.versions.agents().provider;
    if (!prov || !providerSchema.safeParse(prov).success) {
      return reply.code(400).send({ error: 'Invalid Solo provider.' });
    }
    const opts = agentOptionsSchema.safeParse(req.body?.agentOptions);
    if (!opts.success) {
      return reply.code(400).send({ error: 'Invalid Solo model options.' });
    }
    switchingToSolo.add(existing.id);
    try {
      if (beforeStart) await beforeStart(existing, req);
      const { solo, run } = await launchSoloFallback({
        provider: prov,
        title: existing.title,
        prompt: existing.objective,
        imagePaths: existing.imagePaths,
        repoPath: existing.repoPath,
        projectId: existing.projectId,
        ticket: existing.ticket,
        goalId: existing.goalId,
        useWorktree: req.body?.useWorktree ?? true,
        settings: opts.data,
      });
      pipelines.discardDraft(existing.id);
      return { ok: true, solo, run, targetId: solo.id, targetKind: 'solo' as const };
    } finally {
      switchingToSolo.delete(existing.id);
    }
  });

  app.post<{
    Params: { id: string };
    Body: {
      provider?: RunProvider;
      agentOptions?: AgentOptions;
      instruction?: string;
      addAsSecondOpinion?: boolean;
    };
  }>('/api/pipelines/:id/judge', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    if (stageMutating.has(existing.id)) {
      return reply.code(409).send({ error: 'A stage transition is already starting on this pipeline.' });
    }
    const prov = req.body?.provider;
    if (!prov || !providerSchema.safeParse(prov).success) {
      return reply.code(400).send({ error: 'Select a valid Judge agent.' });
    }
    const opts = agentOptionsSchema.safeParse(req.body?.agentOptions);
    if (!opts.success) {
      return reply.code(400).send({ error: 'Invalid Judge model options.' });
    }
    stageMutating.add(existing.id);
    try {
      if (beforeStart) await beforeStart(existing, req);
      const job = pipelines.runJudgeWithProvider(existing.id, {
        provider: prov,
        agentOptions: opts.data,
        instruction: req.body?.instruction,
        addAsSecondOpinion: Boolean(req.body?.addAsSecondOpinion),
      });
      runInBackground(db.activity, 'Pipeline review', job.finally(() => stageMutating.delete(existing.id)));
      return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
    } catch (err) {
      stageMutating.delete(existing.id);
      throw err;
    }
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
      provider?: RunProvider;
      agentOptions?: AgentOptions;
      sourceTaskIds?: string[];
      instruction?: string;
      autoExecute?: boolean;
    };
  }>('/api/pipelines/:id/synthesize', async (req, reply) => {
    const existing = db.getPipeline(req.params.id);
    if (!existing) return reply.code(404).send({ error: 'Pipeline not found' });
    const prov = req.body?.provider || db.versions.agents().provider;
    if (!prov || !providerSchema.safeParse(prov).success) {
      return reply.code(400).send({ error: 'Invalid synthesis provider.' });
    }
    const opts = agentOptionsSchema.safeParse(req.body?.agentOptions);
    if (!opts.success) {
      return reply.code(400).send({ error: 'Invalid synthesis model options.' });
    }
    const autoExecute = req.body?.autoExecute !== false;
    if (stageMutating.has(existing.id)) {
      return reply.code(409).send({ error: 'A stage transition is already starting on this pipeline.' });
    }
    if (autoExecute) {
      stageMutating.add(existing.id);
      try {
        if (beforeStart) await beforeStart(existing, req);
        const job = pipelines.appendSynthesisStage(existing.id, {
          provider: prov,
          agentOptions: opts.data,
          sourceTaskIds: req.body?.sourceTaskIds,
          instruction: req.body?.instruction,
          autoExecute: true,
        });
        runInBackground(db.activity, 'Pipeline synthesis', job.finally(() => stageMutating.delete(existing.id)));
        return { ok: true, pipeline: db.getPipeline(existing.id) || existing };
      } catch (err) {
        stageMutating.delete(existing.id);
        throw err;
      }
    }
    try {
      const updated = await pipelines.appendSynthesisStage(existing.id, {
        provider: prov,
        agentOptions: opts.data,
        sourceTaskIds: req.body?.sourceTaskIds,
        instruction: req.body?.instruction,
        autoExecute: false,
      });
      return { ok: true, pipeline: updated };
    } catch (err: any) {
      return reply.code(400).send({ error: err?.message || 'Could not append synthesis stage.' });
    }
  });

  app.get<{
    Params: { id: string; taskId: string };
    Querystring: { path?: string };
  }>('/api/pipelines/:id/tasks/:taskId/file', async (req, reply) => {
    const pipeline = db.getPipeline(req.params.id);
    if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found' });
    const task = pipeline.stages.flatMap((s) => s.tasks).find((t) => t.id === req.params.taskId);
    if (!task) return reply.code(404).send({ error: 'Task not found' });
    return previewFile(db, reply, [
      task.worktreePath, pipeline.promotedWorktreePath, pipeline.repoPath,
    ], req.query.path, true);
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
