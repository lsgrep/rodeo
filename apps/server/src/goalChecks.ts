import { randomUUID } from 'node:crypto';
import {
  migrateGoalGraph,
  readGoalGraph,
  readGoalRun,
  recordDecisions,
  recordGoalRun,
} from './services/goalGraph.js';
import {
  currentFinding,
  defaultGoalBudget,
  maxGoalBudget,
  splitGoalItems,
  planFindingIds,
  canCheckProblem,
  goalProblems,
  goalMetrics,
  goalRoute,
  goalWorkflows,
  goalEpistemicGear,
  findingRoutes,
  actionScopes,
  goalTopologies,
  methodStages,
  approachFor,
  approachKey,
  builtInApproaches,
  reservedApproachKeys,
  templateFor,
  type EpistemicGear,
  type Goal,
  type GoalApproach,
  type GoalCycle,
  type GoalDecisionStep,
  type GoalMoveOutcome,
  type GoalCheck,
  type GoalCadence,
} from '@rodeo/protocol';
import type { FastifyInstance } from 'fastify';
import { migrateResults, listResults, collectReadings } from './services/goalResults.js';
import { migrateGoalActions } from './services/goalActions.js';
import { z } from 'zod';
import type { RodeoDb } from './db/database.js';
import { fail } from './db/systemVersions.js';
import { runGoalDirector, type GoalMove } from './services/goalDirector.js';
import type { registerGoalProblems } from './goalProblems.js';
import type { registerInvestigations } from './investigationRoutes.js';

const workflowSchema = z
  .object({
    version: z.literal(1),
    workBudget: z.number().int().min(1).max(maxGoalBudget).optional(),
    topology: z.enum(goalTopologies).optional(),
    approach: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .regex(/^[^\r\n]+$/),
        methodology: z.string().trim().min(1).max(500),
      })
      .strict()
      .optional(),
    entry: z.enum(['existing', 'fresh']).optional(),
    scope: z.enum(actionScopes).optional(),
    alternatives: z.number().int().positive().safe().optional(),
    method: z.record(z.enum(methodStages), z.string().trim().min(1).max(1200)).optional(),
    verified: z.enum(findingRoutes),
    partial: z.enum(findingRoutes),
    proposals: z.enum(['single', 'parallel']).default('parallel'),
    reviewed: z.enum(['approval', 'prototype']),
    afterResult: z.enum(['recheck', 'pause']).default('recheck'),
    discover: z.boolean(),
    reuseHours: z.number().int().min(1).max(168),
    focus: z.string().trim().max(800),
  })
  .strict();

const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('run'), problemId: z.string().min(1).optional() }).strict(),
  z
    .object({ action: z.literal('workflow'), workflow: workflowSchema, saveApproach: z.boolean().optional() })
    .strict(),
  z.object({ action: z.literal('stop') }).strict(),
  z.object({ action: z.literal('schedule'), cadence: z.enum(['manual', 'daily', 'weekly']) }).strict(),
]);

function nextCheck(cadence: GoalCadence, anchorIso?: string) {
  if (cadence === 'manual') return;
  const period = (cadence === 'daily' ? 1 : 7) * 86400000;
  const anchor = anchorIso ? Date.parse(anchorIso) : NaN;
  const now = Date.now();
  if (Number.isFinite(anchor) && anchor + period > now) return new Date(anchor + period).toISOString();
  return new Date(now + period).toISOString();
}

export function goalSignature(
  g?: Pick<
    Goal,
    | 'status'
    | 'projectId'
    | 'title'
    | 'brief'
    | 'metricLabel'
    | 'baselineValue'
    | 'targetValue'
    | 'direction'
    | 'additionalMetrics'
  >
) {
  if (!g) return '';
  return JSON.stringify([
    g.status,
    g.projectId,
    g.title,
    g.brief,
    g.metricLabel,
    g.baselineValue,
    g.targetValue,
    g.direction,
    g.additionalMetrics,
  ]);
}

export interface PrototypeMove {
  kind: 'resume' | 'evaluate' | 'revise' | 'retry';
  why: string;
  revision: number;
}

