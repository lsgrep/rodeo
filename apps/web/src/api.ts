import type {
  ActiveMonitor,
  LaunchReference,
  LaunchMention,
  AgentQuota,
  AgentDefaults,
  MrReviewSettings,
  LaunchPreferences,
  SystemInventory,
  AutonomyMode,
  BootstrapStatus,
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
  LearnedRule,
  Pipeline,
  PipelinePattern,
  PipelinePlanPatch,
  PipelineTaskProvider,
  Playbook,
  Project,
  ProjectIcon,
  ProviderId,
  Routine,
  RoutineGateMode,
  RsiBlueprint,
  RsiLoop,
  RunRecord,
  SearchHit,
  SearchStats,
  ServerWsMessage,
  SessionSortMode,
  SmartShipPreview,
  SoloSession,
  Swarm,
  TaskMasterIntakeResponse,
  TaskMasterRoutePlan,
  WorkspaceMode,
  IntegrationId,
  IntegrationSettings,
  WorkQueue,
} from '@rodeo/protocol';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    let message = errText;
    try {
      const body = JSON.parse(errText);
      message = body.message || body.error || errText;
    } catch {
      // Some endpoints return plain text.
    }
    throw new Error(message || `HTTP ${res.status}`);
  }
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
  const response = await fetch('/api/upgrades/preview', {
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
      pending += decoder.decode(value, {stream: !done});
      const lines = pending.split('\n');
      pending = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const frame: UpgradeStreamEvent = JSON.parse(line);
        if (frame.type === 'error') throw new Error(frame.message);
        if (frame.type === 'preview') return frame.preview;
        if (frame.type === 'activity') update(frame.event);
      }
      if (done) throw new Error('The preview stream ended early. No changes were saved.');
    }
  } finally {
    reader.releaseLock();
  }
}

