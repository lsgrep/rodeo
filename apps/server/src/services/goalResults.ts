import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  defaultGoalId,
  metricKey,
  metricNumber,
  metricTargets,
  resultVerdicts,
  actionProgress,
  planIsCurrent,
  resultPeriod,
  type ActionPlan,
  type Goal,
  type GoalAction,
  type GoalResult,
  type WorkRecord,
  type Observation,
  type WorkSummary,
  type TrackingMetric,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { fail } from '../db/systemVersions.js';

type Sql = RodeoDb['db'];
export const utcDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const date = new Date(s);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === s;
  });
export const reportSchema = z
  .object({
    revision: z.number().int().positive(),
    planId: z.string().min(1).max(240),
    start: utcDay,
    end: utcDay,
    source: z.string().trim().min(1).max(240),
    evidence: z.string().trim().min(1).max(3000),
    measure: z
      .object({
        label: z.string().trim().min(1).max(100),
        baseline: z.number().finite().optional(),
        observed: z.number().finite(),
      })
      .strict()
      .optional(),
    verdict: z.enum(resultVerdicts),
    conclusion: z.string().trim().min(1).max(1200),
  })
  .strict();

// "observe" is accepted in planner output for compatibility. It describes a
// contract for future measurements, never a unit of delivery work.
export function separateResultPlan(plan: ActionPlan) {
  const node = plan.actions.find((n) => n.kind === 'observe');
  if (!node) return;
  const { title, instruction, criterion, evidence } = node;
  plan.resultPlan = { title, instruction, criterion, evidence };
  plan.actions = plan.actions.filter((n) => n !== node);
  return node;
}

export function observationFor(item: WorkRecord, plan: ActionPlan): Observation | undefined {
  if (!plan.resultPlan) return;
  const observation: Observation = { ...plan.resultPlan, planId: plan.id, supporting: plan.supporting };
  const release = plan.actions.find((n) => n.kind === 'release')?.attempts.at(-1);
  const progress = actionProgress(item, plan);
  const workId = progress.draft?.id ?? progress.workId;
  if (workId && release?.status === 'done')
    observation.release = {
      workId,
      reference: release.result,
      at: release.at,
      day: release.releaseDay ?? release.at.slice(0, 10),
      tracking: release.tracking,
    };
  return observation;
}

export function releaseMetric(goal: Goal, day: string, contextText = ''): TrackingMetric | undefined {
  const targets = metricTargets(goal);
  if (!targets.length) return;
  const hay = metricKey(contextText);
  const matched =
    (hay
      ? [...targets]
          .filter((t) => t.metricLabel && hay.includes(metricKey(t.metricLabel)))
          .sort((a, b) => b.metricLabel.length - a.metricLabel.length)[0]
      : undefined) ?? targets[0];
  const { metricLabel, direction, targetValue } = matched;
  const reading = goal.metricReadings?.find(
    (r) => r.source !== 'agent' && metricKey(r.metricLabel) === metricKey(metricLabel)
  );
  // Only a dated pre-release measurement is a baseline. The target isn't one.
  const baseline =
    reading && reading.at.slice(0, 10) < day ? { value: reading.value, at: reading.at } : undefined;
  return { metricLabel, direction, targetValue, baseline };
}

function insert(sql: Sql, result: GoalResult, key: string) {
  const saved = sql
    .prepare(
      'INSERT INTO goal_results(id,goal,plan,slot,body) VALUES (?,?,?,?,?) ON CONFLICT(plan,slot) DO NOTHING'
    )
    .run(result.id, result.goalId, result.observation.planId, key, JSON.stringify(result));
  return !!saved.changes;
}

function provenance(
  item: Pick<GoalAction, 'id' | 'projectId' | 'goalId' | 'title' | 'actionOrigin'>,
  observation: Observation
) {
  return {
    id: randomUUID(),
    projectId: item.projectId,
    goalId: item.goalId ?? defaultGoalId(item.projectId),
    actionId: item.id,
    actionTitle: item.title,
    origin: item.actionOrigin,
    observation,
    at: new Date().toISOString(),
  };
}

export function migrateResults(sql: Sql) {
  sql.exec('BEGIN IMMEDIATE');
  try {
    sql.exec(`CREATE TABLE IF NOT EXISTS goal_results (
      id TEXT PRIMARY KEY, goal TEXT NOT NULL, plan TEXT NOT NULL, slot TEXT NOT NULL,
      body TEXT NOT NULL, UNIQUE(plan,slot));
      CREATE INDEX IF NOT EXISTS results_by_goal ON goal_results(goal)`);
    for (const table of ['investigations', 'problem_trash']) {
      const rows = sql
        .prepare(
          `SELECT body FROM ${table} WHERE json_extract(body,'$.actionOrigin') IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(body,'$.actionPlans') p, json_each(p.value,'$.actions') a
          WHERE json_extract(a.value,'$.kind')='observe')`
        )
        .all();
      for (const row of rows) {
        const item: GoalAction = JSON.parse(String(row.body));
        for (const plan of item.actionPlans) {
          const node = separateResultPlan(plan);
          if (!node) continue;
          for (const attempt of node.attempts) {
            if (attempt.status !== 'done') continue;
            insert(
              sql,
              {
                ...provenance(item, observationFor(item, plan)!),
                at: attempt.at,
                kind: 'legacy',
                source: 'Earlier observation',
                evidence: attempt.result,
                verdict: 'Inconclusive',
                conclusion: attempt.effect ?? 'Effect unknown',
              },
              'legacy/' + attempt.at
            );
          }
        }
        delete item.effect;
        item.revision++;
        sql.prepare(`UPDATE ${table} SET body=? WHERE id=?`).run(JSON.stringify(item), item.id);
      }
    }
    sql.exec('COMMIT');
  } catch (e) {
    sql.exec('ROLLBACK');
    throw e;
  }
}

