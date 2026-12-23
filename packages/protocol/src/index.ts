export * from './launchReferences.js';
import type { MetricTarget, Measurement, MetricReading } from './goalMetrics.js';
export * from './goalMetrics.js';
export * from './goalProblems.js';
export * from './goalWorkflow.js';
export * from './pipeline.js';
import type { Pipeline } from './pipeline.js';
export type ProviderId = 'claude' | 'codex' | 'agy';

export const launchImageLimits = {
  types: ['image/png', 'image/jpeg', 'image/webp'],
  count: 8,
  bytes: 16 * 1024 * 1024,
};

// Multi-line or long pastes become text attachments so their layout reaches the agent unchanged.
export const launchTextLimits = {
  count: 8,
  chars: 200_000,
  inlineChars: 200,
};

export type AgentRunStatus =
  | 'completed'
  | 'idle'
  | 'running'
  | 'collaborating'
  | 'awaiting_approval'
  | 'ready'
  | 'merged'
  | 'error'
  | 'closed';

export type LeaseMode = 'structured' | 'pty' | 'external' | 'idle';

export type AutonomyMode = 'autonomous' | 'supervised';

export type WorkspaceMode = 'in-place' | 'worktree';

export interface SwarmMessage {
  id: string;
  targetId: string;
  author: string;
  provider: ProviderId | 'user' | 'system';
  roleKind?: 'user' | 'assistant' | 'tool';
  turnNumber?: number;
  text: string;
  toolSummary?: string;
  createdAt: string;
}

export type SessionSortMode = 'latest_activity' | 'recent_used' | 'relevance' | 'oldest';

export interface SessionTelemetry {
  nativeId?: string;
  shortId?: string;
  sessionName?: string;
  model?: string;
  effort?: string;
  cliVersion?: string;
  gitBranch?: string;
  projectRootCwd: string;
  lastSubdirCwd?: string;
  contextTokens?: number;
  outputTokens?: number;
  totalCostUsd?: number;
  totalDurationSec?: number;
  totalTurns: number;
  loadedTurns: number;
  liveState: 'rodeo_headless' | 'rodeo_pty' | 'external_cli' | 'offline';
  livePid?: number;
  liveStatusText: string;
  transcriptPath?: string;
}

