import type { GoalGraph, Problem, Finding, Action, Decision } from './goalGraph.js';
import { parseMeasuredValue, stripAnsi } from './goalMetrics.js';
export { parseMeasuredValue, stripAnsi };
import type { GoalPartsView, GoalPartView, PartCheck, PartPlan } from './goalParts.js';
import type { Pipeline } from './pipeline.js';

// RIP-0021 · Unified Claim Graph and Declarative Flow Policy.
// Beliefs (findings), deliverables (artifacts), and external/post-release steps (effects)
// share one recursive DAG node primitive (`Claim`) governed reactively by `FlowPolicy`.

export const claimKinds = ['finding', 'artifact', 'effect'] as const;
export type ClaimKind = (typeof claimKinds)[number];

export const claimResolutions = ['verified', 'refuted', 'reframed', 'inconclusive'] as const;
export type ClaimResolution = (typeof claimResolutions)[number];

export const flowGateModes = ['autonomous', 'pause_on_plan'] as const;
export type FlowGateMode = (typeof flowGateModes)[number];

export interface PositiveControl {
  /**
   * Command run in a disposable workspace snapshot to inject a synthetic fault or load
   * a known-bad holdout fixture. A check claiming `refuted` ("not-real") must FAIL on
   * this positive control and PASS on baseline; otherwise Rodeo downgrades to `inconclusive`.
   */
  faultCommand: string;
  description?: string;
}

export interface MeasureCriterion {
  id: string;
  metric: string;
  /** Offline command whose stdout prints `{"value": <number>}` or a trailing number. */
  command: string;
  baseline?: number;
  direction: 'higher' | 'lower';
  /** Absolute threshold required to pass (e.g., <= 300s or >= 0.67). */
  target?: number;
  /** Minimum signed improvement over baseline (e.g., +0.15 for higher, -0.30 for lower). */
  minDelta?: number;
  /** Breaking a guardrail blocks promotion regardless of primary metric gains. */
  guardrail?: boolean;
}

export interface MeasureVerdict {
  measure: string;
  metric: string;
  observed?: number;
  baseline?: number;
  delta?: number;
  status: 'pass' | 'fail' | 'unknown';
  guardrail?: boolean;
  evidence: string;
}

export interface ObserveSpec {
  source: 'command' | 'routine' | 'reading';
  description: string;
  /** ISO timestamp when Rodeo wakes this claim from `observing` (0 seats held while parked). */
  untilAt?: string;
  /** Optional verification command executed upon wakeup. */
  command?: string;
}

export interface FlowPolicy {
  gate: FlowGateMode;
  /** Run an epistemic premise/rival probe before decomposing into build claims when no failing check is given. */
  probeFirst?: boolean;
  /** Try `direct` + cross-vendor `verify` whole first; expand into child claims only if direct fails or requests a split. */
  elastic?: boolean;
  /** Default parallel candidate count (`fanout`) per build/optimization claim. */
  candidates?: number;
  /** Default reduction mode when combining child claims or candidates. */
  reduceMode?: 'compose' | 'integrate' | 'select';
  /** Ask the blind verifier to actively hunt for near-miss passes (checks pass while intent fails). */
  nearMissChallenge?: boolean;
  /** Require a passing positive control before accepting any `refuted` ("not-real") closure. */
  requirePositiveControl?: boolean;
  /** Maximum autonomous double-loop frame pivots allowed before asking the owner. */
  maxPivots: number;
}

export interface ClaimFlow extends FlowPolicy {
  version: 1;
  key: string;
  name: string;
  summary: string;
}

export interface ClaimFlowRef {
  id: string;
  key: string;
  name: string;
  gate: FlowGateMode;
}

export interface PivotRecord {
  at: string;
  part: string;
  fromPromise: string;
  toPromise: string;
  reason: string;
  refutedPartId?: string;
}

export interface FlowTrackRecord {
  projectId: string;
  flowKey: string;
  flowHash: string;
  runs: number;
  verified: number;
  refuted: number;
  pivots: number;
  meanTurns: number;
  interventions?: number;
  meanInterventions?: number;
  updatedAt: string;
}

