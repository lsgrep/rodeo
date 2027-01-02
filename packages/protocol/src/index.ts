export * from './worktrees.js';
import type { WorktreeSetup } from './worktrees.js';
export * from './launchReferences.js';
export * from './fileLinks.js';
import type { MetricTarget, Measurement, MetricReading } from './goalMetrics.js';
export * from './goalMetrics.js';
export * from './pipeline.js';
import type { Pipeline } from './pipeline.js';
import type { AcpAgent, ProviderId, RunProvider } from './agents.js';
export * from './agents.js';
export * from './contextWindow.js';
export * from './qr.js';
export * from './adminHealth.js';

// The existing 'images' field also carries videos. Keeping named files in this
// array makes older hosts reject unfamiliar attachments instead of silently omitting them.
export type LaunchAttachment = string | { name: string; base64: string };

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
  provider: RunProvider | 'user' | 'system';
  roleKind?: 'user' | 'assistant' | 'tool';
  turnNumber?: number;
  text: string;
  toolSummary?: string;
  steps?: LiveStepItem[];
  createdAt: string;
}

// While a turn is active, the runner reuses its reply row for status until the first delta.
export function isReplyPlaceholder(message: SwarmMessage, setup?: WorktreeSetup) {
  if (message.provider === 'user' || message.provider === 'system' ||
      message.roleKind === 'user' || message.roleKind === 'tool') return false;
  return message.text === '…' || message.text === 'Running tools…' ||
    ((setup?.status === 'running' || setup?.status === 'ready') && message.text === setup.message);
}

export type SessionSortMode = 'latest_activity' | 'recent_used' | 'relevance' | 'oldest';

export type ContextCategory = 'instructions' | 'skills' | 'files' | 'toolOutput' | 'conversation';

/** One model request or window report. Missing measurements are never zero-filled. */
export interface ContextWindow {
  model?: string;
  basis?: 'input' | 'response' | 'reported';
  usedTokens?: number;
  maxTokens?: number;
  /** A model capacity fallback. The agent may compact earlier. */
  maxSource?: 'model';
  remainingTokens?: number;
  /** Approximate shares of usedTokens from visible transcript text only. */
  estimates?: Partial<Record<ContextCategory, number>>;
  unknownTokens?: number;
}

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
  contextWindow?: ContextWindow;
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

// Session detail only. Pending prompts aren't part of the agent's history yet.
export interface QueuedSoloMessage {
  id: string;
  text: string;
  interrupted?: boolean;
}

export interface SoloSession {
  id: string;
  ticket?: TicketLink;
  provider: RunProvider;
  /** This chat's model and effort. Blank fields leave the choice to the CLI. */
  settings?: AgentOptions;
  autonomyMode?: AutonomyMode;
  canChangeAutonomy?: boolean;
  nativeId?: string;
  title: string;
  summary: string;
  origin: 'rodeo' | 'playbook' | 'discovered';
  isInternalSubrun?: boolean;
  cwd: string;
  worktreePath?: string;
  worktreeSetup?: WorktreeSetup;
  branchName?: string;
  leaseMode: LeaseMode;
  status: AgentRunStatus;
  diffStat: string;
  transcriptPath?: string;
  telemetry?: SessionTelemetry;
  messages?: SwarmMessage[];
  queuedMessages?: QueuedSoloMessage[];
  createdAt?: string;
  updatedAt: string;
  lastUsedAt?: string;
}

// Guest-only projection. Never send device paths, native IDs or local session metadata.
export const guestQueueLimit = 3;
export interface GuestSoloState {
  providers: ProviderId[];
  provider: ProviderId;
  queue: { id: string; provider: ProviderId; text: string }[];
  status: SoloSession['status'];
  messages: SwarmMessage[];
  progress: string;
}