export interface SoloSession {
  id: string;
  provider: ProviderId;
  /** Blank fields leave this chat's model or effort to the CLI. */
  settings?: AgentOptions;
  nativeId?: string;
  title: string;
  summary: string;
  origin: 'rodeo' | 'playbook' | 'watchdog' | 'discovered';
  isInternalSubrun?: boolean;
  cwd: string;
  worktreePath?: string;
  branchName?: string;
  leaseMode: LeaseMode;
  status: AgentRunStatus;
  diffStat: string;
  transcriptPath?: string;
  telemetry?: SessionTelemetry;
  messages?: SwarmMessage[];
  createdAt?: string;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface PendingApproval {
  id: string;
  targetType: 'solo';
  targetId: string;
  provider: ProviderId;
  agentLabel: string;
  title: string;
  command: string;
  cwd: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
}

export interface PlaybookStep {
  provider: ProviderId;
  role: string;
  instruction: string;
}

export interface Playbook {
  id: string;
  title: string;
  tag: string;
  description: string;
  defaultRepoPath?: string;
  workspaceMode?: WorkspaceMode;
  autonomyMode?: AutonomyMode;
  steps: PlaybookStep[];
  cronSchedule?: string;
  lastRunAt?: string;
  lastRunSummary?: string;
  createdAt: string;
}

export interface ActiveMonitor {
  id: string;
  title: string;
  triggerType: 'command' | 'cron' | 'git_status';
  triggerConfig: string;
  checkCommand?: string;
  targetRepo: string;
  dispatchProvider: ProviderId;
  dispatchLabel: string;
  playbookId?: string;
  promptTemplate: string;
  enabled: boolean;
  lastCheckedAt?: string;
  lastStatus: string;
  triggerCount: number;
}

export type RuleTargetFile = 'CLAUDE.md' | 'AGENTS.md' | '.gemini/rules/rodeo-learned.md';

export interface LearnedRule {
  id: string;
  title: string;
  source: string;
  targets: RuleTargetFile[];
  ruleContent: string;
  impact: string;
  status: 'proposed' | 'synced' | 'dismissed';
  targetRepo: string;
  createdAt: string;
  syncedAt?: string;
}

export interface RsiFocusPreset {
  label: string;
  focusText: string;
}

/**
 * Domain-agnostic 6-pillar schema for any Recursive Self-Improvement (RSI) loop
 * (detectors, ML serving parity, pipeline reliability, latency/cost optimization, etc.).
 */
export interface RsiBlueprint {
  objective: string;
  groundTruthHarvest: string;
  traceForensics: string;
  mutationRules: string;
  fitnessGates: string;
  promotionGate: string;
  focusPresets?: RsiFocusPreset[];
}

export interface RsiLoop {
  id: string;
  title: string;
  tag: string;
  description: string;
  provider: ProviderId;
  targetRepo: string;
  workspaceMode: WorkspaceMode;
  blueprint: RsiBlueprint;
  promptTemplate: string;
  runCount: number;
  lastRunAt?: string;
  lastSessionId?: string;
  createdAt: string;
}

export function compileRsiBlueprint(
  meta: { title: string; targetRepo: string },
  bp: RsiBlueprint,
  focusOverride?: string,
  priorLedgerContext?: string
): string {
  const parts = [
    `Run one closed-loop Recursive Self-Improvement (RSI) cycle: **${meta.title}**`,
    `Target Repository: \`${meta.targetRepo}\``,
    `Tooling Rule: Never use GUI/computer-use/browser automation. Execute everything via local CLI tools, unit test runners, telemetry/analytics CLIs, REST APIs, \`git\`, and \`gh\`.`,
  ];
  if (priorLedgerContext && priorLedgerContext.trim()) {
    parts.push(`---`, `### 0. Goal Target & Prior Runs Ledger (Build on Previous Results)\n${priorLedgerContext.trim()}`);
  }
  parts.push(
    `---`,
    `### 1. Objective & Optimization Metric\n${bp.objective.trim()}`,
    `---`,
    `### 2. Phase 1 — Ground-Truth & Error Harvest\n${bp.groundTruthHarvest.trim()}`,
    `---`,
    `### 3. Phase 2 — Execution Trace & Telemetry Forensics\n${bp.traceForensics.trim()}`,
    `---`,
    `### 4. Phase 3 — Constrained Mutation & Anti-Overfitting Rules\n${bp.mutationRules.trim()}`,
    `---`,
    `### 5. Phase 4 — Strict Fitness & Backtest Verification Gates (All Must Pass)\n${bp.fitnessGates.trim()}`,
    `---`,
    `### 6. Phase 5 — Human Promotion Gate & RSI Scorecard\n${bp.promotionGate.trim()}\n\nAt the very end of your response, include a machine-readable metric line in exact format:\n\`RODEO_METRIC: <measured_value_with_unit> | SUMMARY: <1-sentence outcome>\``
  );
  if (focusOverride && focusOverride.trim()) {
    parts.push(`---`, `### Cycle Focus / Window Override for This Run\n${focusOverride.trim()}`);
  }
  return parts.join('\n\n');
}

// ============================================================================
// RODEO V2 DOMAIN MODEL: PROJECTS, GOALS, ROUTINES, RUNS, INBOX & SAVED CHECKS
// ============================================================================

export type ProjectEmblem = 'overlay' | 'segue' | 'nuance' | 'babylon' | 'rodeo' | 'generic';

export type ProjectIconShape =
  | { kind: 'path'; d: string; fill?: boolean; fillOpacity?: number; stroke?: boolean }
  | { kind: 'circle'; cx: number; cy: number; r: number; fill?: boolean; fillOpacity?: number; stroke?: boolean }
  | {
      kind: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      rx?: number;
      fill?: boolean;
      fillOpacity?: number;
      stroke?: boolean;
    }
  | { kind: 'polygon'; points: string; fill?: boolean; fillOpacity?: number; stroke?: boolean }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number };

export type ProjectIcon =
  | {
      kind: 'image';
      source: 'repo';
      dataUrl: string;
      relPath?: string;
    }
  | {
      kind: 'vector';
      source: 'heuristic' | 'ai';
      color: string;
      shapes: ProjectIconShape[];
    };

export interface ShipCommand {
  id: string;
  label: string;
  icon: 'ship' | 'deploy' | 'project' | 'routine' | 'terminal';
  kind: 'git_commit_push' | 'shell';
  command: string;
  cwd?: string;
  requireCleanTree?: boolean;
}

