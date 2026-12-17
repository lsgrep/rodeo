import type { ActionOrigin, SupportingFinding } from './actions.js';

// A measurement contract is prepared before release. A result is a separate,
// dated record. Several windows can test the same contract.
export interface ResultPlan {
  title: string;
  instruction: string;
  criterion: string;
  evidence: string[];
}
export interface Observation extends ResultPlan {
  planId: string;
  supporting?: SupportingFinding[];
  release?: {
    at: string;
    day: string;
    reference: string;
    workId: string;
    tracking?: TrackingMetric;
  };
}
export interface TrackingMetric {
  metricLabel: string;
  direction: 'higher' | 'lower';
  targetValue: string;
  baseline?: { value: string; at: string };
}
export const resultVerdicts = ['Improved', 'Unchanged', 'Regressed', 'Inconclusive'] as const;
export type ResultVerdict = (typeof resultVerdicts)[number];
export interface ResultMeasure {
  label: string;
  baseline?: number;
  observed: number;
}
export interface ResultInput {
  revision: number;
  planId: string;
  start: string;
  end: string;
  source: string;
  evidence: string;
  measure?: ResultMeasure;
  verdict: ResultVerdict;
  conclusion: string;
}
export interface GoalResult {
  id: string;
  projectId: string;
  goalId: string;
  actionId: string;
  actionTitle: string;
  origin: ActionOrigin;
  observation: Observation;
  at: string;
  kind: 'report' | 'reading' | 'legacy';
  // A point reading has a timestamp. Old reports may have no known window.
  readAt?: string;
  window?: { start: string; end: string };
  source: string;
  evidence: string;
  measure?: ResultMeasure;
  verdict: ResultVerdict;
  conclusion: string;
}

export function resultPeriod(result: GoalResult) {
  if (result.readAt) return result.readAt.slice(0, 10);
  if (!result.window) return 'Window unknown';
  const { start, end } = result.window;
  return start === end ? start : start + ' – ' + end;
}
export function resultDelta({ baseline, observed }: ResultMeasure) {
  if (baseline === undefined) return;
  const delta = Number((observed - baseline).toPrecision(10));
  return Number.isFinite(delta) ? (delta > 0 ? '+' : '') + delta : undefined;
}
