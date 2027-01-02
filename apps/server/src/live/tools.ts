import {
  goalMetrics,
  type LiveCard,
  type LiveChoiceCard,
  type LiveGoalCard,
  type LiveNeedsYouCard,
  type LiveOpenCard,
  type LivePipelineCard,
  type LiveRoutineCard,
  type LiveRunCard,
  type LiveChangesCard,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { buildLiveCatalog, type CatalogScopeOptions } from './catalog.js';
import { runCatalogQuery } from './queryRunner.js';

export type ShowCardRequest = {
  kind: 'run' | 'pipeline' | 'needs_you' | 'changes' | 'routine' | 'goal';
  id: string;
};

export function hydrateCard(
  db: RodeoDb,
  kind: ShowCardRequest['kind'],
  id: string,
  allowedProjectIds?: string[]
): LiveCard | undefined {
  function permitted(record: object) {
    return !allowedProjectIds || ('projectId' in record && typeof record.projectId === 'string' &&
      allowedProjectIds.includes(record.projectId));
  }
  const projectNames = new Map(db.listProjects(false).map((p) => [p.id, p.name]));

  if (kind === 'run') {
    const run = db.getRun(id) ?? db.listRuns(300).find((r) => r.sessionId === id);
    if (!run || !permitted(run)) return undefined;
    const card: LiveRunCard = {
      kind: 'run',
      recordId: run.id,
      sessionId: run.sessionId,
      title: run.title || 'Untitled run',
      summary: run.outcomeSummary || `${run.provider} · ${run.status}`,
      status: run.status,
      provider: run.provider,
      projectId: run.projectId,
      projectName: projectNames.get(run.projectId),
      diffStat: run.diffStat || undefined,
      updatedAt: run.updatedAt,
    };
    return card;
  }

  if (kind === 'changes') {
    const run = db.getRun(id) ?? db.listRuns(300).find((r) => r.sessionId === id);
    if (!run || !permitted(run)) return undefined;
    const card: LiveChangesCard = {
      kind: 'changes',
      recordId: run.id,
      sessionId: run.sessionId,
      title: `Changes · ${run.title || run.id}`,
      summary: run.diffStat || 'No diff recorded yet.',
      diffStat: run.diffStat || undefined,
    };
    return card;
  }

  if (kind === 'pipeline') {
    const p = db.getPipeline(id);
    if (!p || !permitted(p)) return undefined;
    const waitingGate =
      p.status === 'paused_at_gate'
        ? 'Gate approval'
        : p.status === 'awaiting_pick'
          ? 'Choose winner'
          : undefined;
    const card: LivePipelineCard = {
      kind: 'pipeline',
      recordId: p.id,
      title: p.title,
      summary: waitingGate
        ? `${waitingGate} · ${p.stages.length} stages`
        : `${p.status} · ${p.stages.length} stages`,
      status: p.status,
      projectId: p.projectId,
      projectName: projectNames.get(p.projectId),
      stages: p.stages.map((s) => ({ id: s.id, name: s.title, status: s.status })),
      waitingGate,
      updatedAt: (p as unknown as Record<string, unknown>).updatedAt as string | undefined,
    };
    return card;
  }

  if (kind === 'needs_you') {
    const inboxItem = db.getInboxItem(id);
    if (inboxItem && permitted(inboxItem)) {
      const rec = inboxItem as unknown as Record<string, unknown>;
      const rawSession = typeof rec.sessionId === 'string' ? rec.sessionId : undefined;
      const rawRun = typeof rec.runId === 'string' ? rec.runId : undefined;
      const resolvedPipelineId =
        typeof rec.pipelineId === 'string'
          ? rec.pipelineId
          : rawSession?.startsWith('pipe-')
            ? rawSession
            : rawRun?.startsWith('run-pipe-')
              ? rawRun.slice(4)
              : undefined;
      const resolvedSessionId = rawSession?.startsWith('pipe-') ? undefined : rawSession;
      const card: LiveNeedsYouCard = {
        kind: 'needs_you',
        recordId: inboxItem.id,
        itemKind: 'inbox',
        title: inboxItem.title,
        summary: inboxItem.summary,
        severity: rec.severity ? String(rec.severity) : undefined,
        sessionId: resolvedSessionId,
        pipelineId: resolvedPipelineId,
        createdAt: inboxItem.createdAt,
      };
      return card;
    }
    const approval = db.getApproval(id);
    if (approval && permitted(approval)) {
      const rec = approval as unknown as Record<string, unknown>;
      const card: LiveNeedsYouCard = {
        kind: 'needs_you',
        recordId: approval.id,
        itemKind: 'approval',
        title: String(rec.title ?? rec.summary ?? 'Pending approval'),
        summary: String(rec.summary ?? rec.reason ?? 'Needs your approval'),
        sessionId: rec.sessionId ? String(rec.sessionId) : undefined,
        pipelineId: rec.pipelineId ? String(rec.pipelineId) : undefined,
        createdAt: rec.createdAt ? String(rec.createdAt) : undefined,
      };
      return card;
    }
    return undefined;
  }

  if (kind === 'routine') {
    const routine = db.getRoutine(id);
    if (!routine || !permitted(routine)) return undefined;
    const rec = routine as unknown as Record<string, unknown>;
    const scheduleLabel =
      routine.triggerKind === 'schedule' && routine.cronExpr
        ? `Schedule: ${routine.cronExpr}`
        : routine.triggerKind;
    const lastStatus = rec.lastStatus ? String(rec.lastStatus) : undefined;
    const card: LiveRoutineCard = {
      kind: 'routine',
      recordId: routine.id,
      title: routine.title,
      summary: lastStatus ? `${lastStatus} · ${scheduleLabel}` : scheduleLabel,
      enabled: routine.enabled,
      scheduleLabel,
      lastStatus,
      lastRunAt: rec.lastRunAt ? String(rec.lastRunAt) : undefined,
      nextRunAt: rec.nextRunAt ? String(rec.nextRunAt) : undefined,
      projectName: projectNames.get(routine.projectId),
      promptTemplate: routine.promptTemplate || undefined,
      checkCommand: routine.checkCommand || undefined,
    };
    return card;
  }

  if (kind === 'goal') {
    const goal = db.getGoal(id);
    if (!goal || !permitted(goal)) return undefined;
    const primary = goalMetrics(goal)[0];
    const currentValue = primary?.currentValue ?? goal.currentValue;
    const card: LiveGoalCard = {
      kind: 'goal',
      recordId: goal.id,
      title: goal.title,
      summary: goal.metricLabel
        ? `${goal.metricLabel}: ${currentValue ?? '—'} → ${goal.targetValue ?? '—'}`
        : goal.status,
      status: goal.status,
      metricLabel: goal.metricLabel || undefined,
      baselineValue: goal.baselineValue || undefined,
      currentValue: currentValue || undefined,
      targetValue: goal.targetValue || undefined,
      progress: primary?.progress,
      projectName: projectNames.get(goal.projectId),
      brief: goal.brief || undefined,
    };
    return card;
  }

  return undefined;
}

/**
 * Record cards always follow live DB state. Proposals and receipts stay fixed as evidence.
 */
export function refreshCards(db: RodeoDb, cards?: LiveCard[]): LiveCard[] | undefined {
  if (!cards || cards.length === 0) return cards;
  return cards.map((card) => {
    if (
      card.kind === 'run' ||
      card.kind === 'pipeline' ||
      card.kind === 'needs_you' ||
      card.kind === 'changes' ||
      card.kind === 'routine' ||
      card.kind === 'goal'
    ) {
      return hydrateCard(db, card.kind, card.recordId) ?? card;
    }
    return card;
  });
}

export function readRecordDetail(
  db: RodeoDb,
  input: {
    kind: 'run' | 'pipeline' | 'routine' | 'goal' | 'inbox' | 'approval' | 'live_thread';
    id: string;
    allowConversationText: boolean;
    currentThreadId?: string;
    scope?: CatalogScopeOptions;
  }
): Record<string, unknown> {
  const allowedProjects = input.scope?.allowedProjectIds ? new Set(input.scope.allowedProjectIds) : null;
  const managedDisclosure = Boolean(input.scope?.managedDisclosure);
  const inScope = (projectId: unknown): boolean => {
    if (!allowedProjects) return true;
    return typeof projectId === 'string' && projectId.length > 0 && allowedProjects.has(projectId);
  };
  if (input.kind === 'live_thread') {
    // Scoped history is constructed by the service from turns shared under the same policy.
    const targetId = input.id || input.currentThreadId || '';
    if (managedDisclosure || allowedProjects || targetId !== input.currentThreadId) return { error: 'History unavailable.' };
    const thread = db.live.getThread(targetId);
    if (!thread) return { error: 'Live thread not found.' };
    const items = db.live.listItems(thread.id, 60).map((item) => ({
      seq: item.seq,
      role: item.role,
      text: item.text.slice(0, 1200),
      createdAt: item.createdAt,
    }));
    return { thread, items };
  }

  if (input.kind === 'run') {
    const run = db.getRun(input.id) ?? db.listRuns(300).find((r) => r.sessionId === input.id);
    if (!run) return { error: 'Run not found.' };
    if (!inScope(run.projectId)) return { error: 'Record is outside the active Live scope.' };
    const detail: Record<string, unknown> = {
      id: run.id,
      sessionId: run.sessionId,
      title: run.title,
      status: run.status,
      provider: run.provider,
      projectId: run.projectId,
      origin: run.origin,
      ...(managedDisclosure && !input.allowConversationText
        ? {}
        : { instruction: run.instruction.slice(0, 2000) }),
      diffStat: run.diffStat,
      outcomeSummary: run.outcomeSummary,
      prUrl: run.prUrl,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    };
    if (run.sessionId) {
      if (input.allowConversationText) {
        const msgs = db.listMessages(run.sessionId, 20).slice(-12);
        detail.conversationExcerpt = msgs.map((m) => ({
          role: m.roleKind ?? m.author,
          text: String(m.text ?? '').slice(0, 800),
          createdAt: m.createdAt,
        }));
      } else {
        detail.conversationNote = managedDisclosure
          ? 'Agent conversation text is disabled in Live settings. Only status, title, diff summary and outcome are shown.'
          : 'Agent conversation text is disabled in Live settings. Only metadata, instruction, diff summary and outcome are shown.';
      }
    }
    return detail;
  }

  if (input.kind === 'pipeline') {
    const p = db.getPipeline(input.id);
    if (!p) return { error: 'Pipeline not found.' };
    if (!inScope(p.projectId)) return { error: 'Record is outside the active Live scope.' };
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      projectId: p.projectId,
      planRevision: p.planRevision,
      stages: p.stages.map((s) => ({
        id: s.id,
        name: s.title,
        status: s.status,
        tasks: s.tasks.map((t) => ({
          id: t.id,
          title: t.label,
          status: t.status,
          provider: t.provider,
          resultExcerpt: managedDisclosure ? undefined : t.resultExcerpt?.slice(0, 600),
        })),
      })),
    };
  }

  if (input.kind === 'routine') {
    const r = db.getRoutine(input.id);
    if (!r) return { error: 'Routine not found.' };
    if (!inScope(('projectId' in r) ? r.projectId : undefined)) return { error: 'Record is outside the active Live scope.' };
    if (managedDisclosure) return { id: r.id, title: r.title, enabled: r.enabled, provider: r.provider };
    const readings = db.listReadings(r.id, 10).map((rd) => {
      const rec = rd as unknown as Record<string, unknown>;
      return {
        id: rec.id,
        status: rec.status,
        measuredValue: rec.measuredValue ?? rec.value,
        summary: String(rec.summary ?? '').slice(0, 500),
        createdAt: rec.createdAt,
      };
    });
    return {
      id: r.id,
      title: r.title,
      projectId: r.projectId,
      goalId: r.goalId,
      enabled: r.enabled,
      triggerKind: r.triggerKind,
      cronExpr: r.cronExpr,
      onFail: r.onFail,
      provider: r.provider,
      checkCommand: r.checkCommand?.slice(0, 500),
      promptTemplate: r.promptTemplate?.slice(0, 1200),
      recentReadings: readings,
    };
  }

  if (input.kind === 'goal') {
    const g = db.getGoal(input.id);
    if (!g) return { error: 'Goal not found.' };
    if (!inScope(('projectId' in g) ? g.projectId : undefined)) return { error: 'Record is outside the active Live scope.' };
    return {
      id: g.id,
      title: g.title,
      projectId: g.projectId,
      status: g.status,
      metricLabel: g.metricLabel,
      baselineValue: g.baselineValue,
      currentValue: g.currentValue,
      targetValue: g.targetValue,
      direction: g.direction,
      brief: g.brief?.slice(0, 2000),
      metrics: goalMetrics(g),
    };
  }

  if (input.kind === 'inbox') {
    const item = db.getInboxItem(input.id);
    if (!item) return { error: 'Inbox item not found.' };
    if (!inScope(('projectId' in item) ? item.projectId : undefined)) return { error: 'Record is outside the active Live scope.' };
    if (managedDisclosure) return { id: item.id };
    return item as unknown as Record<string, unknown>;
  }

  if (input.kind === 'approval') {
    const approval = db.getApproval(input.id);
    if (!approval) return { error: 'Approval not found.' };
    if (!inScope(('projectId' in approval) ? approval.projectId : undefined)) return { error: 'Record is outside the active Live scope.' };
    if (managedDisclosure) return { id: approval.id };
    return approval as unknown as Record<string, unknown>;
  }

  return { error: 'Unsupported record kind.' };
}

