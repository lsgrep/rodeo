import type { WorkIdentity } from './goalGraph.js';
import type { ProviderId, UpgradeActivity } from './index.js';

export const investigators = ['claude', 'codex', 'agy'] as const satisfies readonly ProviderId[];
export type Investigator = (typeof investigators)[number];
// Each review is a fresh CLI invocation. Prefer a different provider when available.
export function reviewProviders(installed: Investigator[], author?: Investigator) {
  const others = installed.filter((id) => id !== author);
  return others.length ? others : installed;
}
// Legacy runs stored a single agent or the original pair as a string.
export type ResearchTeam = Investigator[] | Investigator | 'pair';
export function teamMembers(team: ResearchTeam): Investigator[] {
  return Array.isArray(team) ? team : team === 'pair' ? ['claude', 'codex'] : [team];
}
export const proposalKeys = ['A', 'B', 'C'] as const;
export function agentsToRun(team: ResearchTeam, step?: ResearchStep): Investigator[] {
  return step === 'review' ? [] : step && step !== 'investigation' ? [step] : teamMembers(team);
}
export type ResearchStep = 'investigation' | Investigator | 'review';
export interface Rerun {
  round: number; // one-based, append-only
  step: ResearchStep;
}
export interface Clue {
  id: string;
  kind: 'observation' | 'constraint' | 'question' | 'report' | 'direction' | 'analysis';
  seriesId?: string;
  entryId?: string;
  replaces?: string;
  target?: ResearchStep;
  source: string;
  text: string;
  at: string;
  retiredAt?: string;
}
export interface ClueRequest {
  mode: 'generate' | 'evaluate' | 'refresh';
  findingId?: string;
  seriesId?: string;
  provider?: Investigator;
  focus: string;
}
export interface ClueRun extends ClueRequest {
  id: string;
  at: string;
  basis: number;
  inputs: string[];
  status: 'running' | 'ready' | 'failed';
  activity: UpgradeActivity[];
  report?: Pick<Clue, 'seriesId' | 'entryId' | 'source' | 'text'>;
  result?: { text: string; rationale: string; uncertainty: string };
  appliedId?: string;
}
export interface Strategy {
  alternative?: string;
  draft?: string | null;
  name: string;
  hypothesis: string;
  experience: string;
  risk: string;
  test: string;
  stopIf: string;
  sources: string[];
  steps: { title: string; deliverable: string }[];
  checks: string[];
}
export interface InvestigationRound {
  pendingChecks?: boolean;
  reports?: EvidenceSource[];
  kind?: WorkRecord['kind'];
  at: string;
  team: ResearchTeam;
  reviewer?: Investigator;
  proposalsOnly?: boolean;
  basis: number;
  focus: string;
  evidence: string[];
  directions?: string[];
  rerun?: Rerun;
  memory: string[];
  status: 'running' | 'ready' | 'failed';
  proposals: { author: Investigator; strategy: Strategy; reusedFrom?: number }[];
  review?: {
    reads?: import('./actions.js').ReviewRead[];
    reviewer: Investigator;
    recommendation: (typeof proposalKeys)[number] | 'combine' | 'investigate';
    synthesis: Strategy | null;
    rationale: string;
    objection: string;
    unknown: string;
    nextStep: string;
    changed: string;
  };
  activity: UpgradeActivity[];
  decision?: {
    draft?: { id: string; text: string; acceptedAt?: string };
    automatic?: boolean;
    at: string;
    choice: (typeof proposalKeys)[number] | 'combine' | 'hold' | 'reject';
    reason: string;
    planId?: string;
  };
}
// Revisioned runner document for the existing wire and SQLite formats.
// The historical field named findings contains clues, including owner directions.
// Only a reviewed pass can produce a domain Finding (see goalGraph).
export type WorkRecord = ProblemRecord | import('./actions.js').GoalAction;
export interface ProblemRecord extends AgentWorkspace {
  actionOrigin?: never;
  // Older records can contain a recovery plan that has not become a goal action.
  actionPlans?: import('./actions.js').ActionPlan[];
}
export interface AgentWorkspace extends WorkIdentity {
  workingModel?: import('./goalWorkflow.js').WorkingModel;
  linkedWork?: import('./actions.js').LinkedWork[];

