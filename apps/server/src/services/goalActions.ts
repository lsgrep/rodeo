import {
  planFindingIds,
  planIsCurrent,
  progressFor,
  strategyFor,
  actionLabels,
  reviewedByAuthor,
  reviewStarted,
  type ActionPlan,
  type GoalAction,
  type GoalActionState,
  type GoalCheck,
  type ProblemRecord,
} from '@rodeo/protocol';
import { observationFor } from './goalResults.js';
import type { RodeoDb } from '../db/database.js';

// Use the same revisioned execution store and agent runner as investigations.
// Copy only the evidence behind this decision. No shared mutable cursor, prior
// proposal rounds, goal effect, resolution or ownership of the original problem.
export function createGoalAction(source: ProblemRecord, plan: ActionPlan): GoalAction {
  const ids = new Set([plan.passId, ...plan.sources.map((s) => s.passId)]);
  const passes = structuredClone(source.passes!.filter((p) => ids.has(p.id)));
  const head = passes.at(-1)!;
  for (const p of passes) {
    p.round = 0;
    if (p.loop) delete p.loop.comparison;
    p.memory = [];
    p.activity = p.activity.slice(-1);
  }
  plan.round = 0;
  return {
    id: plan.id,
    revision: 0,
    goalId: source.goalId,
    projectId: source.projectId,
    actionOrigin: {
      problemId: source.id,
      title: source.title,
      passId: plan.passId,
      checkedAt: head.at,
      verified: plan.verified,
    },
    title: plan.focus || 'Design an intervention',
    repo: source.repo,
    prompt: source.prompt,
    workingModel: source.workingModel,
    basis: source.basis,
    findings: structuredClone(source.findings),
    rounds: [],
    passes,
    actionPlans: [plan],
  };
}

export function actionTitle(item: GoalAction) {
  const plan = item.actionPlans!.at(-1)!;
  const { round } = progressFor(item, plan);
  const choice = round?.decision?.choice ?? round?.review?.recommendation;
  const strategy = round && choice && strategyFor(round, choice);
  return (
    (strategy && strategy.name) ||
    plan.actions.find((n) => n.kind === 'comparison' || n.kind === 'design')?.title ||
    plan.actions[0]?.title ||
    plan.focus ||
    'Design an intervention'
  );
}

export function actionState(item: GoalAction): GoalActionState {
  const plan = item.actionPlans!.at(-1)!;
  const { states, next, count, inconclusive, round, linked, draft } = progressFor(item, plan);
  const materials = !!draft || plan.workflow?.scope === 'materials';
  const base = {
    materials,
    rationale: plan.rationale,
    alternatives: plan.alternatives,
    selectedAlternative: round?.decision && strategyFor(round, round.decision.choice)?.alternative,
    reviewing: next?.kind === 'design' && round?.status === 'running' && reviewStarted(round),
    evaluation: linked?.evaluation,
    steps: plan.actions.map((node) => ({
      kind: node.kind,
      status: states.get(node.id)!,
      inconclusive: node.attempts.at(-1)?.unavailable,
    })),
    findingIds: planFindingIds(item.actionOrigin, plan),
    supporting: plan.supporting,
    observation: observationFor(item, plan),
    completed: count,
    inconclusive,
    total: plan.actions.length,
  };
  if (plan.status === 'failed' || !planIsCurrent(item, plan))
    return { ...base, phase: 'planning', status: 'failed', label: plan.error || 'Plan needs attention' };
  if (!next)
    return plan.actions.length && count + inconclusive === plan.actions.length
      ? {
          ...base,
          phase: 'complete',
          status: 'done',
          label: base.observation?.release ? 'Released' : 'Completed',
        }
      : {
          ...base,
          phase: 'planning',
          status: plan.status === 'planning' ? 'running' : 'blocked',
          label: plan.status === 'planning' ? 'Planning' : 'Plan incomplete',
        };
  const phase = next.kind,
    status = states.get(next.id)!;
  if (plan.status === 'running' || status === 'running')
    return {
      ...base,
      phase,
      status: 'running',
      label: base.reviewing ? 'Reviewing proposals' : actionLabels[phase] + ' in progress',
    };
  const approval = {
    design:
      round && reviewedByAuthor(round)
        ? 'Proposal author also reviewed · Your decision needed'
        : 'Review proposals',
    implement: 'Ready to build',
    evaluate: draft
      ? 'Review draft'
      : linked?.evaluation === 'incomplete'
        ? 'Review outstanding checks'
        : 'Review implementation',
    release: materials ? 'Confirm launch' : 'Confirm release',
    observe: 'Record outcome',
    acquire: 'Evidence needed',
  };
  const label =
    status === 'approval' && phase in approval
      ? approval[phase as keyof typeof approval]
      : actionLabels[phase] + ' · ' + status;
  return { ...base, phase, status, label };
}

