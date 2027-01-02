import type {
  AdminHealthSnapshot,
  VmAccount, VmAccountProvider, VmAccountAction,
  LaunchReference,
  LaunchAttachment,
  LaunchMention,
  AgentOptions,
  AgentQuota,
  TokenUsageHistory,
  AgentDefaults,
  MrReviewSettings,
  LaunchPreferences,
  LiveStepItem,
  SystemInventory,
  AutonomyMode,
  ClientWsMessage,
  DashboardSnapshot,
  DefinitionDraft,
  DefinitionRef,
  SystemLogEntry,
  SystemVersion,
  UpgradePreview,
  UpgradeActivity,
  UpgradeStreamEvent,
  GitDiffSummary,
  Goal,
  LearnedRule,
  Pipeline,
  PipelinePattern,
  PipelinePlanPatch,
  PipelineTaskProvider,
  Project,
  ProjectIcon,
  ProjectVcs,
  ProjectWorktrees, WorktreeRecipe,
  TransferExport, TransferImport, TransferPreview, TransferResult,
  ProviderId, RunProvider, AcpConfig, AcpAgent, AcpId,
  Routine,
  RoutineGateMode,
  RsiBlueprint,
  RunRecord,
  SearchHit,
  SearchStats,
  ServerWsMessage,
  SessionSortMode,
  SmartShipPreview,
  SoloSession,
  IntegrationId,
  IntegrationSettings,
  ReviewSource,
  WorkQueue,
} from '@rodeo/protocol';
import { BrowserTransport } from './browserTransport';
import { BrowserE2eSocket, isBrowserE2eActive } from './e2e/browserE2eClient';
import { apiFetch, localToken } from './localAccess';

export type CloudTrustedDevice = {
  deviceId: string;
  publicKey: string;
  role: 'admin' | 'browser' | 'peer';
  name?: string;
  addedAt: string;
  expiresAt?: string;
  expired: boolean;
};

export type CloudActiveBrowserSession = {
  sessionId: string;
  browserDeviceId: string;
  browserName: string;
  mode: 'allow_once' | 'remember_30d';
  approvedByDeviceId?: string;
  createdAt: string;
  expiresAt: string;
};

export type CloudTrustedDevicesResponse = {
  enforced: boolean;
  devices: CloudTrustedDevice[];
  activeSessions?: CloudActiveBrowserSession[];
};

export type CloudPendingBrowserApproval = {
  challengeId: string;
  browserDeviceId: string;
  browserName: string;
  requestedAt: string;
  expiresAt: string;
};

export type CloudPairingSession = {
  sessionId: string;
  state: 'waiting' | 'pending_confirm' | 'completed' | 'cancelled' | 'expired';
  macId: string;
  macName: string;
  macPublicKey: string;
  expiresAt: string;
  uri?: string;
  claim?: {
    deviceId: string;
    publicKey: string;
    deviceName: string;
    claimedAt: string;
    confirmCode: string;
  };
};

// Fastify uses this 404 for an unregistered route. A registered preview route
// can also return 404 when the requested file or session no longer exists.
export class MissingApiRoute extends Error {}
export class RemoteSessionExpired extends Error {}

