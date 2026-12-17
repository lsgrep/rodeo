import {
  currentAnswer,
  pendingPass,
  premiseVerified,
  sessionPartial,
  type WorkRecord,
  type ProblemRecord,
} from './investigation.js';
import { findingFor } from './goalGraph.js';
import { actionBasis } from './investigationKnowledge.js';

// An editable routing table. The runtime owns the actions, validation and release gates.
export const findingRoutes = ['design', 'recheck', 'pause'] as const;
export type FindingRoute = (typeof findingRoutes)[number];

// Orthogonal goal structures: how sub-parts combine to move the goal metric Y.
// Falsifiable hypothesis testing + ceiling sizing remain always-on invariants across all three.
export const goalTopologies = ['levers', 'bottleneck', 'triage'] as const;
export type GoalTopology = (typeof goalTopologies)[number];

export const goalTopologyMeta: Record<
  GoalTopology,
  {
    name: string;
    formula: string;
    summary: string;
    enforced: string[];
  }
> = {
  levers: {
    name: 'Independent levers',
    formula: 'Y = Σ Xᵢ or Π Xᵢ',
    summary:
      'Work backwards from the target. Use observed signals and explicit assumptions to choose a reversible experiment across product, operations or distribution.',
    enforced: [
      'Separate observations from estimates and test the assumption that changes the decision',
      'Compares code and non-code mechanisms when scope is open',
    ],
  },
  bottleneck: {
    name: 'Bottleneck analysis',
    formula: 'Y = min(C₁, C₂, …)',
    summary:
      'Map sequential pipeline or funnel capacity caps. Isolate and relieve the single binding choke point, then check where the constraint moved.',
    enforced: [
      'Holds partial clues in recheck until the binding choke point is verified',
      'Rejects local tweaks on non-limiting steps or changes that overload downstream caps',
    ],
  },
  triage: {
    name: 'Root-cause diagnosis',
    formula: 'ΔY < 0 · Rival causes',
    summary:
      'Separate mutually exclusive explanations for a regression or unexplained gap via the cheapest discriminating probe before building fixes.',
    enforced: [
      'Holds partial clues in recheck to falsify rival explanations first',
      'Allows diagnostic technical probes without forcing non-code materials',
    ],
  },
};

// Automatic epistemic state gears switched by the supervisor as evidence matures.
export const epistemicGears = ['measure', 'eliminate', 'design', 'attribute'] as const;
export type EpistemicGear = (typeof epistemicGears)[number];

export const epistemicGearMeta: Record<EpistemicGear, { step: string; label: string; summary: string }> = {
  measure: {
    step: '01',
    label: 'Map the goal',
    summary:
      'Use available signals to size the gap. Label estimates and identify what could change the choice.',
  },
  eliminate: {
    step: '02',
    label: 'Falsify Rivals',
    summary: 'Causal ambiguity or partial evidence — run the cheapest discriminating read or probe.',
  },
  design: {
    step: '03',
    label: 'Choose a test',
    summary: 'Compare reversible experiments by plausible impact, cost and downside.',
  },
  attribute: {
    step: '04',
    label: 'Attribute & Shift',
    summary: 'Change launched — compare observed vs. predicted delta and locate the next limiting factor.',
  },
};

export function goalEpistemicGear(state: {
  hasMetrics: boolean;
  hasAwaitingAttribution?: boolean;
  hasVerifiedFinding?: boolean;
}): EpistemicGear {
  if (!state.hasMetrics) return 'measure';
  if (state.hasAwaitingAttribution) return 'attribute';
  if (state.hasVerifiedFinding) return 'design';
  return 'eliminate';
}

export function problemEpistemicGear(
  item: WorkRecord,
  hasMetrics = true,
  hasPostReleaseOutcome = false
): EpistemicGear {
  if (hasPostReleaseOutcome) return 'attribute';
  if (!hasMetrics || item.kind === 'measure') return 'measure';
  const pass = currentAnswer(item) ?? pendingPass(item);
  const verified = pass && findingFor(item, pass)?.status === 'verified';
  return verified ? 'design' : 'eliminate';
}