export const claimFlows: readonly ClaimFlow[] = [
  {
    version: 1,
    key: 'autonomous-solve',
    name: 'Autonomous Deep Solve',
    summary:
      'Tests whether the premise is real across rival lenses (with positive-control proof), auto-advances reviewed splits, pivots when stalled, and interrupts only at hard boundaries.',
    gate: 'autonomous',
    probeFirst: true,
    elastic: false,
    nearMissChallenge: true,
    requirePositiveControl: true,
    maxPivots: 2,
  },
  {
    version: 1,
    key: 'direct-verify',
    name: 'Direct & Verify',
    summary:
      'Elastic base case: tries the claim whole with one agent and an independent cross-vendor check; decomposes into sub-claims only if direct execution fails.',
    gate: 'autonomous',
    probeFirst: false,
    elastic: true,
    nearMissChallenge: false,
    requirePositiveControl: true,
    maxPivots: 1,
  },
  {
    version: 1,
    key: 'compete-select',
    name: 'Compete & Judge',
    summary:
      'Runs isolated parallel candidates across distinct vendors/lenses, grades checks and baseline metrics with near-miss challenges, and selects the winner autonomously.',
    gate: 'autonomous',
    probeFirst: false,
    elastic: true,
    candidates: 2,
    reduceMode: 'select',
    nearMissChallenge: true,
    requirePositiveControl: true,
    maxPivots: 1,
  },
  {
    version: 1,
    key: 'cherny-flow',
    name: 'Delegate & Challenge',
    summary:
      'Auto-decomposes into checked sub-claims, enforces adversarial near-miss verification, and rotates failed turns across vendors with fresh context.',
    gate: 'autonomous',
    probeFirst: false,
    elastic: false,
    nearMissChallenge: true,
    requirePositiveControl: true,
    maxPivots: 2,
  },
  {
    version: 1,
    key: 'hill-climb',
    name: 'Metric Hill-Climb',
    summary:
      'Optimizes scalar targets against a frozen baseline while enforcing must-pass guardrails across parallel candidate mutations.',
    gate: 'autonomous',
    probeFirst: false,
    elastic: true,
    candidates: 2,
    reduceMode: 'select',
    nearMissChallenge: true,
    requirePositiveControl: true,
    maxPivots: 2,
  },
  {
    version: 1,
    key: 'supervised-parts',
    name: 'Supervised Split',
    summary:
      'Divides work into parts and pauses once so you can inspect or edit the initial split before agents start building.',
    gate: 'pause_on_plan',
    probeFirst: false,
    elastic: false,
    nearMissChallenge: false,
    requirePositiveControl: true,
    maxPivots: 2,
  },
];

export const defaultClaimFlowKey = 'autonomous-solve';

export function claimFlowFor(key?: string): ClaimFlow | undefined {
  if (!key) return claimFlows[0];
  return claimFlows.find((f) => f.key === key);
}

/**
 * Recommend the best starting ClaimFlow from a Goal's declared metrics, probe command, and check command.
 * - Executable local `metricProbeCommand` -> `hill-climb`.
 * - Deterministic `checkCommand` already supplied -> `direct-verify` (single-agent elastic base case).
 * - Unprobed outcomes -> `autonomous-solve` so premises and levers are investigated before building.
 */
export function recommendClaimFlow(
  goal?: Partial<{
    metricLabel: string;
    baselineValue: string;
    targetValue: string;
    metricProbeCommand: string;
    checkCommand: string;
  }>
): ClaimFlow {
  if (goal?.metricProbeCommand?.trim()) {
    return claimFlowFor('hill-climb')!;
  }
  if (goal?.checkCommand?.trim()) {
    return claimFlowFor('direct-verify')!;
  }
  return claimFlowFor(defaultClaimFlowKey)!;
}

