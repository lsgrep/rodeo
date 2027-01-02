import crypto from 'node:crypto';
import {
  validCron,
  type Goal,
  type LiveProposal,
  type LiveProposalCard,
  type LiveProposalEditable,
  type ProviderId,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

export const ALLOWED_LIVE_COMMANDS = [
  'start_run',
  'message_run',
  'stop_run',
  'draft_pipeline',
  'start_pipeline',
  'approve_pipeline_gate',
  'stop_pipeline',
  'run_routine',
  'toggle_routine',
  'update_routine_schedule',
  'create_goal',
  'save_memory',
] as const;

export type LiveCommandName = (typeof ALLOWED_LIVE_COMMANDS)[number];

export interface LiveCommandResult {
  summary: string;
  recordKind?: 'run' | 'pipeline' | 'routine' | 'goal' | 'memory';
  recordId?: string;
}

export interface LiveActionHandlers {
  providers?: () => ProviderResolutionOptions;
  startRun(input: {
    projectId: string;
    repoPath: string;
    provider: ProviderId;
    title: string;
    instruction: string;
    useWorktree: boolean;
  }): Promise<{ sessionId: string; title: string }>;
  messageRun(input: { sessionId: string; text: string }): Promise<void>;
  stopRun(input: { sessionId: string }): Promise<{ stopped: boolean }>;
  draftPipeline?(input: {
    projectId: string;
    repoPath: string;
    title?: string;
    objective: string;
  }): Promise<{ pipelineId: string; title: string; stageCount: number }>;
  startPipeline(input: { pipelineId: string }): Promise<void>;
  approvePipelineGate?(input: {
    pipelineId: string;
    stageId?: string;
    judgeProvider?: ProviderId;
  }): Promise<void>;
  stopPipeline(input: { pipelineId: string }): Promise<void>;
  runRoutine(input: { routineId: string }): Promise<{ started: boolean }>;
  toggleRoutine(input: { routineId: string; enabled: boolean }): Promise<void>;
  updateRoutineSchedule(input: { routineId: string; cronExpr: string }): Promise<void>;
  createGoal(input: {
    projectId: string;
    title: string;
    metricLabel?: string;
    targetValue?: string;
    brief?: string;
  }): Promise<{ goalId: string; title: string }>;
  saveMemory?(input: {
    projectId: string;
    kind: string;
    text: string;
    pinned?: boolean;
  }): Promise<{ memoryId: string; kind: string }>;
}

const VALID_PROVIDERS = new Set<ProviderId>(['codex', 'claude', 'agy']);
const VALID_MEMORY_KINDS = new Set(['note', 'decision', 'preference', 'fact']);

export interface ProviderResolutionOptions {
  availableProviders?: ProviderId[];
  defaultProvider?: ProviderId;
}

/**
 * Resolves the agent provider for a Live proposal without silently falling back
 * to Codex when multiple agents or a different configured default exist (RIP-0028).
 */
export function resolveLiveProvider(
  rawProvider: unknown,
  opts?: ProviderResolutionOptions
): ProviderId {
  const requested = String(rawProvider ?? '').trim() as ProviderId;
  const available = opts?.availableProviders
    ? opts.availableProviders.filter((p): p is ProviderId => VALID_PROVIDERS.has(p))
    : undefined;

  if (requested) {
    if (!VALID_PROVIDERS.has(requested)) {
      throw Object.assign(
        new Error(`Agent "${requested}" is not supported. Choose from: ${(available ?? ['claude', 'codex', 'agy']).join(', ')}.`),
        { statusCode: 400 }
      );
    }
    if (available && !available.includes(requested)) {
      const hint =
        available.length > 0
          ? `Available agents on this Mac: ${available.join(', ')}.`
          : 'No coding agents are currently connected on this Mac.';
      throw Object.assign(new Error(`Agent "${requested}" is not available on this Mac. ${hint}`), {
        statusCode: 400,
      });
    }
    return requested;
  }

  if (opts?.defaultProvider && VALID_PROVIDERS.has(opts.defaultProvider)) {
    if (!available || available.includes(opts.defaultProvider)) {
      return opts.defaultProvider;
    }
  }

  if (available) {
    if (available.length === 1) return available[0]!;
    if (available.length === 0) {
      throw Object.assign(
        new Error('No coding agents are connected on this Mac. Connect an agent before starting a run.'),
        { statusCode: 400 }
      );
    }
    throw Object.assign(
      new Error(`Choose which agent to use: ${available.join(', ')}.`),
      { statusCode: 400 }
    );
  }

  throw Object.assign(
    new Error('Specify an agent provider (claude, codex, or agy) or configure a default agent.'),
    { statusCode: 400 }
  );
}

export function prepareLiveProposal(
  db: RodeoDb,
  threadId: string,
  raw: Record<string, unknown>,
  providerOpts?: ProviderResolutionOptions,
  allowedProjectIds?: string[]
): { proposal: LiveProposal; card: LiveProposalCard } {
  const command = String(raw.command ?? '') as LiveCommandName;
  if (!ALLOWED_LIVE_COMMANDS.includes(command)) {
    throw Object.assign(
      new Error(
        `Action "${command || 'unknown'}" is not available in Rodeo Live. Destructive, merge, ship, credential and shell approval actions require the full app.`
      ),
      { statusCode: 400 }
    );
  }

  const targetId = String(raw.target_id ?? '').trim();
  if (allowedProjectIds) {
    let owner: string | undefined | null;
    if (['message_run', 'stop_run'].includes(command)) owner = db.getRun(targetId)?.projectId;
    else if (['start_pipeline', 'stop_pipeline', 'approve_pipeline_gate'].includes(command)) owner = db.getPipeline(targetId)?.projectId;
    else if (['run_routine', 'toggle_routine', 'update_routine_schedule'].includes(command)) owner = db.getRoutine(targetId)?.projectId;
    else owner = targetId;
    if (!owner || !allowedProjectIds.includes(owner)) {
      throw Object.assign(new Error('Select a target within the active Live projects.'), { statusCode: 403 });
    }
  }
  const text = String(raw.text ?? '').trim();
  const title = String(raw.title ?? '').trim();
  const needsProvider = command === 'start_run' || command === 'approve_pipeline_gate';
  const provider: ProviderId = needsProvider
    ? resolveLiveProvider(raw.provider, providerOpts)
    : VALID_PROVIDERS.has(String(raw.provider ?? '').trim() as ProviderId)
      ? (String(raw.provider).trim() as ProviderId)
      : 'claude';
  const useWorktree = raw.use_worktree !== false;
  const cronExpr = String(raw.cron_expr ?? '').trim();
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : undefined;
  const metricLabel = String(raw.metric_label ?? '').trim();
  const targetValue = String(raw.target_value ?? '').trim();

  if (command === 'start_run') {
    const project = targetId ? db.getProject(targetId) : db.listProjects(false)[0];
    if (!project) throw Object.assign(new Error('Project not found.'), { statusCode: 404 });
    if (!text) throw Object.assign(new Error('Run instruction is required.'), { statusCode: 400 });
    const runTitle = title || text.replace(/\s+/g, ' ').slice(0, 72);
    const payload = {
      projectId: project.id,
      projectName: project.name,
      repoPath: project.primaryRepo,
      provider,
      title: runTitle,
      instruction: text,
      useWorktree,
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'project',
      targetId: project.id,
      targetRevision: project.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Start run',
      summary: `${provider} · ${project.name}`,
      state: 'pending',
      fields: [
        { label: 'Agent', value: provider },
        { label: 'Project', value: project.name },
        { label: 'Workspace', value: useWorktree ? 'New worktree' : 'Main repo' },
      ],
      detail: text,
      editable: {
        provider,
        useWorktree,
        title: runTitle,
        text,
      },
    };
    return { proposal, card };
  }

  if (command === 'message_run') {
    const solo = resolveSolo(db, targetId);
    if (!solo) throw Object.assign(new Error('Run or session not found.'), { statusCode: 404 });
    if (!text) throw Object.assign(new Error('Message text is required.'), { statusCode: 400 });
    const payload = { sessionId: solo.id, title: solo.title, text };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'run',
      targetId: solo.id,
      targetRevision: solo.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Message run',
      summary: solo.title,
      state: 'pending',
      fields: [
        { label: 'Run', value: solo.title },
        { label: 'Agent', value: solo.provider },
      ],
      detail: text,
      editable: {
        text,
      },
    };
    return { proposal, card };
  }

  if (command === 'stop_run') {
    const solo = resolveSolo(db, targetId);
    if (!solo) throw Object.assign(new Error('Run or session not found.'), { statusCode: 404 });
    const payload = { sessionId: solo.id, title: solo.title };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'run',
      targetId: solo.id,
      targetRevision: solo.status,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Stop run',
      summary: solo.title,
      state: 'pending',
      fields: [
        { label: 'Run', value: solo.title },
        { label: 'Status', value: solo.status },
      ],
    };
    return { proposal, card };
  }

  if (command === 'draft_pipeline') {
    const project = targetId ? db.getProject(targetId) : db.listProjects(false)[0];
    if (!project) throw Object.assign(new Error('Project not found.'), { statusCode: 404 });
    if (!text) throw Object.assign(new Error('Pipeline objective is required.'), { statusCode: 400 });
    const draftTitle = title || text.replace(/\s+/g, ' ').slice(0, 72);
    const payload = {
      projectId: project.id,
      projectName: project.name,
      repoPath: project.primaryRepo,
      title: draftTitle,
      objective: text,
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'project',
      targetId: project.id,
      targetRevision: project.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Draft pipeline',
      summary: `${draftTitle} · ${project.name}`,
      state: 'pending',
      fields: [
        { label: 'Project', value: project.name },
        { label: 'Mode', value: 'Comparison draft (paused for plan review)' },
      ],
      detail: text,
      editable: {
        title: draftTitle,
        text,
      },
    };
    return { proposal, card };
  }

  if (command === 'start_pipeline') {
    const pipeline = db.getPipeline(targetId);
    if (!pipeline) throw Object.assign(new Error('Pipeline not found.'), { statusCode: 404 });
    if (pipeline.status !== 'draft') {
      throw Object.assign(new Error(`Pipeline is ${pipeline.status}, not a draft.`), { statusCode: 409 });
    }
    const payload = {
      pipelineId: pipeline.id,
      title: pipeline.title,
      planRevision: pipeline.planRevision,
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'pipeline',
      targetId: pipeline.id,
      targetRevision: String(pipeline.planRevision),
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Start pipeline',
      summary: `${pipeline.title} · ${pipeline.stages.length} stages`,
      state: 'pending',
      fields: [
        { label: 'Pipeline', value: pipeline.title },
        { label: 'Stages', value: String(pipeline.stages.length) },
        { label: 'Plan revision', value: String(pipeline.planRevision) },
      ],
    };
    return { proposal, card };
  }

  if (command === 'approve_pipeline_gate') {
    const pipeline = db.getPipeline(targetId);
    if (!pipeline) throw Object.assign(new Error('Pipeline not found.'), { statusCode: 404 });
    if (pipeline.status !== 'paused_at_gate') {
      throw Object.assign(
        new Error(`Pipeline is ${pipeline.status}, not waiting at a stage gate.`),
        { statusCode: 409 }
      );
    }
    const gatedStage =
      (pipeline.activeStageId
        ? pipeline.stages.find((s) => s.id === pipeline.activeStageId)
        : undefined) ?? pipeline.stages.find((s) => s.status === 'paused' || s.status !== 'completed');
    const needsJudge = Boolean(
      gatedStage &&
        (gatedStage.kind === 'judge' ||
          gatedStage.tasks.some((t) => !t.provider || t.provider === 'deferred'))
    );
    const judgeProvider = needsJudge ? provider : undefined;
    const revisionToken = `${pipeline.status}:${pipeline.planRevision}:${gatedStage?.id ?? ''}`;
    const payload = {
      pipelineId: pipeline.id,
      title: pipeline.title,
      stageId: gatedStage?.id,
      stageTitle: gatedStage?.title,
      judgeProvider,
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'pipeline',
      targetId: pipeline.id,
      targetRevision: revisionToken,
    });
    const fields: { label: string; value: string }[] = [
      { label: 'Pipeline', value: pipeline.title },
      { label: 'Gate stage', value: gatedStage?.title ?? 'Next stage' },
      { label: 'Plan revision', value: String(pipeline.planRevision) },
    ];
    if (judgeProvider) {
      fields.push({ label: 'Judge agent', value: judgeProvider });
    }
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Approve pipeline gate',
      summary: `${pipeline.title} · ${gatedStage?.title ?? 'Resume'}`,
      state: 'pending',
      fields,
      editable: judgeProvider ? { provider: judgeProvider } : undefined,
    };
    return { proposal, card };
  }

  if (command === 'stop_pipeline') {
    const pipeline = db.getPipeline(targetId);
    if (!pipeline) throw Object.assign(new Error('Pipeline not found.'), { statusCode: 404 });
    const payload = { pipelineId: pipeline.id, title: pipeline.title };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'pipeline',
      targetId: pipeline.id,
      targetRevision: `${pipeline.status}:${pipeline.planRevision}`,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Stop pipeline',
      summary: pipeline.title,
      state: 'pending',
      fields: [
        { label: 'Pipeline', value: pipeline.title },
        { label: 'Status', value: pipeline.status },
      ],
    };
    return { proposal, card };
  }

  if (command === 'run_routine') {
    const routine = db.getRoutine(targetId);
    if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
    const payload = { routineId: routine.id, title: routine.title };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'routine',
      targetId: routine.id,
      targetRevision: routine.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Run routine now',
      summary: routine.title,
      state: 'pending',
      fields: [
        { label: 'Routine', value: routine.title },
        { label: 'Trigger', value: routine.cronExpr || routine.triggerKind },
      ],
    };
    return { proposal, card };
  }

  if (command === 'toggle_routine') {
    const routine = db.getRoutine(targetId);
    if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
    const nextEnabled = enabled !== undefined ? enabled : !routine.enabled;
    const payload = { routineId: routine.id, title: routine.title, enabled: nextEnabled };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'routine',
      targetId: routine.id,
      targetRevision: `${routine.enabled}:${routine.updatedAt}`,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: nextEnabled ? 'Enable routine' : 'Pause routine',
      summary: routine.title,
      state: 'pending',
      fields: [
        { label: 'Routine', value: routine.title },
        { label: 'Change', value: `${routine.enabled ? 'Enabled' : 'Paused'} → ${nextEnabled ? 'Enabled' : 'Paused'}` },
      ],
    };
    return { proposal, card };
  }

  if (command === 'update_routine_schedule') {
    const routine = db.getRoutine(targetId);
    if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
    if (!cronExpr || !validCron(cronExpr)) {
      throw Object.assign(new Error('A valid 5-field cron expression is required.'), { statusCode: 400 });
    }
    const payload = {
      routineId: routine.id,
      title: routine.title,
      previousCron: routine.cronExpr || routine.triggerKind,
      cronExpr,
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'routine',
      targetId: routine.id,
      targetRevision: routine.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Change routine schedule',
      summary: routine.title,
      state: 'pending',
      fields: [
        { label: 'Routine', value: routine.title },
        { label: 'Schedule', value: `${routine.cronExpr || 'manual'} → ${cronExpr}` },
      ],
      editable: {
        cronExpr,
      },
    };
    return { proposal, card };
  }

  if (command === 'save_memory') {
    const project = targetId ? db.getProject(targetId) : db.listProjects(false)[0];
    if (!project) throw Object.assign(new Error('Project not found.'), { statusCode: 404 });
    if (!text) throw Object.assign(new Error('Memory text is required.'), { statusCode: 400 });
    const rawKind = (title || 'note').toLowerCase().trim();
    const memoryKind = VALID_MEMORY_KINDS.has(rawKind) ? rawKind : 'note';
    const payload = {
      projectId: project.id,
      projectName: project.name,
      kind: memoryKind,
      text,
      pinned: Boolean(enabled),
    };
    const proposal = db.live.createProposal({
      threadId,
      command,
      payload,
      targetKind: 'project',
      targetId: project.id,
      targetRevision: project.updatedAt,
    });
    const card: LiveProposalCard = {
      kind: 'proposal',
      proposalId: proposal.id,
      command,
      title: 'Save memory',
      summary: `${memoryKind} · ${project.name}`,
      state: 'pending',
      fields: [
        { label: 'Project', value: project.name },
        { label: 'Kind', value: memoryKind },
        { label: 'Pinned', value: enabled ? 'Yes' : 'No' },
      ],
      detail: text,
      editable: {
        title: memoryKind,
        text,
        enabled: Boolean(enabled),
      },
    };
    return { proposal, card };
  }

  // create_goal
  const project = targetId ? db.getProject(targetId) : db.listProjects(false)[0];
  if (!project) throw Object.assign(new Error('Project not found.'), { statusCode: 404 });
  const goalTitle = title || text.slice(0, 80);
  if (!goalTitle) throw Object.assign(new Error('Goal title is required.'), { statusCode: 400 });
  const payload = {
    projectId: project.id,
    projectName: project.name,
    title: goalTitle,
    metricLabel: metricLabel || undefined,
    targetValue: targetValue || undefined,
    brief: text || undefined,
  };
  const proposal = db.live.createProposal({
    threadId,
    command: 'create_goal',
    payload,
    targetKind: 'project',
    targetId: project.id,
    targetRevision: project.updatedAt,
  });
  const fields: { label: string; value: string }[] = [
    { label: 'Project', value: project.name },
    { label: 'Goal', value: goalTitle },
  ];
  if (metricLabel) fields.push({ label: 'Metric', value: metricLabel });
  if (targetValue) fields.push({ label: 'Target', value: targetValue });
  const card: LiveProposalCard = {
    kind: 'proposal',
    proposalId: proposal.id,
    command: 'create_goal',
    title: 'Create goal',
    summary: `${goalTitle} · ${project.name}`,
    state: 'pending',
    fields,
    detail: text || undefined,
    editable: {
      title: goalTitle,
      text,
      metricLabel,
      targetValue,
    },
  };
  return { proposal, card };
}