export function registerGoalChecks(
  app: FastifyInstance,
  db: RodeoDb,
  sets: ReturnType<typeof registerGoalProblems>,
  investigations: ReturnType<typeof registerInvestigations>,
  prototype: (
    workId: string,
    current: () => boolean,
    evaluating: () => void,
    expected?: PrototypeMove,
    signal?: AbortSignal
  ) => Promise<GoalMoveOutcome>,
  notify: () => void,
  prototypeMove: (workId: string) => PrototypeMove | undefined
) {
  const sql = db.db;
  sql.exec('CREATE TABLE IF NOT EXISTS goal_checks (goal TEXT PRIMARY KEY, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS goal_approaches (name TEXT PRIMARY KEY, body TEXT NOT NULL)');
  app.get('/api/goal-approaches', async () =>
    sql
      .prepare('SELECT body FROM goal_approaches ORDER BY rowid DESC')
      .all()
      .map((r) => JSON.parse(String(r.body)) as GoalApproach)
  );
  migrateGoalActions(sql);
  migrateResults(sql);
  migrateGoalGraph(sql);
  app.get<{ Params: { id: string }; Querystring: { run?: string } }>(
    '/api/goals/:id/graph',
    async (req, reply) => {
      const goal = db.getGoal(req.params.id);
      if (!goal) fail('Goal not found.', 404);
      reply.header('Cache-Control', 'private, no-store');
      return readGoalGraph(
        sql,
        goal,
        investigations.read,
        typeof req.query.run === 'string' ? req.query.run : undefined
      );
    }
  );
  const directors = new Map<string, AbortController>();
  const active = new Map<string, GoalCheck>();
  function save(id: string, state: GoalCheck, template?: GoalApproach) {
    if (template) {
      const key = approachKey(template.name);
      if (
        reservedApproachKeys.has(key) ||
        builtInApproaches.some((a) => approachKey(a.name) === key) ||
        sql.prepare('SELECT 1 FROM goal_approaches WHERE name=?').get(key)
      )
        fail('That approach name is taken. Choose a different name.', 409);
    }
    sql.exec('BEGIN IMMEDIATE');
    try {
      if (template)
        sql
          .prepare('INSERT INTO goal_approaches VALUES (?,?)')
          .run(approachKey(template.name), JSON.stringify(template));
      const cycle = state.cycles?.[0];
      if (cycle) {
        recordDecisions(sql, id, cycle);
        recordGoalRun(sql, id, cycle);
      }
      const dashboard = cycle?.rankings
        ? { ...state, cycles: [{ ...cycle, rankings: undefined }, ...state.cycles!.slice(1)] }
        : state;
      sql.prepare('INSERT OR REPLACE INTO goal_checks VALUES (?,?)').run(id, JSON.stringify(dashboard));
      sql.exec('COMMIT');
    } catch (e) {
      sql.exec('ROLLBACK');
      throw e;
    }
    notify();
  }
  function list(): Record<string, GoalCheck> {
    const out = Object.fromEntries(
      sql
        .prepare('SELECT goal,body FROM goal_checks')
        .all()
        .map((r) => {
          const goalId = String(r.goal);
          const parsed = JSON.parse(String(r.body)) as GoalCheck;
          const diag = sets.diagnosis?.(goalId);
          return [goalId, diag ? { ...parsed, diagnosis: diag } : parsed];
        })
    );
    // Also surface agent diagnosis for goals that ran Find problems before their first Goal check
    for (const g of db.listGoals?.() ?? []) {
      if (!out[g.id]) {
        const diag = sets.diagnosis?.(g.id);
        if (diag) out[g.id] = { cadence: 'manual', diagnosis: diag };
      }
    }
    return out;
  }
  // After a restart, don't replay a partially completed cycle or miss the next scheduled one.
  for (const [id, state] of Object.entries(list())) {
    // Keep schedules created before workflow support read-only.
    if (state.cadence !== 'manual' && !state.workflow) {
      state.workflow = goalWorkflows.Monitor;
      save(id, state);
    }
    if (state.running) {
      const detail = 'Interrupted by restart. Earlier checks are saved.';
      const cycle = state.cycles?.[0];
      if (cycle) {
        cycle.rankings = readGoalRun(sql, id, cycle.id ?? cycle.at)?.rankings;
        cycle.stoppedBy = 'restart';
      }
      state.cycles?.[0]?.events.push({ stage: 'finish', at: new Date().toISOString(), detail });
      save(id, {
        ...state,
        running: undefined,
        stopping: undefined,
        currentId: undefined,
        finishedAt: new Date().toISOString(),
        message: detail,
      });
    }
  }
  function rows(id: string) {
    return goalProblems(sets.list(), id).filter((p) => !p.dropReason);
  }
  function start(id: string, problemId?: string, scheduled = false) {
    const goal = db.getGoal(id);
    if (!goal || goal.status !== 'active') fail('Choose an active goal.', 409);
    if (active.has(id) || sets.finding.has(id)) fail('Rodeo is already checking this goal.', 409);
    const initial = rows(id).filter((p) => p.projectId === goal.projectId);
    const queue = initial.filter((p) => canCheckProblem(p) && (!problemId || p.id === problemId));
    if (problemId && !queue.length) fail('This problem cannot be checked right now.', 409);
    const previous = list()[id] ?? { cadence: 'manual' };
    const saved = previous.workflow ?? goalWorkflows.Solutions;
    const workflow = {
      ...saved,
      approach: approachFor(saved),
      method: { ...templateFor(saved).method, ...saved.method },
    };
    const directed = !problemId && (workflow.verified === 'design' || workflow.partial === 'design');
    const controller = new AbortController();
    const cycle: GoalCycle = {
      ...(directed ? { budget: { limit: workflow.workBudget ?? defaultGoalBudget, used: 0 } } : {}),
      id: randomUUID(),
      at: new Date().toISOString(),
      workflow: problemId
        ? {
            ...goalWorkflows.Monitor,
            topology: workflow.topology,
            approach: workflow.approach,
            method: workflow.method,
            focus: workflow.focus,
          }
        : workflow,
      problemId,
      diagnosis: sets.diagnosis?.(id),
      decisions: [],
      events: [],
    };
    const state: GoalCheck = {
      workflow: saved,
      cycles: [cycle, ...(previous.cycles ?? []).slice(0, 5)],
      cadence: previous.cadence,
      running: true,
      message: 'Reviewing problems',
      nextAt: scheduled
        ? nextCheck(previous.cadence, previous.nextAt)
        : (previous.nextAt ?? nextCheck(previous.cadence)),
    };
    directors.set(id, controller);
    active.set(id, state);
    try {
      save(id, state);
    } catch (err) {
      directors.delete(id);
      active.delete(id);
      throw err;
    }
    const initialSig = goalSignature(goal);
    const current = () => {
      const latest = db.getGoal(id);
      return !state.stopping && latest?.status === 'active' && goalSignature(latest) === initialSig;
    };
    function currentGear(hasPostRelease = false, hasVerified = false): EpistemicGear {
      return goalEpistemicGear({
        hasMetrics: goalMetrics(goal!).length > 0,
        hasAwaitingAttribution: hasPostRelease,
        hasVerifiedFinding:
          hasVerified ||
          rows(id).some((p) => p.investigation === 'Answered' || p.investigation === 'Answer ready'),
      });
    }
    function decide(step: Omit<GoalDecisionStep, 'at'>) {
      cycle.decisions!.push({ ...step, at: new Date().toISOString() });
      save(id, state);
    }
    function event(
      stage: GoalCycle['events'][number]['stage'],
      detail: string,
      problemId?: string,
      actionId?: string,
      resultId?: string
    ) {
      state.currentId = actionId ?? problemId;
      state.message = detail;
      cycle.events.push({ stage, detail, problemId, actionId, resultId, at: new Date().toISOString() });
      save(id, state);
    }

    async function work() {
      let checked = 0,
        verified = 0;
      type Row = (typeof queue)[number];
      const results = problemId ? [] : listResults(sql, id).filter((r) => r.projectId === goal!.projectId);
      if (!problemId) {
        const readings = collectReadings(sql, goal!, sets.list());
        results.unshift(...readings);
        const targets = goalMetrics(goal!);
        // A dated reading can satisfy a target without proving which change caused it.
        // Keep measurement-only workflows and explicit rechecks available.
        if (
          (workflow.verified === 'design' || workflow.partial === 'design') &&
          targets.length &&
          targets.every((t) => t.reached && t.source !== 'agent' && t.at && Date.parse(t.at) <= Date.now())
        ) {
          decide({
            kind: 'target_gate',
            gear: 'attribute',
            verdict: 'stop',
            subject: goal!.title,
            rule: 'All defined metric targets satisfied by dated readings',
            reason: targets.map((t) => `${t.metricLabel}: ${t.currentValue} vs ${t.targetValue}`).join(' · '),
          });
          cycle.stoppedBy = 'target';
          state.message = 'All measured targets reached. No new action needed.';
          return;
        }
        decide({
          kind: 'target_gate',
          gear: currentGear(results.length > 0),
          verdict: 'advance',
          subject: goal!.title,
          rule: targets.length ? 'Open gap to goal target' : 'No metric defined yet',
          reason: targets.length
            ? targets
                .map((t) => `${t.metricLabel}: ${t.currentValue || 'unmeasured'} → ${t.targetValue}`)
                .join(' · ')
            : 'Map the available signals and rank questions against the goal.',
        });
      }
      const route = (
        row: Row,
        actions: ReturnType<typeof splitGoalItems>['goalActions'],
        outcomes: typeof results
      ) => {
        const item = investigations.readProblem(row.id);
        const finding = currentFinding(item);
        const findingIds = finding ? [finding.id] : [];
        const next = { ...goalRoute(item, workflow, Date.now()), findingIds };
        if (next.action !== 'design') return next;
        const activeActions = actions.filter((a) => !a.dropReason);
        const existing = activeActions.find(
          (a) =>
            (a.actionOrigin!.problemId === row.id &&
              (a.actionOrigin!.passId === item.passes?.at(-1)?.id || a.actionState?.phase !== 'complete')) ||
            (finding && a.actionState?.findingIds?.includes(finding.id))
        );
        const waiting = activeActions.find(
          (a) =>
            a.actionOrigin!.problemId === row.id &&
            a.actionState?.observation?.release &&
            !outcomes.some((r) => r.observation.planId === a.actionPlanId)
        );
        if (waiting)
          return {
            action: 'pause',
            reason: 'Awaiting post-release evidence',
            actionId: waiting.id,
            findingIds,
          } as const;
        // Only retry an empty automatic draft for this exact finding. Never
        // restart an owner's plan, a decision or a partially executed graph.
        if (
          existing &&
          !existing.dropReason &&
          existing.actionOrigin?.problemId === row.id &&
          existing.actionOrigin.passId === item.passes?.at(-1)?.id &&
          existing.actionState?.status === 'failed' &&
          !existing.actionState.total
        ) {
          const draft = investigations.read(existing.id).actionPlans?.at(-1);
          if (
            draft &&
            draft.id === existing.id &&
            !draft.stop &&
            !draft.retried &&
            draft.status === 'failed' &&
            (draft.automatic ||
              previous.cycles?.some((c) =>
                c.events.some((e) => e.stage === 'design' && e.actionId === existing.id)
              ))
          )
            return { ...next, retryId: existing.id };
        }
        if (existing) {
          return {
            action: 'pause',
            reason: existing.actionState.label,
            actionId: existing.id,
            findingIds,
          } as const;
        }
        return next;
      };

      type Pending = NonNullable<ReturnType<typeof investigations.pendingAction>>;
      async function design(
        row: Row,
        reason: string,
        retryId?: string,
        resume?: { id: string; node: Pending }
      ): Promise<GoalMoveOutcome | undefined> {
        let actionId = resume?.id;
        const nodeEvent = (node: { kind: string; title: string }) =>
          event(node.kind === 'check' ? 'investigate' : 'compare', node.title, row.id, actionId);
        const result = resume
          ? await investigations.resumeAction(resume.id, workflow, resume.node, current, nodeEvent, controller.signal)
          : await investigations.designProblem(
              row,
              workflow,
              current,
              (id, node) => {
                actionId = id;
                if (node) nodeEvent(node);
                else
                  event(
                    'design',
                    reason + (retryId ? ' · Retrying action plan' : ' · Creating a goal action'),
                    row.id,
                    id
                  );
              },
              retryId,
              controller.signal
            );
        if (!current()) return;
        const designedItem = actionId ? investigations.read(actionId) : undefined;
        const latestPlan = designedItem?.actionPlans?.at(-1);
        const findingIds =
          designedItem?.actionOrigin && latestPlan
            ? planFindingIds(designedItem.actionOrigin, latestPlan)
            : [];
        if (!result.workId) {
          decide({
            kind: 'action_selection',
            findingIds,
            gear: 'design',
            verdict: 'hold',
            subject: row.title,
            problemId: row.id,
            actionId,
            rule: 'Independent design comparison & review gate',
            reason: result.detail,
            detail: latestPlan?.rationale,
          });
          event('review', result.detail, row.id, actionId);
          return {
            status: latestPlan?.status === 'failed' ? 'failed' : 'hold',
            detail: result.detail,
            problemId: row.id,
            actionId,
          };
        }
        decide({
          kind: 'prototype_gate',
          findingIds,
          gear: 'design',
          verdict: 'advance',
          subject: result.detail,
          problemId: row.id,
          actionId,
          rule: 'Independent review passed with primary evidence — dispatching isolated worktree prototype',
          reason: latestPlan?.rationale || reason,
        });
        event('prototype', 'Building in an isolated worktree · ' + result.detail, row.id, actionId);
        const repo = investigations.read(actionId!).repo;
        const valid = () => current() && db.getProject(row.projectId)?.primaryRepo === repo;
        const outcome = await prototype(
          result.workId,
          valid,
          () => event('evaluate', 'Reviewing the prototype against its criteria', row.id, actionId),
          undefined,
          controller.signal
        );
        if (current()) event('review', outcome.detail, row.id, actionId);
        return { ...outcome, problemId: row.id, actionId };
      }

      const checkedIds = new Set<string>();
      async function check(row: Row): Promise<GoalMoveOutcome | undefined> {
        if (!current()) return;
        const p = rows(id).find((p) => p.id === row.id);
        if (!p || p.revision !== row.revision || !canCheckProblem(p)) return;
        checkedIds.add(p.id);
        event('investigate', 'Checking · ' + p.title, p.id);
        if (await investigations.checkProblem(p, current, cycle.workflow, controller.signal)) verified++;
        checked++;
        if (!current()) return;
        if (problemId) {
          const finding = currentFinding(investigations.readProblem(p.id));
          decide({
            kind: 'route_evaluation',
            gear: currentGear(false, !!verified),
            verdict: 'hold',
            problemId: p.id,
            subject: p.title,
            findingIds: finding ? [finding.id] : [],
            rule: 'Owner requested a single check',
            reason: 'Check finished. Automatic action planning is off for a single check.',
          });
          return;
        }
        const item = investigations.readProblem(p.id);
        const pass = item.passes?.at(-1);
        const finding = currentFinding(item);
        return {
          status: finding?.status ?? (pass?.status === 'failed' ? 'failed' : 'inconclusive'),
          detail: finding?.answer || pass?.loop?.reason || 'No cited finding was recorded.',
          problemId: p.id,
          findingId: finding?.id,
        };
      }
      type Suggestion = ReturnType<typeof sets.suggestions>[number];
      async function take(suggestion: Suggestion) {
        const accepted = sets.choose(suggestion.id, suggestion.revision, { action: 'accept' }, true);
        const next = rows(id).find((p) => p.id === accepted.problemId);
        if (next) return check(next);
      }

      async function drive() {
        let discovered = false;
        const fresh = workflow.discover && workflow.entry === 'fresh';
        const ranked = new Set<string>();
        const prior = new Set(initial.map((p) => p.id));
        const holds = new Set<string>();
        function snapshot() {
          const all = sets.list().filter((p) => p.goalId === id && p.projectId === goal!.projectId);
          const problems = goalProblems(all, id).filter((p) => !p.dropReason);
          const actions = splitGoalItems(all).goalActions;
          const suggestions = workflow.discover ? sets.suggestions(id) : [];
          const outcomes = listResults(sql, id).filter((r) => r.projectId === goal!.projectId);
          const moves: GoalMove[] = [];
          for (const row of problems) {
            if (investigations.busy(row.id)) continue;
            if (!canCheckProblem(row)) {
              if (
                !holds.has(row.id) &&
                (row.investigation === 'Review' || row.investigation === 'Input needed')
              ) {
                holds.add(row.id);
                const reason =
                  row.investigation === 'Input needed'
                    ? 'Waiting for owner input'
                    : 'Awaiting owner decision';
                decide({
                  kind: 'route_evaluation',
                  gear: currentGear(),
                  verdict: 'hold',
                  subject: row.title,
                  problemId: row.id,
                  rule: 'Keep this question separate',
                  reason,
                });
                event('pause', reason + ' · ' + row.title, row.id);
              }
              continue;
            }
            const next = route(row, actions, outcomes);
            const result = outcomes.find(
              (r) => r.origin.problemId === row.id && (!row.lastCheck || row.lastCheck.at < r.at)
            );
            if (result && !checkedIds.has(row.id)) {
              if (goalRoute(investigations.readProblem(row.id), workflow, Date.now()).action === 'pause')
                continue;
              const pause = workflow.afterResult === 'pause';
              if (!holds.has(result.id)) {
                holds.add(result.id);
                decide({
                  kind: 'result_recheck',
                  gear: 'attribute',
                  verdict: pause ? 'hold' : 'recheck',
                  subject: result.actionTitle,
                  problemId: row.id,
                  actionId: result.actionId,
                  resultId: result.id,
                  rule: 'New result supersedes the previous finding',
                  reason: result.verdict + ' · ' + result.conclusion,
                });
                if (pause)
                  event('pause', 'Review result · ' + result.actionTitle, row.id, result.actionId, result.id);
              }
              if (!pause)
                moves.push({
                  kind: 'investigate',
                  key: 'result/' + result.id,
                  title: row.title,
                  why: result.conclusion,
                  problemId: row.id,
                  actionId: result.actionId,
                  resultId: result.id,
                  run: async () => {
                    event(
                      'result',
                      'Rechecking source · ' + result.actionTitle,
                      row.id,
                      result.actionId,
                      result.id
                    );
                    return check(row);
                  },
                });
              continue;
            }
            if (fresh && prior.has(row.id) && !checkedIds.has(row.id)) continue;
            if (next.action === 'design') {
              const retryId = 'retryId' in next ? next.retryId : undefined;
              moves.push({
                kind: retryId ? 'retry' : 'design',
                key: 'design/' + row.id,
                title: row.title,
                why: next.reason + ' · ' + (row.lastCheck?.summary ?? ''),
                problemId: row.id,
                actionId: retryId,
                findingIds: next.findingIds,
                run: () => design(row, next.reason, retryId),
              });
            } else if (next.action === 'recheck' && !checkedIds.has(row.id) && !('tryAnother' in next)) {
              moves.push({
                kind: 'investigate',
                key: 'check/' + row.id,
                title: row.title,
                why: next.reason,
                problemId: row.id,
                findingIds: next.findingIds,
                run: () => check(row),
              });
            } else if (!holds.has(row.id)) {
              holds.add(row.id);
              const actionId = 'actionId' in next ? next.actionId : undefined;
              if (actionId && cycle.events.some((e) => e.actionId === actionId)) continue;
              decide({
                kind: 'route_evaluation',
                gear: currentGear(),
                verdict: 'tryAnother' in next ? 'skip' : 'hold',
                subject: row.title,
                problemId: row.id,
                actionId,
                findingIds: next.findingIds,
                rule: 'Keep this question separate',
                reason: next.reason,
              });
              if (next.action === 'pause') event('pause', next.reason + ' · ' + row.title, row.id, actionId);
            }
          }
          if (!fresh)
            for (const action of actions) {
              const row = problems.find((p) => p.id === action.actionOrigin.problemId);
              if (
                !row ||
                action.dropReason ||
                (action.actionOrigin.verified ? workflow.verified : workflow.partial) !== 'design' ||
                action.actionState.observation?.release ||
                action.actionState.phase === 'complete'
              )
                continue;
              const link = {
                problemId: row.id,
                actionId: action.id,
                findingIds: action.actionState.findingIds,
              };
              const node = investigations.pendingAction(action.id, workflow);
              if (node)
                moves.push({
                  ...link,
                  kind: 'resume',
                  key: 'node/' + action.id + '/' + node.id,
                  title: action.title,
                  why: node.title,
                  run: () => design(row, node.title, undefined, { id: action.id, node }),
                });
              if (workflow.reviewed !== 'prototype' || workflow.scope === 'materials') continue;
              for (const plan of action.plans) {
                const move = prototypeMove(plan.id);
                if (!move) continue;
                moves.push({
                  ...link,
                  kind: move.kind,
                  key: 'work/' + plan.id + '/' + move.kind,
                  title: plan.title,
                  why: move.why,
                  run: async () => {
                    const repo = investigations.read(action.id).repo;
                    const valid = () => current() && db.getProject(row.projectId)?.primaryRepo === repo;
                    if (move.kind !== 'evaluate') event('prototype', move.why, row.id, action.id);
                    const outcome = await prototype(
                      plan.id,
                      valid,
                      () => event('evaluate', 'Checking the latest prototype', row.id, action.id),
                      move,
                      controller.signal
                    );
                    if (current()) event('review', outcome.detail, row.id, action.id);
                    return { ...outcome, problemId: row.id, actionId: action.id };
                  },
                });
              }
            }
          for (const s of suggestions) {
            if (fresh && !ranked.has(s.id)) continue;
            moves.push({
              kind: 'suggestion',
              key: 'idea/' + s.id,
              title: s.title,
              why: [s.kind, s.driver, s.ceiling, s.why, s.disproof].filter(Boolean).join(' · '),
              run: () => take(s),
            });
          }
          if (workflow.discover && !discovered) {
            const discover = async (replacing?: {
              title: string;
              reason: string;
            }): Promise<GoalMoveOutcome | undefined> => {
              event(
                'discover',
                replacing
                  ? 'Looking for an alternative to ' + replacing.title
                  : 'Ranking new questions against the goal'
              );
              const ideas = await sets.discover(id, () => {}, workflow, replacing, controller.signal);
              if (!current()) return;
              discovered = true;
              for (const idea of ideas) ranked.add(idea.id);
              recordDiscovery();
              if (!ideas.length) state.message = 'No new questions ranked.';
              return {
                status: 'discovered',
                detail: ideas.length
                  ? cycle.diagnosis?.summary || 'Ranked new questions.'
                  : 'No new questions ranked.',
                ideas: ideas.map((i) => i.title),
              };
            };
            for (const m of moves.filter((m) => m.kind === 'retry' || m.kind === 'revise')) {
              const actionId = m.actionId;
              if (!actionId) continue;
              moves.push({
                kind: 'replace',
                key: 'replace/' + actionId,
                actionId,
                problemId: m.problemId,
                findingIds: m.findingIds,
                title: m.title,
                why: 'Set aside this failed approach and rank independent alternatives.',
                run: (reason) => discover({ title: m.title, reason }),
              });
            }
            moves.push({
              kind: 'discover',
              key: 'discovery',
              title: 'Find another way to reach the target',
              why: 'Rank independent experiments using current evidence and prior attempts.',
              run: () => discover(),
            });
          }
          // Never map a stale model index onto a new list after an owner edit.
          const version = JSON.stringify([
            all.map((p) => [p.id, p.revision, p.actionState?.status, p.actionState?.phase]),
            suggestions.map((s) => [s.id, s.revision]),
            outcomes.map((r) => r.id),
            moves.map((m) => m.key),
          ]);
          return { problems, actions, results: outcomes, options: moves, version };
        }
        return runGoalDirector({
          goal: goal!,
          cycle,
          state,
          snapshot,
          current,
          decide,
          previous: previous.cycles?.find((c) => c.budget),
          choose: (context, ranking) => sets.prioritize(context, controller.signal, ranking),
          save: () => save(id, state),
          gear: (attributing) => currentGear(attributing, !!verified),
          failed: (detail, move) => event('pause', detail, move.problemId, move.actionId),
        });
      }

      if (directed) return drive();
      // A newly recorded outcome invalidates reuse of the old source answer.
      // Recheck once per new batch, before unrelated fresh findings can win.
      const revisited = new Set<string>();
      if (!problemId)
        for (const result of results) {
          const row = queue.find((q) => q.id === result.origin.problemId);
          if (!row || revisited.has(row.id) || (row.lastCheck && row.lastCheck.at >= result.at)) continue;
          if (goalRoute(investigations.readProblem(row.id), workflow, Date.now()).action === 'pause')
            continue;
          revisited.add(row.id);
          decide({
            kind: 'result_recheck',
            gear: 'attribute',
            verdict: workflow.afterResult === 'pause' ? 'hold' : 'recheck',
            subject: result.actionTitle,
            problemId: row.id,
            actionId: result.actionId,
            resultId: result.id,
            rule: 'New post-release result invalidates stale source finding',
            reason: `${result.verdict} · ${result.conclusion}`,
          });
          if (workflow.afterResult === 'pause') {
            event('pause', 'Review result · ' + result.actionTitle, row.id, result.actionId, result.id);
            continue;
          }
          event(
            'result',
            'Rechecking source · ' + result.verdict + ' · ' + result.actionTitle,
            row.id,
            result.actionId,
            result.id
          );
          await check(row);
          if (!current()) return;
        }
      function recordDiscovery() {
        cycle.diagnosis = sets.diagnosis(id) ?? cycle.diagnosis;
        decide({
          kind: 'regime_discovery',
          gear: currentGear(results.length > 0, verified > 0),
          verdict: 'discover',
          subject: cycle.diagnosis?.limitingFactor ?? 'Ranked questions',
          rule: 'Rank the next questions from goal evidence',
          reason: cycle.diagnosis?.summary ?? 'Ranked candidate problems from goal evidence.',
          detail: cycle.diagnosis?.ruledOut,
        });
      }
      // When explicitly reframing, investigate the newly ranked questions, never
      // silently switch back to a stale queued suggestion or a prior design.
      if (!problemId && workflow.discover && workflow.entry === 'fresh' && !revisited.size && current()) {
        event('discover', 'Reconsidering the goal and ranking new questions');
        const ranked = await sets.discover(id, () => {}, workflow, undefined, controller.signal);
        if (!current()) return;
        recordDiscovery();
        if (!ranked.length) {
          state.message = 'No new questions ranked. Review existing problems or change the workflow.';
          return;
        }
        await take(ranked[0]);
      } else {
        for (const row of queue) {
          if (!current()) return;
          if (revisited.has(row.id)) continue;
          const next = goalRoute(investigations.readProblem(row.id), cycle.workflow, Date.now());
          if (!problemId && next.action === 'pause') {
            event('pause', next.reason + ' · ' + row.title, row.id);
            continue;
          }
          await check(row);
        }
        const unresolved = rows(id).filter((p) => p.state !== 'Solved');
        const canMonitor =
          !unresolved.length ||
          (verified &&
            unresolved.every(
              (p) =>
                p.investigation === 'Paused' &&
                canCheckProblem(p) &&
                !sql
                  .prepare(
                    "SELECT 1 FROM goal_problem_events WHERE goal=? AND json_extract(body,'$.problemId')=? AND json_extract(body,'$.automatic')=1"
                  )
                  .get(id, p.id)
            ));
        if (
          !problemId &&
          workflow.discover &&
          current() &&
          !(workflow.afterResult === 'pause' && revisited.size) &&
          canMonitor
        ) {
          event('discover', 'Finding the next problem');
          const existingSuggestion = sets.suggestions(id)[0];
          const suggestion =
            existingSuggestion ??
            (await sets.discover(id, () => {}, workflow, undefined, controller.signal))[0];
          if (!current()) return;
          if (!existingSuggestion) recordDiscovery();
          if (suggestion) await take(suggestion);
        }
      }
      if (!checked && cycle.events.at(-1)?.actionId) return;
      state.message = !current()
        ? 'Check stopped. Earlier results are saved.'
        : checked
          ? checked +
            ' checked · ' +
            verified +
            ' verified' +
            (checked > verified ? ' · ' + (checked - verified) + ' unresolved' : '')
          : initial.length && !initial.every((p) => p.state === 'Solved')
            ? 'Waiting for a decision or input.'
            : 'No new problems found.';
    }
    void work()
      .catch((error) => {
        cycle.stoppedBy = 'error';
        state.message =
          error instanceof Error && 'statusCode' in error
            ? error.message
            : 'Check failed. Review the investigation and try again.';
      })
      .finally(() => {
        directors.delete(id);
        active.delete(id);
        if (!current()) {
          cycle.stoppedBy = state.stopping ? 'owner' : 'changed';
          state.message = state.stopping
            ? 'Check stopped. Earlier results are saved.'
            : 'Goal changed. Earlier results are saved.';
        }
        cycle.events.push({ at: new Date().toISOString(), stage: 'finish', detail: state.message! });
        // Do not re-insert an orphaned goal_checks row if the goal was deleted while running (DEF-15).
        if (!db.getGoal(id)) return;
        try {
          save(id, {
            workflow: saved,
            cycles: state.cycles,
            cadence: state.cadence,
            nextAt: state.nextAt,
            finishedAt: new Date().toISOString(),
            message: state.message,
          });
        } catch {
          // Guard against persistence errors during shutdown or deletion (DEF-12).
        }
      });
  }

  app.post<{ Params: { id: string } }>('/api/goals/:id/check', async (req) => {
    const { id } = req.params;
    const input = command.safeParse(req.body);
    if (!input.success) fail('Choose a goal check or schedule.');
    const a = input.data;
    const live = active.get(id);
    if (a.action === 'stop') {
      if (!live) fail('This goal check has finished.', 409);
      live.stopping = true;
      directors.get(id)?.abort();
      live.message = 'Stopping after the current operation';
      if (live.currentId) investigations.stopCheck(live.currentId);
      save(id, live);
    } else if (a.action === 'workflow') {
      if (live || sets.finding.has(id)) fail('Wait for this cycle to finish.', 409);
      if (db.getGoal(id)?.status !== 'active') fail('Choose an active goal.', 409);
      if (a.saveApproach && !a.workflow.approach) fail('Name and describe the approach.');
      const template =
        a.saveApproach && a.workflow.approach
          ? {
              ...a.workflow.approach,
              ...(a.workflow.topology ? { topology: a.workflow.topology } : {}),
              method: { ...templateFor(a.workflow).method, ...a.workflow.method },
            }
          : undefined;
      save(id, { ...(list()[id] ?? { cadence: 'manual' }), workflow: a.workflow }, template);
    } else if (a.action === 'schedule') {
      if (live) fail('Wait for this check to finish.', 409);
      const goal = db.getGoal(id);
      if (!goal || (a.cadence !== 'manual' && goal.status !== 'active')) fail('Choose an active goal.', 409);
      save(id, {
        workflow: goalWorkflows.Solutions,
        ...list()[id],
        cadence: a.cadence,
        nextAt: nextCheck(a.cadence),
      });
    } else start(id, a.problemId);
    return { ok: true };
  });
  function abort(id: string) {
    const live = active.get(id);
    if (!live) return;
    live.stopping = true;
    directors.get(id)?.abort();
    if (live.currentId) investigations.stopCheck(live.currentId);
  }
  function tick() {
    for (const [id, state] of Object.entries(list())) {
      if (!state.nextAt || Date.parse(state.nextAt) > Date.now() || active.has(id) || sets.finding.has(id))
        continue;
      const goal = db.getGoal(id);
      if (!goal) {
        sql.prepare('DELETE FROM goal_checks WHERE goal=?').run(id);
        continue;
      }
      if (goal.status === 'active') {
        try {
          start(id, undefined, true);
        } catch {
          // Isolate per-goal startup errors so other scheduled goals still run (DEF-12).
        }
      }
    }
  }
  const timer = setInterval(tick, 60000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    for (const id of [...active.keys()]) {
      abort(id);
    }
  });
  return { active, list, tick, abort };
}
