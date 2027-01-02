import crypto from 'node:crypto';
import { goalMetrics } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

export type SqlCell = string | number | null;

export interface CatalogTable {
  name: string;
  columns: { name: string; type: 'TEXT' | 'INTEGER' | 'REAL' }[];
  rows: SqlCell[][];
}

export interface CatalogSnapshot {
  generatedAt: string;
  digest: string;
  tables: CatalogTable[];
}

export const CATALOG_SCHEMA_DESCRIPTION = [
  'Available read-only SQLite tables:',
  '- projects(id, name, repo_path, summary, created_at, updated_at)',
  '- goals(id, project_id, title, status, metric_label, baseline_value, current_value, target_value, direction, progress, brief, created_at, updated_at)',
  '- routines(id, project_id, goal_id, title, enabled, trigger_kind, cron_expr, on_fail, provider, last_status, last_run_at, next_run_at, created_at, updated_at)',
  '- routine_readings(id, routine_id, status, measured_value, summary, created_at)',
  '- runs(id, project_id, goal_id, routine_id, session_id, session_kind, provider, origin, origin_label, title, status, branch_name, diff_stat, outcome_summary, measured_value, pr_url, live_state, total_turns, created_at, updated_at)',
  '- pipelines(id, project_id, title, status, pattern, plan_revision, stage_count, active_stage_id, waiting_gate, created_at, updated_at)',
  '- pipeline_stages(pipeline_id, stage_id, name, kind, status, gate, task_count)',
  '- pipeline_tasks(pipeline_id, stage_id, task_id, label, provider, status, summary)',
  '- inbox(id, kind, title, summary, severity, project_id, session_id, pipeline_id, created_at)',
  '- approvals(id, target_id, kind, summary, status, created_at)',
  '- memories(id, project_id, scope, kind, collection, title, pinned, archived, review, version, updated_at)',
  '- learned_rules(id, project_id, title, summary, enabled, created_at)',
  '- queued_messages(id, session_id, phase, preview)',
  '- worktrees(id, project_id, branch_name, path, status, created_at)',
  '- system_log(id, source, level, message, project_id, duration_ms, created_at)',
].join('\n');

const str = (v: unknown, maxLen = 600): string | null => {
  if (v === undefined || v === null) return null;
  const s = String(v);
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
};

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function firstLineTitle(raw: unknown, maxLen = 160): string | null {
  if (raw === undefined || raw === null) return null;
  const line = String(raw).split(/\r?\n/)[0]?.trim() ?? '';
  if (!line) return null;
  return line.length > maxLen ? `${line.slice(0, maxLen)}…` : line;
}

export interface CatalogScopeOptions {
  /** When set, only records owned by these project IDs are materialized before SQL runs. */
  allowedProjectIds?: string[];
  /** When true (RIP-0028 managed disclosure), excludes repo paths, worktree paths, queued message previews, and raw system logs. */
  managedDisclosure?: boolean;
}