// A stalled remote read must eventually release any refreshes queued behind it.
function workspaceSignal(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(60_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await apiFetch(url, { ...init, headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    let message = errText;
    try {
      const body = JSON.parse(errText);
      message = body.message || body.error || errText;
    } catch {
      // Some endpoints return plain text.
    }
    if (res.status === 404 && message === `Route ${init?.method || 'GET'}:${url} not found`) {
      throw new MissingApiRoute(message);
    }
    throw new Error(message || `HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function previewUpgrade(
  body: {
    baseVersion: number;
    prompt?: string;
    scope?: DefinitionRef;
    mentions?: DefinitionRef[];
    projectIds?: string[];
    restoreVersion?: number;
  },
  update: (event: UpgradeActivity) => void,
  signal: AbortSignal
): Promise<UpgradePreview> {
  return streamActivity('/api/upgrades/preview', body, update, 'preview', signal);
}

async function streamActivity(
  url: string,
  body: unknown,
  update: (event: UpgradeActivity) => void,
  kind: 'preview',
  signal?: AbortSignal
): Promise<UpgradePreview> {
  const response = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || data.error || 'Request failed.');
    return data;
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Could not open the activity stream.');
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const frame: UpgradeStreamEvent = JSON.parse(line);
        if (frame.type === 'error') throw new Error(frame.message);
        if (frame.type === 'preview' && kind === 'preview') return frame.preview;
        if (frame.type === 'activity') update(frame.event);
      }
      if (done) throw new Error('The preview stream ended early. No changes were saved.');
    }
  } finally {
    reader.releaseLock();
  }
}

export const sessionFiles = (id: string) => `/api/sessions/${encodeURIComponent(id)}/files` as const;
export const pipelineFiles = (id: string, taskId: string) =>
  `/api/pipelines/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/files` as const;
export type FileSource = ReturnType<typeof sessionFiles | typeof pipelineFiles>;

export interface WorkspaceFile {
  path: string;
  id: string;
  version?: string;
  snapshot?: string;
  snapshots: { id: string; savedAt: number }[];
  grants?: { id: string; recipient: string; expires: number }[];
  canManage: boolean;
  content: string;
  truncated: boolean;
  binary?: boolean;
  mediaType?: string;
  isDirectory?: boolean;
  entries?: string[];
}

function readPreview(source: FileSource, id: string, snapshot?: string, signal?: AbortSignal) {
  const query = snapshot ? '?snapshot=' + encodeURIComponent(snapshot) : '';
  return jsonFetch<WorkspaceFile>(`${source}/${encodeURIComponent(id)}/preview${query}`, { signal });
}

export const api = {
  briefing: (id: string) => jsonFetch<{ body: string }>(`/api/inbox/${encodeURIComponent(id)}/briefing`),
  setBriefing: (id: string, status: import('@rodeo/protocol').Briefing['status'] | 'restore') =>
    jsonFetch<{ ok: boolean }>(`/api/inbox/${encodeURIComponent(id)}/briefing`, {
      method: 'POST', body: JSON.stringify({ status }),
    }),
  goalGraph: (goalId: string, signal?: AbortSignal, runId?: string) =>
    jsonFetch<import('@rodeo/protocol').GoalGraph>(
      '/api/goals/' +
        encodeURIComponent(goalId) +
        '/graph' +
        (runId ? '?run=' + encodeURIComponent(runId) : ''),
      { signal }
    ),
  goalParts: (id: string, signal?: AbortSignal, runId?: string) =>
    jsonFetch<import('@rodeo/protocol').GoalPartsView>(
      `/api/goals/${encodeURIComponent(id)}/parts${runId ? '?run=' + encodeURIComponent(runId) : ''}`,
      { signal }
    ),
  goalPartsHistory: (id: string, signal?: AbortSignal) =>
    jsonFetch<{
      pastRuns: import('@rodeo/protocol').ClaimRunSummary[];
      trackRecords: import('@rodeo/protocol').FlowTrackRecord[];
    }>(`/api/goals/${encodeURIComponent(id)}/parts/history`, { signal }),
  goalPartsDiff: (id: string, runId?: string, signal?: AbortSignal) =>
    jsonFetch<import('@rodeo/protocol').GoalPartsDiff>(
      `/api/goals/${encodeURIComponent(id)}/parts/diff${runId ? '?run=' + encodeURIComponent(runId) : ''}`,
      { signal }
    ),
  openGoalPartsStudio: (id: string) =>
    jsonFetch<{ runId: string; branch?: string; worktreePath?: string }>(
      `/api/goals/${encodeURIComponent(id)}/parts/studio`,
      { method: 'POST', body: '{}' }
    ),
  goalPartsLive: (id: string, signal?: AbortSignal) =>
    jsonFetch<import('@rodeo/protocol').GoalPartsLive>(`/api/goals/${encodeURIComponent(id)}/parts/live`, { signal }),
  sendGoalParts: (id: string, command: import('@rodeo/protocol').GoalPartsCommand) =>
    jsonFetch<import('@rodeo/protocol').GoalPartsView | { ok: true }>(`/api/goals/${encodeURIComponent(id)}/parts`, {
      method: 'POST',
      body: JSON.stringify(command),
    }),
  getSystemLogs: (after: number) => jsonFetch<SystemLogEntry[]>('/api/system/logs?after=' + after),
  vmAccounts: () => jsonFetch<Record<VmAccountProvider, VmAccount>>('/api/system/vm-accounts'),
  vmAccountAction: (provider: VmAccountProvider, action: VmAccountAction) =>
    jsonFetch<VmAccount>('/api/system/vm-accounts', {
      method: 'POST', headers: { 'x-rodeo-account': '1' }, body: JSON.stringify({ provider, action }),
    }),
  acpConfigs: () => jsonFetch<AcpConfig[]>('/api/system/acp'),
  connectAcp: (config: AcpConfig) => jsonFetch<AcpAgent>('/api/system/acp', {
    method: 'PUT', body: JSON.stringify(config),
  }),
  removeAcp: (id: AcpId) => jsonFetch('/api/system/acp/' + encodeURIComponent(id), { method: 'DELETE' }),
  getAgentModels: () => jsonFetch<Record<ProviderId, string[]>>('/api/system/models'),
  saveAgentDefaults: (settings: AgentDefaults, baseVersion: number) =>
    jsonFetch<{ version: number; settings: AgentDefaults }>('/api/system/agents', {
      method: 'PUT',
      body: JSON.stringify({ settings, baseVersion }),
    }),
  saveMrReview: (settings: MrReviewSettings, baseVersion: number) =>
    jsonFetch<{ version: number; settings: MrReviewSettings }>('/api/system/mr-review', {
      method: 'PUT',
      body: JSON.stringify({ settings, baseVersion }),
    }),
  saveLaunchPreferences: (preferences: LaunchPreferences) =>
    jsonFetch<LaunchPreferences>('/api/preferences/launch', {
      method: 'PUT',
      body: JSON.stringify(preferences),
    }),
  getSystemInventory: () => jsonFetch<SystemInventory>('/api/system/inventory'),
  getTokenUsage: () => jsonFetch<TokenUsageHistory>('/api/system/token-usage'),
  getAdminHealth: (probe = false) =>
    jsonFetch<AdminHealthSnapshot>(`/api/system/admin-health${probe ? '?probe=1' : ''}`),
  resetAdminHealth: () =>
    jsonFetch<AdminHealthSnapshot>('/api/system/admin-health/reset', { method: 'POST' }),
  getQuota: (provider: ProviderId, refresh = false) =>
    jsonFetch<AgentQuota>(`/api/system/quota/${provider}${refresh ? '?refresh=1' : ''}`),
  getUpgrades: () => jsonFetch<{ versions: SystemVersion[] }>('/api/upgrades'),
  previewUpgrade,
  applyUpgrade: (token: string) => jsonFetch<{ version: number }>('/api/upgrades/apply', {
    method: 'POST', body: JSON.stringify({ token }),
  }),

  // Time a fresh request to the Mac itself, including the gateway and mesh.
  async pingMachine(signal: AbortSignal) {
    const start = performance.now();
    const response = await apiFetch('/api/health', {
      headers: { 'X-Rodeo-Session': 'check' }, cache: 'no-store', redirect: 'error', signal,
    });
    if (response.status === 401 && response.headers.get('X-Rodeo-Session') === 'expired') {
      throw new RemoteSessionExpired();
    }
    if (!response.ok || (await response.json()).ok !== true) throw Error('Health check failed');
    const name = response.headers.get('X-Rodeo-Device-Name');
    return { name: name && decodeURIComponent(name), ms: Math.round(performance.now() - start) };
  },

  getSnapshot: (signal?: AbortSignal) => jsonFetch<DashboardSnapshot>('/api/snapshot', { signal: workspaceSignal(signal) }),

  sessionCommands: (id: string, signal: AbortSignal) =>
    jsonFetch<string[]>(`/api/sessions/${encodeURIComponent(id)}/commands`, { signal: workspaceSignal(signal) }),

  sessionCost: (id: string, signal: AbortSignal) =>
    jsonFetch<{ usd?: number; partial?: boolean }>(`/api/sessions/${encodeURIComponent(id)}/cost`, { signal: workspaceSignal(signal) }),

  getSessionDetail: (
    id: string,
    q?: string,
    touch = false,
    limit?: number,
    includeTools = true,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    if (touch) qs.set('touch', '1');
    if (limit) qs.set('limit', String(limit));
    if (!includeTools) qs.set('tools', '0');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return jsonFetch<
      | { kind: 'pipeline'; pipeline: Pipeline; run?: RunRecord }
      | { kind: 'solo'; solo: SoloSession; run?: RunRecord }
    >(`/api/sessions/${encodeURIComponent(id)}${suffix}`, { signal: workspaceSignal(signal) });
  },

  rescanDisk: () =>
    jsonFetch<{ ok: boolean; stats?: SearchStats; projectSuggestions?: number; iconsUpdated?: number }>('/api/discovery/rescan', {
      method: 'POST',
      body: '{}',
    }),

  regenerateProjectIcon: (projectId: string) =>
    jsonFetch<{ ok: boolean; icon: ProjectIcon }>(`/api/projects/${encodeURIComponent(projectId)}/icon`, {
      method: 'POST',
      body: '{}',
    }),

  stopSolo: (soloId: string) =>
    jsonFetch<{ ok: boolean; killed: number }>(`/api/solos/${encodeURIComponent(soloId)}/stop`, {
      method: 'POST',
      body: '{}',
    }),

  setSoloAutonomy: (soloId: string, autonomyMode: AutonomyMode) =>
    jsonFetch<{ ok: boolean }>(`/api/solos/${encodeURIComponent(soloId)}/autonomy`, {
      method: 'POST',
      body: JSON.stringify({ autonomyMode }),
    }),

  setSoloSettings: (soloId: string, settings: AgentOptions) =>
    jsonFetch<{ ok: boolean }>(`/api/solos/${encodeURIComponent(soloId)}/settings`, {
      method: 'POST',
      body: JSON.stringify(settings),
    }),

  sendSoloMessage: (soloId: string, text: string, images?: LaunchAttachment[], texts?: string[], mentions?: LaunchMention[]) =>
    jsonFetch<{ ok: boolean; queued?: boolean; queuedId?: string }>(`/api/solos/${encodeURIComponent(soloId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text, images, texts, mentions }),
    }),

  updateSoloQueue: (soloId: string, messageId: string, action: 'remove' | 'resume' | 'retry') =>
    jsonFetch<{ ok: boolean }>(`/api/solos/${encodeURIComponent(soloId)}/queue/${encodeURIComponent(messageId)}/${action}`, {
      method: 'POST',
      body: '{}',
    }),

  getGitDiff: (targetPath: string, baseBranch = 'main') =>
    jsonFetch<GitDiffSummary>(
      `/api/git/diff?path=${encodeURIComponent(targetPath)}&base=${encodeURIComponent(baseBranch)}`
    ),

  createRule: (body: { title: string; ruleContent: string; impact?: string; targetRepo?: string }) =>
    jsonFetch<{ rule: LearnedRule }>('/api/rules', { method: 'POST', body: JSON.stringify(body) }),

  distillRule: (targetId: string) =>
    jsonFetch<{ rule: LearnedRule }>('/api/rules/distill', {
      method: 'POST',
      body: JSON.stringify({ targetId }),
    }),

  syncRule: (id: string) =>
    jsonFetch<{ rule: LearnedRule; writtenFiles: string[] }>(`/api/rules/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
      body: '{}',
    }),

  dismissRule: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/rules/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      body: '{}',
    }),

  draftRsiBlueprint: (body: { title: string; targetRepo?: string; goalHint?: string }) =>
    jsonFetch<{ blueprint: RsiBlueprint; warning?: string }>(
      '/api/routines/blueprint/draft',
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  search: (params: {
    q: string;
    provider?: string;
    role?: string;
    repo?: string;
    sort?: SessionSortMode;
    hideInternal?: boolean;
    limit?: number;
  }, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    qs.set('q', params.q);
    if (params.provider) qs.set('provider', params.provider);
    if (params.role) qs.set('role', params.role);
    if (params.repo) qs.set('repo', params.repo);
    if (params.sort) qs.set('sort', params.sort);
    if (params.hideInternal === false) qs.set('hideInternal', '0');
    if (params.limit) qs.set('limit', String(params.limit));
    return jsonFetch<{ hits: SearchHit[]; stats: SearchStats }>(`/api/search?${qs.toString()}`, {
      signal: workspaceSignal(signal),
    });
  },

  getSearchStats: () => jsonFetch<SearchStats>('/api/search/stats'),

  // ---- V2 ENDPOINTS: RUNS, PROJECTS, GOALS, ROUTINES, INBOX & SMART SHIP ----
  launchReferences: () => jsonFetch<LaunchReference[]>('/api/runs/references'),
  launchRun: (body: {
    memories?: import('@rodeo/protocol').MemoryRef[];
    mentions?: LaunchMention[];
    githubIssueId?: string;
    ticketId?: string;
    projectId?: string;
    goalId?: string;
    provider?: RunProvider;
    mode?: 'auto' | 'solo' | 'pipeline';
    pipelinePattern?: PipelinePattern;
    contenders?: RunProvider[];
    judgeProvider?: PipelineTaskProvider;
    useAiArchitect?: boolean;
    instruction: string;
    images?: LaunchAttachment[];
    texts?: string[];
    title?: string;
    repoPath?: string;
    useWorktree?: boolean;
    gateMode?: RoutineGateMode;
    settings?: AgentOptions;
  }) =>
    jsonFetch<{
      ok: boolean;
      run?: RunRecord;
      pipeline?: Pipeline;
      solo?: SoloSession;
      reasoning?: string;
      targetId: string;
      targetKind: 'solo' | 'pipeline';
    }>('/api/runs/launch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  setRunTicket: (id: string, url: string | null) =>
    jsonFetch<{ ok: boolean }>(`/api/runs/${encodeURIComponent(id)}/ticket`, {
      method: 'PUT', body: JSON.stringify({ url }),
    }),

  getPipeline: (id: string) =>
    jsonFetch<{ pipeline: Pipeline; run?: RunRecord }>(`/api/pipelines/${encodeURIComponent(id)}`),

  async getWorkspaceFile(source: FileSource, path: string, signal?: AbortSignal, parentId?: string) {
    const selector = localToken() ? { path } : {
      key: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path))),
        byte => byte.toString(16).padStart(2, '0')).join(''),
    };
    const { id } = await jsonFetch<{ id: string }>(source + '/resolve', {
      method: 'POST', body: JSON.stringify({ ...selector, parentId }), signal,
    });
    return readPreview(source, id, undefined, signal);
  },
  readPreview,
  saveSnapshot: (source: FileSource, file: WorkspaceFile) =>
    jsonFetch<{ id: string }>(`${source}/${file.id}/snapshots`, {
      method: 'POST', body: JSON.stringify({ version: file.version }),
    }),
  deleteSnapshot: (source: FileSource, file: WorkspaceFile) =>
    jsonFetch(`${source}/${file.id}/snapshots/${file.snapshot}`, { method: 'DELETE' }),

  createPipelineDraft: (body: {
    sourceRunId?: string;
    projectId?: string;
    goalId?: string;
    problemId?: string;
    title?: string;
    objective: string;
    repoPath?: string;
    pattern?: PipelinePattern;
    contenders?: RunProvider[];
    workspacePolicy?: 'readonly' | 'isolated_worktrees';
    judgeProvider?: PipelineTaskProvider;
    criteria?: string[];
    checkCommands?: string[];
    useDynamicArchitect?: boolean;
  }) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline; run: RunRecord }>('/api/pipelines', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePipeline: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/pipelines/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  updatePipelinePlan: (id: string, patch: PipelinePlanPatch) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/plan`,
      { method: 'PUT', body: JSON.stringify(patch) }
    ),

  iteratePipelineTopology: (id: string, prompt: string, provider?: ProviderId) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/iterate`,
      { method: 'POST', body: JSON.stringify({ prompt, provider }) }
    ),

  restorePipelineRevision: (id: string, revision: number) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/restore`,
      { method: 'POST', body: JSON.stringify({ revision }) }
    ),

  executePipeline: (
    id: string,
    body?: {
      approveGateForStageId?: string;
      judgeProvider?: RunProvider;
      judgeAgentOptions?: AgentOptions;
      judgeInstruction?: string;
    }
  ) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/execute`,
      { method: 'POST', body: JSON.stringify(body || {}) }
    ),

  runPipelineJudge: (
    id: string,
    body: {
      provider: RunProvider;
      agentOptions?: AgentOptions;
      instruction?: string;
      addAsSecondOpinion?: boolean;
    }
  ) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/judge`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  promotePipelineTask: (id: string, taskId: string, cleanupUnselectedWorktrees = true) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/promote`,
      { method: 'POST', body: JSON.stringify({ taskId, cleanupUnselectedWorktrees }) }
    ),

  synthesizePipeline: (
    id: string,
    body: {
      provider?: RunProvider;
      agentOptions?: AgentOptions;
      sourceTaskIds?: string[];
      instruction?: string;
      autoExecute?: boolean;
    }
  ) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/synthesize`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  stopPipeline: (id: string) =>
    jsonFetch<{ ok: boolean; killed: number; pipeline?: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/stop`,
      { method: 'POST', body: '{}' }
    ),

  convertPipelineToSolo: (
    id: string,
    provider?: RunProvider,
    useWorktree = true,
    agentOptions?: AgentOptions
  ) =>
    jsonFetch<{
      ok: boolean;
      solo: SoloSession;
      run?: RunRecord;
      targetId: string;
      targetKind: 'solo';
    }>(`/api/pipelines/${encodeURIComponent(id)}/switch-to-solo`, {
      method: 'POST',
      body: JSON.stringify({ provider, useWorktree, agentOptions }),
    }),

  assignRunGoal: (runId: string, goalId: string | null) =>
    jsonFetch<{ ok: boolean; run?: RunRecord }>(
      `/api/runs/${encodeURIComponent(runId)}/goal`,
      {
        method: 'POST',
        body: JSON.stringify({ goalId }),
      }
    ),

  logRunMetric: (runId: string, measuredValue: string, summary?: string, metricLabel?: string) =>
    jsonFetch<{ ok: boolean; run: RunRecord }>(
      `/api/runs/${encodeURIComponent(runId)}/metric`,
      {
        method: 'POST',
        body: JSON.stringify({ measuredValue, summary, metricLabel }),
      }
    ),

  integrations: () => jsonFetch<IntegrationSettings>('/api/integrations'),

  updateIntegration: (id: IntegrationId, body: Record<string, unknown>) =>
    jsonFetch<IntegrationSettings>(`/api/integrations/${id}`, { method: 'PUT', body: JSON.stringify(body) }),

  testIntegration: (id: IntegrationId) =>
    jsonFetch<{ ok: boolean; account: string }>(`/api/integrations/${id}/test`, { method: 'POST', body: '{}' }),

  dismissWorkItem: (itemId: string, dismissed: boolean) =>
    jsonFetch<{ ok: boolean }>('/api/integrations/dismiss', { method: 'POST', body: JSON.stringify({ itemId, dismissed }) }),

  approveRequest: (source: ReviewSource, itemId: string, head?: string) =>
    jsonFetch<{ ok: boolean }>(`/api/integrations/${source}/approve`, { method: 'POST', body: JSON.stringify({ itemId, head }) }),

  // Pass a queue item ID or the run ID of an open review session.
  reviewRequest: (source: ReviewSource, target: { itemId: string } | { runId: string }) =>
    jsonFetch<{ ok: boolean; runId: string; repoPath: string | null; reused: boolean }>(`/api/integrations/${source}/review`, {
      method: 'POST',
      body: JSON.stringify(target),
    }),

  refreshWorkQueue: () => jsonFetch<WorkQueue>('/api/integrations/refresh', { method: 'POST', body: '{}' }),

  acceptProjectSuggestion: (repoPath: string) =>
    jsonFetch<{ project: Project; moved: number }>('/api/projects/suggestions/accept', {
      method: 'POST',
      body: JSON.stringify({ repoPath }),
    }),

  dismissProjectSuggestion: (repoPath: string) =>
    jsonFetch<{ ok: boolean }>('/api/projects/suggestions/dismiss', {
      method: 'POST',
      body: JSON.stringify({ repoPath }),
    }),

  transferDownloads: () => jsonFetch<string[]>('/api/system/transfer/downloads'),
  exportWorkspace: (options: TransferExport) =>
    jsonFetch<TransferResult>('/api/system/transfer/export', { method: 'POST', body: JSON.stringify(options) }),
  previewWorkspace: (file: string) =>
    jsonFetch<TransferPreview>('/api/system/transfer/preview', { method: 'POST', body: JSON.stringify({ file }) }),
  importWorkspace: (options: TransferImport) =>
    jsonFetch<TransferResult>('/api/system/transfer/import', { method: 'POST', body: JSON.stringify(options) }),
  getProjectWorktrees: (id: string) =>
    jsonFetch<ProjectWorktrees>(`/api/projects/${encodeURIComponent(id)}/worktrees`),
  saveWorktreeRecipe: (id: string, repo: string, recipe: WorktreeRecipe | null) =>
    jsonFetch(`/api/projects/${encodeURIComponent(id)}/worktrees`, { method: 'PUT', body: JSON.stringify({ repo, recipe }) }),
  setWorktreeRetention: (id: string, days: ProjectWorktrees['autoCleanupDays']) =>
    jsonFetch(`/api/projects/${encodeURIComponent(id)}/worktrees/retention`,
      { method: 'PUT', body: JSON.stringify({ days }) }),
  cleanWorktree: (id: string, path: string) =>
    jsonFetch<{ removed: boolean; reason?: string }>(`/api/projects/${encodeURIComponent(id)}/worktrees/cleanup`,
      { method: 'POST', body: JSON.stringify({ path }) }),
  retryWorktreeSetup: (id: string) =>
    jsonFetch(`/api/solos/${encodeURIComponent(id)}/retry-setup`, { method: 'POST' }),
  getProjectVcs: () => jsonFetch<ProjectVcs>('/api/projects/vcs'),

  deleteProject: (id: string, version: number) =>
    jsonFetch<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}?version=${version}`, {
      method: 'DELETE',
    }),

  saveProject: (body: Partial<Project> & { name: string; primaryRepo: string }) =>
    jsonFetch<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  draftDefinition: (kind: DefinitionDraft['kind'], prompt: string) =>
    jsonFetch<DefinitionDraft>('/api/definitions/draft', {
      method: 'POST',
      body: JSON.stringify({ kind, prompt }),
    }),

  logGoalMetrics: (id:string, values: Record<string,string>) =>
    jsonFetch<{ok:boolean}>(`/api/goals/${encodeURIComponent(id)}/measurements`, {
      method: 'POST', body: JSON.stringify({ values }),
    }),

  saveGoal: (body: Partial<Goal> & { title: string; projectId: string }) =>
    jsonFetch<{ goal: Goal }>('/api/goals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteGoal: (goalId: string, version?: number) =>
    jsonFetch<{ ok: boolean }>(`/api/goals/${encodeURIComponent(goalId)}${version === undefined ? '' : '?version=' + version}`, {
      method: 'DELETE',
    }),

  saveRoutine: (body: Partial<Routine> & { title: string; projectId: string }) =>
    jsonFetch<{ routine: Routine }>('/api/routines', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  toggleRoutine: (routineId: string) =>
    jsonFetch<{ routine: Routine }>(`/api/routines/${encodeURIComponent(routineId)}/toggle`, {
      method: 'POST',
      body: '{}',
    }),

  /** Commands and metrics start in the background. Only an agent has a run to open. */
  invokeRoutine: (routineId: string, opts?: { repoOverride?: string; focusOverride?: string }) =>
    jsonFetch<{ ok: boolean; solo?: SoloSession; run?: RunRecord }>(
      `/api/routines/${encodeURIComponent(routineId)}/invoke`,
      {
        method: 'POST',
        body: JSON.stringify(opts || {}),
      }
    ),

  runRoutines: (projectId: string, shape: 'command' | 'metrics') =>
    jsonFetch<{ ok: boolean; started: number }>('/api/routines/run', {
      method: 'POST',
      body: JSON.stringify({ projectId, shape }),
    }),

  deleteRoutine: (routineId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/routines/${encodeURIComponent(routineId)}`, {
      method: 'DELETE',
    }),

  resolveInboxItem: (
    inboxId: string,
    action: 'approve_resume' | 'spawn_fix' | 'acknowledge' | 'dismiss',
    note?: string
  ) =>
    jsonFetch<{ ok: boolean; resumedSessionId?: string; spawnedSessionId?: string }>(
      `/api/inbox/${encodeURIComponent(inboxId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ action, note }),
      }
    ),

  previewShip: (projectId: string, repoPath?: string) => {
    const qs = new URLSearchParams({ projectId });
    if (repoPath) qs.set('repoPath', repoPath);
    return jsonFetch<SmartShipPreview>(`/api/ship/preview?${qs.toString()}`);
  },

  commitAndPush: (body: {
    projectId: string;
    repoPath?: string;
    files: string[];
    commitMessage: string;
    push?: boolean;
    inboxId?: string;
  }) =>
    jsonFetch<{ ok: boolean; output: string; run: RunRecord }>('/api/ship/commit-push', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  executeShipCommand: (body: { projectId: string; commandId: string; inboxId?: string }) =>
    jsonFetch<{ ok: boolean; output: string; run: RunRecord }>('/api/ship/command', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  cloudDevices: () => jsonFetch<CloudTrustedDevicesResponse>('/api/cloud/devices'),
  setCloudDevicesEnforced: (enforced: boolean) =>
    jsonFetch<CloudTrustedDevicesResponse>('/api/cloud/devices/enforce', {
      method: 'POST',
      body: JSON.stringify({ enforced }),
    }),
  revokeCloudDevice: (deviceId: string) =>
    jsonFetch<CloudTrustedDevicesResponse & { removed: boolean }>(
      `/api/cloud/devices/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE' },
    ),
  resetCloudDevices: () =>
    jsonFetch<CloudTrustedDevicesResponse>('/api/cloud/devices/reset', { method: 'POST' }),
  startCloudPairing: () => jsonFetch<CloudPairingSession>('/api/cloud/pair/start', { method: 'POST' }),
  cloudPairingStatus: (sessionId: string) =>
    jsonFetch<CloudPairingSession>(`/api/cloud/pair/${encodeURIComponent(sessionId)}/status`),
  confirmCloudPairing: (sessionId: string) =>
    jsonFetch<CloudPairingSession>(`/api/cloud/pair/${encodeURIComponent(sessionId)}/confirm`, {
      method: 'POST',
    }),
  cancelCloudPairing: (sessionId: string) =>
    jsonFetch<CloudPairingSession>(`/api/cloud/pair/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
    }),
  cloudPendingApprovals: () =>
    jsonFetch<{ approvals: CloudPendingBrowserApproval[]; activeSessions: CloudActiveBrowserSession[] }>(
      '/api/cloud/approvals',
    ),
  denyCloudApproval: (challengeId: string) =>
    jsonFetch<{ challengeId: string; state: string }>(
      `/api/cloud/approvals/${encodeURIComponent(challengeId)}/deny`,
      { method: 'POST' },
    ),
};

type WsListener = (msg: ServerWsMessage) => void;

export class RodeoWsHub extends EventTarget {
  private ws?: WebSocket | BrowserTransport | BrowserE2eSocket;
  private useBaseline = false;
  private listeners = new Set<WsListener>();
  private queue: ClientWsMessage[] = [];
  private terminals = new Map<string, () => void>();
  private reconnectTimer?: number;
  private failures = 0;
  private lastActivity = 0;
  private lastMessage = -Infinity;
  private progress: 'summary' | 'delta' = 'delta';

  public receivedSince(start: number) {
    return this.connected && this.lastMessage >= start;
  }

  public watchProgress(mode: 'summary' | 'delta') {
    if (this.progress === mode) return;
    this.progress = mode;
    if (this.connected) this.send({ type: 'session.watch', mode });
  }

  public get transportMeasurement() {
    return this.ws instanceof BrowserTransport ? this.ws.measurement : undefined;
  }

  public get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  public wake() {
    if ((this.listeners.size || this.terminals.size) && !this.connected) {
      this.connect();
    }
  }

  public recover(outageStart: number) {
    if (!this.listeners.size && !this.terminals.size) return;
    // A socket can still report OPEN after sleep or a network change. Keep
    // any connection that started or delivered events during the outage.
    if (this.ws && !this.transportMeasurement && this.lastActivity <= outageStart) {
      const stale = this.ws;
      this.ws = undefined;
      stale.close();
    }
    this.connect();
    // Refresh over HTTP even if the WebSocket upgrade remains unavailable.
    for (const listener of this.listeners) listener({ type: 'state.updated' });
  }

  public connect = () => {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.cancelRetry();
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const token = localToken();
    const mode = this.progress;
    const e2e = isBrowserE2eActive();
    const upgrade = !e2e && !this.useBaseline && !token && proto === 'wss' && typeof WebTransport !== 'undefined'
      && window.location.hostname.endsWith('.remote.rdo.run')
      && window.location.hostname !== 'guest.remote.rdo.run'
      && new URLSearchParams(window.location.search).get('webtransport') !== '0';
    const ws = e2e
      ? new BrowserE2eSocket(mode)
      : upgrade
        ? new BrowserTransport(mode)
        : new WebSocket(`${proto}://${window.location.host}/ws?progress=${mode}`, token ? ['rodeo', token] : []);
    this.ws = ws;
    this.lastMessage = -Infinity;
    this.lastActivity = performance.now();
    // Progress replay starts with a full window, independent of the old socket.
    const steps = new Map<string, LiveStepItem[]>();

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastActivity = performance.now();
      this.failures = 0;
      if (mode !== this.progress) this.send({ type: 'session.watch', mode: this.progress });
      for (const attach of this.terminals.values()) attach();
      for (const listener of this.listeners) listener({ type: 'state.updated' });
      this.dispatchEvent(new Event('open'));
      for (const m of this.queue) ws.send(JSON.stringify(m));
      this.queue.length = 0;
    };

    ws.onmessage = (ev: { data: string }) => {
      if (this.ws !== ws) return;
      this.lastActivity = performance.now();
      try {
        const msg = JSON.parse(String(ev.data)) as ServerWsMessage;
        this.lastMessage = this.lastActivity;
        if (msg.type === 'session.progress') {
          const p = msg.progress;
          if (msg.retainedSteps) {
            const retained = steps.get(p.targetId)?.slice(-msg.retainedSteps) ?? [];
            p.recentSteps = retained.concat(p.recentSteps ?? []);
            delete msg.retainedSteps;
          }
          if (p.phase === 'done' || !p.recentSteps) steps.delete(p.targetId);
          else steps.set(p.targetId, p.recentSteps);
        }
        for (const fn of this.listeners) fn(msg);
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      if (upgrade) this.useBaseline = true;
      this.ws = undefined;
      if (!this.listeners.size && !this.terminals.size) return;
      // Retry a short interruption quickly. Spread out retries during outages.
      const delay = Math.min(20_000, 500 * 2 ** this.failures++);
      this.reconnectTimer = window.setTimeout(this.connect, delay * (0.75 + Math.random() * 0.25));
      window.addEventListener('online', this.connect, { once: true });
    };
  };

  private cancelRetry() {
    if (this.reconnectTimer === undefined) return;
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    window.removeEventListener('online', this.connect);
  }

  private releaseIfIdle() {
    if (this.listeners.size || this.terminals.size) return;
    this.cancelRetry();
    // React may resubscribe in the same commit. Leaving the workspace should
    // close its transport without affecting the host's running shells.
    queueMicrotask(() => {
      if (this.listeners.size || this.terminals.size) return;
      const ws = this.ws;
      this.ws = undefined;
      this.queue.length = 0;
      this.failures = 0;
      ws?.close();
    });
  }

  public subscribe(fn: WsListener): () => void {
    if (this.reconnectTimer === undefined) this.connect();
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
      this.releaseIfIdle();
    };
  }

  public attachTerminal(request: Extract<ClientWsMessage, { type: 'pty.attach' }>) {
    const { ptyKey } = request;
    let attached = false;
    const attach = () => {
      this.send(attached ? { type: 'pty.replay', ptyKey } : request);
      attached = true;
    };
    this.terminals.set(ptyKey, attach);
    this.connect();
    if (this.connected) attach();
    return () => {
      if (this.terminals.get(ptyKey) !== attach) return;
      this.terminals.delete(ptyKey);
      if (this.connected) this.send({ type: 'pty.detach', ptyKey });
      this.releaseIfIdle();
    };
  }

  public send(msg: ClientWsMessage) {
    this.connect();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else {
      this.queue.push(msg);
    }
  }
}

export const wsHub = new RodeoWsHub();

if (typeof window !== 'undefined') {
  window.addEventListener('rodeo:e2e-lock', () => {
    (wsHub as unknown as { cancelRetry: () => void; ws?: { close: () => void } }).cancelRetry();
    const current = (wsHub as unknown as { ws?: { close: () => void } }).ws;
    (wsHub as unknown as { ws?: undefined }).ws = undefined;
    current?.close();
  });
}