export interface Project {
  id: string;
  name: string;
  emblem: ProjectEmblem;
  icon?: ProjectIcon;
  repos: string[];
  primaryRepo: string;
  githubRemote?: string;
  ciBranches: string[];
  ciStatus: string;
  dataSources: string[];
  shipCommands: ShipCommand[];
  sessionCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type IntegrationId = 'gitlab' | 'jira';

export const defaultJiraJql = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';

export interface IntegrationSettings {
  gitlab: { enabled: boolean; host: string };
  // The Jira API token stays on the server. The browser only learns whether one is saved.
  jira: { enabled: boolean; site: string; email: string; jql: string; tokenSet: boolean };
}

export interface WorkItem {
  id: string;
  source: IntegrationId;
  kind: 'review' | 'assigned' | 'issue';
  reference: string;
  title: string;
  url: string;
  project: string;
  author?: string;
  status?: string;
  draft?: boolean;
  updatedAt: string;
  mr?: {
    host: string;
    projectPath: string;
    iid: string;
    sourceBranch: string;
    targetBranch: string;
    authorUsername?: string;
    approvedByMe: boolean;
    approvals: number;
    pipeline?: string;
    additions?: number;
    deletions?: number;
    files?: number;
    comments?: number;
  };
  // The latest Rodeo review run started for this item.
  reviewRun?: WorkItemRun;
  // Every Rodeo review run started for this item, newest first.
  reviewRuns?: WorkItemRun[];
  // Hidden by the user. The item comes back when it changes after the dismissal.
  dismissed?: boolean;
}

export interface WorkItemRun {
  runId: string;
  status: AgentRunStatus;
  startedAt: string;
  provider?: string;
}

export interface WorkQueue {
  enabled: IntegrationId[];
  items: WorkItem[];
  errors: Partial<Record<IntegrationId, string>>;
  fetchedAt?: string;
}

export interface ProjectSuggestion {
  repoPath: string;
  name: string;
  githubRemote?: string;
  icon?: ProjectIcon;
  sessionCount: number;
  lastActiveAt: string;
}

export interface GoalChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface GoalLedgerItem {
  measurements?: Measurement[];
  runId: string;
  sessionId?: string;
  title: string;
  measuredValue?: string;
  previousValue?: string;
  prUrl?: string;
  summary: string;
  createdAt: string;
}

export interface Goal extends MetricTarget {
  additionalMetrics?: MetricTarget[];
  metricReadings?: MetricReading[];
  id: string;
  projectId: string;
  title: string;
  brief: string;
  currentValue: string;
  progressPct: number;
  trendPoints: number[];
  metricProbeCommand?: string;
  checklist: GoalChecklistItem[];
  links: { label: string; url: string }[];
  status: 'active' | 'paused' | 'achieved';
  routineId?: string;
  ledger: GoalLedgerItem[];
  createdAt: string;
  updatedAt: string;
}

export type RoutineTriggerKind = 'event' | 'schedule' | 'check' | 'manual';
export type RoutineShape = 'prompt' | 'pipeline' | 'blueprint' | 'saved_check';
export type RoutineGateMode = 'auto' | 'plan_inbox' | 'worktree_inbox';

export interface Routine {
  id: string;
  projectId: string; // specific project id or 'all'
  goalId?: string;
  title: string;
  description: string;
  triggerKind: RoutineTriggerKind;
  eventType?: 'github_ci_failure';
  cronExpr?: string;
  catchUpOnWake: boolean;
  checkCommand?: string;
  checkIntervalMin?: number;
  dedupeCursor?: string;
  lastScheduledSlot?: string;
  shape: RoutineShape;
  provider: ProviderId;
  workspaceMode: WorkspaceMode;
  gateMode: RoutineGateMode;
  promptTemplate: string;
  steps?: PlaybookStep[];
  blueprint?: RsiBlueprint;
  targetRepo?: string;
  enabled: boolean;
  runCount: number;
  lastRunAt?: string;
  lastStatus: string;
  createdAt: string;
  updatedAt: string;
}

export function normalizeCronPreset(expr?: string): string | null {
  if (!expr) return null;
  const trimmed = expr.trim();
  if (!trimmed || trimmed === 'off') return null;
  if (trimmed === 'every-30m') return '0,30 * * * *';
  if (trimmed === 'hourly') return '0 * * * *';
  if (trimmed === 'every-4h') return '0 */4 * * *';
  if (trimmed === 'daily-09:00') return '0 9 * * *';
  if (trimmed === 'weekdays-09:00') return '0 9 * * 1-5';
  if (trimmed === 'weekly-mon-09:00') return '0 9 * * 1';
  return trimmed;
}

export function validCron(input: unknown) {
  if (typeof input !== 'string') return false;
  const parts = normalizeCronPreset(input)?.split(/\s+/);
  if (!parts) return false;
  return (
    parts.length === 5 &&
    parts.every((part, i) =>
      part.split(',').every((piece) => {
        const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(piece);
        if (!m || Number(m[3]) === 0) return false;
        if (m[1] === '*') return !m[2];
        const a = Number(m[1]),
          b = Number(m[2] ?? m[1]);
        return a >= [0, 0, 1, 1, 0][i] && b >= a && b <= [59, 23, 31, 12, 7][i];
      })
    )
  );
}

export function hasCronSchedule(routine: Pick<Routine, 'triggerKind' | 'cronExpr'>) {
  return routine.triggerKind === 'schedule' && validCron(routine.cronExpr);
}

export type RunOrigin =
  | 'problem'
  | 'quick_launch'
  | 'routine_ci'
  | 'routine_cron'
  | 'routine_check'
  | 'routine_manual'
  | 'ship_command'
  | 'discovered_cli';

export interface RunRecord {
  id: string;
  projectId: string;
  goalId?: string;
  routineId?: string;
  sessionId?: string;
  sessionKind: 'solo' | 'pipeline' | 'ship' | 'check';
  provider: ProviderId | 'shell';
  origin: RunOrigin;
  originLabel: string;
  title: string;
  instruction: string;
  status: AgentRunStatus;
  repoPath: string;
  worktreePath?: string;
  branchName?: string;
  diffStat: string;
  outcomeSummary: string;
  measuredValue?: string;
  costUsd?: number;
  prUrl?: string;
  externalEventId?: string;
  nativeId?: string;
  liveState?: SessionTelemetry['liveState'];
  totalTurns?: number;
  createdAt: string;
  updatedAt: string;
}

export type InboxItemKind =
  | 'ci_fix_ready'
  | 'plan_approval'
  | 'goal_scorecard'
  | 'check_digest';

export type InboxPrimaryAction =
  | 'ship_commit_push'
  | 'resume_approve'
  | 'open_draft_pr'
  | 'spawn_fix_run'
  | 'acknowledge';

export interface InboxItem {
  id: string;
  projectId: string;
  goalId?: string;
  routineId?: string;
  runId?: string;
  sessionId?: string;
  kind: InboxItemKind;
  categoryLabel: string;
  title: string;
  summary: string;
  primaryAction: InboxPrimaryAction;
  primaryLabel: string;
  measuredValue?: string;
  repoPath?: string;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
  resolvedAt?: string;
}

export type ReportView = 'line' | 'bar' | 'table' | 'summary';
export type ReportMetric = 'accounts' | 'signups' | 'visitors' | 'sessions' | 'chatSessions' | 'clicks' | 'impressions';
export type ReportValues = Partial<Record<ReportMetric, number>>;
export interface ReportSnapshot {
  startDate: string;
  endDate: string;
  totals: ReportValues;
  daily: Record<string, ReportValues>;
  notices: string[];
}

export interface SavedCheckEntry {
  report?: ReportSnapshot;
  id: string;
  seriesId: string;
  runId?: string;
  summary: string;
  measuredValue?: string;
  status: 'ok' | 'warn';
  rawOutput?: string;
  createdAt: string;
}

export type ReportSource = 'supabase' | 'ga4' | 'searchConsole' | 'chatSessions';
export type ReportPeriod = 'previousWeek' | 'last7Days';

export interface SavedCheckSeries {
  targetRepo?: string;
  reportSources?: ReportSource[];
  reportPeriod?: ReportPeriod;
  reportView?: ReportView;
  setupNeeded?: string[];
  id: string;
  projectId: string;
  routineId?: string;
  title: string;
  command?: string;
  trendSummary: string;
  lastRunAt?: string;
  entries: SavedCheckEntry[];
}

export interface SmartShipFileCandidate {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  blockedReason?: string;
  defaultChecked: boolean;
}

export interface SmartShipPreview {
  projectId: string;
  repoPath: string;
  branch: string;
  cleanTree: boolean;
  files: SmartShipFileCandidate[];
  suggestedCommitMessage: string;
}

export interface GitChangedFile {
  status: string;
  path: string;
  additions: number;
  deletions: number;
  patchIndex?: number;
  binary?: boolean;
  oldPath?: string;
}

export interface GitDiffSummary {
  repoPath: string;
  branch: string;
  baseBranch: string;
  isGitRepo: boolean;
  diffStat: string;
  files: GitChangedFile[];
  rawDiff: string;
  truncated?: boolean;
  error?: string;
}

export interface SearchMatchedTurn {
  role: 'user' | 'assistant' | 'tool';
  turnIndex: number;
  snippet: string; // contains [[MARK]]...[[/MARK]] markers for safe React highlighting
  createdAt?: string;
}

export interface SearchHit {
  kind: 'solo' | 'playbook' | 'rule';
  id: string;
  nativeId?: string;
  title: string;
  subtitle: string;
  provider?: ProviderId;
  cwd?: string;
  gitBranch?: string;
  createdAt?: string;
  updatedAt?: string;
  lastUsedAt?: string;
  isInternalSubrun?: boolean;
  matchCount: number;
  matchedTurns: SearchMatchedTurn[];
}

export interface SearchStats {
  indexedSessions: number;
  indexedTurns: number;
  byProvider: {
    claude: number;
    codex: number;
    agy: number;
  };
  indexingInProgress: boolean;
  lastIndexedAt?: string;
}

export interface BootstrapStatus {
  trustedFoldersCount: number;
  autoUpdaterDisabled: boolean;
  defaultAutonomy: AutonomyMode;
}

export const agentNames = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' } as const;
export const agentEfforts = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  agy: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
} as const;

