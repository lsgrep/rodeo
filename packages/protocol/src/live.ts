export type LiveAccessMode = 'host_key' | 'managed';

export interface LiveQuotaSummary {
  quotaExhausted: boolean;
  remainingMicrodollars?: number;
  talkSecondsUsed?: number;
}

export interface LiveStatus {
  configured: boolean;
  apiVersion: number;
  features: {
    ask: boolean;
    act: boolean;
    talk: boolean;
  };
  allowConversationText: boolean;
  modes?: LiveAccessMode[];
  policyVersion?: number;
  quota?: LiveQuotaSummary;
}

export interface LiveCallHandle {
  handle: string;
  threadId: string;
  allowConversationText: boolean;
  allowedProjectIds?: string[];
  expiresAt: string;
}

export interface LiveThread {
  id: string;
  title: string;
  projectId?: string;
  summary: string;
  activeRecordIds: string[];
  createdAt: string;
  updatedAt: string;
  lastMessageAt?: string;
  itemCount?: number;
}

export interface LiveCardBase {
  kind: string;
  title: string;
  summary: string;
}

export interface LiveRunCard extends LiveCardBase {
  kind: 'run';
  recordId: string;
  sessionId?: string;
  status: string;
  provider: string;
  projectId?: string;
  projectName?: string;
  currentStep?: string;
  diffStat?: string;
  updatedAt?: string;
}

export interface LivePipelineCard extends LiveCardBase {
  kind: 'pipeline';
  recordId: string;
  status: string;
  projectId?: string;
  projectName?: string;
  stages: { id: string; name: string; status: string }[];
  waitingGate?: string;
  updatedAt?: string;
}

export interface LiveNeedsYouCard extends LiveCardBase {
  kind: 'needs_you';
  recordId: string;
  itemKind: 'inbox' | 'approval';
  severity?: string;
  sessionId?: string;
  pipelineId?: string;
  createdAt?: string;
}

export interface LiveChangesCard extends LiveCardBase {
  kind: 'changes';
  recordId: string;
  sessionId?: string;
  diffStat?: string;
  filesChanged?: number;
  additions?: number;
  removals?: number;
}

export interface LiveRoutineCard extends LiveCardBase {
  kind: 'routine';
  recordId: string;
  enabled: boolean;
  scheduleLabel: string;
  lastStatus?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  projectName?: string;
  promptTemplate?: string;
  checkCommand?: string;
}

export interface LiveGoalCard extends LiveCardBase {
  kind: 'goal';
  recordId: string;
  status: string;
  metricLabel?: string;
  baselineValue?: string;
  currentValue?: string;
  targetValue?: string;
  progress?: number;
  projectName?: string;
  brief?: string;
}

export interface LiveTableCard extends LiveCardBase {
  kind: 'table';
  columns: string[];
  rows: (string | number | boolean | null)[][];
  timeRange?: string;
  truncated?: boolean;
}

export interface LiveChoiceCard extends LiveCardBase {
  kind: 'choice';
  options: { id: string; label: string; detail?: string; prompt: string }[];
}

export interface LiveOpenCard extends LiveCardBase {
  kind: 'open';
  destination:
    | 'inbox'
    | 'running'
    | 'sessions'
    | 'pipelines'
    | 'projects'
    | 'settings'
    | 'session'
    | 'pipeline';
  recordId?: string;
}

export interface LiveProposalEditable {
  provider?: string;
  useWorktree?: boolean;
  title?: string;
  text?: string;
  cronExpr?: string;
  enabled?: boolean;
  metricLabel?: string;
  targetValue?: string;
}

export interface LiveProposalCard extends LiveCardBase {
  kind: 'proposal';
  proposalId: string;
  command: string;
  state: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed' | 'unknown';
  fields: { label: string; value: string }[];
  detail?: string;
  editable?: LiveProposalEditable;
}

export interface LiveReceiptCard extends LiveCardBase {
  kind: 'receipt';
  proposalId: string;
  command: string;
  state: 'succeeded' | 'cancelled' | 'failed' | 'unknown';
  recordKind?: string;
  recordId?: string;
  completedAt: string;
}

export type LiveCard =
  | LiveRunCard
  | LivePipelineCard
  | LiveNeedsYouCard
  | LiveChangesCard
  | LiveRoutineCard
  | LiveGoalCard
  | LiveTableCard
  | LiveChoiceCard
  | LiveOpenCard
  | LiveProposalCard
  | LiveReceiptCard;

export interface LiveItem {
  id: string;
  threadId: string;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  text: string;
  cards?: LiveCard[];
  toolSummary?: string;
  createdAt: string;
}

export type LiveProposalState =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'cancelled'
  | 'failed'
  | 'unknown';

export interface LiveProposal {
  id: string;
  threadId: string;
  command: string;
  payload: Record<string, unknown>;
  targetKind?: string;
  targetId?: string;
  targetRevision?: string;
  state: LiveProposalState;
  result?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface LiveBriefing {
  generatedAt: string;
  headline: string;
  deltaSummary?: string;
  needsYouCount: number;
  runningCount: number;
  nextRoutineLabel?: string;
  cards: LiveCard[];
}

export interface LiveThreadDetail {
  thread: LiveThread;
  items: LiveItem[];
  briefing: LiveBriefing;
}
