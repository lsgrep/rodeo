import { createHash } from 'node:crypto';
import {
  approachFor,
  findingFor,
  methodFor,
  methodStages,
  planFindingIds,
  researchHistory,
  topologyFor,
  type ApproachVersion,
  type Decision,
  type Finding,
  type Goal,
  type GoalCheck,
  type GoalCycle,
  type GoalGraph,
  type GoalWorkflow,
  type WorkRecord,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { listResults } from './goalResults.js';

type Sql = RodeoDb['db'];

// Version the effective methodology, independent of goal-specific focus,
// permissions, schedules, and the input object's property order.
export function approachVersion(flow: GoalWorkflow): ApproachVersion {
  const { name, methodology } = approachFor(flow);
  const method = Object.fromEntries(
    methodStages.map((k) => [k, methodFor(flow, k)])
  ) as ApproachVersion['method'];
  const snapshot = { name, methodology, topology: topologyFor(flow), method };
  const id = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { id, ...snapshot };
}

// The dashboard keeps six recent cycles. The decision log outlives that cache.
// Replaying a saved cycle only appends steps that have not already been saved.
export function recordDecisions(sql: Sql, goalId: string, cycle: GoalCycle) {
  if (!cycle.decisions?.length) return;
  const approach = approachVersion(cycle.workflow);
  sql
    .prepare('INSERT OR IGNORE INTO goal_approach_versions VALUES (?,?)')
    .run(approach.id, JSON.stringify(approach));
  const append = sql.prepare('INSERT OR IGNORE INTO goal_decisions (goal,id,version,body) VALUES (?,?,?,?)');
  for (const [index, step] of cycle.decisions.entries()) {
    const decision: Decision = {
      ...step,
      id: [encodeURIComponent(goalId), cycle.id ?? cycle.at, index].join('/'),
      cycleAt: cycle.at,
      approachId: approach.id,
      findingIds: step.findingIds ?? [],
    };
    append.run(goalId, decision.id, approach.id, JSON.stringify(decision));
  }
}

// Checkpoint the open run alongside its decisions. Finished runs are immutable,
// including when settings change or the six dashboard cycles rotate out.
export function recordGoalRun(sql: Sql, goalId: string, cycle: GoalCycle) {
  sql
    .prepare(
      `INSERT INTO goal_runs (goal,id,started,problem,finished,body) VALUES (?,?,?,?,?,?)
    ON CONFLICT(goal,id) DO UPDATE SET finished=excluded.finished, body=excluded.body
    WHERE goal_runs.finished=0`
    )
    .run(
      goalId,
      cycle.id ?? cycle.at,
      cycle.at,
      cycle.problemId ?? null,
      Number(cycle.events.at(-1)?.stage === 'finish'),
      JSON.stringify(cycle)
    );
}

export function readGoalRun(sql: Sql, goalId: string, id: string): GoalCycle | undefined {
  const row = sql.prepare('SELECT body FROM goal_runs WHERE goal=? AND id=?').get(goalId, id);
  return row && JSON.parse(String(row.body));
}

export function migrateGoalGraph(sql: Sql) {
  sql.exec('BEGIN IMMEDIATE');
  try {
    sql.exec(`CREATE TABLE IF NOT EXISTS goal_runs (
      goal TEXT NOT NULL, id TEXT NOT NULL, started TEXT NOT NULL, problem TEXT,
      finished INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(goal,id));
      CREATE TABLE IF NOT EXISTS goal_approach_versions (
      id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS goal_decisions (
      goal TEXT NOT NULL, id TEXT PRIMARY KEY, version TEXT NOT NULL REFERENCES goal_approach_versions(id),
      body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS decisions_by_goal ON goal_decisions(goal)`);
    for (const row of sql.prepare('SELECT goal,body FROM goal_checks').all()) {
      const state: GoalCheck = JSON.parse(String(row.body));
      for (const cycle of (state.cycles ?? []).reverse()) {
        recordDecisions(sql, String(row.goal), cycle);
        // A dashboard copy omits the comparisons. Never overwrite a live checkpoint.
        if (!readGoalRun(sql, String(row.goal), cycle.id ?? cycle.at))
          recordGoalRun(sql, String(row.goal), cycle);
      }
    }
    sql.exec('COMMIT');
  } catch (error) {
    sql.exec('ROLLBACK');
    throw error;
  }
}

// Read on demand. Normal dashboard refreshes need neither full pass journals
// nor the complete decision history.
export function readGoalGraph(
  sql: Sql,
  goal: Pick<Goal, 'id' | 'projectId'>,
  read: (id: string) => WorkRecord,
  runId?: string
): GoalGraph {
  const runs = sql
    .prepare('SELECT id,started,problem FROM goal_runs WHERE goal=? ORDER BY started DESC, rowid DESC')
    .all(goal.id)
    .map((row) => ({
      id: String(row.id),
      at: String(row.started),
      problemId: row.problem ? String(row.problem) : undefined,
    }));
  const selected = runId ?? runs[0]?.id;
  const graph: GoalGraph = {
    goalId: goal.id,
    runs,
    run: selected ? readGoalRun(sql, goal.id, selected) : undefined,
    problems: [],
    investigations: [],
    findings: [],
    actions: [],
    results: listResults(sql, goal.id).filter((r) => r.projectId === goal.projectId),
    approaches: sql
      .prepare(
        `SELECT body FROM goal_approach_versions WHERE id IN
        (SELECT version FROM goal_decisions WHERE goal=?)`
      )
      .all(goal.id)
      .map((row) => JSON.parse(String(row.body))),
    decisions: sql
      .prepare('SELECT body FROM goal_decisions WHERE goal=? ORDER BY rowid DESC')
      .all(goal.id)
      .map((row) => JSON.parse(String(row.body))),
  };
  const findings = new Map<string, Finding>();
  const rows = sql
    .prepare(
      `SELECT id FROM investigations WHERE json_extract(body,'$.goalId')=?
    AND json_extract(body,'$.projectId')=? ORDER BY updated DESC`
    )
    .all(goal.id, goal.projectId);
  for (const row of rows) {
    const item = read(String(row.id));
    const { id, title, projectId, goalId, actionOrigin: origin } = item;
    if (!origin) {
      const history = researchHistory(item);
      graph.problems.push(history.problem);
      graph.investigations.push(...history.investigations);
      for (const finding of history.findings) findings.set(finding.id, finding);
      continue;
    }

    // An archived question must not take its action's evidence with it.
    // Older action records contain copies of the primary passes.
    const plans = (item.actionPlans ?? []).map((plan) => {
      const findingIds = planFindingIds(origin, plan);
      const inputs =
        plan.inputs ??
        (item.passes ?? []).flatMap((p) => {
          const f = findingFor(item, p);
          return f && findingIds.includes(f.id) ? [f] : [];
        });
      for (const f of inputs) if (!findings.has(f.id)) findings.set(f.id, f);
      const executionPlanIds = plan.actions.flatMap((node) =>
        node.attempts.flatMap((attempt) => {
          const linked = attempt.round && item.rounds[attempt.round - 1]?.decision?.planId;
          return linked ? [linked] : [];
        })
      );
      return { id: plan.id, findingIds, executionPlanIds: [...new Set(executionPlanIds)] };
    });
    graph.actions.push({ id, title, projectId, goalId, origin, plans });
  }
  graph.findings = [...findings.values()];
  return graph;
}