// Migrate only a self-contained, current delivery graph. Leave superseded
// histories and evidence-only recovery plans where they were recorded.
export function migrateGoalActions(sql: RodeoDb['db']) {
  sql.exec('BEGIN IMMEDIATE');
  try {
    const rows = sql
      .prepare(
        `SELECT body, updated FROM investigations WHERE
      json_extract(body,'$.actionOrigin') IS NULL AND json_extract(body,'$.actionPlans[#-1].id') IS NOT NULL`
      )
      .all();
    for (const row of rows) {
      const source: ProblemRecord = JSON.parse(String(row.body));
      const plan = source.actionPlans!.at(-1)!;
      if (
        !planIsCurrent(source, plan) ||
        plan.passId !== plan.head ||
        !plan.actions.some((n) => n.kind === 'design') ||
        sql
          .prepare('SELECT 1 FROM investigations WHERE id=? UNION ALL SELECT 1 FROM problem_trash WHERE id=?')
          .get(plan.id, plan.id)
      )
        continue;
      const offset = source.passes!.at(-1)!.round;
      const owned = plan.actions.flatMap((n) => n.attempts).filter((t) => t.round);
      const tail = source.rounds.slice(offset);
      if (
        offset > source.rounds.length ||
        owned.some((t) => t.round! <= offset || t.round! > source.rounds.length) ||
        tail.some(
          (r, i) =>
            !owned.some((t) => t.round === offset + i + 1) || r.rerun || r.proposals.some((p) => p.reusedFrom)
        )
      )
        continue;
      const action = createGoalAction(source, plan);
      action.revision = 1;
      action.rounds = tail;
      plan.round = tail.length;
      for (const t of owned) t.round = t.round! - offset;
      action.title = actionTitle(action);
      if (plan.actions.some((n) => n.kind === 'observe' && n.attempts.some((t) => t.effect))) {
        action.effect = source.effect;
        delete source.effect;
      }
      source.rounds.length = offset;
      source.actionPlans!.pop();
      if (!source.actionPlans!.length) delete source.actionPlans;
      source.revision++;
      sql
        .prepare('INSERT INTO investigations VALUES(?,?,?)')
        .run(action.id, row.updated, JSON.stringify(action));
      sql.prepare('UPDATE investigations SET body=? WHERE id=?').run(JSON.stringify(source), source.id);
      for (const [i, r] of tail.entries()) {
        const id = r.decision?.planId;
        if (!id) continue;
        for (const table of ['problems', 'problem_trash'])
          sql
            .prepare(
              `UPDATE ${table} SET body=json_set(body,'$.origin.id',?,'$.origin.round',?,'$.revision',json_extract(body,'$.revision')+1)
            WHERE id=? AND json_extract(body,'$.origin.id')=? AND json_extract(body,'$.origin.round')=?`
            )
            .run(action.id, i + 1, id, source.id, offset + i + 1);
      }
      if (!source.goalId) continue;
      const check = sql.prepare('SELECT body FROM goal_checks WHERE goal=?').get(source.goalId);
      if (!check) continue;
      const state: GoalCheck = JSON.parse(String(check.body));
      const cycle = state.cycles?.find(
        (c) => c.at <= plan.at && c.events.some((e) => e.problemId === source.id && e.stage === 'design')
      );
      if (!cycle) continue;
      for (const e of cycle.events.slice(
        cycle.events.findIndex((e) => e.stage === 'design' && e.problemId === source.id)
      ))
        if (e.problemId === source.id) e.actionId = action.id;
      sql.prepare('UPDATE goal_checks SET body=? WHERE goal=?').run(JSON.stringify(state), source.goalId);
    }
    sql.exec('COMMIT');
  } catch (err) {
    sql.exec('ROLLBACK');
    throw err;
  }
}