  kind?: import('./goalGraph.js').Problem['kind'];
  passes?: SupervisorPass[];
  effect?: import('./goalProblems.js').GoalEffect;
  dropReason?: string;
  prompt: string;
  repo: string;
  revision: number;
  basis: number;
  findings: Clue[];
  rounds: InvestigationRound[];
  clueRuns?: ClueRun[];
}
export type InvestigationAction = { revision: number } & (
  | import('./actions.js').ActionRequest
  | { action: 'solve'; focus: string; startWith?: 'postgres'; budgetMinutes?: number; reply?: string }
  | { action: 'criteria'; text: string }
  | { action: 'stopSolve'; loopId: string }
  | { action: 'supervise'; focus: string; preference?: PlanningPreference }
  | { action: 'collect'; passId: string }
  | { action: 'verify'; passId: string; provider: Investigator }
  | { action: 'recordEvidence'; passId: string; resolved: boolean; note: string }
  | ({ action: 'runClue' } & ClueRequest)
  | { action: 'useClue'; runId: string; replace: boolean }
  | { action: 'add'; kind: 'observation' | 'constraint' | 'question'; source: string; text: string }
  | { action: 'direction'; target: ResearchStep; text: string }
  | { action: 'retire'; id: string }
  | { action: 'report'; entryId: string }
  | {
      action: 'investigate';
      proposalsOnly?: boolean;
      team: ResearchTeam;
      reviewer?: Investigator;
      focus: string;
      rerun?: Rerun;
    }
  | { action: 'decide'; choice: NonNullable<InvestigationRound['decision']>['choice']; reason: string }
  | { action: 'handoff' }
);
export function reviewStarted(round: InvestigationRound) {
  return !!round.review || round.activity.some(e => e.key === 'review-start' || e.title.startsWith('Fresh review'));
}

export function reviewedByAuthor(round: InvestigationRound) {
  return round.proposals.some(p => p.author === round.review?.reviewer);
}

export function strategyFor(round: InvestigationRound, choice: string) {
  if (choice === 'combine') return round.review?.synthesis ?? undefined;
  return round.proposals[proposalKeys.findIndex((key) => key === choice)]?.strategy;
}

// Reuse only outputs whose original inputs are still available. Extra observations
// can challenge an existing idea, but a changed instruction needs a fresh proposal.
export function reuseIssue(item: WorkRecord, source: InvestigationRound, step: ResearchStep) {
  if (step === 'investigation') return;
  if (step !== 'review' && !teamMembers(source.team).includes(step))
    return 'This agent was not part of that run.';
  const kept = source.proposals.filter((p) => p.author !== step);
  if (!kept.length) return step === 'review' ? 'No proposals to review.' : undefined;
  const active = item.findings.filter((f) => !f.retiredAt);
  if (source.evidence.some((id) => !active.some((f) => f.id === id)))
    return 'A clue was retired. Rerun the full investigation.';
  for (const f of item.findings) {
    if (f.kind !== 'direction' || (f.target !== 'investigation' && !kept.some((p) => p.author === f.target)))
      continue;
    if (!!source.directions?.includes(f.id) !== !f.retiredAt)
      return 'An agent direction changed. Rerun that agent or the full investigation.';
  }
}

// Each automatic step is also a standalone history entry.
export interface SolveStep {
  goalCheck?: boolean;
  session?: boolean;
  startWith?: 'postgres';
  recheck?: boolean;
  tools?: InvestigationTools;
  id: string;
  step: number;
  stopRequested?: boolean;
  budgetMinutes?: number;
  pivot?: string;
  advanced?: boolean;
  comparison?: number;
  outcome?: 'answer' | 'review' | 'input' | 'budget' | 'limit' | 'stopped' | 'changed' | 'blocked';
  reason?: string;
}

export const evidenceMoves = ['inspect', 'refresh', 'analytics', 'answer', 'ask', 'explore'] as const;
export type EvidenceMove = (typeof evidenceMoves)[number];
export type PlanningPreference =
  | { action: 'inspect' | 'analytics'; argument?: string }
  | { action: 'refresh'; seriesId: string }
  | { action: 'explore'; branches?: number }
  | { action: 'ask' | 'answer' };