export type AgentOptions = { model: string; effort: string };
export interface MrReviewCheck {
  id: string;
  title: string;
  criteria: string;
  enabled: boolean;
}

export interface MrReviewSettings {
  provider: ProviderId | '';
  checks: MrReviewCheck[];
  replyFormat: string;
}

export const initialMrReview: MrReviewSettings = {
  provider: '',
  checks: [
    {
      id: 'correctness',
      title: 'Correctness',
      criteria:
        'bugs, security problems, data loss, breaking changes (APIs, schemas, config), missing tests.',
      enabled: true,
    },
    {
      id: 'design',
      title: 'Design',
      criteria:
        'does the change fit the existing architecture and conventions? Is the responsibility in the right module or layer? Flag duplication of existing code, needless abstraction or indirection, wide coupling, leaky interfaces, unclear names, and code that will be hard to test, change or run at scale. Prefer the simplest design that works: suggest removing code before adding it. Skip formatting and taste.',
      enabled: true,
    },
  ],
  replyFormat: [
    '**Verdict:** approve | request changes | comment, and one sentence why.',
    '**Design:** two or three sentences on how the change fits the codebase, and the one structural change you would make, if any.',
    '**Findings**, most severe first, or "No issues found":',
    '- [blocker|major|minor] [bug|design|test] `file:line`: the problem. Fix: the change to make.',
    '  When the logic is not obvious (control or data flow, state changes, ordering, concurrency, module dependencies),',
    '  add a small ASCII diagram in a ```text block that shows the failing path next to the correct one, with real names',
    '  from the code. Keep it under 15 lines. Skip the diagram when one sentence explains the problem.',
    '**Not checked:** what you could not verify.',
  ].join('\n'),
};

