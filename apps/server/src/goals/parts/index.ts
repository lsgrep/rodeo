import type { FastifyInstance } from 'fastify';
import {
  metricTargets,
  parseMeasuredValue,
  type InboxItem,
  type Measurement,
  type WorkSignal,
} from '@rodeo/protocol';
import {
  projectClaimsToGoalGraph,
  type GoalGraph,
  type GoalPartsSummary,
  type GoalPartsView,
} from '@rodeo/protocol/pro';
import type { RodeoDb } from '../../db/database.js';
import { fail } from '../../db/systemVersions.js';
import type { GitService } from '../../git/gitService.js';
import { partAgents, type PartAgents } from './agents.js';
import { claimMemory } from './memory.js';
import { owner } from './owner.js';
import type { PartRules } from './record.js';
import { registerPartRoutes } from './routes.js';
import { partOf, settled } from './rules.js';
import { partsRunner, type Live, type RoutineReading } from './runner.js';
import { partsStore } from './store.js';
import { partsSignal, partsSummary, partsView } from './view.js';

// RIP-0020 & RIP-0021. Unified Claim DAG & Flow Composition Engine:
// composed agents test premises, build in parallel, cross-verify, observe outcomes,
// and distil verified lessons while Rodeo enforces budgets, isolation, and Gates.
export function registerGoalParts(
  app: FastifyInstance,
  db: RodeoDb,
  git: GitService,
  changed: () => void,
  {
    agents = partAgents(db),
    legacyBusy,
    ...options
  }: { agents?: PartAgents; rules?: PartRules; restMs?: number; legacyBusy?: (goalId: string) => boolean } = {}
) {
  const store = partsStore(db.db);
  const memory = claimMemory(db);

  function latestRoutineReading(goalId: string, sinceIso: string): RoutineReading | undefined {
    try {
      const row = db.db
        .prepare(
          `SELECT summary, status, measured_value
           FROM routine_readings r JOIN routines ON routines.id = routine_id
           WHERE goal_id = ? AND r.created_at > ?
           ORDER BY r.created_at DESC LIMIT 1`
        )
        .get(goalId, sinceIso);
      if (!row) return undefined;
      const observed = row.measured_value ? parseMeasuredValue(String(row.measured_value)) : undefined;
      return {
        pass: row.status === 'ok',
        ...(observed !== undefined ? { observed } : {}),
        evidence: String(row.summary),
      };
    } catch {
      return undefined;
    }
  }

  function syncInboxForGoal(goalId: string, live?: Live) {
    if (!db.listOpenInbox || !db.createInboxItem || !db.resolveInboxItem) return;
    try {
      const prefix = `inb-claim-${goalId}`;
      const openItems = db.listOpenInbox().filter((item) => item.id.startsWith(prefix));
      const goal = db.getGoal(goalId);
      if (!live || !goal || live.build.accepted || live.build.stopped) {
        for (const old of openItems) db.resolveInboxItem(old.id, 'resolved');
        return;
      }
      const { build } = live;
      const whole = partOf(build, build.root);
      const isRootSettled = settled(build, build.root);

      let desired:
        | {
            categoryLabel: string;
            title: string;
            summary: string;
            primaryLabel: string;
            choices?: string[];
            gatePartId?: string;
            gateKind?: string;
          }
        | undefined;

      if (isRootSettled && whole.state !== 'refuted') {
        desired = {
          categoryLabel: 'Goal Ready',
          title: `${goal.title} — Built & independently verified`,
          summary:
            whole.output?.report?.split('\n')[0]?.slice(0, 220) ||
            whole.promise.slice(0, 220),
          primaryLabel: 'Review & Accept',
          gatePartId: whole.id,
          gateKind: 'ready',
        };
      } else {
        const gated = [whole, ...[...build.parts.values()].filter((p) => p.id !== build.root)].find(
          (p) => !!p.question
        );
        if (gated?.question) {
          const q = gated.question;
          const categoryLabel =
            q.kind === 'effect'
              ? 'External Action Gate'
              : q.kind === 'limit'
                ? 'Budget Gate'
                : q.kind === 'plan'
                  ? 'Plan Gate'
                  : 'Goal Gate';
          const primaryLabel =
            q.kind === 'effect'
              ? 'Approve Step'
              : q.kind === 'plan'
                ? 'Approve Split'
                : q.kind === 'limit'
                  ? 'Add 20 Turns'
                  : 'Answer & Resume';
          desired = {
            categoryLabel,
            title: `${goal.title} · ${q.text}`,
            summary: (q.detail || gated.promise).slice(0, 240),
            primaryLabel,
            ...(q.options?.length ? { choices: q.options } : {}),
            gatePartId: gated.id,
            gateKind: q.kind,
          };
        }
      }

      if (!desired) {
        for (const old of openItems) db.resolveInboxItem(old.id, 'resolved');
        return;
      }

      const matching = openItems.find(
        (item) => item.title === desired.title && item.summary === desired.summary
      );
      if (matching) {
        for (const extra of openItems) {
          if (extra.id !== matching.id) db.resolveInboxItem(extra.id, 'resolved');
        }
        return;
      }
      for (const old of openItems) db.resolveInboxItem(old.id, 'resolved');
      db.createInboxItem({
        id: `${prefix}-${live.log.length}`,
        projectId: goal.projectId,
        goalId,
        kind: 'goal_scorecard',
        categoryLabel: desired.categoryLabel,
        title: desired.title,
        summary: desired.summary,
        primaryAction: 'open_goal',
        primaryLabel: desired.primaryLabel,
        ...(desired.choices?.length ? { choices: desired.choices } : {}),
        ...(desired.gatePartId ? { gatePartId: desired.gatePartId } : {}),
        ...(desired.gateKind ? { gateKind: desired.gateKind } : {}),
        gateRevision: live.log.length,
      });
    } catch {
      // Ignore Inbox table absence in lightweight unit test DBs
    }
  }

  function syncSettledMetrics(goalId: string, live: Live) {
    if (live.metricsSynced || !live.build.root || !settled(live.build, live.build.root)) return;
    live.metricsSynced = true;
    const goal = db.getGoal(goalId);
    if (!goal) return;
    const whole = partOf(live.build, live.build.root);

    if (whole.state === 'refuted' && db.recordGoalMetric) {
      try {
        db.recordGoalMetric(
          goalId,
          {
            runId: '',
            title: `${whole.title} · Closed (proved not real)`,
            summary:
              whole.output?.report?.split('\n')[0]?.slice(0, 260) ||
              'Proved not real with positive-control check.',
            createdAt: new Date().toISOString(),
          },
          'agent'
        );
      } catch {
        // Ignore in minimal test DB mocks
      }
      return;
    }

    if (whole.state === 'done' && whole.measureVerdicts?.length && db.logGoalMeasurements) {
      const targets = metricTargets(goal);
      const passed = whole.measureVerdicts.filter((mv) => mv.status === 'pass' && mv.observed !== undefined);
      const matched: Measurement[] = passed.flatMap((mv) => {
        const exact = targets.find((t) => t.metricLabel.toLowerCase() === mv.metric.toLowerCase());
        const fallback = !exact && targets.length === 1 && !mv.guardrail ? targets[0] : undefined;
        const hit = exact ?? fallback;
        return hit ? [{ metricLabel: hit.metricLabel, value: String(mv.observed!) }] : [];
      });
      if (matched.length) {
        try {
          db.logGoalMeasurements(goalId, matched, 'probe');
        } catch {
          // Ignore in minimal test DB mocks
        }
      }
    }
  }

  const runner = partsRunner({
    ...{ store, agents, memory, changed, ...options },
    active: (goal) => db.getGoal(goal)?.status === 'active',
    projectOf: (goal) => db.getGoal(goal)?.projectId,
    latestRoutineReading,
    onBuildChanged: (goalId, live) => {
      syncSettledMetrics(goalId, live);
      syncInboxForGoal(goalId, live);
    },
  });

  const act = owner({
    db,
    git,
    agents,
    runner,
    store,
    memory,
    legacyBusy,
    onSettledChange: (goalId) => {
      syncInboxForGoal(goalId, runner.goals.get(goalId));
      changed();
    },
  });

  const summaries = (): Record<string, GoalPartsSummary> =>
    Object.fromEntries([...runner.goals].map(([goal, live]) => [goal, partsSummary(live)]));

  void runner.restored.then(() => {
    for (const [goalId, live] of runner.goals) {
      syncInboxForGoal(goalId, live);
    }
  });

  registerPartRoutes(app, runner, act, { db, memory, store });
  app.addHook('onClose', async () => runner.close());

  async function resolveInboxItem(
    item: InboxItem,
    body: { action: 'approve_resume' | 'spawn_fix' | 'acknowledge' | 'dismiss'; note?: string }
  ): Promise<{ ok: boolean; resumed?: boolean } | undefined> {
    if (!item.id.startsWith('inb-claim-') || !item.goalId) return undefined;
    if (item.status !== 'open') return { ok: true, resumed: false };
    const goalId = item.goalId;
    const live = runner.goals.get(goalId);
    if (!live) {
      db.resolveInboxItem?.(item.id, body.action === 'dismiss' ? 'dismissed' : 'resolved');
      return { ok: true, resumed: false };
    }
    if (body.action === 'dismiss') {
      db.resolveInboxItem?.(item.id, 'dismissed');
      return { ok: true, resumed: false };
    }
    if (item.gateRevision !== undefined && item.gateRevision !== live.log.length) {
      fail('This gate changed while you were reviewing it. Reload and try again.', 409);
    }
    const { build } = live;
    const whole = partOf(build, build.root);
    const isRootSettled = settled(build, build.root);
    if (item.gateKind === 'ready' || (item.gateKind === undefined && isRootSettled && whole.state !== 'refuted')) {
      if (!isRootSettled || whole.state === 'refuted') {
        fail('This goal is no longer ready for acceptance. Reload and try again.', 409);
      }
      if (body.action === 'approve_resume') {
        await act.accept(goalId);
        return { ok: true, resumed: true };
      }
      return undefined;
    }
    const gated = item.gatePartId
      ? build.parts.get(item.gatePartId)
      : [whole, ...[...build.parts.values()].filter((p) => p.id !== build.root)].find((p) => !!p.question);
    if (!gated?.question) {
      if (item.gatePartId || item.gateKind) {
        fail('This gate changed while you were reviewing it. Reload and try again.', 409);
      }
      db.resolveInboxItem?.(item.id, 'resolved');
      return { ok: true, resumed: false };
    }
    const q = gated.question;
    if (item.gateKind && q.kind !== item.gateKind) {
      fail('The pending question changed while you were reviewing it. Reload and try again.', 409);
    }
    const rev = item.gateRevision !== undefined ? { revision: item.gateRevision } : {};
    const cleanNote = body.note?.trim();
    if (q.kind === 'plan') {
      act.send(goalId, cleanNote ? { action: 'replan', note: cleanNote, ...rev } : { action: 'approve', ...rev });
      return { ok: true, resumed: true };
    }
    if (q.kind === 'effect') {
      act.send(goalId, {
        action: 'answer',
        part: gated.id,
        pass: true,
        expectedKind: 'effect',
        ...rev,
        ...(cleanNote ? { note: cleanNote } : {}),
      });
      return { ok: true, resumed: true };
    }
    if (q.kind === 'limit') {
      act.send(goalId, {
        action: 'answer',
        part: gated.id,
        turns: 20,
        expectedKind: 'limit',
        ...rev,
        ...(cleanNote ? { note: cleanNote } : {}),
      });
      return { ok: true, resumed: true };
    }
    const fallbackAnswer = cleanNote || q.options?.[0] || (q.kind === 'agent' ? undefined : 'Retry with best available evidence.');
    if (!fallbackAnswer) return undefined;
    act.send(goalId, {
      action: 'answer',
      part: gated.id,
      note: fallbackAnswer,
      expectedKind: q.kind,
      ...rev,
    });
    return { ok: true, resumed: true };
  }

  return {
    runner,
    store,
    memory,
    resolveInboxItem,
    busy: runner.busy,
    remove: act.remove,
    // Ordinary goal runs wait while a goal is being built in parts.
    building(goal: string) {
      const live = runner.goals.get(goal);
      return !!live && !live.build.accepted && live.build.parts.get(live.build.root)?.state !== 'refuted';
    },
    // Wake any `observing` claims on `goalId` when a matching external Goal/Run measurement arrives.
    onGoalMeasurement(goalId: string, measurements: Measurement[], source = 'manual'): boolean {
      const live = runner.goals.get(goalId);
      if (!live || !measurements.length) return false;
      const goal = db.getGoal(goalId);
      const goalTargets = goal ? metricTargets(goal) : [];
      let wokeAny = false;
      const summary = measurements.map((m) => `${m.metricLabel} = ${m.value}`).join(', ');
      const measuredMap: Record<string, number> = {};
      for (const m of measurements) {
        const parsed = parseMeasuredValue(m.value);
        if (parsed !== undefined) measuredMap[m.metricLabel.toLowerCase()] = parsed;
      }
      for (const part of [...live.build.parts.values()]) {
        if (part.state !== 'observing') continue;
        if (part.observe && part.observe.source === 'command') continue;
        let matched: Measurement | undefined;
        if (part.measures?.length) {
          const primary = part.measures.filter((m) => !m.guardrail);
          const expected = primary.length ? primary : part.measures;
          matched = expected
            .map((m) => measurements.find((item) => item.metricLabel.toLowerCase() === m.metric.toLowerCase()))
            .find(Boolean);
          if (!matched) continue;
        } else if (goalTargets.length) {
          matched = goalTargets
            .map((t) => measurements.find((item) => item.metricLabel.toLowerCase() === t.metricLabel.toLowerCase()))
            .find(Boolean);
          if (!matched) continue;
        } else {
          matched = measurements[0];
        }
        const numeric = parseMeasuredValue(matched.value);
        const took = runner.send(live, {
          t: 'woke',
          part: part.id,
          ...(numeric !== undefined ? { observed: numeric } : {}),
          ...(Object.keys(measuredMap).length ? { measurements: measuredMap } : {}),
          evidence: `Goal measurement recorded (${source}): ${summary}`,
        });
        if (took) wokeAny = true;
      }
      if (wokeAny) changed();
      return wokeAny;
    },
    views(): GoalPartsView[] {
      return [...runner.goals.values()].map((live) => partsView(live, runner.resting()));
    },
    // Project an active or settled Claim DAG onto a read-compatible GoalGraph.
    graph(goal: string, projectId: string, runId?: string): GoalGraph | undefined {
      if (!runId) {
        const live = runner.goals.get(goal);
        if (live) return projectClaimsToGoalGraph(goal, projectId, partsView(live, runner.resting()));
      }
      const archiveId = runId || store.listRuns(goal)[0]?.id;
      if (archiveId) {
        const archived = store.getRun(goal, archiveId);
        if (archived) return projectClaimsToGoalGraph(goal, projectId, archived.view);
        if (runId) return undefined;
      }
      return {
        goalId: goal, problems: [], investigations: [], findings: [], actions: [],
        results: [], approaches: [], decisions: [],
      };
    },
    summaries,
    signals: (): Record<string, WorkSignal> =>
      Object.fromEntries(
        Object.entries(summaries()).flatMap(([id, summary]) => {
          const goal = db.getGoal(id);
          const signal = goal && partsSignal(summary, goal.status);
          return signal ? [[id, signal]] : [];
        })
      ),
  };
}