// Owners edit the reasoning at each stage. Host permissions and evidence checks
// are deliberately separate from these preferences.
export const methodStages = [
  'discovery',
  'investigation',
  'options',
  'review',
  'delivery',
  'results',
] as const;
export type MethodStage = (typeof methodStages)[number];

export const firstPrinciples: Record<MethodStage, string> = {
  discovery:
    'Work backwards from the desired outcome. Separate its drivers, including external ones. Size each from available signals and explicit low and high assumptions. Ask which action could move the outcome even if those assumptions are wrong. Collect a better baseline alongside the test.',
  investigation:
    'Check the premise most likely to change the choice against a rival explanation. Report what is observed, what is inferred and the cheapest test of the gap. Stop when a reversible decision is possible.',
  options:
    'Rank distinct ways to move the outcome under plausible scenarios. Compare product changes with external channels, partnerships or operational changes where relevant. Pair each intervention with a cheap way to learn from it.',
  review:
    'Vary the weakest assumption. Prefer a reversible test that still helps across plausible values. If the ranking flips, design a cheap test to resolve it. Check downside, cost and time to learn.',
  delivery:
    'Prepare the smallest reversible change or diagnostic experiment with pre-registered predictions, failure criteria, dry-run checks and a clean rollback. Keep external steps separate for approval.',
  results:
    'Compare observed outcomes against baseline, guardrails and predicted ceiling over the same window. Distinguish correlation from causation and identify where the next limiting factor or highest-headroom lever moved.',
};

export interface Approach {
  name: string;
  methodology: string;
}
export interface GoalApproach extends Approach {
  topology?: GoalTopology;
  formula?: string;
  method: Record<MethodStage, string>;
}

// A reusable approach carries structural topology + stage reasoning. Entry, limits,
// permissions, cadence and project-specific instructions remain under the goal's control.
export const builtInApproaches: GoalApproach[] = [
  {
    name: 'Independent levers',
    topology: 'levers',
    formula: goalTopologyMeta.levers.formula,
    methodology: goalTopologyMeta.levers.summary,
    method: firstPrinciples,
  },
  {
    name: 'Bottleneck analysis',
    topology: 'bottleneck',
    formula: goalTopologyMeta.bottleneck.formula,
    methodology: goalTopologyMeta.bottleneck.summary,
    method: {
      discovery:
        'Map the end-to-end sequential steps and capacity budgets required to reach the goal, including steps outside the product. Quantify drop-off, queue saturation or slot limits at each stage and rank strictly by what caps total throughput.',
      investigation:
        'Verify throughput and saturation immediately before and after the suspected choke point. Check whether a tighter downstream cap (such as an alert, review-slot or latency budget) would nullify upstream gains.',
      options:
        'Compare distinct mechanisms to relieve, bypass or shed benign load from the binding constraint. State the maximum end-to-end throughput gain and reject options that push extra volume into a saturated step.',
      review:
        'Reject local optimizations at non-limiting steps because they cannot move the goal. Favor the option with the clearest end-to-end throughput ceiling and identify which step becomes the next constraint.',
      delivery:
        'Prepare the smallest reversible change to relieve the binding constraint. Verify upstream/downstream capacity guardrails and define an immediate rollback if an adjacent stage degrades.',
      results:
        'Compare end-to-end goal throughput and the relieved step against baseline over the same window. Record whether downstream guardrails held and explicitly identify where the binding constraint shifted.',
    },
  },
  {
    name: 'Root-cause diagnosis',
    topology: 'triage',
    formula: goalTopologyMeta.triage.formula,
    methodology: goalTopologyMeta.triage.summary,
    method: {
      discovery:
        'Enumerate mutually exclusive causal mechanisms that could explain the observed gap, regression or anomaly. Rank rival explanations by Value of Information (how much disproving one changes the next decision divided by test cost).',
      investigation:
        'State the observable predictions of each rival explanation before comparing readings. Run discriminating checks looking for counterexamples, denominator mismatches, instrumentation artifacts and confounders.',
      options:
        'When cause remains uncertain, compare reversible diagnostic probes that cleanly separate the surviving explanations. Once one cause is verified, compare minimal targeted fixes sized to the affected cohort ceiling.',
      review:
        'Favor probes or fixes whose outcomes cleanly separate rival causes and change the next decision. Challenge missing negative controls, lookahead leakage, confounders and stopping rules.',
      delivery:
        'Prepare a minimal reversible diagnostic probe or targeted fix with explicit pre-registered predictions, a clean negative-control window, failure criteria and outcome logging.',
      results:
        'Compare observed outcomes against each explanation’s predictions and negative controls. Record which hypotheses are eliminated, what share of the gap is explained, and the next discriminating check if residual gap remains.',
    },
  },
];

