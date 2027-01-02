import type {
  ClaimFlow,
  ClaimKind,
  ClaimResolution,
  FlowGateMode,
  Investigator,
  MeasureCriterion,
  MeasureVerdict,
  ObserveSpec,
  PartCheck,
  PartPlan,
  PartQuestion,
  PartTurnKind,
  PartVerdict,
  PivotRecord,
} from '@rodeo/protocol';

// What a finished try produced, and exactly which results (artifacts and findings)
// it was built on.
export interface Output {
  id: string;
  commit: string;
  contract: number;
  from: Record<string, string>;
  by?: Investigator;
  // What the builder or investigator said, for dependents and the owner. Never proof on its own.
  report?: string;
  files?: string[];
  // Changes outside the part's own files. They were left out.
  dropped?: string[];
  measureVerdicts?: MeasureVerdict[];
  candidateCount?: number;
  candidateErrors?: string[];
  proposedResolution?: 'refuted';
  positiveControl?: 'caught' | 'missed';
  reopenIf?: string;
  controlCommands?: { check: string; fault: string };
}

export interface OpenTurn {
  id: string;
  kind: PartTurnKind;
  agent?: Investigator;
  // What the part rested on when the turn started.
  from: Record<string, string>;
  cost: number;
  at: string;
}

// A split on its way to becoming parts. ok is the second agent's opinion.
export interface SplitPlan {
  parts: PartPlan[];
  fits: PartCheck[];
  summary: string;
  reduceMode?: PartPlan['reduceMode'];
  by?: Investigator;
  ok?: boolean;
  findings?: string;
}

export interface Part extends PartPlan {
  kind: ClaimKind;
  parent?: string;
  children: string[];
  // Turns it may use, everything inside it included.
  limit: number;
  // Its own turns only.
  spent: number;
  // Goes up when the promise or a check changes.
  contract: number;
  state: 'open' | 'inside' | 'done' | 'refuted' | 'observing' | 'owner';
  resolution?: ClaimResolution;
  positiveControl?: 'caught' | 'missed';
  reopenIf?: string;
  // Set once a `probeFirst` root has completed its initial epistemic premise probe.
  probed?: boolean;
  // Set once an irreversible `effect` claim has been explicitly approved by the owner.
  effectApproved?: boolean;
  // The state to return to after a question.
  before?: Part['state'];
  // Failed tries since the last split, change or answer.
  fails: number;
  // Checks in a row that could not verify the same try.
  unsure: number;
  // Turns in a row that an agent could not finish, and which agents lost them.
  lost: number;
  lostBy?: Investigator[];
  // Failed joint checks since the last split.
  misfits: number;
  // Splits replaced because their parts did not fit together or a premise stalled.
  replans: number;
  // Autonomous double-loop pivots performed under this node.
  pivots: number;
  pivotReason?: string;
  replan: boolean;
  // The owner has seen a split of this part (or autonomous gate auto-approved).
  approved: boolean;
  notes: string[];
  verdicts: PartVerdict[];
  measureVerdicts?: MeasureVerdict[];
  turn?: OpenTurn;
  plan?: SplitPlan;
  draft?: Output;
  output?: Output;
  // The latest try, passed or not. The next one continues from it.
  last?: Output;
  question?: PartQuestion;
}

export interface Build {
  root: string;
  parts: Map<string, Part>;
  gate: FlowGateMode;
  flow?: ClaimFlow;
  maxDepth?: number;
  outcomeTarget?: string;
  pivots: PivotRecord[];
  lessonsCaptured: string[];
  stopped: boolean;
  accepted?: { commit: string; branch?: string; folder?: string; at: string };
}

export interface Blame {
  part: string;
  // What has to be true of that part from now on.
  text: string;
}

export type PartEvent = { at: string } & (
  | {
      t: 'goal';
      id: string;
      title: string;
      promise: string;
      limit: number;
      flow?: string;
      gate?: FlowGateMode;
      maxDepth?: number;
      checks?: PartCheck[];
      measures?: MeasureCriterion[];
      observe?: ObserveSpec;
      candidates?: number;
      reduceMode?: PartPlan['reduceMode'];
      notes?: string[];
      outcomeTarget?: string;
    }
  | { t: 'start'; part: string; turn: string; kind: PartTurnKind; cost: number; agent?: Investigator }
  | {
      t: 'lost';
      part: string;
      turn: string;
      // wait: the agent or this computer cannot work right now. Waiting is not failing.
      why: 'restart' | 'agent' | 'wait';
      detail?: string;
      refund?: number;
    }
  | {
      t: 'planned';
      part: string;
      turn: string;
      parts: PartPlan[];
      fits: PartCheck[];
      summary: string;
      reduceMode?: PartPlan['reduceMode'];
    }
  | { t: 'reviewed'; part: string; turn: string; pass: boolean; findings: string }
  | { t: 'split'; part: string }
  | {
      t: 'probed';
      part: string;
      turn: string;
      verdict: ClaimResolution;
      output: string;
      commit: string;
      report: string;
      verdicts: PartVerdict[];
      positiveControl?: 'caught' | 'missed';
      selfAuthoredControl?: boolean;
      controlCommands?: { check: string; fault: string };
      reopenIf?: string;
      reframedPromise?: string;
      wrongLessons?: string[];
      refund?: number;
    }
  | { t: 'pivoted'; part: string; reason: string; refutedPartId?: string }
  | {
      t: 'made';
      part: string;
      turn: string;
      output: string;
      commit: string;
      report: string;
      by?: Investigator;
      files?: string[];
      dropped?: string[];
      candidateCount?: number;
      candidateErrors?: string[];
      wrongLessons?: string[];
      measureVerdicts?: MeasureVerdict[];
      refund?: number;
    }
  | {
      t: 'judged';
      part: string;
      turn: string;
      pass: boolean;
      // Nothing failed, but something could not be verified.
      unsure?: boolean;
      verdicts: PartVerdict[];
      measureVerdicts?: MeasureVerdict[];
      resolution?: ClaimResolution;
      positiveControl?: 'caught' | 'missed';
      reopenIf?: string;
      blame?: Blame[];
      refund?: number;
    }
  | { t: 'observe'; part: string; spec: ObserveSpec }
  | {
      t: 'woke';
      part: string;
      evidence?: string;
      observed?: number;
      measurements?: Record<string, number>;
      pass?: boolean;
      expired?: boolean;
    }
  | { t: 'lesson'; text: string }
  | { t: 'topup'; part: string; by: number }
  | {
      t: 'ask';
      part: string;
      question: PartQuestion;
      turn?: string;
      partial?: {
        output: string;
        commit: string;
        by?: Investigator;
        files?: string[];
        dropped?: string[];
      };
    }
  | { t: 'answer'; part: string; note?: string; turns?: number; pass?: boolean }
  | { t: 'change'; part: string; promise?: string; check?: PartCheck }
  | { t: 'stop' }
  | { t: 'continue' }
  | { t: 'accept'; commit: string; branch?: string; folder?: string }
);

// An event before the record stamps its time.
export type NewEvent = PartEvent extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never;

export interface PartRules {
  // Failed tries before a part is split, pivoted, or before the owner is asked.
  tries: number;
  // How many levels a goal may be split into.
  depth: number;
  // Share of a part's turns kept for joining and checking.
  keep: number;
}

export const partRules: PartRules = { tries: 3, depth: 1, keep: 0.25 };
