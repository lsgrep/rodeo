import type { AgentOptions, ProviderId } from './index.js';

export type PipelinePattern = 'dynamic' | 'compare' | 'split_integrate' | 'sequential' | 'custom';
export type StageWorkspacePolicy =
  | 'readonly'
  | 'isolated_worktrees'
  | 'shared_worktree'
  | 'integration_worktree';
export type StageVisibilityPolicy = 'blinded' | 'upstream' | 'blinded_anonymized';
export type StageGateMode = 'auto' | 'pause_before' | 'pause_after';
export type PipelineStageKind = 'work' | 'verify' | 'judge' | 'integrate' | 'synthesize';
export type PipelineTaskProvider = ProviderId | 'deferred';

export type PipelineStatus =
  | 'draft'
  | 'running'
  | 'paused_at_gate'
  | 'awaiting_pick'
  | 'completed'
  | 'error'
  | 'closed';

export type PipelineStageStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'skipped';

export type PipelineTaskStatus =
  | 'draft'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface ApproachCard {
  summary: string;
  mechanism: string;
  tradeoffs: string;
  filesChanged: string[];
}

export interface PipelineCheckResult {
  command: string;
  status: 'pass' | 'fail' | 'unknown';
  exitCode: number | null;
  durationMs: number;
  output: string;
}

export interface PipelineJudgmentScore {
  taskId: string;
  candidateLabel: string;
  verdicts: ('pass' | 'partial' | 'fail')[];
  rank: number;
  strengths: string;
  weaknesses: string;
}

export type PipelineRecommendation =
  | { action: 'promote'; taskId: string }
  | { action: 'synthesize'; plan: string; sourceTaskIds: string[] }
  | { action: 'tie'; summary: string }
  | { action: 'request_changes'; taskId?: string; requiredChanges: string[] };

export interface PipelineJudgment {
  judgeProvider: ProviderId;
  mode?: 'comparison' | 'audit';
  verdict?: 'approve' | 'request_changes' | 'promote' | 'synthesize' | 'tie';
  headline?: string;
  blindMap: Record<string, string>;
  comparisonSummary: string;
  scores: PipelineJudgmentScore[];
  recommendation: PipelineRecommendation;
  rationale: string;
  judgedAt: string;
}

export interface PipelineTask {
  id: string;
  label: string;
  provider?: PipelineTaskProvider;
  agentOptions?: AgentOptions;
  instruction: string;
  inputTaskIds?: string[];
  allowedPaths?: string[];
  status: PipelineTaskStatus;
  repairedCount?: number;
  repairNote?: string;
  sessionId?: string;
  worktreePath?: string;
  branchName?: string;
  baseCommitOverride?: string;
  diffStat?: string;
  evidenceId?: string;
  resultExcerpt?: string;
  approachCard?: ApproachCard;
  checks?: PipelineCheckResult[];
  scopeViolations?: string[];
  judgment?: PipelineJudgment;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface PipelineStage {
  id: string;
  title: string;
  kind: PipelineStageKind;
  workspacePolicy: StageWorkspacePolicy;
  visibility: StageVisibilityPolicy;
  gate: StageGateMode;
  continueRule: 'all_succeeded' | 'min_two_settled';
  /**
   * When true, Rodeo dynamically synthesizes or refines the downstream pending stages
   * using this stage's actual findings/artifacts right after this stage completes.
   */
  dynamicExpand?: boolean;
  dynamicPolicy?: 'auto_run' | 'pause_for_approval';
  /**
   * When true on a worktree stage, failed verification checks trigger a bounded self-repair turn.
   */
  autoRepairOnCheckFail?: boolean;
  /**
   * When true, worktrees in this stage branch from the single upstream stage's committed tree
   * (e.g. after Stage 1 freezes shared protocol/interface types).
   */
  branchFromUpstream?: boolean;
  dynamicAdaptationNote?: string;
  status: PipelineStageStatus;
  tasks: PipelineTask[];
}

export interface PipelinePlanSnapshot {
  revision: number;
  note: string;
  createdAt: string;
  pattern: PipelinePattern;
  strategySummary?: string;
  objective: string;
  criteria: string[];
  checkCommands: string[];
  stages: PipelineStage[];
}

export interface Pipeline {
  id: string;
  projectId: string;
  approvalInboxId?: string;
  title: string;
  objective: string;
  criteria: string[];
  checkCommands: string[];
  availableChecks?: string[];
  pattern: PipelinePattern;
  strategySummary?: string;
  planRationale?: string;
  plannerSource?: 'ai' | 'heuristic';
  planRevision: number;
  planHistory?: PipelinePlanSnapshot[];
  repoPath: string;
  baseBranch: string;
  baseCommit?: string;
  status: PipelineStatus;
  activeStageId?: string;
  promotedTaskId?: string;
  promotedWorktreePath?: string;
  promotedBranchName?: string;
  imagePaths?: string[];
  stages: PipelineStage[];
  createdAt: string;
  updatedAt: string;
}

export interface PipelinePlanPatch {
  title?: string;
  objective?: string;
  pattern?: PipelinePattern;
  strategySummary?: string;
  criteria?: string[];
  checkCommands?: string[];
  stages?: PipelineStage[];
  note?: string;
}

export interface IntakeRouteSuggestion {
  route: 'solo' | 'pipeline';
  title: string;
  reasoning: string;
  solo?: {
    provider: ProviderId;
    useWorktree: boolean;
  };
  pipeline?: {
    pattern: PipelinePattern;
    strategySummary: string;
    criteria: string[];
    checkCommands?: string[];
    stages: PipelineStage[];
  };
}

const PROVIDER_DISPLAY: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
};