export type AgentDefaults = { provider: ProviderId } & Record<ProviderId, AgentOptions>;
export const initialAgents: AgentDefaults = {
  provider: 'claude',
  claude: { model: '', effort: '' },
  codex: { model: '', effort: '' },
  agy: { model: '', effort: '' },
};

// Quick Launch choices that stay selected between launches and reloads. '' selects the default agent.
// Blank agent options keep the model and effort saved in System → Overview.
export interface LaunchPreferences {
  projectId: string;
  provider: ProviderId | '';
  pipeline: boolean;
  gateMode: RoutineGateMode;
  worktree: boolean;
  agentOptions: Partial<Record<ProviderId, AgentOptions>>;
}
export const initialLaunchPreferences: LaunchPreferences = {
  projectId: '',
  provider: '',
  pipeline: false,
  gateMode: 'auto',
  worktree: false,
  agentOptions: {},
};

export interface DesignOption {
  name: string;
  tradeoff: string;
  steps?: { title: string; deliverable: string }[];
}

export interface DesignComparison {
  reviewer: 'claude';
  authors: { A: 'claude' | 'codex'; B: 'claude' | 'codex' };
  recommendation: 'A' | 'B' | 'combined';
  rationale: string;
  assessments: { preference: 'A' | 'B' | 'tie'; reason: string }[];
  synthesis?: { fromA: string; fromB: string; resolution: string };
  activity?: UpgradeActivity[];
}