export function buildLiveCatalog(db: RodeoDb, opts?: CatalogScopeOptions): CatalogSnapshot {
  const allowedProjects = opts?.allowedProjectIds ? new Set(opts.allowedProjectIds) : null;
  const managedDisclosure = Boolean(opts?.managedDisclosure);
  const projectPermitted = (projectId: unknown): boolean => {
    if (!allowedProjects) return true;
    return typeof projectId === 'string' && projectId.length > 0 && allowedProjects.has(projectId);
  };

  const projects = db.listProjects(false).filter((p) => projectPermitted(p.id));
  const goals = db.listGoals().filter((g) => projectPermitted(g.projectId));
  const routines = db.listRoutines().filter((r) => projectPermitted(r.projectId));
  const allowedRoutineIds = new Set(routines.map((r) => r.id));
  const readingsByRoutine = db.listRecentReadingsByRoutine(20, false);
  const runs = db.listRuns(500).filter((r) => projectPermitted(r.projectId));
  const allowedSessionIds = new Set(runs.map((r) => r.sessionId).filter(Boolean));
  const pipelines = db.listPipelines(200).filter((p) => projectPermitted(p.projectId));
  const allowedPipelineIds = new Set(pipelines.map((p) => p.id));
  const inbox = db.listOpenInbox().filter((item) => {
    if (!allowedProjects) return true;
    const rec = item as unknown as Record<string, unknown>;
    return projectPermitted(rec.projectId);
  });
  const approvals = db.listPendingApprovals().filter((a) => {
    if (!allowedProjects) return true;
    const rec = a as unknown as Record<string, unknown>;
    if (projectPermitted(rec.projectId)) return true;
    if (typeof rec.targetId === 'string' && (allowedSessionIds.has(rec.targetId) || allowedPipelineIds.has(rec.targetId))) {
      return true;
    }
    return false;
  });
  const rules = db.listRules().filter((r) => {
    if (!allowedProjects) return true;
    const rec = r as unknown as Record<string, unknown>;
    return projectPermitted(rec.projectId);
  });
  const logs = managedDisclosure
    ? []
    : db.activity.recent(0).slice(0, 200).filter((l) => projectPermitted(l.projectId));

  const worktreeRows: SqlCell[][] = [];
  const memoryRows: SqlCell[][] = [];
  const seenMemoryIds = new Set<string>();

  for (const project of projects) {
    for (const wt of db.worktrees.list(project.id)) {
      const rec = wt as unknown as Record<string, unknown>;
      worktreeRows.push([
        str(rec.id ?? (managedDisclosure ? null : rec.path), 240),
        str(project.id, 120),
        str(rec.branchName ?? rec.branch, 200),
        managedDisclosure ? null : str(rec.path, 400),
        str(rec.status ?? 'active', 40),
        str(rec.createdAt, 64),
      ]);
    }
    try {
      const projMemories = managedDisclosure ? [] : db.memories.list({ role: 'owner', projectId: project.id, scope: 'project' });
      for (const m of projMemories) {
        if (seenMemoryIds.has(m.id)) continue;
        seenMemoryIds.add(m.id);
        memoryRows.push([
          str(m.id, 120),
          str(m.projectId, 120),
          str(m.scope, 32),
          str(m.kind, 64),
          str(m.collection, 80),
          firstLineTitle(m.text, 180),
          m.pinned ? 1 : 0,
          m.archived ? 1 : 0,
          str(m.review, 32),
          num(m.version),
          str(m.updatedAt, 64),
        ]);
      }
    } catch {
      // Ignore if project was concurrently removed.
    }
  }

  if (!managedDisclosure && !allowedProjects && projects[0]) {
    try {
      const personal = db.memories.list({ role: 'owner', projectId: projects[0].id, scope: 'personal' });
      for (const m of personal) {
        if (seenMemoryIds.has(m.id)) continue;
        seenMemoryIds.add(m.id);
        memoryRows.push([
          str(m.id, 120),
          null,
          'personal',
          str(m.kind, 64),
          str(m.collection, 80),
          firstLineTitle(m.text, 180),
          m.pinned ? 1 : 0,
          m.archived ? 1 : 0,
          str(m.review, 32),
          num(m.version),
          str(m.updatedAt, 64),
        ]);
      }
    } catch {
      // Personal memory listing is best-effort.
    }
  }

  let queuedRows: SqlCell[][] = [];
  try {
    const rawQueued = db.db
      .prepare('SELECT id, session_id, phase, preview FROM solo_queue ORDER BY seq ASC LIMIT 200')
      .all() as Record<string, unknown>[];
    queuedRows = rawQueued
      .filter((q) => !allowedProjects || (typeof q.session_id === 'string' && allowedSessionIds.has(q.session_id)))
      .map((q) => [
        str(q.id, 120),
        str(q.session_id, 120),
        str(q.phase, 40),
        managedDisclosure ? null : str(q.preview, 200),
      ]);
  } catch {
    queuedRows = [];
  }

  const routineReadingRows: SqlCell[][] = [];
  for (const [routineId, readings] of readingsByRoutine.entries()) {
    if (!allowedRoutineIds.has(routineId)) continue;
    for (const r of readings) {
      const rec = r as unknown as Record<string, unknown>;
      routineReadingRows.push([
        str(rec.id, 120),
        str(routineId, 120),
        str(rec.status, 40),
        str(rec.measuredValue ?? rec.value, 120),
        str(rec.summary, 400),
        str(rec.createdAt, 64),
      ]);
    }
  }

  const pipelineRows: SqlCell[][] = [];
  const pipelineStageRows: SqlCell[][] = [];
  const pipelineTaskRows: SqlCell[][] = [];
  for (const p of pipelines) {
    const rec = p as unknown as Record<string, unknown>;
    const stages = Array.isArray(p.stages) ? p.stages : [];
    const waiting =
      p.status === 'paused_at_gate'
        ? 'gate'
        : p.status === 'awaiting_pick'
          ? 'pick'
          : null;
    pipelineRows.push([
      str(p.id, 120),
      str(p.projectId, 120),
      str(p.title, 240),
      str(p.status, 40),
      str(p.pattern, 40),
      num(p.planRevision),
      stages.length,
      str(p.activeStageId, 120),
      waiting,
      str(rec.createdAt, 64),
      str(rec.updatedAt, 64),
    ]);
    for (const s of stages) {
      const tasks = Array.isArray(s.tasks) ? s.tasks : [];
      pipelineStageRows.push([
        str(p.id, 120),
        str(s.id, 120),
        str(s.title, 200),
        str(s.kind, 40),
        str(s.status, 40),
        str(s.gate, 40),
        tasks.length,
      ]);
      for (const t of tasks) {
        const tRec = t as unknown as Record<string, unknown>;
        const approach = tRec.approachCard as Record<string, unknown> | undefined;
        const summary = approach?.summary ?? t.resultExcerpt ?? null;
        pipelineTaskRows.push([
          str(p.id, 120),
          str(s.id, 120),
          str(t.id, 120),
          str(t.label, 200),
          str(t.provider, 64),
          str(t.status, 40),
          managedDisclosure ? null : str(summary, 360),
        ]);
      }
    }
  }

  const tables: CatalogTable[] = [
    {
      name: 'projects',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'name', type: 'TEXT' },
        { name: 'repo_path', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: projects.map((p) => {
        const rec = p as unknown as Record<string, unknown>;
        return [
          str(p.id, 120),
          str(p.name, 200),
          managedDisclosure ? null : str(p.primaryRepo, 400),
          str(rec.summary ?? rec.description, 400),
          str(rec.createdAt, 64),
          str(rec.updatedAt, 64),
        ];
      }),
    },
    {
      name: 'goals',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'metric_label', type: 'TEXT' },
        { name: 'baseline_value', type: 'TEXT' },
        { name: 'current_value', type: 'TEXT' },
        { name: 'target_value', type: 'TEXT' },
        { name: 'direction', type: 'TEXT' },
        { name: 'progress', type: 'REAL' },
        { name: 'brief', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: goals.map((g) => {
        const primary = goalMetrics(g)[0];
        const rec = g as unknown as Record<string, unknown>;
        return [
          str(g.id, 120),
          str(g.projectId, 120),
          str(g.title, 240),
          str(g.status, 40),
          str(g.metricLabel, 120),
          str(g.baselineValue, 120),
          str(primary?.currentValue ?? g.currentValue, 120),
          str(g.targetValue, 120),
          str(g.direction, 32),
          num(primary?.progress ?? 0),
          str(g.brief, 500),
          str(rec.createdAt, 64),
          str(rec.updatedAt, 64),
        ];
      }),
    },
    {
      name: 'routines',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'goal_id', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'enabled', type: 'INTEGER' },
        { name: 'trigger_kind', type: 'TEXT' },
        { name: 'cron_expr', type: 'TEXT' },
        { name: 'on_fail', type: 'TEXT' },
        { name: 'provider', type: 'TEXT' },
        { name: 'last_status', type: 'TEXT' },
        { name: 'last_run_at', type: 'TEXT' },
        { name: 'next_run_at', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: routines.map((r) => {
        const rec = r as unknown as Record<string, unknown>;
        return [
          str(r.id, 120),
          str(r.projectId, 120),
          str(r.goalId, 120),
          str(r.title, 240),
          r.enabled ? 1 : 0,
          str(r.triggerKind, 40),
          str(r.cronExpr, 80),
          str(r.onFail, 40),
          str(r.provider, 64),
          str(rec.lastStatus, 40),
          str(rec.lastRunAt, 64),
          str(rec.nextRunAt, 64),
          str(rec.createdAt, 64),
          str(rec.updatedAt, 64),
        ];
      }),
    },
    {
      name: 'routine_readings',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'routine_id', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'measured_value', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: routineReadingRows,
    },
    {
      name: 'runs',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'goal_id', type: 'TEXT' },
        { name: 'routine_id', type: 'TEXT' },
        { name: 'session_id', type: 'TEXT' },
        { name: 'session_kind', type: 'TEXT' },
        { name: 'provider', type: 'TEXT' },
        { name: 'origin', type: 'TEXT' },
        { name: 'origin_label', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'branch_name', type: 'TEXT' },
        { name: 'diff_stat', type: 'TEXT' },
        { name: 'outcome_summary', type: 'TEXT' },
        { name: 'measured_value', type: 'TEXT' },
        { name: 'pr_url', type: 'TEXT' },
        { name: 'live_state', type: 'TEXT' },
        { name: 'total_turns', type: 'INTEGER' },
        { name: 'created_at', type: 'TEXT' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: runs.map((r) => [
        str(r.id, 120),
        str(r.projectId, 120),
        str(r.goalId, 120),
        str(r.routineId, 120),
        str(r.sessionId, 120),
        str(r.sessionKind, 40),
        str(r.provider, 64),
        str(r.origin, 64),
        str(r.originLabel, 120),
        str(r.title, 240),
        str(r.status, 40),
        str(r.branchName, 160),
        str(r.diffStat, 160),
        str(r.outcomeSummary, 400),
        str(r.measuredValue, 120),
        str(r.prUrl, 300),
        str(r.liveState, 64),
        num(r.totalTurns),
        str(r.createdAt, 64),
        str(r.updatedAt, 64),
      ]),
    },
    {
      name: 'pipelines',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'pattern', type: 'TEXT' },
        { name: 'plan_revision', type: 'INTEGER' },
        { name: 'stage_count', type: 'INTEGER' },
        { name: 'active_stage_id', type: 'TEXT' },
        { name: 'waiting_gate', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: pipelineRows,
    },
    {
      name: 'pipeline_stages',
      columns: [
        { name: 'pipeline_id', type: 'TEXT' },
        { name: 'stage_id', type: 'TEXT' },
        { name: 'name', type: 'TEXT' },
        { name: 'kind', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'gate', type: 'TEXT' },
        { name: 'task_count', type: 'INTEGER' },
      ],
      rows: pipelineStageRows,
    },
    {
      name: 'pipeline_tasks',
      columns: [
        { name: 'pipeline_id', type: 'TEXT' },
        { name: 'stage_id', type: 'TEXT' },
        { name: 'task_id', type: 'TEXT' },
        { name: 'label', type: 'TEXT' },
        { name: 'provider', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
      ],
      rows: pipelineTaskRows,
    },
    {
      name: 'inbox',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'kind', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
        { name: 'severity', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'session_id', type: 'TEXT' },
        { name: 'pipeline_id', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: inbox.map((i) => {
        const rec = i as unknown as Record<string, unknown>;
        const rawSession = typeof rec.sessionId === 'string' ? rec.sessionId : undefined;
        const rawRun = typeof rec.runId === 'string' ? rec.runId : undefined;
        const resolvedPipelineId =
          typeof rec.pipelineId === 'string'
            ? rec.pipelineId
            : rawSession?.startsWith('pipe-')
              ? rawSession
              : rawRun?.startsWith('run-pipe-')
                ? rawRun.slice(4)
                : null;
        const resolvedSessionId = rawSession?.startsWith('pipe-') ? null : rawSession;
        return [
          str(i.id, 120),
          str(rec.kind ?? 'inbox', 64),
          str(i.title, 240),
          str(i.summary, 400),
          str(rec.severity, 32),
          str(i.projectId, 120),
          str(resolvedSessionId, 120),
          str(resolvedPipelineId, 120),
          str(i.createdAt, 64),
        ];
      }),
    },
    {
      name: 'approvals',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'target_id', type: 'TEXT' },
        { name: 'kind', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: approvals.map((a) => {
        const rec = a as unknown as Record<string, unknown>;
        return [
          str(a.id, 120),
          str(rec.targetId ?? rec.sessionId ?? rec.pipelineId, 120),
          str(rec.kind ?? 'approval', 64),
          managedDisclosure ? null : str(rec.summary ?? rec.title ?? rec.reason, 400),
          str(rec.status ?? 'pending', 40),
          str(rec.createdAt, 64),
        ];
      }),
    },
    {
      name: 'memories',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'scope', type: 'TEXT' },
        { name: 'kind', type: 'TEXT' },
        { name: 'collection', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'pinned', type: 'INTEGER' },
        { name: 'archived', type: 'INTEGER' },
        { name: 'review', type: 'TEXT' },
        { name: 'version', type: 'INTEGER' },
        { name: 'updated_at', type: 'TEXT' },
      ],
      rows: memoryRows,
    },
    {
      name: 'learned_rules',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'title', type: 'TEXT' },
        { name: 'summary', type: 'TEXT' },
        { name: 'enabled', type: 'INTEGER' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: rules.map((r) => {
        const rec = r as unknown as Record<string, unknown>;
        return [
          str(r.id, 120),
          str(rec.projectId, 120),
          str(rec.title ?? rec.rule, 240),
          managedDisclosure ? null : str(rec.summary ?? rec.body ?? rec.rule, 400),
          rec.enabled === false ? 0 : 1,
          str(rec.createdAt, 64),
        ];
      }),
    },
    {
      name: 'queued_messages',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'session_id', type: 'TEXT' },
        { name: 'phase', type: 'TEXT' },
        { name: 'preview', type: 'TEXT' },
      ],
      rows: queuedRows,
    },
    {
      name: 'worktrees',
      columns: [
        { name: 'id', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'branch_name', type: 'TEXT' },
        { name: 'path', type: 'TEXT' },
        { name: 'status', type: 'TEXT' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: worktreeRows,
    },
    {
      name: 'system_log',
      columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'source', type: 'TEXT' },
        { name: 'level', type: 'TEXT' },
        { name: 'message', type: 'TEXT' },
        { name: 'project_id', type: 'TEXT' },
        { name: 'duration_ms', type: 'INTEGER' },
        { name: 'created_at', type: 'TEXT' },
      ],
      rows: logs.map((l) => [
        num(l.id),
        str(l.source, 64),
        str(l.level, 32),
        str(l.message, 400),
        str(l.projectId, 120),
        num(l.durationMs),
        str(l.createdAt, 64),
      ]),
    },
  ];

  const hasher = crypto.createHash('sha1');
  for (const t of tables) {
    hasher.update(t.name);
    hasher.update(JSON.stringify(t.rows));
  }

  return {
    generatedAt: new Date().toISOString(),
    digest: hasher.digest('hex'),
    tables,
  };
}
