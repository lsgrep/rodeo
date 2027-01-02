import type {
  ClaimFlowRef,
  ClaimKind,
  ClaimResolution,
  FlowGateMode,
  FlowTrackRecord,
  MeasureCriterion,
  MeasureVerdict,
  ObserveSpec,
  PivotRecord,
  PositiveControl,
} from './claims.js';
import type { Investigator } from './investigation.js';
import { leadingSignal, type WorkSignal } from './index.js';
export { leadingSignal, type WorkSignal };

// A goal is built as a recursive Claim DAG (RIP-0020 & RIP-0021).
// Constructive deliverables (`artifact`), epistemic hypotheses (`finding`),
// and external/post-release steps (`effect`) share one event-sourced graph.
export const defaultPartsLimit = 60;
export const maxPartsLimit = 1000;

// split: divide the work. review: a second agent reads that split.
// probe: test whether a premise/claim is real across rival lenses + positive control.
// work: build one claim (or parallel fanout candidates).
// join: Rodeo puts disjoint finished parts together.
// integrate: an agent merges overlapping sibling artifacts before joint checks.
// check: judge a result (commands, scalar measures/guardrails, cross-vendor review).
export type PartTurnKind = 'split' | 'review' | 'probe' | 'work' | 'join' | 'integrate' | 'check';

export interface PartCheck {
  id: string;
  text: string;
  // Rodeo runs this itself. Without a command, an agent that did not build the part judges the check.
  command?: string;
  // Optional positive control required before a claim can settle as `refuted` ("not-real").
  positiveControl?: PositiveControl;
  // Found where parts join, discovered by an epistemic probe, or asked for by the owner.
  source?: 'joint' | 'owner' | 'probe';
  // The parts that have to agree, for a check on how they fit together.
  between?: string[];
}

export interface PartVerdict {
  check: string;
  status: 'pass' | 'fail' | 'unknown';
  evidence: string;
  by: Investigator | 'rodeo' | 'owner';
}

export interface PartPlan {
  id: string;
  title: string;
  kind?: ClaimKind;
  promise: string;
  needs: string[];
  // Files and folders this part may change (`[]` allowed for `finding` and `effect` claims).
  paths: string[];
  checks: PartCheck[];
  // Optional quantitative optimization metrics and guardrails.
  measures?: MeasureCriterion[];
  // Optional world-time observation window (0 seats held while parked).
  observe?: ObserveSpec;
  // Parallel candidate fanout count (`compete` / `hill-climb`) on this node.
  candidates?: number;
  // How child outputs combine (`compose` zero-agent disjoint merge vs. `integrate` seated merge).
  reduceMode?: 'compose' | 'integrate' | 'select';
}

export interface PartQuestion {
  // plan: approve the parts. limit: out of turns. stuck: keeps failing its checks.
  // unsure: nobody could verify it (taste/value tie). lost: agents could not run.
  // fit: the parts do not fit after two plans. effect: irreversible external action gate.
  // agent: the agent needs a non-empirical owner decision.
  kind: 'plan' | 'limit' | 'stuck' | 'unsure' | 'lost' | 'fit' | 'effect' | 'agent';
  text: string;
  detail?: string;
  options?: string[];
}

export type PartState =
  | 'waiting' // for something it needs
  | 'ready' // could start now
  | 'working'
  | 'checking'
  | 'observing' // parked waiting on external/post-release signal (0 seats held)
  | 'again' // something it rests on changed, so it will be checked again
  | 'broken' // did not fit the parts around it
  | 'done' // verified
  | 'refuted' // disproved with positive-control proof (first-class negative knowledge)
  | 'pruned' // skipped because an upstream hypothesis it needed was refuted
  | 'owner';

export interface PartEntry {
  at: string;
  text: string;
  detail?: string;
  tone?: 'good' | 'bad' | 'you';
}