export function approachKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const legacyTopologyAliases: Record<string, GoalTopology> = {
  [approachKey('First principles')]: 'levers',
  [approachKey('Independent levers')]: 'levers',
  [approachKey('Bottleneck analysis')]: 'bottleneck',
  [approachKey('Hypothesis testing')]: 'triage',
  [approachKey('Root-cause diagnosis')]: 'triage',
};

// Protect both current orthogonal names and legacy built-in names from collisions in custom libraries.
export const reservedApproachKeys = new Set<string>([
  ...builtInApproaches.map((a) => approachKey(a.name)),
  ...Object.keys(legacyTopologyAliases),
]);

export const actionScopes = ['open', 'materials', 'software'] as const;
export const defaultGoalBudget = 4;
export const maxGoalBudget = 8;
export interface GoalWorkflow {
  workBudget?: number;
  topology?: GoalTopology;
  approach?: Approach;
  entry?: 'existing' | 'fresh';
  scope?: (typeof actionScopes)[number];
  alternatives?: number;
  method?: Partial<Record<MethodStage, string>>;
  version: 1;
  verified: FindingRoute;
  partial: FindingRoute;
  proposals?: 'parallel' | 'single';
  reviewed: 'approval' | 'prototype';
  afterResult?: 'recheck' | 'pause';
  discover: boolean;
  reuseHours: number;
  focus: string;
}

const solutions: GoalWorkflow = {
  version: 1,
  verified: 'design',
  partial: 'design',
  proposals: 'parallel',
  reviewed: 'approval',
  afterResult: 'recheck',
  discover: true,
  reuseHours: 24,
  focus: '',
};
export const goalWorkflows = {
  Solutions: solutions,
  Monitor: { ...solutions, verified: 'recheck', partial: 'recheck' },
  Prototype: { ...solutions, reviewed: 'prototype' },
} satisfies Record<string, GoalWorkflow>;

export function topologyFor(flow?: Pick<GoalWorkflow, 'topology' | 'approach'>): GoalTopology {
  if (flow?.topology && goalTopologies.includes(flow.topology)) return flow.topology;
  if (flow?.approach?.name) {
    const mapped = legacyTopologyAliases[approachKey(flow.approach.name)];
    if (mapped) return mapped;
  }
  return 'levers';
}

export function templateFor(flow?: Pick<GoalWorkflow, 'topology' | 'approach'>): GoalApproach {
  if (flow?.approach?.name) {
    const key = approachKey(flow.approach.name);
    const exact = builtInApproaches.find((a) => approachKey(a.name) === key);
    if (exact) return exact;
    const aliased = legacyTopologyAliases[key];
    if (aliased) {
      const byAlias = builtInApproaches.find((a) => a.topology === aliased);
      if (byAlias) return byAlias;
    }
    // Custom named approach without an explicit topology inherits base defaults unless topology is set.
    if (!flow.topology) return builtInApproaches[0];
  }
  const topo = topologyFor(flow);
  return builtInApproaches.find((a) => a.topology === topo) ?? builtInApproaches[0];
}

export function methodFor(flow: GoalWorkflow, stage: MethodStage) {
  return flow.method?.[stage] || templateFor(flow).method[stage];
}

export function approachFor(flow: GoalWorkflow): Approach {
  if (flow.approach) return flow.approach;
  const base = templateFor(flow);
  if (methodStages.some((k) => methodFor(flow, k) !== base.method[k])) {
    return {
      name: 'Custom approach',
      methodology: methodFor(flow, flow.discover ? 'discovery' : 'investigation').slice(0, 500),
    };
  }
  return { name: base.name, methodology: base.methodology };
}

export function workflowName(flow: GoalWorkflow) {
  return approachFor(flow).name;
}