export interface ProblemPlan {
  title: string;
  objective: string;
  approaches: DesignOption[];
  comparison?: DesignComparison;
  steps: { title: string; deliverable: string }[];
  criteria: string[];
}

export type ProblemStreamEvent =
  | { type: 'activity'; event: UpgradeActivity }
  | { type: 'problem'; problem: ExecutionPlan }
  | { type: 'discovery'; discovery: number }
  | { type: 'error'; message: string };

export interface ProblemReview {
  reviewer?: ProviderId;
  evaluationId?: string;
  activity?: UpgradeActivity[];
  summary: string;
  checks: { status: 'pass' | 'fail' | 'unknown'; evidence: string }[];
  nextStep: string;
  reviewedAt: string;
  evidenceId: string;
  diffStat: string;
  partial: boolean;
}

export interface EvaluationRule {
  stage: 'review' | 'observe';
  checks: string[];
}

export interface EvaluationContract {
  baseCommit: string;
  rules: EvaluationRule[]; // Same order as plan.criteria
}

export interface ProblemEvaluation {
  id: string;
  evidenceId: string;
  startedAt: string;
  finishedAt: string;
  checks: {
    command: string;
    status: 'pass' | 'fail' | 'unknown';
    exitCode: number | null;
    durationMs: number;
    output: string;
  }[];
  invalidated?: boolean;
}

export interface ProblemObservation {
  criterion: number;
  status: 'pass' | 'fail';
  source: string;
  evidence: string;
  observedAt: string;
  evidenceId: string;
}

export interface ProblemAttempt {
  automaticRevision?: boolean;
  evaluations?: ProblemEvaluation[];
  observations?: ProblemObservation[];
  activity?: UpgradeActivity[];
  sessionId: string;
  runId: string;
  provider: ProviderId;
  startedAt: string;
  direction: string;
  result?: string;
  review?: ProblemReview;
  earlierReviews?: ProblemReview[];
}

export function requiredChecks(contract?: EvaluationContract) {
  return [...new Set(contract?.rules.flatMap((rule) => rule.checks))];
}

export function evaluationState(
  contract: EvaluationContract | undefined,
  attempt?: ProblemAttempt,
  stale = false
) {
  const evaluation = attempt?.evaluations?.at(-1);
  const review = attempt?.review;
  const commands = requiredChecks(contract);
  const verified =
    !commands.length ||
    (!stale &&
      !!evaluation &&
      !evaluation.invalidated &&
      commands.every((command) =>
        evaluation.checks.some((c) => c.command === command && c.status === 'pass')
      ));
  const reviewed =
    !stale &&
    verified &&
    !!review &&
    (!commands.length ||
      (review.evaluationId === evaluation?.id && review.evidenceId === evaluation?.evidenceId));
  const ready =
    reviewed &&
    review.checks.every((c, i) => contract?.rules[i].stage === 'observe' || c.status === 'pass');
  const grades = (reviewed ? review.checks : []).map<
    ProblemReview['checks'][number] & { observation?: ProblemObservation }
  >((c, i) => {
    if (contract?.rules[i].stage !== 'observe') return c;
    const observation = attempt?.observations?.findLast(
      (o) => o.criterion === i && o.evidenceId === review?.evidenceId
    );
    return observation
      ? { ...observation, observation }
      : { status: 'unknown', evidence: 'Waiting for observed results.' };
  });
  const passed = grades.filter((c) => c.status === 'pass').length;
  return {
    commands,
    evaluation,
    verified,
    ready,
    grades,
    passed,
    complete: ready && passed === grades.length,
  };
}

export * from './investigation.js';
export * from './investigationKnowledge.js';
export * from './actions.js';
export * from './goalResults.js';
export * from './goalGraph.js';

// Dashboard envelope shared by questions, action workspaces and execution plans.
export interface WorkSummary {
  actionOrigin?: import('./actions.js').ActionOrigin;
  actionState?: import('./actions.js').GoalActionState;
  lastCheck?: { at: string; summary: string; hasEarlier: boolean; stage?: string };
  actionPlanId?: string;
  latestSessionId?: string;
  reviewed?: boolean;
  goalId?: string;
  priority?: number;
  dropReason?: string;
  effect?: import('./goalProblems.js').GoalEffect;
  kind?: import('./goalProblems.js').ProblemSuggestion['kind'];
  suggestionId?: string;
  investigation?: 'Answered' | 'Supervising' | 'Answer ready' | 'Partial answer' | 'Input needed' | 'Paused' | 'Next step' | 'Open' | 'Investigating' | 'Review' | 'Decided' | 'New evidence' | 'Retry' | 'Proposals';
  origin?: {id: string; round: number; actionPlanId?: string};
  attemptCount?: number;
  id: string;
  projectId: string;
  title: string;
  revision: number;
  acceptedAt?: string;
}