export interface GoalPartView extends PartPlan {
  state: PartState;
  resolution?: ClaimResolution;
  positiveControl?: 'caught' | 'missed';
  reopenIf?: string;
  // It passed alone, did not fit the parts around it and is not finished again yet.
  misfit?: boolean;
  usedBy: string[];
  turnsUsed: number;
  tries: number;
  verdicts: PartVerdict[];
  measureVerdicts?: MeasureVerdict[];
  candidateCount?: number;
  turn?: {
    id: string;
    kind: PartTurnKind;
    agent?: Investigator;
    // Whose work this turn is judging.
    of?: Investigator;
    startedAt: string;
    headline?: string;
  };
  // There is a result to look at, whether it passed or not.
  built: boolean;
  builtBy?: Investigator;
  // Only its own vendor checked it.
  sameVendor?: boolean;
  report?: string;
  files?: string[];
  question?: PartQuestion;
  // Finished parts that would be checked again if this one changed.
  affects: string[];
  history: PartEntry[];
  // Recursive sub-claims when a child claim itself decomposed (depth > 1).
  children?: GoalPartView[];
  childRows?: string[][];
}

export interface ClaimRunSummary {
  id: string;
  flowKey?: string;
  flowName?: string;
  status: 'accepted' | 'refuted' | 'stopped' | 'failed';
  promise: string;
  summary: string;
  branch?: string;
  folder?: string;
  commit?: string;
  turnsUsed: number;
  startedAt: string;
  finishedAt: string;
}

export interface GoalPartsDiff {
  baseCommit: string;
  headCommit: string;
  stat: string;
  files: { path: string; status: string }[];
  patch: string;
  truncated?: boolean;
}

export type GoalPartsStatus =
  | 'planning'
  | 'plan' // the owner is looking at the first set of parts (pause_on_plan mode)
  | 'building'
  | 'observing' // parked waiting on world-time observation window
  | 'stopped'
  | 'ready' // finished and waiting for the owner to accept it
  | 'refuted' // root problem proved not-real with positive-control evidence
  | 'accepted';

export interface GoalPartsSummary {
  status: GoalPartsStatus;
  done: number;
  total: number;
  working: number;
  used: number;
  limit: number;
  // Decisions waiting for the owner, including the plan and the final result.
  asks: number;
  // Goes up with everything that happens, so a page knows when to load the rest.
  revision: number;
  flowName?: string;
  branch?: string;
  // Compact node summaries for Cmd+K workspace search without loading full event history.
  items?: { id: string; title: string; kind?: ClaimKind; state: PartState }[];
}

// What each running turn is doing right now, by turn.
export type GoalPartsLive = Record<string, string>;

export interface GoalPartsView extends GoalPartsSummary {
  goalId: string;
  runId?: string;
  archived?: boolean;
  promise: string;
  flow?: ClaimFlowRef;
  pivots?: PivotRecord[];
  lessonsCaptured?: string[];
  trackRecords?: FlowTrackRecord[];
  pastRuns?: ClaimRunSummary[];
  // The goal itself. Its checks are about how the parts fit together.
  whole: GoalPartView;
  // Rows from the bottom up. A part sits above everything it needs.
  rows: string[][];
  parts: GoalPartView[];
  // A split that has not been approved yet.
  plan?: { parts: PartPlan[]; rows: string[][]; fits: PartCheck[]; summary: string; objections?: string };
  // Agents that cannot take a turn right now, and why.
  resting: { agent: Investigator; reason: string; until: string }[];
  // Where the result goes: a branch in the project, or a folder without one.
  delivers: 'branch' | 'folder';
  result?: { branch?: string; folder?: string; commit: string };
  startedAt: string;
  finishedAt?: string;
}

export type GoalPartsCommand =
  | {
      action: 'build';
      promise: string;
      limit: number;
      flow?: string;
      gate?: FlowGateMode;
      maxDepth?: number;
      checks?: PartCheck[];
      measures?: MeasureCriterion[];
      observe?: ObserveSpec;
      pipelineId?: string;
    }
  | { action: 'approve'; revision?: number }
  | { action: 'replan'; note: string; revision?: number }
  | { action: 'stop' }
  | { action: 'continue' }
  | {
      action: 'answer';
      part: string;
      note?: string;
      turns?: number;
      pass?: boolean;
      revision?: number;
      expectedKind?: PartQuestion['kind'];
    }
  | { action: 'change'; part: string; promise?: string; check?: string }
  | { action: 'observe'; part: string; observed?: number; pass?: boolean; evidence: string }
  | { action: 'accept' }
  // Archive a settled (accepted or refuted) run into Goal history so a fresh cycle can start.
  | { action: 'archive' }
  // Forget the parts and go back to working the goal as before.
  | { action: 'remove' };