export function applyApproach(flow: GoalWorkflow, { name, methodology, method }: GoalApproach): GoalWorkflow {
  return { ...flow, approach: { name, methodology }, method: { ...method } };
}

/**
 * Applies an orthogonal GoalTopology preset, setting both the topology-aligned phase instructions
 * AND safe epistemic routing defaults (e.g. holding partial findings in `recheck` for `bottleneck`
 * and `triage` until the choke point or root cause is verified).
 */
export function applyTopologyPreset(flow: GoalWorkflow, topology: GoalTopology): GoalWorkflow {
  const preset = builtInApproaches.find((a) => a.topology === topology) ?? builtInApproaches[0];
  const stopsAtFindings = flow.verified !== 'design' && flow.partial !== 'design';
  let partial = flow.partial;
  if (!stopsAtFindings && flow.partial !== 'pause') {
    partial = topology === 'levers' ? 'design' : 'recheck';
  }
  return {
    ...flow,
    topology,
    partial,
    approach: { name: preset.name, methodology: preset.methodology },
    method: { ...preset.method },
  };
}

export const engineRegimes = ['baseline', 'triage', 'bottleneck', 'levers'] as const;
export type EngineRegime = (typeof engineRegimes)[number];

export const engineRegimeMeta: Record<EngineRegime, { label: string; formula: string; summary: string }> = {
  baseline: {
    label: 'Incomplete baseline',
    formula: 'Signal = ?',
    summary:
      'Separate known signals from assumptions. Check which decisions depend on a more precise baseline.',
  },
  triage: {
    label: 'Root-cause diagnosis',
    formula: 'ΔY < 0 · Rival causes',
    summary:
      'Separating competing causal explanations for a regression, drift or parity gap via discriminating checks.',
  },
  bottleneck: {
    label: 'Serial bottleneck relief',
    formula: 'Y = min(C₁, C₂, …)',
    summary:
      'Targeting the single binding pipeline, funnel, latency or budget choke point that caps total throughput.',
  },
  levers: {
    label: 'Independent lever search',
    formula: 'Y = Σ Xᵢ or Π Xᵢ',
    summary: 'Comparing separable high-ceiling levers across product, rules or distribution.',
  },
};

// Planning context only. It cannot supply citations, readings or a result.
export interface WorkingModel {
  assumption: string;
  scenario?: { basis: string; calculation: string };
  sensitivity: string;
}

export function allowsExperiments(flow: GoalWorkflow) {
  return topologyFor(flow) === 'levers' && flow.partial === 'design';
}

export interface GoalEngineDiagnosis {
  workingModel?: WorkingModel;
  at: string;
  provider?: import('./index.js').ProviderId;
  regime: EngineRegime;
  gear: EpistemicGear;
  summary: string;
  limitingFactor: string;
  ruledOut?: string;
}

export type GoalDecisionKind =
  | 'prioritize'
  | 'target_gate'
  | 'result_recheck'
  | 'regime_discovery'
  | 'route_evaluation'
  | 'action_selection'
  | 'prototype_gate';

export type GoalDecisionVerdict = 'advance' | 'recheck' | 'skip' | 'hold' | 'discover' | 'stop';

export type GoalMoveKind =
  | 'discover'
  | 'investigate'
  | 'suggestion'
  | 'design'
  | 'resume'
  | 'evaluate'
  | 'revise'
  | 'retry'
  | 'replace';

export interface GoalDecisionStep {
  move?: GoalMoveKind;
  findingIds?: string[];
  at: string;
  kind: GoalDecisionKind;
  gear: EpistemicGear;
  verdict: GoalDecisionVerdict;
  subject: string;
  rule: string;
  reason: string;
  problemId?: string;
  actionId?: string;
  resultId?: string;
  detail?: string;
}

export interface GoalMoveOutcome {
  status:
    | 'verified'
    | 'partial'
    | 'disputed'
    | 'inconclusive'
    | 'hold'
    | 'review'
    | 'revision'
    | 'discovered'
    | 'failed'
    | 'skipped';
  detail: string;
  problemId?: string;
  actionId?: string;
  findingId?: string;
  ideas?: string[];
}