export interface TrashedProblem extends Pick<WorkSummary, 'id' | 'projectId' | 'title' | 'revision'> {
  collection: 'investigations' | 'problems';
  deletedAt: string;
}

export interface ExecutionPlan extends WorkSummary {
  originSuperseded?: boolean;
  evidenceStale?: boolean;
  availableChecks?: string[];
  contract?: EvaluationContract;
  planActivity?: UpgradeActivity[];
  prompt: string;
  repo: string;
  plan: ProblemPlan;
  approach?: number;
  attempts: ProblemAttempt[];
  status?: AgentRunStatus;
  latestResult?: string;
}

export type ProblemAction = { revision: number } & (
  | {
      action: 'start';
      provider: ProviderId;
      approach: number;
      direction: string;
      contract?: EvaluationContract;
    }
  | ({ action: 'observe' } & Pick<ProblemObservation, 'criterion' | 'status' | 'source' | 'evidence'>)
  | { action: 'review' | 'accept' | 'compare' | 'verify' }
);

export interface DashboardSnapshot {
  goalChecks?: Record<string, import('./goalProblems.js').GoalCheck>;
  workSignals?: Record<string,import('./goalProblems.js').WorkSignal>;
  investigationsEnabled?: boolean;
  problems?: WorkSummary[];
  goalResults?: import('./goalResults.js').GoalResult[];
  goalActions?: import('./actions.js').GoalActionSummary[];
  suggestions?: import('./goalProblems.js').ProblemSuggestion[];
  problemTrash?: TrashedProblem[];
  independentInvestigationSteps?: boolean;
  agentDefaults?: AgentDefaults;
  mrReview?: MrReviewSettings;
  launchPreferences?: LaunchPreferences;
  systemVersion?: number;
  projects: Project[];
  projectSuggestions?: ProjectSuggestion[];
  workQueue?: WorkQueue;
  goals: Goal[];
  routines: Routine[];
  runs: RunRecord[];
  /** Total non-pipeline runs; `runs` is only the most recent window. */
  runsTotal?: number;
  inbox: InboxItem[];
  savedChecks: SavedCheckSeries[];
  pipelines?: Pipeline[];
  solos: SoloSession[];
  approvals: PendingApproval[];
  playbooks: Playbook[];
  monitors: ActiveMonitor[];
  rules: LearnedRule[];
  rsiLoops?: RsiLoop[];
  runtimes: {
    claude: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
    codex: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
    agy: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
  };
  bootstrap?: BootstrapStatus;
  defaultRepoPath: string;
}

export type ClientWsMessage =
  | {
      type: 'pty.attach';
      ptyKey: string;
      provider: ProviderId | 'zsh';
      cwd: string;
      nativeSessionId?: string;
      autonomyMode?: AutonomyMode;
      forceInteractive?: boolean;
      cols?: number;
      rows?: number;
    }
  | { type: 'pty.replay'; ptyKey: string }
  | { type: 'pty.input'; ptyKey: string; data: string }
  | { type: 'pty.resize'; ptyKey: string; cols: number; rows: number }
  | { type: 'pty.kill'; ptyKey: string }
  | { type: 'ping' };

export interface LiveStepItem {
  index: number;
  kind: 'thinking' | 'tool_call' | 'tool_output' | 'text';
  toolName?: string;
  title: string;
  body?: string;
  isError?: boolean;
  timestamp: string;
}

export interface LiveRunProgress {
  targetId: string;
  messageId?: string;
  provider: ProviderId;
  pid?: number;
  model?: string;
  contextTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  phase: 'starting' | 'thinking' | 'tool_running' | 'tool_result' | 'responding' | 'waiting_api' | 'done';
  stepCount: number;
  headline: string;
  detail?: string;
  toolSummary?: string;
  recentSteps?: LiveStepItem[];
  startedAtMs: number;
  lastEventAtMs: number;
}