export function listResults(sql: Sql, goalId?: string) {
  return sql
    .prepare(
      `SELECT body FROM goal_results ${goalId ? 'WHERE goal=?' : ''}
    ORDER BY coalesce(json_extract(body,'$.window.end'),substr(json_extract(body,'$.readAt'),1,10),'') DESC,
    json_extract(body,'$.at') DESC, rowid DESC`
    )
    .all(...(goalId ? [goalId] : []))
    .map((r) => JSON.parse(String(r.body)) as GoalResult);
}

export function saveReport(sql: Sql, item: WorkRecord, report: z.infer<typeof reportSchema>) {
  const plan = item.actionPlans?.at(-1);
  if (
    !item.actionOrigin ||
    !plan ||
    !planIsCurrent(item, plan) ||
    plan.id !== report.planId ||
    item.revision !== report.revision ||
    plan.status !== 'idle'
  )
    fail('Refresh the action before saving a result.', 409);
  const observation = observationFor(item, plan);
  if (!observation?.release || !actionProgress(item, plan).acceptedAt)
    fail('Confirm release of the accepted work before recording results.', 409);
  const { start, end, source, evidence, measure, verdict, conclusion } = report;
  if (start < observation.release.day || end < start || end > new Date().toISOString().slice(0, 10))
    fail('Choose a window from the release date through today (UTC).');
  const result: GoalResult = {
    ...provenance({ ...item, actionOrigin: item.actionOrigin }, observation),
    window: { start, end },
    kind: 'report',
    source,
    evidence,
    measure,
    verdict,
    conclusion,
  };
  if (
    !insert(sql, result, JSON.stringify([start, end, metricKey(measure?.label ?? ''), source.toLowerCase()]))
  )
    fail('This source already has a result for that metric and window.', 409);
  return result;
}

// A new goal reading is a point in time, never proof that a release caused a
// change. Track the pinned metric only and never promote it to a verdict.
const MAX_READING_ATTRIBUTION_WINDOW_MS = 90 * 86_400_000;
export function collectReadings(sql: Sql, goal: Goal, actions: WorkSummary[]) {
  const saved: GoalResult[] = [];
  for (const action of actions) {
    const observation = action.actionState?.observation;
    const release = observation?.release;
    const metric = release?.tracking;
    if (
      !action.actionOrigin ||
      action.dropReason ||
      action.goalId !== goal.id ||
      action.projectId !== goal.projectId ||
      !observation ||
      !release ||
      !metric ||
      action.actionState?.phase !== 'complete'
    )
      continue;
    const reading = goal.metricReadings?.find(
      (r) => r.source !== 'agent' && metricKey(r.metricLabel) === metricKey(metric.metricLabel)
    );
    const readMs = reading ? Date.parse(reading.at) : NaN;
    const relMs = Date.parse(release.at);
    if (
      !reading ||
      !Number.isFinite(readMs) ||
      !(readMs > relMs && readMs <= Date.now()) ||
      (Number.isFinite(relMs) && readMs - relMs > MAX_READING_ATTRIBUTION_WINDOW_MS) ||
      !reading.value.trim()
    )
      continue;
    const number = (text?: string) => {
      if (!text) return undefined;
      const n = metricNumber(text);
      return Number.isFinite(n) ? n : undefined;
    };
    const observed = number(reading.value);
    const result: GoalResult = {
      ...provenance({ ...action, actionOrigin: action.actionOrigin }, observation),
      kind: 'reading',
      readAt: reading.at,
      source: 'Goal reading · ' + metric.metricLabel,
      evidence: reading.value,
      measure:
        observed === undefined
          ? undefined
          : { label: metric.metricLabel, baseline: number(metric.baseline?.value), observed },
      verdict: 'Inconclusive',
      conclusion:
        'Recorded after release. Check the observation window and other changes before attributing an effect.',
    };
    if (insert(sql, result, 'reading/' + reading.at)) saved.push(result);
  }
  return saved;
}

export function resultContext(sql: Sql, projectId: string, goalId?: string, problemId?: string) {
  if (!goalId) return [];
  return listResults(sql, goalId)
    .filter((r) => r.projectId === projectId && (!problemId || r.origin.problemId === problemId))
    .slice(0, 6)
    .map((r) =>
      [
        r.actionTitle,
        resultPeriod(r),
        r.kind,
        r.source,
        r.measure && JSON.stringify(r.measure),
        r.evidence.slice(0, 500),
        r.verdict,
        r.conclusion.slice(0, 500),
      ]
        .filter(Boolean)
        .join(' · ')
    );
}