// Indexes refer to the immutable options, decisions and events in this run.
// A ranking can be superseded or interrupted before it spends a move.
export interface GoalRanking {
  at: string;
  diagnosis?: GoalEngineDiagnosis;
  stopEffort?: string;
  agent?: { provider: import('./index.js').ProviderId; model?: string; effort?: string };
  options: {
    kind: GoalMoveKind;
    title: string;
    why: string;
    problemId?: string;
    actionId?: string;
    impact?: string;
    effort?: string;
    tradeoff?: string;
  }[];
  selected?: number;
  decisionIndex?: number;
  eventStart: number;
  eventEnd?: number;
  superseded?: boolean;
  finishedAt?: string;
  outcome?: GoalMoveOutcome;
}

export interface GoalCycle {
  // Detailed comparisons are served on demand by the goal graph.
  rankings?: GoalRanking[];
  traceRevision?: number;
  budget?: { limit: number; used: number };
  stoppedBy?: 'target' | 'budget' | 'waiting' | 'agent' | 'owner' | 'changed' | 'error' | 'restart';
  id?: string;
  at: string;
  workflow: GoalWorkflow;
  problemId?: string;
  diagnosis?: GoalEngineDiagnosis;
  decisions?: GoalDecisionStep[];
  events: {
    at: string;
    stage:
      | 'result'
      | 'investigate'
      | 'discover'
      | 'design'
      | 'compare'
      | 'review'
      | 'prototype'
      | 'evaluate'
      | 'pause'
      | 'finish';
    problemId?: string;
    actionId?: string;
    resultId?: string;
    detail: string;
  }[];
}

export function currentFinding(item: ProblemRecord) {
  const pass = currentAnswer(item) ?? pendingPass(item);
  return pass && findingFor(item, pass);
}

export function goalRoute(item: ProblemRecord, workflow: GoalWorkflow, now: number) {
  const pass = currentAnswer(item) ?? pendingPass(item);
  const v = pass?.verification;
  if (v?.assessment?.needs === 'owner' || pass?.loop?.outcome === 'input')
    return { action: 'pause', reason: 'Waiting for owner input' } as const;
  const age = pass ? now - Date.parse(pass.at) : NaN;
  if (!pass || !v || !Number.isFinite(age) || age < 0 || age >= workflow.reuseHours * 3600000)
    return { action: 'recheck', reason: 'Collect current evidence' } as const;
  if (v.verdict === 'contradicted' || v.reconciliation?.status === 'conflict')
    return { action: 'recheck', reason: 'Resolve conflicting evidence' } as const;
  const finding = findingFor(item, pass);
  const verified = finding?.status === 'verified' || premiseVerified(item, pass);
  // A reviewed dead end is useful routing information, never a basis for a build.
  if (
    workflow.discover &&
    (workflow.verified === 'design' || workflow.partial === 'design') &&
    sessionPartial(pass) &&
    v.assessment?.impact === 'unchanged'
  )
    return { action: 'recheck', reason: 'No new evidence for this question', tryAnother: true } as const;
  const partial = sessionPartial(pass) && v.assessment?.impact !== 'unchanged';
  if (!finding || (!verified && !partial) || !actionBasis(item))
    return { action: 'recheck', reason: 'No actionable finding yet' } as const;
  if (verified) return { action: workflow.verified, reason: 'Verified answer' };
  // If a partial sketch/fix explicitly needs a comparative trial rather than another read,
  // or is blocked on an unavailable external source with no new reads possible, avoid an infinite recheck loop.
  if (
    workflow.partial === 'recheck' &&
    workflow.verified === 'design' &&
    (item.kind === 'sketch' || item.kind === 'fix') &&
    v.assessment?.needs === 'comparison'
  ) {
    return { action: 'design', reason: 'Premise narrowed · requires a comparative trial' };
  }
  const topo = topologyFor(workflow);
  const partialReason =
    workflow.partial === 'recheck' && topo === 'bottleneck'
      ? 'Confirm binding constraint before designing'
      : workflow.partial === 'recheck' && topo === 'triage'
        ? 'Falsify rival explanations before designing'
        : 'Partial finding with cited evidence';
  return { action: workflow.partial, reason: partialReason };
}
