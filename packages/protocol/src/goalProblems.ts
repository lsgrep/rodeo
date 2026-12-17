import { splitGoalItems } from './actions.js';
import type { WorkSummary } from './index.js';

export const defaultGoalId = (projectId: string) => 'default-' + projectId;
export const goalEffects = ['Moved the goal', 'No measurable effect', 'Unknown yet'] as const;
export type GoalEffect = (typeof goalEffects)[number];

export interface ProblemSuggestion {
  workingModel?: import('./goalWorkflow.js').WorkingModel;
  driver?: string;
  ceiling?: string;
  ownerEdited?: boolean;
  id: string;
  goalId: string;
  revision: number;
  title: string;
  brief: string;
  kind: 'measure' | 'diagnose' | 'sketch' | 'fix';
  why: string;
  evidence: string;
  disproof: string;
}
export type SuggestionChoice =
  | { action: 'accept' }
  | { action: 'edit'; title: string; brief: string }
  | { action: 'dismiss'; reason: string };

export type ProblemAdjustment =
  | { action: 'move'; goalId: string }
  | { action: 'prioritize' }
  | { action: 'drop'; reason: string }
  | { action: 'reopen' }
  | { action: 'effect'; effect: GoalEffect }
  | { action: 'edit'; title: string; brief: string };

// A handoff belongs to the investigation. Keep a surviving plan accessible
// even when the owner trashes its parent.
export function goalProblems(items: WorkSummary[], goalId: string) {
  const rows = splitGoalItems(items).problems.filter((p) => p.goalId === goalId);
  const ids = new Set(rows.map((p) => p.id));
  const children = new Map<string, WorkSummary[]>();
  for (const p of rows)
    if (p.origin) {
      const plans = children.get(p.origin.id) ?? [];
      plans.push(p);
      children.set(p.origin.id, plans);
    }
  return rows
    .filter((p) => !p.origin || !ids.has(p.origin.id))
    .map((p) => {
      const plans = children.get(p.id) ?? [];
      const acceptedAt = p.acceptedAt || plans.find((child) => child.acceptedAt)?.acceptedAt;
      const state = p.dropReason
        ? 'Dropped'
        : acceptedAt
          ? 'Solved'
          : p.investigation === 'Open' && !plans.length
            ? 'Open'
            : 'Working';
      return { ...p, plans, acceptedAt, state };
    })
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

export interface WorkSignal {
  state: 'live' | 'review' | 'waiting' | 'error';
  label: string;
}

const priority = { live: 4, review: 3, error: 2, waiting: 1 };
export function leadingSignal(items: (WorkSignal | undefined)[]) {
  return items.reduce<WorkSignal | undefined>(
    (best, item) => (item && (!best || priority[item.state] > priority[best.state]) ? item : best),
    undefined
  );
}

// Resolve the live status once per dashboard snapshot. "Working" also includes
// paused workflows, so the group alone cannot tell us whether an agent is busy.
export function workSignals(
  problems: WorkSummary[],
  sessions: Pick<import('./index.js').SoloSession, 'id' | 'status'>[],
  operations: ReadonlyMap<string, string> = new Map()
) {
  const signals: Record<string, WorkSignal> = {};
  const status = new Map(sessions.map((s) => [s.id, s.status]));
  const byId = new Map(problems.map((p) => [p.id, p]));
  const plans = new Set(problems.map((p) => p.origin?.id));
  const closed = new Set(
    problems.flatMap((p) => (p.dropReason || p.acceptedAt ? [p.origin?.id ?? p.id] : []))
  );
  function mark(id: string, signal: WorkSignal) {
    signals[id] = leadingSignal([signals[id], signal])!;
  }
  for (const [id, label] of operations) mark(id, { state: 'live', label });
  for (const p of problems) {
    const root = p.origin && byId.get(p.origin.id);
    const run = p.latestSessionId && status.get(p.latestSessionId);
    if (!p.actionState && closed.has(root?.id ?? p.id) && !signals[p.id]) continue;
    let signal = signals[p.id];
    if (!signal && p.actionState) {
      const { status, label } = p.actionState;
      if (status === 'done') continue;
      signal = {
        state:
          status === 'running'
            ? 'live'
            : status === 'failed'
              ? 'error'
              : status === 'approval'
                ? 'review'
                : 'waiting',
        label,
      };
    }
    if (!signal && p.investigation === 'Supervising') signal = { state: 'live', label: 'Rodeo is working' };
    if (!signal && p.investigation === 'Investigating') signal = { state: 'live', label: 'Investigating' };
    if (!signal && (run === 'running' || run === 'collaborating'))
      signal = { state: 'live', label: 'Implementing' };
    if (!signal && !plans.has(p.id)) {
      if (run === 'awaiting_approval') signal = { state: 'review', label: 'Needs approval' };
      else if (run === 'error' || p.investigation === 'Retry')
        signal = { state: 'error', label: 'Run failed' };
      else if (p.investigation === 'Partial answer') signal = { state: 'waiting', label: 'Partial answer' };
      else if (p.investigation === 'Answer ready' || p.investigation === 'Input needed')
        signal = { state: 'review', label: p.investigation };
      else if (p.investigation === 'Paused') signal = { state: 'waiting', label: 'Investigation paused' };
      else if (p.investigation === 'Next step') signal = { state: 'review', label: 'Next step ready' };
      else if (p.investigation === 'Review') signal = { state: 'review', label: 'Awaiting your decision' };
      else if (p.investigation === 'Proposals') signal = { state: 'review', label: 'Ready for review' };
      else if (p.investigation === 'New evidence') signal = { state: 'waiting', label: 'New evidence' };
      else if (p.investigation === 'Decided') signal = { state: 'waiting', label: 'Decision recorded' };
      else if (!p.investigation)
        signal = p.attemptCount
          ? { state: 'review', label: p.reviewed ? 'Review complete' : 'Result ready' }
          : { state: 'waiting', label: 'Plan ready' };
    }
    if (signal) {
      mark(p.id, signal);
      if (root) mark(root.id, signal);
      if (p.goalId) mark(p.goalId, signal);
    }
  }
  return signals;
}

export type GoalCadence = 'manual' | 'daily' | 'weekly';
export type GoalCheckCommand =
  | { action: 'workflow'; workflow: import('./goalWorkflow.js').GoalWorkflow; saveApproach?: boolean }
  | { action: 'run'; problemId?: string }
  | { action: 'stop' }
  | { action: 'schedule'; cadence: GoalCadence };

export interface GoalCheck {
  workflow?: import('./goalWorkflow.js').GoalWorkflow;
  diagnosis?: import('./goalWorkflow.js').GoalEngineDiagnosis;
  cycles?: import('./goalWorkflow.js').GoalCycle[];
  cadence: GoalCadence;
  nextAt?: string;
  finishedAt?: string;
  running?: boolean;
  stopping?: boolean;
  currentId?: string;
  message?: string;
}

// Preserve decisions, owner questions and implementation handoffs. These need
// their own next step, while a measurement can be revisited as often as needed.
export function canCheckProblem(p: ReturnType<typeof goalProblems>[number]) {
  return (
    !p.actionOrigin &&
    !!p.investigation &&
    !p.dropReason &&
    !p.plans.length &&
    !p.actionPlanId &&
    ['Open', 'Paused', 'Retry', 'New evidence', 'Answered', 'Answer ready', 'Partial answer'].includes(
      p.investigation
    )
  );
}