/**
 * Rebuild a new confirmable proposal from an existing pending proposal with user edits.
 * Per RIP-0027 §3: "Edits create a new proposal."
 */
export function buildEditedProposalRawArgs(
  existing: LiveProposal,
  patch: LiveProposalEditable
): Record<string, unknown> {
  const p = existing.payload;
  const cmd = existing.command as LiveCommandName;

  switch (cmd) {
    case 'start_run':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.projectId ?? '',
        provider: patch.provider ?? p.provider ?? '',
        use_worktree: patch.useWorktree ?? p.useWorktree ?? true,
        title: patch.title ?? p.title ?? '',
        text: patch.text ?? p.instruction ?? '',
      };
    case 'message_run':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.sessionId ?? '',
        text: patch.text ?? p.text ?? '',
      };
    case 'draft_pipeline':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.projectId ?? '',
        title: patch.title ?? p.title ?? '',
        text: patch.text ?? p.objective ?? '',
      };
    case 'approve_pipeline_gate':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.pipelineId ?? '',
        provider: patch.provider ?? p.judgeProvider ?? '',
      };
    case 'update_routine_schedule':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.routineId ?? '',
        cron_expr: patch.cronExpr ?? p.cronExpr ?? '',
      };
    case 'create_goal':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.projectId ?? '',
        title: patch.title ?? p.title ?? '',
        text: patch.text ?? p.brief ?? '',
        metric_label: patch.metricLabel ?? p.metricLabel ?? '',
        target_value: patch.targetValue ?? p.targetValue ?? '',
      };
    case 'save_memory':
      return {
        command: cmd,
        target_id: existing.targetId ?? p.projectId ?? '',
        title: patch.title ?? p.kind ?? 'note',
        text: patch.text ?? p.text ?? '',
        enabled: patch.enabled ?? p.pinned ?? false,
      };
    default:
      throw Object.assign(new Error(`Proposal "${cmd}" does not have editable parameters.`), {
        statusCode: 400,
      });
  }
}