export async function executeLiveQueryTool(
  db: RodeoDb,
  sql: string,
  scope?: CatalogScopeOptions
) {
  const catalog = buildLiveCatalog(db, scope);
  return runCatalogQuery(catalog, sql);
}

export function buildOpenCard(
  destination: LiveOpenCard['destination'],
  recordId?: string
): LiveOpenCard {
  const labels: Record<LiveOpenCard['destination'], string> = {
    inbox: 'Inbox',
    running: 'Running',
    sessions: 'Sessions',
    pipelines: 'Pipelines',
    projects: 'Projects',
    settings: 'Settings',
    session: 'Conversation',
    pipeline: 'Pipeline',
  };
  return {
    kind: 'open',
    title: `Open ${labels[destination]}`,
    summary: recordId ? `Navigate to ${labels[destination]} (${recordId})` : `Navigate to ${labels[destination]}`,
    destination,
    recordId,
  };
}

export function buildChoiceCard(input: {
  title: string;
  summary?: string;
  options: Array<{ id?: string; label: string; detail?: string; prompt: string }>;
}): LiveChoiceCard {
  const cleaned = input.options
    .filter((opt) => opt && String(opt.label ?? '').trim() && String(opt.prompt ?? '').trim())
    .slice(0, 5)
    .map((opt, idx) => ({
      id: String(opt.id || `opt_${idx + 1}`).trim(),
      label: String(opt.label).trim().slice(0, 120),
      detail: opt.detail ? String(opt.detail).trim().slice(0, 180) : undefined,
      prompt: String(opt.prompt).trim().slice(0, 400),
    }));
  if (cleaned.length < 2) {
    throw new Error('Choice card requires between 2 and 5 options.');
  }
  return {
    kind: 'choice',
    title: String(input.title || 'Choose one').trim().slice(0, 120),
    summary: String(input.summary || 'Multiple records match your request.').trim().slice(0, 240),
    options: cleaned,
  };
}