/** Deterministic FNV-1a / portable hex fingerprint usable in both browser and Node without node:crypto. */
export function claimFlowHash(flow: ClaimFlow): string {
  const canonical = JSON.stringify({
    version: flow.version,
    key: flow.key,
    gate: flow.gate,
    probeFirst: !!flow.probeFirst,
    elastic: !!flow.elastic,
    candidates: flow.candidates ?? 1,
    reduceMode: flow.reduceMode ?? 'compose',
    nearMissChallenge: !!flow.nearMissChallenge,
    requirePositiveControl: flow.requirePositiveControl !== false,
    maxPivots: flow.maxPivots,
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function claimFlowRef(flow: ClaimFlow): ClaimFlowRef {
  return { id: claimFlowHash(flow), key: flow.key, name: flow.name, gate: flow.gate };
}

// eslint-disable-next-line no-control-regex
/** Pure Pareto & guardrail evaluator for scalar MeasureCriterion readings. */
export function evaluateMeasure(
  criterion: MeasureCriterion,
  output: string,
  exitCode: number | null,
  setupFailed = false
): MeasureVerdict {
  const base = {
    measure: criterion.id,
    metric: criterion.metric,
    baseline: criterion.baseline,
    guardrail: criterion.guardrail,
  };
  if (setupFailed || exitCode === null || exitCode !== 0) {
    return {
      ...base,
      status: setupFailed || exitCode === null ? 'unknown' : 'fail',
      evidence: (output.trim() || `Measurement command exited with ${exitCode ?? 'no status'}.`).slice(-1200),
    };
  }
  const observed = parseMeasuredValue(output);
  if (observed === undefined) {
    return {
      ...base,
      status: 'unknown',
      evidence: `Could not parse numeric reading for ${criterion.metric} from output: ${output.trim().slice(0, 300)}`,
    };
  }
  const delta =
    criterion.baseline !== undefined ? Number((observed - criterion.baseline).toPrecision(10)) : undefined;

  let meetsTarget = true;
  const reasons: string[] = [`Observed ${criterion.metric} = ${observed}`];
  if (delta !== undefined) {
    reasons.push(`baseline = ${criterion.baseline} (delta ${delta >= 0 ? '+' : ''}${delta})`);
  }

  if (criterion.target !== undefined) {
    const ok = criterion.direction === 'higher' ? observed >= criterion.target : observed <= criterion.target;
    if (!ok) {
      meetsTarget = false;
      reasons.push(`missed target ${criterion.direction === 'higher' ? '≥' : '≤'} ${criterion.target}`);
    }
  }
  if (criterion.minDelta !== undefined) {
    if (delta === undefined) {
      reasons.push(
        `missing baseline required to verify delta ${criterion.direction === 'higher' ? '≥' : '≤'} ${criterion.minDelta >= 0 ? '+' : ''}${criterion.minDelta}`
      );
      return {
        ...base,
        observed,
        status: meetsTarget ? 'unknown' : 'fail',
        evidence: reasons.join(' · '),
      };
    }
    const ok = criterion.direction === 'higher' ? delta >= criterion.minDelta : delta <= criterion.minDelta;
    if (!ok) {
      meetsTarget = false;
      reasons.push(
        `missed delta ${criterion.direction === 'higher' ? '≥' : '≤'} ${criterion.minDelta >= 0 ? '+' : ''}${criterion.minDelta}`
      );
    }
  }

  return {
    ...base,
    observed,
    delta,
    status: meetsTarget ? 'pass' : 'fail',
    evidence: reasons.join(' · '),
  };
}

/** Rank candidate measure readings: all guardrails & targets must pass; higher normalized improvement wins. */
export function scoreCandidateMeasures(
  criteria: readonly MeasureCriterion[],
  verdicts: readonly MeasureVerdict[]
): { eligible: boolean; score: number } {
  if (!criteria.length) return { eligible: true, score: 0 };
  let score = 0;
  for (const c of criteria) {
    const v = verdicts.find((item) => item.measure === c.id);
    if (!v || v.status !== 'pass') return { eligible: false, score: -Infinity };
    if (c.guardrail) continue;
    if (v.observed !== undefined) {
      const ref = v.baseline ?? c.target ?? 0;
      const gain = c.direction === 'higher' ? v.observed - ref : ref - v.observed;
      score += gain;
    }
  }
  return { eligible: true, score };
}

function pathsOverlap(a: string, b: string): boolean {
  const left = a.toLowerCase().replace(/\/+$/, '');
  const right = b.toLowerCase().replace(/\/+$/, '');
  return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
}

/**
 * Compiles a legacy Pipeline (`compare`, `split_integrate`, `sequential`, `dynamic`)
 * onto a declarative ClaimFlow + initial checks/parts for container-isolated execution.
 */
export function compilePipelineToClaim(
  pipeline: Pick<Pipeline, 'title' | 'objective' | 'pattern' | 'criteria' | 'checkCommands' | 'stages'>
): {
  flow: ClaimFlow;
  promise: string;
  checks: PartCheck[];
  parts?: PartPlan[];
  fits?: PartCheck[];
  reduceMode?: 'compose' | 'integrate';
} {
  const checks: PartCheck[] = [
    ...pipeline.checkCommands.map((cmd, idx) => ({
      id: `pipe-cmd-${idx + 1}`,
      text: `Passes check command: ${cmd}`,
      command: cmd,
    })),
    ...pipeline.criteria.map((text, idx) => ({
      id: `pipe-crit-${idx + 1}`,
      text,
    })),
  ];

  if (pipeline.pattern === 'compare') {
    const contenders = Math.max(2, Math.min(3, pipeline.stages[0]?.tasks.length ?? 2));
    const base = claimFlowFor('compete-select')!;
    return {
      flow: { ...base, candidates: contenders },
      promise: pipeline.objective,
      checks,
    };
  }

  if (pipeline.pattern === 'sequential') {
    return {
      flow: claimFlowFor('direct-verify')!,
      promise: pipeline.objective,
      checks,
    };
  }

  // split_integrate / dynamic / custom -> autonomous divide (or integrate if paths overlap)
  const workStage = pipeline.stages.find((s) => s.kind === 'work' && s.workspacePolicy === 'isolated_worktrees');
  const scopedTasks = workStage?.tasks.filter((t) => t.allowedPaths?.length) ?? [];
  const parts: PartPlan[] | undefined =
    scopedTasks.length >= 2
      ? scopedTasks.map((t, idx) => {
          const cleanPaths = [
            ...new Set(
              t.allowedPaths!
                .map((p) => p.replace(/^(?:\.\/)+/, '').replace(/\/\*\*$/, '').replace(/\/\*$/, '').replace(/\/+$/, ''))
                .filter((p) => p.length > 0 && p !== '.' && !/[*?]/.test(p))
            ),
          ];
          return {
            id: `workstream-${idx + 1}`,
            title: (t.label || `Workstream ${idx + 1}`).slice(0, 60),
            kind: 'artifact' as const,
            promise: t.instruction || pipeline.objective,
            needs: [],
            paths: cleanPaths,
            checks: [{ id: 'promise', text: 'It delivers what it promises.' }],
          };
        })
      : undefined;

  const validParts = parts?.every((p) => p.paths.length > 0) ? parts : undefined;
  let hasOverlap = false;
  if (validParts) {
    for (let i = 0; i < validParts.length && !hasOverlap; i++) {
      for (let j = i + 1; j < validParts.length && !hasOverlap; j++) {
        hasOverlap = validParts[i].paths.some((pa) => validParts[j].paths.some((pb) => pathsOverlap(pa, pb)));
      }
    }
  }
  const reduceMode: 'compose' | 'integrate' | undefined = validParts
    ? hasOverlap
      ? 'integrate'
      : 'compose'
    : undefined;
  const between = validParts?.map((p) => p.id);
  const fits: PartCheck[] | undefined = validParts
    ? checks.length
      ? checks.map((c, idx) => ({ ...c, id: `pipe-fit-${idx + 1}`, between }))
      : [
          {
            id: 'pipe-fit-1',
            text: 'All parallel workstreams integrate cleanly and satisfy the objective.',
            between,
          },
        ]
    : undefined;
  const baseFlow = claimFlowFor('cherny-flow')!;

  return {
    flow: reduceMode ? { ...baseFlow, reduceMode } : baseFlow,
    promise: pipeline.objective,
    checks,
    parts: validParts,
    fits,
    reduceMode,
  };
}

/**
 * Strangler-fig read projection: projects a unified Claim DAG (`GoalPartsView`)
 * onto the legacy `GoalGraph` shape (`problems`, `findings`, `actions`, `decisions`)
 * so existing Evidence Graph views can inspect autonomous Claim runs cleanly.
 */
export function projectClaimsToGoalGraph(goalId: string, projectId: string, view: GoalPartsView): GoalGraph {
  const allNodes: GoalPartView[] = [view.whole, ...view.parts];
  const findingNodes = allNodes.filter((n) => n.kind === 'finding' || n.resolution === 'refuted');
  const artifactNodes = view.parts.filter((n) => (n.kind ?? 'artifact') === 'artifact' && n.resolution !== 'refuted');

  const problems: Problem[] = findingNodes.map((node) => ({
    id: node.id,
    projectId,
    goalId,
    title: node.title,
    kind: 'diagnose',
    dropReason: node.resolution === 'refuted' ? `Refuted with proof${node.reopenIf ? ` (reopen if: ${node.reopenIf})` : ''}` : undefined,
    investigationIds: [`${node.id}/claim`],
  }));

  const findings: Finding[] = findingNodes
    .filter((node) => node.state === 'done' || node.state === 'refuted' || node.verdicts.length > 0)
    .map((node) => ({
      id: `${node.id}/finding`,
      problemId: node.id,
      investigationId: `${node.id}/claim`,
      passId: 'claim',
      observedAt: view.finishedAt ?? view.startedAt,
      answer: node.report || node.promise,
      status:
        node.resolution === 'verified' || node.resolution === 'refuted'
          ? 'verified'
          : node.resolution === 'inconclusive'
            ? 'inconclusive'
            : 'partial',
      verdict:
        node.resolution === 'refuted'
          ? ('contradicted' as const)
          : node.state === 'done'
            ? ('supported' as const)
            : ('inconclusive' as const),
      limitations: node.reopenIf ? [`Reopen if: ${node.reopenIf}`] : [],
      evidence: node.verdicts.map((v) => ({
        id: v.check,
        label: v.evidence.slice(0, 160) || v.check,
        kind: v.by === 'rodeo' ? ('observation' as const) : ('report' as const),
      })),
    }));

  const actions: Action[] = artifactNodes.map((node) => ({
    id: node.id,
    projectId,
    goalId,
    title: node.title,
    origin: {
      problemId: node.needs[0] ?? view.whole.id,
      passId: 'claim',
      title: node.promise.slice(0, 120),
      checkedAt: view.finishedAt ?? view.startedAt,
      verified: node.state === 'done',
    },
    plans: [
      {
        id: `${node.id}-plan`,
        findingIds: node.needs.filter((id) => findingNodes.some((f) => f.id === id)).map((id) => `${id}/finding`),
        executionPlanIds: [node.id],
      },
    ],
  }));

  const decisions: Decision[] = (view.pivots ?? []).map((pivot, idx) => ({
    id: `pivot-${idx + 1}`,
    at: pivot.at,
    cycleAt: view.startedAt,
    approachId: view.flow?.id ?? 'autonomous-solve',
    kind: 'route_evaluation',
    gear: 'eliminate',
    verdict: 'recheck',
    subject: pivot.part,
    rule: 'Autonomous double-loop pivot',
    reason: pivot.reason,
    detail: `${pivot.fromPromise} → ${pivot.toPromise}`,
    findingIds: pivot.refutedPartId ? [`${pivot.refutedPartId}/finding`] : [],
  }));

  return {
    goalId,
    problems,
    investigations: findingNodes.map((node) => ({
      id: `${node.id}/claim`,
      problemId: node.id,
      startedAt: view.startedAt,
      lastCheckedAt: view.finishedAt ?? view.startedAt,
      status: 'ready',
      passIds: ['claim'],
      findingIds: findings.filter((f) => f.problemId === node.id).map((f) => f.id),
    })),
    findings,
    actions,
    results: [],
    approaches: [],
    decisions,
  };
}