export function verifyProposalRevision(db: RodeoDb, proposal: LiveProposal): void {
  const { command, targetId, targetRevision } = proposal;
  if (!targetId || !targetRevision) return;

  if (command === 'start_pipeline') {
    const p = db.getPipeline(targetId);
    if (!p) throw Object.assign(new Error('Pipeline no longer exists.'), { statusCode: 409 });
    if (p.status !== 'draft' || String(p.planRevision) !== targetRevision) {
      throw Object.assign(
        new Error('This pipeline changed since the proposal was prepared. Review the latest plan before starting.'),
        { statusCode: 409 }
      );
    }
  } else if (command === 'approve_pipeline_gate') {
    const p = db.getPipeline(targetId);
    if (!p) throw Object.assign(new Error('Pipeline no longer exists.'), { statusCode: 409 });
    const gatedStage =
      (p.activeStageId ? p.stages.find((s) => s.id === p.activeStageId) : undefined) ??
      p.stages.find((s) => s.status === 'paused' || s.status !== 'completed');
    const currentToken = `${p.status}:${p.planRevision}:${gatedStage?.id ?? ''}`;
    if (p.status !== 'paused_at_gate' || currentToken !== targetRevision) {
      throw Object.assign(
        new Error('This pipeline gate changed since the proposal was prepared. Review the latest state.'),
        { statusCode: 409 }
      );
    }
  } else if (command === 'stop_pipeline') {
    const p = db.getPipeline(targetId);
    if (!p) throw Object.assign(new Error('Pipeline no longer exists.'), { statusCode: 409 });
    if (`${p.status}:${p.planRevision}` !== targetRevision) {
      throw Object.assign(new Error('This pipeline changed since the proposal was prepared.'), { statusCode: 409 });
    }
  } else if (command === 'toggle_routine') {
    const r = db.getRoutine(targetId);
    if (!r) throw Object.assign(new Error('Routine no longer exists.'), { statusCode: 409 });
    if (`${r.enabled}:${r.updatedAt}` !== targetRevision) {
      throw Object.assign(new Error('This routine changed since the proposal was prepared.'), { statusCode: 409 });
    }
  } else if (command === 'update_routine_schedule' || command === 'run_routine') {
    const r = db.getRoutine(targetId);
    if (!r) throw Object.assign(new Error('Routine no longer exists.'), { statusCode: 409 });
    if (r.updatedAt !== targetRevision) {
      throw Object.assign(new Error('This routine changed since the proposal was prepared.'), { statusCode: 409 });
    }
  } else if (command === 'stop_run') {
    const solo = db.getSolo(targetId, false);
    if (!solo) throw Object.assign(new Error('Run no longer exists.'), { statusCode: 409 });
    if (solo.status !== targetRevision) {
      throw Object.assign(new Error(`Run status is now ${solo.status}.`), { statusCode: 409 });
    }
  } else if (command === 'message_run') {
    const solo = db.getSolo(targetId, false);
    if (!solo) throw Object.assign(new Error('Run no longer exists.'), { statusCode: 409 });
  }
}