export interface PendingApproval {
  id: string;
  targetType: 'solo';
  targetId: string;
  provider: RunProvider;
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
// RODEO V2 DOMAIN MODEL: PROJECTS, GOALS, ROUTINES, RUNS & INBOX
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
  ciStatus: string;
  dataSources: string[];
  shipCommands: ShipCommand[];
  sessionCount?: number;
  createdAt: string;
  updatedAt: string;
}

// Live checkout details keyed by registered repository path, independent of GitHub Actions settings.
export type ProjectVcs = Record<string,
  | { kind: 'none' | 'unavailable' }
  | { kind: 'git'; branch?: string; commit?: string; remote?: { name: string; webUrl?: string } }
>;

export const integrationIds = ['gitlab', 'github-pr', 'github', 'jira'] as const;
export type IntegrationId = (typeof integrationIds)[number];
export type ReviewSource = 'gitlab' | 'github-pr';

export function isReviewSource(source: string): source is ReviewSource {
  return source === 'gitlab' || source === 'github-pr';
}

export function isIntegrationId(id: string): id is IntegrationId {
  return integrationIds.some(source => source === id);
}

export const defaultGithubQuery = 'assignee:@me';
export const defaultJiraJql = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';

export interface IntegrationSettings {
  gitlab: { enabled: boolean; host: string };
  'github-pr': { enabled: boolean };
  github: { enabled: boolean; query: string };
  // The Jira API token stays on the server. The browser only learns whether one is saved.
  jira: { enabled: boolean; site: string; email: string; jql: string; tokenSet: boolean };
}

export interface GithubUser {
  login: string;
  avatarUrl?: string;
}

// A local association, independent of code reviews and permission to update GitHub.
export interface TicketLink {
  id: string;
  source: 'github' | 'jira' | 'external';
  reference: string;
  url: string;
  title?: string;
}