export type ServerWsMessage =
  | { type: 'state.updated' }
  | { type: 'message.created'; targetId: string; message: SwarmMessage }
  | { type: 'message.delta'; targetId: string; messageId: string; delta: string }
  | { type: 'session.progress'; progress: LiveRunProgress }
  | { type: 'pty.output'; ptyKey: string; data: string }
  | { type: 'pty.exit'; ptyKey: string; exitCode: number }
  | { type: 'toast'; message: string; level?: 'info' | 'success' | 'warn' };

// System configuration history is independent of application releases and run telemetry.
export type DefinitionKind = 'agent' | 'mr_review' | 'project' | 'goal' | 'routine' | 'rule' | 'check';

export interface DefinitionRef {
  kind: DefinitionKind;
  id: string;
}

export interface DefinitionChange extends DefinitionRef {
  label: string;
  action: 'added' | 'changed' | 'removed';
  fields: { name: string; before?: unknown; after?: unknown }[];
}

export interface SystemLogEntry {
  id: number;
  createdAt: string;
  source: 'Server' | 'Scheduler' | 'Runs' | 'Checks' | 'Upgrades' | 'History';
  level: 'info' | 'warning' | 'error';
  message: string;
  projectId: string | null;
  durationMs: number | null;
}

export interface SystemVersion {
  version: number;
  summary: string;
  createdAt: string;
  changes: DefinitionChange[];
}

export interface UpgradeProjectReview {
  matchReason?: string;
  projectId: string;
  name: string;
  summary?: string;
  repos: { root: string; available: boolean; files: string[] }[];
  targets: DefinitionRef[];
}

export interface UpgradeActivity {
  provider?: ProviderId;
  kind: 'step' | 'warning' | 'agent' | 'evidence' | 'complete' | 'error';
  title: string;
  detail?: string;
  key?: string;
  elapsedMs: number;
}

export type UpgradeStreamEvent =
  | {type:'activity'; event:UpgradeActivity}
  | {type:'preview'; preview:UpgradePreview}
  | {type:'error'; message:string};

export interface UpgradePreview {
  projects?: UpgradeProjectReview[];
  notices?: string[];
  token: string;
  baseVersion: number;
  summary: string;
  changes: DefinitionChange[];
}

export interface SystemInventory {
  skills: { name: string; source: string; status: 'Installed' | 'Cached' }[];
  servers: {
    name: string;
    source: string;
    status: 'Configured' | 'Disabled' | 'Cached';
    transport: 'Local' | 'Remote' | 'Unknown';
  }[];
  tools: { name: string; path: string | null }[];
  warnings: string[];
}

export interface QuotaWindow {
  label: string;
  remainingPercent?: number;
  resetsAt?: string;
  disabled?: boolean;
}

export interface AgentQuota {
  provider: ProviderId;
  checkedAt: string;
  groups: { name: string; windows: QuotaWindow[] }[];
  notice?: string;
}

export interface TokenCounts {
  inputTokens: number;
  /** Cache reads are already included in inputTokens. */
  cachedInputTokens: number;
  outputTokens: number;
}

export interface TokenCost {
  usd: number;
  /** Tokens with a known model rate, including cache reads. */
  pricedTokens: number;
}

export interface TokenUsageHistory {
  checkedAt: string;
  timeZone: string;
  today: string;
  partial: boolean;
  days: (TokenCounts & {
    day: string;
    provider: ProviderId;
    /** Each hourly total includes input and output, indexed by host clock hour (0–23). */
    hourlyTokens: number[];
    /** Standard API estimates by host clock hour. Missing hours have no priced usage. */
    hourlyCosts?: Partial<Record<number, TokenCost>>;
  })[];
}

export type DefinitionDraft =
  | ({ kind: 'goal' } & Pick<Goal,
      'title' | 'metricLabel' | 'baselineValue' | 'targetValue' | 'direction' | 'brief' | 'additionalMetrics'>)
  | ({ kind: 'routine'; shape: 'prompt' | 'saved_check' } & Pick<Routine,
      'title' | 'triggerKind' | 'cronExpr' | 'catchUpOnWake' | 'checkCommand' | 'provider' | 'promptTemplate'>);

export type VmAccountProvider = 'claude' | 'agy';
export type VmAccountAction = 'connect' | 'test' | 'disconnect' | 'cancel';
export interface VmAccount {
  phase: 'idle' | 'starting' | 'browser' | 'finishing' | 'checking' | 'disconnecting' | 'cancelling';
  mode: 'off' | 'profile' | 'server';
  issue?: 'quota';
  ready: boolean;
  busy: boolean;
  message?: string;
}