export async function executeLiveProposal(
  handlers: LiveActionHandlers,
  proposal: LiveProposal
): Promise<LiveCommandResult> {
  const p = proposal.payload;
  switch (proposal.command as LiveCommandName) {
    case 'start_run': {
      const res = await handlers.startRun({
        projectId: String(p.projectId),
        repoPath: String(p.repoPath),
        provider: String(p.provider) as ProviderId,
        title: String(p.title),
        instruction: String(p.instruction),
        useWorktree: Boolean(p.useWorktree),
      });
      return {
        summary: `Started ${String(p.provider)} run "${res.title}".`,
        recordKind: 'run',
        recordId: res.sessionId,
      };
    }
    case 'message_run': {
      await handlers.messageRun({
        sessionId: String(p.sessionId),
        text: String(p.text),
      });
      return {
        summary: `Sent message to "${String(p.title)}".`,
        recordKind: 'run',
        recordId: String(p.sessionId),
      };
    }
    case 'stop_run': {
      const res = await handlers.stopRun({ sessionId: String(p.sessionId) });
      if (!res.stopped) throw new Error(`Run "${String(p.title)}" was not active.`);
      return {
        summary: `Stopped "${String(p.title)}".`,
        recordKind: 'run',
        recordId: String(p.sessionId),
      };
    }
    case 'draft_pipeline': {
      if (!handlers.draftPipeline) {
        throw Object.assign(new Error('Pipeline drafting is not available on this host.'), { statusCode: 501 });
      }
      const res = await handlers.draftPipeline({
        projectId: String(p.projectId),
        repoPath: String(p.repoPath),
        title: p.title ? String(p.title) : undefined,
        objective: String(p.objective),
      });
      return {
        summary: `Drafted pipeline "${res.title}" (${res.stageCount} stages). Review plan before starting.`,
        recordKind: 'pipeline',
        recordId: res.pipelineId,
      };
    }
    case 'start_pipeline': {
      await handlers.startPipeline({ pipelineId: String(p.pipelineId) });
      return {
        summary: `Started pipeline "${String(p.title)}".`,
        recordKind: 'pipeline',
        recordId: String(p.pipelineId),
      };
    }
    case 'approve_pipeline_gate': {
      if (!handlers.approvePipelineGate) {
        throw Object.assign(new Error('Pipeline gate approval is not available on this host.'), { statusCode: 501 });
      }
      await handlers.approvePipelineGate({
        pipelineId: String(p.pipelineId),
        stageId: p.stageId ? String(p.stageId) : undefined,
        judgeProvider: p.judgeProvider ? (String(p.judgeProvider) as ProviderId) : undefined,
      });
      return {
        summary: `Approved gate${p.stageTitle ? ` "${String(p.stageTitle)}"` : ''} on pipeline "${String(p.title)}".`,
        recordKind: 'pipeline',
        recordId: String(p.pipelineId),
      };
    }
    case 'stop_pipeline': {
      await handlers.stopPipeline({ pipelineId: String(p.pipelineId) });
      return {
        summary: `Stopped pipeline "${String(p.title)}".`,
        recordKind: 'pipeline',
        recordId: String(p.pipelineId),
      };
    }
    case 'run_routine': {
      await handlers.runRoutine({ routineId: String(p.routineId) });
      return {
        summary: `Triggered routine "${String(p.title)}".`,
        recordKind: 'routine',
        recordId: String(p.routineId),
      };
    }
    case 'toggle_routine': {
      const nextEnabled = Boolean(p.enabled);
      await handlers.toggleRoutine({ routineId: String(p.routineId), enabled: nextEnabled });
      return {
        summary: `${nextEnabled ? 'Enabled' : 'Paused'} routine "${String(p.title)}".`,
        recordKind: 'routine',
        recordId: String(p.routineId),
      };
    }
    case 'update_routine_schedule': {
      await handlers.updateRoutineSchedule({
        routineId: String(p.routineId),
        cronExpr: String(p.cronExpr),
      });
      return {
        summary: `Updated "${String(p.title)}" schedule to ${String(p.cronExpr)}.`,
        recordKind: 'routine',
        recordId: String(p.routineId),
      };
    }
    case 'create_goal': {
      const res = await handlers.createGoal({
        projectId: String(p.projectId),
        title: String(p.title),
        metricLabel: p.metricLabel ? String(p.metricLabel) : undefined,
        targetValue: p.targetValue ? String(p.targetValue) : undefined,
        brief: p.brief ? String(p.brief) : undefined,
      });
      return {
        summary: `Created goal "${res.title}".`,
        recordKind: 'goal',
        recordId: res.goalId,
      };
    }
    case 'save_memory': {
      if (!handlers.saveMemory) {
        throw Object.assign(new Error('Saving memories is not available on this host.'), { statusCode: 501 });
      }
      const res = await handlers.saveMemory({
        projectId: String(p.projectId),
        kind: String(p.kind || 'note'),
        text: String(p.text),
        pinned: Boolean(p.pinned),
      });
      return {
        summary: `Saved ${res.kind} memory to "${String(p.projectName || p.projectId)}".`,
        recordKind: 'memory',
        recordId: res.memoryId,
      };
    }
  }
}

export function createGoalRecord(
  db: RodeoDb,
  input: {
    projectId: string;
    title: string;
    metricLabel?: string;
    targetValue?: string;
    brief?: string;
  }
): Goal {
  const now = new Date().toISOString();
  const goal: Goal = {
    id: `goal_${crypto.randomBytes(5).toString('hex')}`,
    projectId: input.projectId,
    title: input.title,
    metricLabel: input.metricLabel ?? '',
    baselineValue: '',
    currentValue: '',
    targetValue: input.targetValue ?? '',
    direction: 'higher',
    status: 'active',
    progressPct: 0,
    trendPoints: [],
    checklist: [],
    links: [],
    ledger: [],
    brief: input.brief ?? '',
    createdAt: now,
    updatedAt: now,
  };
  db.upsertGoal(goal);
  return goal;
}

function resolveSolo(db: RodeoDb, id: string) {
  const direct = db.getSolo(id, false);
  if (direct) return direct;
  const run = db.getRun(id);
  if (run?.sessionId) return db.getSolo(run.sessionId, false);
  return undefined;
}