const ALL_PROVIDERS: ProviderId[] = ['claude', 'codex', 'agy'];

export function defaultCriteriaForObjective(
  _objective: string,
  workspacePolicy: StageWorkspacePolicy
): string[] {
  const base = [
    'Directly satisfies the stated objective and addresses key edge cases.',
    'Clear, idiomatic structure with clean boundaries and explicit tradeoffs.',
  ];
  if (workspacePolicy === 'readonly') {
    base.push('Concrete recommendations, failure modes, and actionable next steps.');
  } else {
    base.push('Passes repository verification checks cleanly without regressions.');
  }
  return base;
}

/**
 * Synthesizes a dynamic, context-aware Pipeline topology (used both as a zero-latency fallback
 * when no planner CLI is available and as a starting structure for explicit topologies).
 */
export function buildPipelinePreset(params: {
  idPrefix?: string;
  pattern: PipelinePattern;
  objective: string;
  repoModules?: string[];
  criteria?: string[];
  contenders?: ProviderId[];
  workspacePolicy?: 'readonly' | 'isolated_worktrees';
  judgeProvider?: PipelineTaskProvider;
  wantsDynamicDiscoveryFirst?: boolean;
  wantsDirectSynthesis?: boolean;
}): { strategySummary: string; criteria: string[]; stages: PipelineStage[] } {
  const pfx = params.idPrefix || 'stg';
  const wsPolicy = params.workspacePolicy ?? 'isolated_worktrees';
  const criteria =
    params.criteria && params.criteria.length > 0
      ? params.criteria
      : defaultCriteriaForObjective(params.objective, wsPolicy);

  if (params.pattern === 'split_integrate' || params.pattern === 'dynamic') {
    const modules = (params.repoModules || []).slice(0, 4);
    if (params.wantsDynamicDiscoveryFirst) {
      const s1 = `${pfx}-s1`;
      const s2 = `${pfx}-s2`;
      const s3 = `${pfx}-s3`;
      return {
        strategySummary: 'Discovery & Contract → Dynamic Parallel Worktrees → Integration & Verify',
        criteria,
        stages: [
          {
            id: s1,
            title: '1. Map Architecture & Decompose Workstreams',
            kind: 'work',
            workspacePolicy: 'readonly',
            visibility: 'blinded',
            gate: 'auto',
            continueRule: 'all_succeeded',
            dynamicExpand: true,
            dynamicPolicy: 'pause_for_approval',
            status: 'pending',
            tasks: [
              {
                id: `${s1}-t1`,
                label: 'Lead Architect (Claude)',
                provider: 'claude',
                instruction: `Inspect the repository structure${
                  modules.length ? ` (${modules.join(', ')})` : ''
                }, freeze shared types/interfaces, and identify concrete parallelizable workstreams with disjoint file paths for "${params.objective.slice(0, 180)}".`,
                status: 'draft',
              },
            ],
          },
          {
            id: s2,
            title: '2. Parallel Scoped Implementation (Dynamically Refined)',
            kind: 'work',
            workspacePolicy: 'isolated_worktrees',
            visibility: 'upstream',
            gate: 'auto',
            continueRule: 'all_succeeded',
            autoRepairOnCheckFail: true,
            status: 'pending',
            tasks:
              modules.length >= 2
                ? modules.slice(0, 3).map((mod, idx) => {
                    const prov = ALL_PROVIDERS[idx % ALL_PROVIDERS.length];
                    return {
                      id: `${s2}-t${idx + 1}`,
                      label: `${mod} (${PROVIDER_DISPLAY[prov]})`,
                      provider: prov,
                      allowedPaths: [`${mod}/**`],
                      instruction: `Implement the changes inside \`${mod}/**\` following Stage 1's interface contract and verify locally.`,
                      status: 'draft' as const,
                    };
                  })
                : [
                    {
                      id: `${s2}-t1`,
                      label: 'Core Logic & API (Codex)',
                      provider: 'codex',
                      instruction:
                        'Implement backend/core changes following Stage 1 contracts in an isolated worktree.',
                      status: 'draft',
                    },
                    {
                      id: `${s2}-t2`,
                      label: 'Surface & Integration Tests (Claude)',
                      provider: 'claude',
                      instruction:
                        'Implement client/UI changes and coverage tests following Stage 1 contracts in an isolated worktree.',
                      status: 'draft',
                    },
                  ],
          },
          {
            id: s3,
            title: '3. Merge, Verify & Audit',
            kind: 'integrate',
            workspacePolicy: 'integration_worktree',
            visibility: 'upstream',
            gate: 'auto',
            continueRule: 'all_succeeded',
            autoRepairOnCheckFail: true,
            status: 'pending',
            tasks: [
              {
                id: `${s3}-t1`,
                label: 'Integrator & Verifier (Antigravity)',
                provider: 'agy',
                instruction:
                  'Combine Stage 2 branches in a clean integration worktree, resolve any boundary mismatches, and verify all checks and acceptance criteria pass.',
                status: 'draft',
              },
            ],
          },
        ],
      };
    }

    const stage1Id = `${pfx}-s1`;
    const stage2Id = `${pfx}-s2`;
    const stage3Id = `${pfx}-s3`;
    const workTasks: PipelineTask[] =
      modules.length >= 2
        ? modules.slice(0, 3).map((mod, idx) => {
            const prov = (['codex', 'claude', 'agy'] as ProviderId[])[idx % 3];
            return {
              id: `${stage1Id}-t${idx + 1}`,
              label: `${mod} Workstream`,
              provider: prov,
              allowedPaths: [`${mod}/**`],
              instruction: `Implement the required changes for "${params.objective.slice(0, 140)}" scoped to \`${mod}/**\` in your isolated worktree.`,
              status: 'draft' as const,
            };
          })
        : [
            {
              id: `${stage1Id}-t1`,
              label: 'Core / Backend Workstream',
              provider: 'codex',
              instruction:
                'Implement core logic, schema/protocol updates, and server handlers in your isolated worktree.',
              status: 'draft',
            },
            {
              id: `${stage1Id}-t2`,
              label: 'UI & Client Workstream',
              provider: 'claude',
              instruction:
                'Implement user-facing views, state wiring, and client interactions in your isolated worktree.',
              status: 'draft',
            },
            {
              id: `${stage1Id}-t3`,
              label: 'Edge-Case & Regression Tests',
              provider: 'agy',
              instruction:
                'Write targeted automated tests covering primary flows and failure modes.',
              status: 'draft',
            },
          ];

    return {
      strategySummary: `${workTasks.length} Parallel Scoped Worktrees → Clean Integration → Review`,
      criteria,
      stages: [
        {
          id: stage1Id,
          title: '1. Parallel Scoped Workstreams',
          kind: 'work',
          workspacePolicy: 'isolated_worktrees',
          visibility: 'blinded',
          gate: 'auto',
          continueRule: 'all_succeeded',
          autoRepairOnCheckFail: true,
          status: 'pending',
          tasks: workTasks,
        },
        {
          id: stage2Id,
          title: '2. Integrate & Run Checks',
          kind: 'integrate',
          workspacePolicy: 'integration_worktree',
          visibility: 'upstream',
          gate: 'auto',
          continueRule: 'all_succeeded',
          autoRepairOnCheckFail: true,
          status: 'pending',
          tasks: [
            {
              id: `${stage2Id}-t1`,
              label: 'Branch Integrator',
              provider: 'claude',
              instruction:
                'Combine the parallel workstream patches into this clean integration worktree, reconcile interfaces, and run verification checks.',
              status: 'draft',
            },
          ],
        },
        {
          id: stage3Id,
          title: '3. Independent Release Audit',
          kind: 'judge',
          workspacePolicy: 'readonly',
          visibility: 'upstream',
          gate: 'auto',
          continueRule: 'all_succeeded',
          status: 'pending',
          tasks: [
            {
              id: `${stage3Id}-t1`,
              label: 'Release Auditor',
              provider:
                params.judgeProvider && params.judgeProvider !== 'deferred'
                  ? params.judgeProvider
                  : 'codex',
              instruction:
                'Audit the integrated diff and check evidence against every acceptance criterion.',
              status: 'draft',
            },
          ],
        },
      ],
    };
  }

  if (params.pattern === 'sequential') {
    const stage1Id = `${pfx}-s1`;
    const stage2Id = `${pfx}-s2`;
    const stage3Id = `${pfx}-s3`;
    return {
      strategySummary: 'Architect (Dynamic Plan) → Isolated Implementation → Independent Verification',
      criteria,
      stages: [
        {
          id: stage1Id,
          title: '1. Architecture & File-Level Plan',
          kind: 'work',
          workspacePolicy: 'readonly',
          visibility: 'blinded',
          gate: 'auto',
          continueRule: 'all_succeeded',
          dynamicExpand: true,
          dynamicPolicy: 'auto_run',
          status: 'pending',
          tasks: [
            {
              id: `${stage1Id}-t1`,
              label: 'Lead Architect',
              provider: 'claude',
              instruction:
                'Inspect the codebase and produce a concrete technical design, exact file plan, and edge-case checklist.',
              status: 'draft',
            },
          ],
        },
        {
          id: stage2Id,
          title: '2. Isolated Implementation',
          kind: 'work',
          workspacePolicy: 'isolated_worktrees',
          visibility: 'upstream',
          gate: 'auto',
          continueRule: 'all_succeeded',
          autoRepairOnCheckFail: true,
          status: 'pending',
          tasks: [
            {
              id: `${stage2Id}-t1`,
              label: 'Implementer',
              provider: 'codex',
              instruction:
                'Execute Stage 1’s technical plan in an isolated worktree and verify all changes.',
              status: 'draft',
            },
          ],
        },
        {
          id: stage3Id,
          title: '3. Independent Verification',
          kind: 'judge',
          workspacePolicy: 'readonly',
          visibility: 'upstream',
          gate: 'auto',
          continueRule: 'all_succeeded',
          status: 'pending',
          tasks: [
            {
              id: `${stage3Id}-t1`,
              label: 'Verifier',
              provider:
                params.judgeProvider && params.judgeProvider !== 'deferred'
                  ? params.judgeProvider
                  : 'agy',
              instruction:
                'Review the implementation diff and check results against all acceptance criteria.',
              status: 'draft',
            },
          ],
        },
      ],
    };
  }

  // 'compare': N independent agents solving the same problem + blinded Judge (or direct Synthesizer)
  const contenders =
    params.contenders && params.contenders.length >= 2 ? params.contenders : [...ALL_PROVIDERS];
  const judge = params.judgeProvider ?? 'deferred';
  const stage1Id = `${pfx}-s1`;
  const stage2Id = `${pfx}-s2`;

  if (params.wantsDirectSynthesis) {
    const synthProv: ProviderId = contenders.includes('claude') ? 'claude' : contenders[0];
    return {
      strategySummary: `${contenders.length}-Agent Blinded Exploration → Unified Synthesis`,
      criteria,
      stages: [
        {
          id: stage1Id,
          title:
            wsPolicy === 'readonly'
              ? '1. Independent Exploration (Read-Only, Blinded)'
              : '1. Independent Prototype Solutions (Isolated Worktrees)',
          kind: 'work',
          workspacePolicy: wsPolicy,
          visibility: 'blinded',
          gate: 'auto',
          continueRule: 'min_two_settled',
          autoRepairOnCheckFail: wsPolicy !== 'readonly',
          status: 'pending',
          tasks: contenders.map((prov, idx) => ({
            id: `${stage1Id}-t${idx + 1}`,
            label: `${PROVIDER_DISPLAY[prov]} Approach`,
            provider: prov,
            instruction:
              wsPolicy === 'readonly'
                ? 'Independently analyze the problem and propose a complete technical design, mechanisms, tradeoffs, and verification strategy without modifying files.'
                : 'Independently solve the objective in your isolated worktree, verify changes, and summarize your core mechanism and tradeoffs.',
            status: 'draft' as const,
          })),
        },
        {
          id: stage2Id,
          title: '2. Synthesize Best-of-Breed Solution',
          kind: 'synthesize',
          workspacePolicy: wsPolicy === 'readonly' ? 'readonly' : 'integration_worktree',
          visibility: 'upstream',
          gate: 'pause_before',
          continueRule: 'all_succeeded',
          autoRepairOnCheckFail: wsPolicy !== 'readonly',
          status: 'pending',
          tasks: [
            {
              id: `${stage2Id}-t1`,
              label: `${PROVIDER_DISPLAY[synthProv]} Synthesizer`,
              provider: synthProv,
              instruction:
                'Combine the strongest ideas, edge-case protections, and design choices from the independent Stage 1 approaches into one cohesive deliverable.',
              status: 'draft',
            },
          ],
        },
      ],
    };
  }

  return {
    strategySummary: `${contenders.length} Independent ${
      wsPolicy === 'readonly' ? 'Approaches' : 'Worktree Solutions'
    } → ${judge === 'deferred' ? 'Pick Judge / Winner' : `Blinded ${PROVIDER_DISPLAY[judge]} Judge`}`,
    criteria,
    stages: [
      {
        id: stage1Id,
        title:
          wsPolicy === 'readonly'
            ? '1. Independent Approaches (Read-Only, Blinded)'
            : '1. Independent Solutions (Isolated Worktrees, Blinded)',
        kind: 'work',
        workspacePolicy: wsPolicy,
        visibility: 'blinded',
        gate: 'auto',
        continueRule: 'min_two_settled',
        autoRepairOnCheckFail: wsPolicy !== 'readonly',
        status: 'pending',
        tasks: contenders.map((prov, idx) => ({
          id: `${stage1Id}-t${idx + 1}`,
          label: `${PROVIDER_DISPLAY[prov]} Contender`,
          provider: prov,
          instruction:
            wsPolicy === 'readonly'
              ? `Independently analyze "${params.objective.slice(0, 220)}" using repository context as needed, and produce a thorough, concrete proposal covering core thesis, mechanisms/options, tradeoffs, risks, and actionable next steps. Do not modify repository files.`
              : 'Independently solve the objective in your isolated worktree, run relevant verification checks, and clearly explain your diagnosis, mechanism, and tradeoffs.',
          status: 'draft' as const,
        })),
      },
      {
        id: stage2Id,
        title: '2. Blinded Judge & Comparison',
        kind: 'judge',
        workspacePolicy: 'readonly',
        visibility: 'blinded_anonymized',
        gate: judge === 'deferred' ? 'pause_before' : 'auto',
        continueRule: 'min_two_settled',
        status: 'pending',
        tasks: [
          {
            id: `${stage2Id}-t1`,
            label: judge === 'deferred' ? 'Judge (Choose After Stage 1)' : `${PROVIDER_DISPLAY[judge]} Judge`,
            provider: judge,
            instruction:
              'Compare the anonymized candidate solutions side-by-side against the acceptance criteria and verification evidence. Explain how each approach differs, rank them fairly, and recommend either promoting a clear winner or synthesizing the strongest parts.',
            status: 'draft',
          },
        ],
      },
    ],
  };
}