export function parseTicketUrl(value: unknown) {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (text.length > 2048 || !/^https?:\/\//i.test(text) || /[\s\\]/.test(text)) return;
  try {
    const url = new URL(text);
    if (!url.username && !url.password) return url;
  } catch {
    return;
  }
}

export interface WorkItem {
  id: string;
  source: IntegrationId;
  kind: 'review' | 'assigned' | 'authored' | 'issue';
  reference: string;
  title: string;
  url: string;
  project: string;
  // GitHub keeps owner/repo in project even when the local project has a different name.
  projectId?: string;
  matchesGithubSearch?: boolean;
  assignees?: GithubUser[];
  labels?: string[];
  createdAt?: string;
  // Independent Solo sessions and Pipelines for this issue, newest first.
  issueRuns?: IssueRun[];
  author?: string;
  authorAvatarUrl?: string;
  status?: string;
  draft?: boolean;
  updatedAt: string;
  // Shared review details for GitLab merge requests and GitHub pull requests.
  mr?: {
    github?: { id: string; headOid: string; viewerDidAuthor: boolean };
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

export function isClosedGithubIssue(item: WorkItem) {
  return item.source === 'github' && item.status === 'Closed';
}

export function isGithubProgressLabel(name: string) {
  return /^(?:status\s*[:/]\s*)?(?:work[ _-]+)?in[ _-]+progress$/i.test(name.trim());
}

export interface WorkItemRun {
  runId: string;
  status: AgentRunStatus;
  startedAt: string;
  provider?: string;
}

export interface IssueRun extends WorkItemRun {
  title: string;
  sessionId: string;
  sessionKind: 'solo' | 'pipeline';
  provider: RunProvider;
}

export interface WorkQueue {
  enabled: IntegrationId[];
  githubViewer?: GithubUser;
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

export type RoutineTriggerKind = 'event' | 'schedule' | 'manual';
/** What a routine does: run a command, read metrics, or ask an agent (the other three). */
export type RoutineShape = 'command' | 'metrics' | 'prompt' | 'pipeline' | 'blueprint';
export type RoutineGateMode = 'auto' | 'plan_inbox' | 'worktree_inbox';
/** What a failed command or an incomplete metrics report leads to. */
export type RoutineOnFail = 'save' | 'inbox' | 'agent';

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
  reportSources?: ReportSource[];
  reportPeriod?: ReportPeriod;
  reportView?: ReportView;
  onFail?: RoutineOnFail;
  dedupeCursor?: string;
  lastScheduledSlot?: string;
  shape: RoutineShape;
  provider: ProviderId;
  workspaceMode: WorkspaceMode;
  gateMode: RoutineGateMode;
  /** The agent's instruction. For commands and metrics it applies when onFail is agent. */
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
  | 'live'
  | 'routine_ci'
  | 'routine_cron'
  | 'routine_fix'
  | 'routine_manual'
  | 'ship_command'
  | 'discovered_cli';

export interface RunRecord {
  id: string;
  ticket?: TicketLink;
  projectId: string;
  goalId?: string;
  routineId?: string;
  sessionId?: string;
  sessionKind: 'solo' | 'pipeline' | 'ship';
  provider: RunProvider | 'shell';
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
  prUrl?: string;
  externalEventId?: string;
  nativeId?: string;
  liveState?: SessionTelemetry['liveState'];
  totalTurns?: number;
  createdAt: string;
  updatedAt: string;
}

export type InboxEntry =
  | ({ type: 'action' } & InboxItem)
  | ({ type: 'briefing' } & Briefing);

export interface Briefing {
  id: string;
  projectId: string;
  routineId: string;
  sessionId: string;
  title: string;
  preview: string;
  createdAt: string;
  status: 'unread' | 'read' | 'archived';
}

export type InboxItemKind =
  | 'ci_fix_ready'
  | 'plan_approval'
  | 'goal_scorecard'
  | 'routine_failed';

export type InboxPrimaryAction =
  | 'ship_commit_push'
  | 'resume_approve'
  | 'open_draft_pr'
  | 'spawn_fix_run'
  | 'open_goal'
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
  choices?: string[];
  gatePartId?: string;
  gateKind?: string;
  gateRevision?: number;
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

export type ReportSource = 'supabase' | 'ga4' | 'searchConsole' | 'chatSessions';
export type ReportPeriod = 'previousWeek' | 'last7Days';

/** One result of a routine. */
export interface RoutineReading {
  id: string;
  routineId: string;
  /** The agent run that produced this result, or that a failed one started. */
  runId?: string;
  summary: string;
  measuredValue?: string;
  status: 'ok' | 'warn';
  rawOutput?: string;
  report?: ReportSnapshot;
  createdAt: string;
}

export interface RoutineView extends Routine {
  /** Latest first. */
  readings: RoutineReading[];
  running?: boolean;
  setupNeeded?: string[];
}

/** Commands and metrics save readings. Every other shape starts an agent. */
export function savesReadings(routine: Pick<Routine, 'shape'>) {
  return routine.shape === 'command' || routine.shape === 'metrics';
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
  provider?: RunProvider;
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
  provider: RunProvider | '';
  pipeline: boolean;
  mode?: 'auto' | 'solo';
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

export interface WorkSignal {
  state: 'live' | 'review' | 'waiting' | 'error';
  label: string;
}

const signalPriority = { live: 4, review: 3, error: 2, waiting: 1 };
export function leadingSignal(items: (WorkSignal | undefined)[]) {
  return items.reduce<WorkSignal | undefined>(
    (best, item) => (item && (!best || signalPriority[item.state] > signalPriority[best.state]) ? item : best),
    undefined
  );
}

export type * from './investigation.js';
export type * from './goalGraph.js';
export type * from './claims.js';
export type * from './goalParts.js';

export interface DashboardSnapshot {
  /** Session host OS and architecture, e.g. "macOS arm64". Older hosts omit it. */
  machinePlatform?: string;
  goalParts?: Record<string, import('./goalParts.js').GoalPartsSummary>;
  workSignals?: Record<string, import('./goalParts.js').WorkSignal>;
  investigationsEnabled?: boolean;
  acpAgents?: AcpAgent[];
  agentDefaults?: AgentDefaults;
  mrReview?: MrReviewSettings;
  launchPreferences?: LaunchPreferences;
  systemVersion?: number;
  projects: Project[];
  projectSuggestions?: ProjectSuggestion[];
  workQueue?: WorkQueue;
  goals: Goal[];
  routines: RoutineView[];
  runs: RunRecord[];
  /** Total non-pipeline runs; `runs` is only the most recent window. */
  runsTotal?: number;
  inbox: InboxEntry[];
  pipelines?: Pipeline[];
  solos: SoloSession[];
  approvals: PendingApproval[];
  rules: LearnedRule[];
  runtimes: {
    claude: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
    codex: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
    agy: { installed: boolean; path?: string; activeCount: number; vmAuthConfigured?: boolean };
  };
  bootstrap?: BootstrapStatus;
  defaultRepoPath: string;
}

export type ClientWsMessage =
  | { type: 'session.watch'; mode: 'summary' | 'delta' }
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
  | { type: 'pty.detach'; ptyKey: string }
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
  provider: RunProvider;
  pid?: number;
  model?: string;
  contextTokens?: number;
  contextWindow?: ContextWindow;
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
  | { type: 'memory.changed' }
  | { type: 'state.updated' }
  // Work finished or waits for its owner. Pages play a sound, even hidden ones that skip refreshes.
  | { type: 'work.ready' }
  | { type: 'message.created'; targetId: string; message: SwarmMessage }
  | { type: 'message.delta'; targetId: string; messageId: string; delta: string }
  // Delta clients prepend this many trailing steps from the previous frame for
  // the same target. Initial delivery and reconnect always carry a full window.
  | { type: 'session.progress'; progress: LiveRunProgress; retainedSteps?: number }
  | { type: 'pty.output'; ptyKey: string; data: string }
  | { type: 'pty.exit'; ptyKey: string; exitCode: number }
  | { type: 'live.item'; threadId: string; item: LiveItem }
  // What the host is doing for the latest Live question. No step means the turn ended without an answer.
  | { type: 'live.activity'; threadId: string; step?: string }
  | { type: 'toast'; message: string; level?: 'info' | 'success' | 'warn' };

// System configuration history is independent of application releases and run telemetry.
export type DefinitionKind = 'agent' | 'mr_review' | 'project' | 'goal' | 'routine' | 'rule';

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
  source: 'Server' | 'Scheduler' | 'Runs' | 'Upgrades' | 'History';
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
  /** Account-wide balance, separate from included usage and rate-limit resets. */
  credits?: { balance: number; currency?: string } | 'unlimited' | 'available' | 'none' | 'unavailable';
  resetCredits?: number;
  extraUsage?: { used: number; limit?: number; currency: string } | 'disabled';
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
  | ({ kind: 'routine'; shape: 'prompt' | 'command' | 'metrics' } & Pick<Routine,
      | 'title' | 'triggerKind' | 'cronExpr' | 'catchUpOnWake' | 'checkCommand' | 'reportSources'
      | 'onFail' | 'provider' | 'promptTemplate'>);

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

export interface TransferExport {
  folder: string;
  providers: ProviderId[];
  history: boolean;
}

export interface TransferPreview {
  fingerprint: string;
  projects: { name: string; existing: boolean }[];
  repos: { source: string; destination: string; project: string; remote?: string; existing: boolean }[];
  files: string[];
  historyFiles: number;
  runs: number;
}

export interface TransferImport {
  file: string;
  fingerprint: string;
  repos: { source: string; destination: string; clone: boolean }[];
}

export interface TransferResult {
  projects: number;
  runs: number;
  files: number;
  skipped: string[];
  cloned: number;
  file?: string;
}
import type { LiveItem } from './live.js';
export * from './memory.js';
export * from './library.js';
export * from './live.js';