export const api = {
  getSystemLogs: (after: number) => jsonFetch<SystemLogEntry[]>('/api/system/logs?after=' + after),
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
  getQuota: (provider: ProviderId, refresh = false) =>
    jsonFetch<AgentQuota>(`/api/system/quota/${provider}${refresh ? '?refresh=1' : ''}`),
  getUpgrades: () => jsonFetch<{ versions: SystemVersion[] }>('/api/upgrades'),
  previewUpgrade,
  applyUpgrade: (token: string) => jsonFetch<{ version: number }>('/api/upgrades/apply', {
    method: 'POST', body: JSON.stringify({ token }),
  }),

  getSnapshot: () => jsonFetch<DashboardSnapshot>('/api/snapshot'),

  getSessionDetail: (
    id: string,
    q?: string,
    touch = false,
    limit?: number,
    includeTools = true
  ) => {
    const qs = new URLSearchParams();
    if (q) qs.set('q', q);
    if (touch) qs.set('touch', '1');
    if (limit) qs.set('limit', String(limit));
    if (!includeTools) qs.set('tools', '0');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return jsonFetch<
      | { kind: 'pipeline'; pipeline: Pipeline; run?: RunRecord }
      | { kind: 'swarm'; swarm: Swarm; run?: RunRecord }
      | { kind: 'solo'; solo: SoloSession; run?: RunRecord }
    >(`/api/sessions/${encodeURIComponent(id)}${suffix}`);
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

  pretrustAll: () =>
    jsonFetch<{ ok: boolean; bootstrap: BootstrapStatus }>('/api/bootstrap/pretrust', {
      method: 'POST',
      body: '{}',
    }),

  dispatchSwarm: (body: {
    title?: string;
    objective: string;
    repoPath?: string;
    pattern?: 'collaborative' | 'arena' | 'playbook';
    masterProvider?: ProviderId;
    workspaceMode?: WorkspaceMode;
    autonomyMode?: AutonomyMode;
    members?: { provider: ProviderId; role: string; instruction?: string }[];
  }) => jsonFetch<{ swarm: Swarm }>('/api/swarms', { method: 'POST', body: JSON.stringify(body) }),

  auditSwarmWithMaster: (swarmId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/swarms/${encodeURIComponent(swarmId)}/master-audit`, {
      method: 'POST',
      body: '{}',
    }),

  setSwarmMasterProvider: (swarmId: string, masterProvider: ProviderId) =>
    jsonFetch<{ ok: boolean }>(`/api/swarms/${encodeURIComponent(swarmId)}/master-provider`, {
      method: 'POST',
      body: JSON.stringify({ masterProvider }),
    }),

  resolveEscalation: (escalationId: string, action: 'resume' | 'dismiss', note?: string) =>
    jsonFetch<{ ok: boolean }>(`/api/escalations/${encodeURIComponent(escalationId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action, note }),
    }),

  stopSwarm: (swarmId: string) =>
    jsonFetch<{ ok: boolean; killed: number }>(`/api/swarms/${encodeURIComponent(swarmId)}/stop`, {
      method: 'POST',
      body: '{}',
    }),

  closeSwarm: (swarmId: string, opts?: { permanent?: boolean; reason?: string }) =>
    jsonFetch<{ ok: boolean; deleted: boolean; worktreeCleaned: boolean }>(
      `/api/swarms/${encodeURIComponent(swarmId)}/close`,
      {
        method: 'POST',
        body: JSON.stringify(opts || {}),
      }
    ),

  reopenSwarm: (swarmId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/swarms/${encodeURIComponent(swarmId)}/reopen`, {
      method: 'POST',
      body: '{}',
    }),

  closeFailedSwarms: (opts?: { includeStalled?: boolean; permanent?: boolean }) =>
    jsonFetch<{ ok: boolean; closedCount: number }>('/api/swarms/close-failed', {
      method: 'POST',
      body: JSON.stringify(opts || {}),
    }),

  retrySwarmMember: (swarmId: string, memberIdx: number) =>
    jsonFetch<{ ok: boolean }>(
      `/api/swarms/${encodeURIComponent(swarmId)}/members/${memberIdx}/retry`,
      { method: 'POST', body: '{}' }
    ),

  sendSwarmMessage: (swarmId: string, target: string, text: string, images?: string[], texts?: string[]) =>
    jsonFetch<{ ok: boolean }>(`/api/swarms/${encodeURIComponent(swarmId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ target, text, images, texts }),
    }),

  dispatchSolo: (body: {
    provider: ProviderId;
    title?: string;
    prompt: string;
    repoPath?: string;
    useWorktree?: boolean;
    autonomyMode?: AutonomyMode;
  }) => jsonFetch<{ solo: SoloSession }>('/api/solos', { method: 'POST', body: JSON.stringify(body) }),

  stopSolo: (soloId: string) =>
    jsonFetch<{ ok: boolean; killed: number }>(`/api/solos/${encodeURIComponent(soloId)}/stop`, {
      method: 'POST',
      body: '{}',
    }),

  sendSoloMessage: (soloId: string, text: string, images?: string[], texts?: string[]) =>
    jsonFetch<{ ok: boolean }>(`/api/solos/${encodeURIComponent(soloId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text, images, texts }),
    }),

  getGitDiff: (targetPath: string, baseBranch = 'main') =>
    jsonFetch<GitDiffSummary>(
      `/api/git/diff?path=${encodeURIComponent(targetPath)}&base=${encodeURIComponent(baseBranch)}`
    ),

  mergeWorktree: (body: {
    targetId?: string;
    worktreePath: string;
    repoPath: string;
    branchName: string;
    baseBranch?: string;
    commitTitle?: string;
  }) => jsonFetch<{ ok: boolean; message: string }>('/api/git/merge', { method: 'POST', body: JSON.stringify(body) }),

  createApproval: (body: {
    targetType: 'swarm' | 'solo';
    targetId: string;
    provider: ProviderId;
    agentLabel: string;
    title: string;
    command: string;
    cwd: string;
  }) => jsonFetch('/api/approvals', { method: 'POST', body: JSON.stringify(body) }),

  resolveApproval: (id: string, allow: boolean) =>
    jsonFetch<{ ok: boolean; output: string }>(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ allow }),
    }),

  createPlaybook: (body: {
    title: string;
    tag?: string;
    description: string;
    steps: Playbook['steps'];
    cronSchedule?: string;
  }) => jsonFetch<{ playbook: Playbook }>('/api/playbooks', { method: 'POST', body: JSON.stringify(body) }),

  invokePlaybook: (id: string, repoPath?: string, workspaceMode?: WorkspaceMode) =>
    jsonFetch<{ swarm: Swarm }>(`/api/playbooks/${encodeURIComponent(id)}/invoke`, {
      method: 'POST',
      body: JSON.stringify({ repoPath, workspaceMode }),
    }),

  updatePlaybookConfig: (
    id: string,
    body: {
      cronSchedule?: string;
      workspaceMode?: WorkspaceMode;
      autonomyMode?: AutonomyMode;
      defaultRepoPath?: string;
    }
  ) =>
    jsonFetch<{ playbook: Playbook }>(`/api/playbooks/${encodeURIComponent(id)}/config`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createMonitor: (body: Partial<ActiveMonitor> & { title: string }) =>
    jsonFetch<{ monitor: ActiveMonitor }>('/api/monitors', { method: 'POST', body: JSON.stringify(body) }),

  toggleMonitor: (id: string) =>
    jsonFetch<{ monitor: ActiveMonitor }>(`/api/monitors/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: '{}',
    }),

  triggerMonitor: (id: string) =>
    jsonFetch<{ triggered: boolean; session?: SoloSession; output: string }>(
      `/api/monitors/${encodeURIComponent(id)}/trigger`,
      { method: 'POST', body: '{}' }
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

  draftRsiBlueprint: (body: { title: string; targetRepo?: string; objectiveHint?: string }) =>
    jsonFetch<{ tag: string; description: string; blueprint: RsiBlueprint; warning?: string }>(
      '/api/rsi-loops/draft',
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),

  saveRsiLoop: (body: {
    id?: string;
    title: string;
    tag?: string;
    description?: string;
    provider?: ProviderId;
    targetRepo?: string;
    workspaceMode?: WorkspaceMode;
    blueprint: RsiBlueprint;
  }) =>
    jsonFetch<{ loop: RsiLoop }>('/api/rsi-loops', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  runRsiLoop: (
    id: string,
    opts?: { focusOverride?: string; provider?: ProviderId; workspaceMode?: WorkspaceMode }
  ) =>
    jsonFetch<{ ok: boolean; solo: SoloSession; loop: RsiLoop }>(
      `/api/rsi-loops/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
        body: JSON.stringify(opts || {}),
      }
    ),

  deleteRsiLoop: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/rsi-loops/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  search: (params: {
    q: string;
    provider?: string;
    role?: string;
    repo?: string;
    sort?: SessionSortMode;
    hideInternal?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set('q', params.q);
    if (params.provider) qs.set('provider', params.provider);
    if (params.role) qs.set('role', params.role);
    if (params.repo) qs.set('repo', params.repo);
    if (params.sort) qs.set('sort', params.sort);
    if (params.hideInternal === false) qs.set('hideInternal', '0');
    if (params.limit) qs.set('limit', String(params.limit));
    return jsonFetch<{ hits: SearchHit[]; stats: SearchStats }>(`/api/search?${qs.toString()}`);
  },

  getSearchStats: () => jsonFetch<SearchStats>('/api/search/stats'),

  taskMasterIntake: (
    rawInput: string,
    autoDispatch = true,
    preferredProvider: ProviderId = 'claude'
  ) =>
    jsonFetch<TaskMasterIntakeResponse>('/api/task-master/intake', {
      method: 'POST',
      body: JSON.stringify({ rawInput, autoDispatch, preferredProvider }),
    }),

  taskMasterExecutePlan: (plan: TaskMasterRoutePlan) =>
    jsonFetch<{ targetKind: 'swarm' | 'solo'; targetId: string }>(
      '/api/task-master/execute-plan',
      {
        method: 'POST',
        body: JSON.stringify({ plan }),
      }
    ),

  // ---- V2 ENDPOINTS: RUNS, PROJECTS, ROUTINES, INBOX & SMART SHIP ----
  launchReferences: () => jsonFetch<LaunchReference[]>('/api/runs/references'),
  launchRun: (body: {
    mentions?: LaunchMention[];
    projectId?: string;
    provider?: ProviderId;
    mode?: 'auto' | 'solo' | 'pipeline';
    pipelinePattern?: PipelinePattern;
    contenders?: ProviderId[];
    judgeProvider?: PipelineTaskProvider;
    useAiArchitect?: boolean;
    instruction: string;
    images?: string[];
    texts?: string[];
    title?: string;
    repoPath?: string;
    useWorktree?: boolean;
    gateMode?: RoutineGateMode;
  }) =>
    jsonFetch<{
      ok: boolean;
      run?: RunRecord;
      pipeline?: Pipeline;
      reasoning?: string;
      targetId: string;
      targetKind: 'solo' | 'swarm' | 'pipeline';
    }>('/api/runs/launch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPipeline: (id: string) =>
    jsonFetch<{ pipeline: Pipeline; run?: RunRecord }>(`/api/pipelines/${encodeURIComponent(id)}`),

  getPipelineTaskFile: (id: string, taskId: string, relPath: string) =>
    jsonFetch<{
      path: string;
      content: string;
      truncated: boolean;
      binary?: boolean;
      isDirectory?: boolean;
      entries?: string[];
    }>(
      `/api/pipelines/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/file?path=${encodeURIComponent(relPath)}`
    ),

  createPipelineDraft: (body: {
    projectId?: string;
    title?: string;
    objective: string;
    repoPath?: string;
    pattern?: PipelinePattern;
    contenders?: ProviderId[];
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
      judgeProvider?: ProviderId;
      judgeInstruction?: string;
    }
  ) =>
    jsonFetch<{ ok: boolean; pipeline: Pipeline }>(
      `/api/pipelines/${encodeURIComponent(id)}/execute`,
      { method: 'POST', body: JSON.stringify(body || {}) }
    ),

  runPipelineJudge: (
    id: string,
    body: { provider: ProviderId; instruction?: string; addAsSecondOpinion?: boolean }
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
      provider?: ProviderId;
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

  convertPipelineToSolo: (id: string, provider?: ProviderId, useWorktree = true) =>
    jsonFetch<{
      ok: boolean;
      solo: SoloSession;
      run?: RunRecord;
      targetId: string;
      targetKind: 'solo';
    }>(`/api/pipelines/${encodeURIComponent(id)}/switch-to-solo`, {
      method: 'POST',
      body: JSON.stringify({ provider, useWorktree }),
    }),

  integrations: () => jsonFetch<IntegrationSettings>('/api/integrations'),

  updateIntegration: (id: IntegrationId, body: Record<string, unknown>) =>
    jsonFetch<IntegrationSettings>(`/api/integrations/${id}`, { method: 'PUT', body: JSON.stringify(body) }),

  testIntegration: (id: IntegrationId) =>
    jsonFetch<{ ok: boolean; account: string }>(`/api/integrations/${id}/test`, { method: 'POST', body: '{}' }),

  dismissWorkItem: (itemId: string, dismissed: boolean) =>
    jsonFetch<{ ok: boolean }>('/api/integrations/dismiss', { method: 'POST', body: JSON.stringify({ itemId, dismissed }) }),

  approveMergeRequest: (itemId: string) =>
    jsonFetch<{ ok: boolean }>('/api/integrations/gitlab/approve', { method: 'POST', body: JSON.stringify({ itemId }) }),

  // Pass an item ID from the Merge Requests page, or the run ID of an open review session.
  reviewMergeRequest: (target: { itemId: string } | { runId: string }) =>
    jsonFetch<{ ok: boolean; runId: string; repoPath: string | null; reused: boolean }>('/api/integrations/gitlab/review', {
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

  invokeRoutine: (routineId: string, opts?: { repoOverride?: string; focusOverride?: string }) =>
    jsonFetch<{ ok: boolean; kind: string; solo?: SoloSession; swarm?: Swarm; run?: RunRecord }>(
      `/api/routines/${encodeURIComponent(routineId)}/invoke`,
      {
        method: 'POST',
        body: JSON.stringify(opts || {}),
      }
    ),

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

  deleteCheck: (checkId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/checks/${encodeURIComponent(checkId)}`, {
      method: 'DELETE',
    }),

  runChecksNow: (projectId?: string, checkId?:string) =>
    jsonFetch<{ ok: boolean; executed: number }>('/api/checks/run', {
      method: 'POST',
      body: JSON.stringify({ projectId, checkId }),
    }),
};

type WsListener = (msg: ServerWsMessage) => void;

class RodeoWsHub {
  private ws?: WebSocket;
  private listeners = new Set<WsListener>();
  private queue: ClientWsMessage[] = [];
  private terminals = new Map<string, () => void>();
  private reconnectTimer?: number;

  public get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  public connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${window.location.host}/ws`);

    this.ws.onopen = () => {
      for (const attach of this.terminals.values()) attach();
      for (const listener of this.listeners) listener({ type: 'state.updated' });
      while (this.queue.length > 0) {
        const m = this.queue.shift()!;
        this.ws?.send(JSON.stringify(m));
      }
    };

    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerWsMessage;
        for (const fn of this.listeners) fn(msg);
      } catch {
        // ignore
      }
    };

    this.ws.onclose = () => {
      if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
    };
  }

  public subscribe(fn: WsListener): () => void {
    this.connect();
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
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
      if (this.terminals.get(ptyKey) === attach) this.terminals.delete(ptyKey);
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
