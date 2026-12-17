import {
  canAnswer,
  premiseVerified,
  sessionPartial,
  type EvidenceSource,
  type ProblemRecord,
  type SupervisorPass,
  type WorkRecord,
} from './investigation.js';
import type { ActionOrigin, ActionPlan } from './actions.js';
import type { GoalApproach, GoalCycle, GoalDecisionStep } from './goalWorkflow.js';
import type { GoalResult } from './goalResults.js';

export interface WorkIdentity {
  id: string;
  projectId: string;
  goalId?: string;
  title: string;
}

// One question survives many checks. Agent scratch space, plans and implementation
// attempts belong to the runner and are never required to understand the question.
export interface Problem extends WorkIdentity {
  kind?: 'measure' | 'diagnose' | 'sketch' | 'fix';
  dropReason?: string;
  investigationIds: string[];
}

export interface Investigation {
  id: string;
  problemId: string;
  startedAt: string;
  lastCheckedAt: string;
  status: SupervisorPass['status'];
  outcome?: NonNullable<SupervisorPass['loop']>['outcome'];
  reason?: string;
  passIds: string[];
  findingIds: string[];
}

export interface Finding {
  id: string;
  problemId: string;
  investigationId: string;
  passId: string;
  observedAt: string;
  answer: string;
  status: 'verified' | 'partial' | 'disputed' | 'inconclusive';
  verdict: NonNullable<SupervisorPass['verification']>['verdict'];
  limitations: string[];
  // Pass-local citations. The raw reading stays in the journal, out of graph responses.
  evidence: Pick<EvidenceSource, 'id' | 'label' | 'kind' | 'caution'>[];
}

export interface Action extends WorkIdentity {
  origin: ActionOrigin;
  plans: { id: string; findingIds: string[]; executionPlanIds: string[] }[];
}

export interface ApproachVersion extends GoalApproach {
  id: string;
}

export interface Decision extends GoalDecisionStep {
  id: string;
  cycleAt: string;
  approachId: string;
  findingIds: string[];
}

export interface GoalGraph {
  runs?: { id: string; at: string; problemId?: string }[];
  run?: GoalCycle;
  goalId: string;
  problems: Problem[];
  investigations: Investigation[];
  findings: Finding[];
  actions: Action[];
  results: GoalResult[];
  approaches: ApproachVersion[];
  decisions: Decision[];
}

export function findingId(problemId: string, passId: string) {
  return encodeURIComponent(problemId) + '/' + encodeURIComponent(passId);
}

function runId(problemId: string, pass: SupervisorPass) {
  return encodeURIComponent(problemId) + '/' + (pass.loop ? 'loop/' + pass.loop.id : 'pass/' + pass.id);
}

export function citedEvidence(pass: SupervisorPass) {
  const ids = new Set(pass.verification?.citations);
  const sources = pass.observation ? [...pass.sources, pass.observation] : pass.sources;
  return sources.filter((s) => s.kind !== 'context' && ids.delete(s.id));
}

export function findingFor(item: WorkRecord, pass: SupervisorPass): Finding | undefined {
  const v = pass.verification;
  if (!v || pass.status !== 'ready') return;
  const answer = v.assessment?.answer.trim() || v.conclusion.trim();
  const evidence = citedEvidence(pass);
  if (!answer || !evidence.length) return;
  const disputed = v.verdict === 'contradicted' || v.reconciliation?.status === 'conflict';
  const verified =
    (canAnswer(item, pass) && (pass.recorded?.resolved || pass.loop?.outcome === 'answer')) ||
    premiseVerified(item, pass);
  const problemId = item.actionOrigin?.problemId ?? item.id;
  const limits = [
    v.limit,
    v.assessment?.gap,
    v.reconciliation?.status !== 'aligned' && v.reconciliation?.detail,
  ];
  return {
    id: findingId(problemId, pass.id),
    problemId,
    investigationId: runId(problemId, pass),
    passId: pass.id,
    observedAt: pass.at,
    answer,
    status: disputed
      ? 'disputed'
      : verified
        ? 'verified'
        : sessionPartial(pass) || v.advances || v.verdict === 'supported'
          ? 'partial'
          : 'inconclusive',
    verdict: v.verdict,
    limitations: [...new Set(limits.filter((s): s is string => typeof s === 'string' && !!s.trim()))],
    evidence: evidence.map(({ id, kind, label, caution }) => ({ id, kind, label, caution })),
  };
}

// Project the append-only log in its original order. A multi-step loop is one
// investigation. A pass predating loops is a complete check in its own right.
export function researchHistory(item: ProblemRecord) {
  if (item.actionOrigin) throw new Error('Action work cannot become an investigation');
  const { id, projectId, goalId, title, kind, dropReason } = item;
  const investigations = new Map<string, Investigation>();
  const findings: Finding[] = [];
  for (const pass of item.passes ?? []) {
    const key = runId(id, pass);
    const run: Investigation = investigations.get(key) ?? {
      id: key,
      problemId: id,
      startedAt: pass.at,
      lastCheckedAt: pass.at,
      status: pass.status,
      passIds: [],
      findingIds: [],
    };
    run.passIds.push(pass.id);
    run.lastCheckedAt = pass.at;
    run.status = pass.status;
    run.outcome = pass.loop?.outcome;
    run.reason = pass.loop?.reason;
    const finding = findingFor(item, pass);
    if (finding) {
      run.findingIds.push(finding.id);
      findings.push(finding);
    }
    investigations.set(key, run);
  }
  const problem: Problem = {
    id,
    projectId,
    goalId,
    title,
    kind,
    dropReason,
    investigationIds: [...investigations.keys()],
  };
  return { problem, investigations: [...investigations.values()], findings };
}

// Historical plans have source pass IDs and supporting references, even if
// they predate frozen findings. Never substitute the latest answer on recheck.
export function planFindingIds(origin: ActionOrigin, plan: ActionPlan) {
  const pinned = plan.inputs?.map((f) => f.id) ?? [];
  if (pinned.length) return [...new Set(pinned)];
  return [
    ...new Set([
      ...plan.sources.map((s) => findingId(origin.problemId, s.passId)),
      ...(plan.supporting ?? []).map((s) => findingId(s.problemId, s.passId)),
    ]),
  ];
}