export interface InvestigationTools {
  analytics: boolean;
  search: boolean;
  attribution: boolean;
  accounts: boolean;
  postgres?: boolean;
  index?: boolean;
  browser?: boolean;
}
const reportLabels: Record<keyof InvestigationTools, string> = {
  analytics: 'GA4',
  attribution: 'Session attribution',
  search: 'Search Console',
  accounts: 'Supabase Auth total',
  postgres: 'PostgreSQL activity',
  index: 'URL inspection',
  browser: 'Browser checks',
};
export function availableReports(tools: InvestigationTools) {
  return Object.entries(tools)
    .filter(([, enabled]) => enabled)
    .map(([key]) => reportLabels[key as keyof InvestigationTools] ?? key);
}
export interface PlanningOptions {
  tools?: InvestigationTools;
  analytics: boolean;
  reports: { value: string; label: string }[];
  evidence: boolean;
  agents: Investigator[];
}
export interface EvidenceSource {
  // A reproducible reference from a provider tool, distinct from a Rodeo report.
  nativeReference?: string;
  browserSummary?: string;
  screenshotId?: string;
  caution?: string;
  id: string;
  label: string;
  text: string;
  kind: 'report' | 'repository' | 'observation' | 'context';
  seriesId?: string;
  entryId?: string;
}
export interface SupervisorPass {
  loop?: SolveStep;
  preference?: PlanningPreference;
  id: string;
  at: string;
  basis: number;
  round: number;
  focus: string;
  provider: Investigator;
  status: 'running' | 'ready' | 'failed';
  stageAt?: string;
  stage: 'plan' | 'collect' | 'verify';
  activity: UpgradeActivity[];
  sources: EvidenceSource[];
  memory: string[];
  route?: {
    kind: 'measure' | 'diagnose' | 'sketch' | 'fix';
    question: string;
    reason: string;
    strategy?: {
      criteria: string;
      alternatives: { statement: string; test: string }[];
    };
    action: EvidenceMove | 'blocked' | import('./actions.js').EvidenceRead['action'];
    argument: string;
    claim: string;
    stopIf: string;
    branches: number;
  };
  observation?: EvidenceSource;
  verification?: {
    reproduced?: string[];
    provider: Investigator;
    verdict: 'supported' | 'contradicted' | 'inconclusive';
    conclusion: string;
    answersProblem: boolean;
    advances?: boolean;
    reconciliation?: {
      status: 'aligned' | 'qualified' | 'conflict';
      detail: string;
      sources: string[];
    };
    assessment?: {
      answer: string;
      gap: string;
      next: string;
      needs:
        | 'repository'
        | 'analytics'
        | 'report'
        | 'comparison'
        | 'owner'
        | 'external-report'
        | 'session-export'
        | 'live-site'
        | 'database'
        | 'other'
        | 'none';
      impact: 'supports' | 'eliminates' | 'narrows' | 'unchanged';
    };
    citations: string[];
    limit: string;
    next: string;
  };
  recorded?: { at: string; findingId: string; resolved: boolean; note: string };
}
export function currentAnswer(item: WorkRecord) {
  const p = item.passes?.at(-1);
  return p?.recorded?.resolved && p.basis + 1 === item.basis && p.round === item.rounds.length
    ? p
    : undefined;
}

export function pendingPass(item: WorkRecord) {
  const p = item.passes?.at(-1);
  return p && !p.recorded && p.basis === item.basis && p.round === item.rounds.length ? p : undefined;
}

// A reviewed result may be useful even when the broader question is open.
export function sessionPartial(p?: SupervisorPass) {
  return !!(
    p?.loop?.session &&
    p.loop.outcome === 'blocked' &&
    p.status === 'ready' &&
    p.verification?.assessment &&
    p.verification.citations.some((id) => p.sources.some((s) => s.id === id && s.kind !== 'context'))
  );
}

// References can be carried into later prompts. Count only the pass that collected them.
export function nativeReadings(pass: SupervisorPass, index: number) {
  return pass.sources.filter((s) => s.nativeReference && s.id.startsWith('N' + (index + 1) + '-'));
}

function currentLoopEvidence(item: WorkRecord, p: SupervisorPass) {
  if (!p.loop?.recheck) return true;
  const citations = p.verification?.citations ?? [];
  return !!item.passes?.some(
    (step, i) =>
      step.loop?.id === p.loop?.id &&
      ((step.observation &&
        step.observation.kind !== 'context' &&
        citations.includes(step.id === p.id ? step.observation.id : 'T' + (i + 1))) ||
        nativeReadings(step, i).some(
          (s) => citations.includes(s.id) && p.verification?.reproduced?.includes(s.id)
        ))
  );
}

// An intervention or repair question ("sketch" / "fix") is not marked Solved by a read alone,
// but once primary evidence verifies its premise under the full problem criteria, it can advance
// through verified routing (including bottleneck and triage topologies where partial='recheck').
export function premiseVerified(item: WorkRecord, p: SupervisorPass) {
  const sources = p.observation ? [...p.sources, p.observation] : p.sources;
  return (
    (item.kind === 'sketch' || item.kind === 'fix') &&
    currentLoopEvidence(item, p) &&
    p.status === 'ready' &&
    p.verification?.verdict === 'supported' &&
    p.verification.reconciliation?.status !== 'conflict' &&
    p.verification.answersProblem &&
    p.verification.citations.some((id) => sources.some((s) => s.id === id && s.kind !== 'context'))
  );
}

export function canAnswer(item: WorkRecord, p: SupervisorPass) {
  if (!currentLoopEvidence(item, p)) return false;
  return (
    p.status === 'ready' &&
    item.kind !== 'fix' &&
    item.kind !== 'sketch' &&
    (p.route?.kind === 'measure' || p.route?.kind === 'diagnose') &&
    p.verification?.verdict === 'supported' &&
    p.verification.reconciliation?.status !== 'conflict' &&
    p.verification.answersProblem
  );
}
