import { launchRepository } from '@rodeo/protocol';
import { registerLibrary } from './libraryRoutes.js';
import { registerIdleLearning } from './services/idleLearning.js';
import { autoMemoryAsync, launchMemoryAsync } from './services/memoryRecall.js';
import { registerMemoryRoutes } from './memoryRoutes.js';
import { registerLiveRoutes } from './live/routes.js';
import { createGoalRecord } from './live/commands.js';
import { worktreeEnvironment } from './services/worktreeSetup.js';
import { registerWorktreeRoutes } from './worktreeRoutes.js';
import { registerAcpRoutes, runProviderSchema } from './acpRoutes.js';
import { registerFileRoutes } from './services/fileSnapshots.js';
import { Integrations, findLocalRepo, reReviewPrompt, reviewKey, reviewPrompt } from './services/integrations.js';
import { issueTicket, manualTicket, queuedTicket, ticketKeys } from './services/tickets.js';
import { isCovered, repoRootFor, suggestProjects } from './services/projectSuggestions.js';
import { githubProjectLinks } from './services/projectVcs.js';
import {
  designProjectIconsWithAi,
  discoverRepoIcon,
  generateHeuristicProjectIcon,
  syncProjectIcons,
} from './services/projectIcons.js';
import { previewAgent } from './services/previewAgent.js';
import { accountManager, registerAccounts } from './apple/accounts.js';
import { isolatedProviderConfigured } from './apple/gateway.js';
import {
  agentSchema,
  launchAgentOptionsSchema,
  launchOptionsSchema,
  modelChoices,
} from './services/agentDefaults.js';
import { mrReviewSchema } from './services/mrReview.js';
import { z } from 'zod';
import { registerSystemLog } from './db/systemLog.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { registerSessionFileRoute } from './services/filePreview.js';
import { ruleTargets, workspaceRoot } from './services/workspaceAccess.js';
import { meshSockets, protectHost, issueToken, supportsNativeLive } from './runtime/access.js';
import { apiCompression, matchesEtag, workspaceResponse } from './runtime/workspaceResponse.js';
import { sessionPaths } from './runtime/paths.js';
import websocket from '@fastify/websocket';
import { registerWebStaticRoutes } from './webStatic.js';
import { workspaceEvents } from './runtime/workspaceEvents.js';
import {
  agentName, isAcp, type AgentOptions, type RunProvider,
  hasCronSchedule,
  savesReadings,
  isIntegrationId,
  isReviewSource,
  type AutonomyMode,
  type ClientWsMessage,
  type DashboardSnapshot,
  type InboxItem,
  type IssueRun,
  type LaunchAttachment,
  type LearnedRule,
  type Pipeline,
  type Project,
  type ProviderId,
  type RoutineGateMode,
  type RunRecord,
  type RuleTargetFile,
  type ServerWsMessage,
  type SessionSortMode,
  type SoloSession,
  type ProjectSuggestion,
  type WorkQueue,
} from '@rodeo/protocol';
import { launchReferences } from './services/launchReferences.js';
import { registerVideoUploads } from './services/videoUploads.js';
import { discardQueuedAttachments, launchBodyLimit, prepareFollowUp, prepareLaunch, readAttachment } from './services/launchImages.js';
import { RODEO_HOME, RodeoDb } from './db/database.js';
import { LocalSessionDiscovery } from './discovery/localScanner.js';
import { sessionMessages } from './discovery/sessionMessages.js';
import { HistoricalSearchIndexer } from './discovery/historicalIndexer.js';
import { sessionCost, TokenHistory } from './discovery/tokenUsage.js';
import {
  buildSoloTelemetry,
  liveClaudeSignature,
  sessionTranscriptPath,
  scanLiveClaudeProcesses,
} from './discovery/liveSessionTelemetry.js';
import { GitService } from './git/gitService.js';
import { SessionChanges } from './git/sessionChanges.js';
import { PtyManager } from './pty/ptyManager.js';
import { hasActiveAgents, isTargetProcessActive, resolveCliBinary } from './adapters/cliRunner.js';
import { getBootstrapStatus, pretrustLocalWorkspaces } from './adapters/agentBootstrap.js';
import { SessionOrchestrator } from './orchestrator/sessionOrchestrator.js';
import { PipelineOrchestrator } from './orchestrator/pipelineOrchestrator.js';
import { registerPipelineRoutes } from './pipelineRoutes.js';
import { draftStructuredRsiBlueprint } from './orchestrator/rsiDrafter.js';
import { RoutineEngine } from './services/routineEngine.js';
import { routineViews } from './services/routineView.js';
import { getAgentQuota } from './services/agentQuota.js';
import { getSystemInventory } from './services/systemInventory.js';
import { registerUpgradeRoutes } from './upgradeRoutes.js';
import type { RegisterServerExtension } from './extension.js';
import { registerTransferRoutes } from './transfer/routes.js';
import { registerDefinitionRoutes } from './definitionRoutes.js';
import { CloudAccount, machinePlatform } from './cloud/account.js';
import { BrowserE2eManager, registerBrowserE2eRoutes } from './cloud/browserE2e.js';
import { Mesh } from './cloud/mesh.js';
import { DevicePairing } from './cloud/pairing.js';
import { registerRunAlerts, RunAlerts, runEvent } from './cloud/runAlerts.js';
import { registerCloudRoutes } from './cloud/routes.js';
import { isFounderIdentity, registerAdminHealthRoutes } from './services/adminHealth.js';
import { RuleSyncService } from './services/ruleSyncService.js';
import { SmartShipService } from './services/smartShipService.js';

import { hasPendingWork, runInBackground, trackHandlers } from './runtime/work.js';

export async function createSessionHost(
  repoRoot: string,
  webDist: string,
  registerExtension?: RegisterServerExtension
) {
  const app = Fastify({ logger: false });
  const token = issueToken(RODEO_HOME);
  await app.register(websocket, {
    options: {
      maxPayload: 1024 * 1024,
      perMessageDeflate: { threshold: 256 },
    },
  });
  protectHost(app, token);
  app.addHook('onSend', apiCompression);
  let httpMutationSeq = 0;
  app.addHook('onResponse', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      httpMutationSeq++;
    }
  });
  trackHandlers(app);

  const { connect, broadcast: rawBroadcast, streamContext, hasTerminalSubscriber, revision: eventsRevision, stats: realtimeStats } = workspaceEvents();
  let onStateBroadcast: (() => void) | undefined;
  const broadcast = (msg: ServerWsMessage) => {
    rawBroadcast(msg);
    if (msg.type === 'state.updated' || msg.type === 'work.ready') {
      onStateBroadcast?.();
    }
  };
  const goalsEnabled = Boolean(registerExtension);

  const db = new RodeoDb(repoRoot);
  registerSystemLog(app, db.activity);
  registerSessionFileRoute(app, db);
  db.activity.record('Server', 'Starting Rodeo · configuration v' + db.versions.current());
  const git = new GitService();
  const indexer = new HistoricalSearchIndexer(db);
  const integrations = new Integrations(
    () => db.integrationSettings(),
    settings => db.saveIntegrationSettings(settings),
    RODEO_HOME,
    undefined,
    undefined,
    () => {
      db.refreshTickets(integrations.workQueue().items.map(issueTicket).filter(t => t !== undefined));
      broadcast({ type: 'state.updated' });
    },
    undefined,
    () => githubProjectLinks(db.listProjects(false)),
  );
  integrations.start();
  const withWorkItemRuns = (queue: WorkQueue, recent: RunRecord[] = []): WorkQueue => {
    if (!queue.items.length) return queue;
    const links = db.workItemRuns();
    const byId = new Map(recent.map(run => [run.id, run]));
    return {
      ...queue,
      items: queue.items.map(item => {
        if (item.kind === 'issue') {
          const linked = ticketKeys(item).flatMap(key => links.get(key) ?? [])
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
          const issueRuns = linked.flatMap<IssueRun>(({ runId, startedAt }) => {
            const run = byId.get(runId) ?? db.getRun(runId);
            if (!run?.sessionId || run.provider === 'shell' || (run.sessionKind !== 'solo' && run.sessionKind !== 'pipeline')) return [];
            return [{
              runId, startedAt, title: run.title, status: run.status,
              provider: run.provider, sessionId: run.sessionId, sessionKind: run.sessionKind,
            }];
          });
          return issueRuns.length ? { ...item, issueRuns } : item;
        }
        if (!isReviewSource(item.source)) return item;
        const reviewRuns = (links.get(reviewKey(item)) ?? []).flatMap(link => {
          const run = byId.get(link.runId) ?? db.getRun(link.runId);
          if (!run) return [];
          // Backfill old MR links and follow repository renames for PRs linked by node ID.
          if (!run.prUrl || (item.mr?.github && run.prUrl !== item.url)) db.setRunPrUrl(run.id, item.url);
          return [{ runId: run.id, status: run.status, startedAt: link.startedAt, provider: run.provider }];
        });
        return reviewRuns.length ? { ...item, reviewRun: reviewRuns[0], reviewRuns } : item;
      }),
    };
  };
  let projectSuggestions: ProjectSuggestion[] = [];
  const aiIconInFlight = new Set<string>();
  const upgradeIconsInBackground = (targets: Project[]) => {
    const queue = targets.filter((p) => !aiIconInFlight.has(p.id));
    if (!queue.length) return;
    const agentSettings = db.versions.agents();
    if (!resolveCliBinary(agentSettings.provider)) return;
    for (const p of queue) aiIconInFlight.add(p.id);
    const existingColors = db
      .listProjects(false)
      .flatMap((p) => (p.icon?.kind === 'vector' && p.icon.source === 'ai' ? [p.icon.color] : []));
    void designProjectIconsWithAi(queue, previewAgent(agentSettings).complete, existingColors)
      .then((designed) => {
        if (!designed.size) return;
        for (const [id, icon] of designed) {
          const current = db.getProject(id);
          if (current && current.icon?.source !== 'repo') {
            db.setProjectIcon(id, icon);
          }
        }
        db.activity.record(
          'History',
          `Generated ${designed.size} custom project ${designed.size === 1 ? 'icon' : 'icons'}`
        );
        broadcast({ type: 'state.updated' });
      })
      .catch(() => {
        // Keep the instant semantic vector icons if CLI quota or auth is unavailable.
      })
      .finally(() => {
        for (const p of queue) aiIconInFlight.delete(p.id);
      });
  };
  const refreshProjectIcons = () => {
    const { updated, needsAi } = syncProjectIcons(db);
    if (needsAi.length && process.env.RODEO_AUTO_ICON_AI === '1') {
      upgradeIconsInBackground(needsAi);
    }
    return updated;
  };
  let projectSuggestionsSeq = 0;
  const refreshProjectSuggestions = () => {
    projectSuggestions = suggestProjects(
      db.listSolos(700).filter(solo => !solo.isInternalSubrun),
      db.listProjects(false),
      db.dismissedProjectSuggestions(),
    );
    projectSuggestionsSeq++;
  };
  let orchestratorRef: SessionOrchestrator | undefined;
  const discovery = new LocalSessionDiscovery(
    db,
    () => {
      db.syncSessionsToRuns();
      refreshProjectSuggestions();
      indexer.indexAllIncremental({ liveThrottle: true });
      broadcast({ type: 'state.updated' });
    },
    (changedPath) => orchestratorRef?.isManagedTranscriptPath(changedPath) ?? false
  );
  const ptyMgr = new PtyManager(broadcast, () => db.versions.agents(), hasTerminalSubscriber);
  const orchestrator = new SessionOrchestrator(
    db,
    git,
    broadcast,
    (slotOrNativeKey) => ptyMgr.releaseAgentPtysForTarget(slotOrNativeKey, slotOrNativeKey),
    (slotKey, data) => ptyMgr.emitHeadlessMirrorChunk(slotKey, data),
    goalsEnabled
  );
  orchestratorRef = orchestrator;
  const pipelineOrchestrator = new PipelineOrchestrator(db, git, broadcast, {
    busyWorktree: (dir, id) => ptyMgr.usesWorktree(dir) || orchestrator.isStartingSolo(id),
    onReleaseSlotPty: (slotOrNativeKey) =>
      ptyMgr.releaseAgentPtysForTarget(slotOrNativeKey, slotOrNativeKey),
    onEmitSlotAnsi: (slotKey, data) => ptyMgr.emitHeadlessMirrorChunk(slotKey, data),
  });
  registerMemoryRoutes(app, db);
  registerIdleLearning(app, db);
  db.memories.onChanged = () => broadcast({ type: 'memory.changed' });
  registerWorktreeRoutes(app, db, git, orchestrator, pipelineOrchestrator.cleanup, broadcast);
  const beforePipelineStart = async (pipeline: Pipeline) => {
    if (pipeline.status !== 'draft' || !pipeline.githubIssue) return;
    await integrations.startGithubIssue(pipeline.githubIssue, pipeline.projectId);
    const current = db.getPipeline(pipeline.id);
    if (current?.status !== 'draft' || current.planRevision !== pipeline.planRevision || current.githubIssue?.id !== pipeline.githubIssue.id)
      throw Object.assign(new Error('The pipeline changed during the GitHub update. Review it again.'), { statusCode: 409 });
  };
  registerPipelineRoutes(app, db, pipelineOrchestrator, async (p) => {
    const solo = await orchestrator.dispatchSolo({
      provider: p.provider,
      title: p.title,
      prompt: p.prompt,
      imagePaths: p.imagePaths,
      repoPath: p.repoPath,
      useWorktree: p.useWorktree,
      autonomyMode: getBootstrapStatus().defaultAutonomy,
      projectId: p.projectId,
      ticket: p.ticket,
      goalId: p.goalId,
      settings: p.settings,
      runOrigin: 'quick_launch',
      runOriginLabel: 'Rodeo · Solo',
    });
    return { solo, run: db.getRun(solo.id) };
  }, beforePipelineStart);
  const isSoloActive = (id: string) => orchestrator.isStartingSolo(id) || isTargetProcessActive(id);
  // Permission changes apply to future turns only. Never silently change the
  // permissions of a queued prompt, a running process or a managed workflow.
  function canChangeAutonomy(solo: SoloSession, run?: RunRecord) {
    return run?.origin === 'quick_launch' && run.sessionKind === 'solo' &&
      solo.origin === 'rodeo' && !isAcp(solo.provider) && !solo.isInternalSubrun &&
      ['idle', 'completed', 'ready', 'error'].includes(solo.status) &&
      (!solo.worktreeSetup || solo.worktreeSetup.status === 'ready') &&
      !isSoloActive(solo.id) && !db.soloQueue.has(solo.id) &&
      !ptyMgr.getAgentPtyForTarget(solo.id, solo.nativeId);
  }
  const routineEngine = new RoutineEngine(db, orchestrator, broadcast, pipelineOrchestrator);
  app.addHook('onRequest', async (req, reply) => {
    if (process.env.RODEO_LIVE_MANAGED_URL && req.routeOptions.url?.startsWith('/api/live/') &&
        meshSockets.has(req.raw.socket) && !mesh.trustedDevices.state().enforced) {
      return reply.code(403).send({ error: 'Enable paired device enforcement for managed Live.' });
    }
  });
  const liveService = registerLiveRoutes(app, db, RODEO_HOME, broadcast, {
    providers: () => ({
      defaultProvider: db.versions.agents().provider,
      availableProviders: (['claude', 'codex', 'agy'] as ProviderId[]).filter(p => Boolean(resolveCliBinary(p))),
    }),
    async startRun(input) {
      const solo = await orchestrator.dispatchSolo({
        provider: input.provider,
        title: input.title,
        prompt: input.instruction,
        repoPath: input.repoPath,
        useWorktree: input.useWorktree,
        autonomyMode: getBootstrapStatus().defaultAutonomy,
        projectId: input.projectId,
        runOrigin: 'live',
        runOriginLabel: 'Rodeo · Live',
      });
      return { sessionId: solo.id, title: solo.title };
    },
    async messageRun(input) {
      await orchestrator.sendSoloTurn(input.sessionId, input.text, true, getBootstrapStatus().defaultAutonomy);
    },
    async stopRun(input) {
      const killed = orchestrator.stopTarget(input.sessionId);
      broadcast({ type: 'state.updated' });
      return { stopped: Boolean(killed) };
    },
    async draftPipeline(input) {
      const { pipeline } = pipelineOrchestrator.createDraft({
        projectId: input.projectId,
        title: input.title,
        objective: input.objective,
        repoPath: input.repoPath,
      });
      broadcast({ type: 'state.updated' });
      return {
        pipelineId: pipeline.id,
        title: pipeline.title,
        stageCount: pipeline.stages.length,
      };
    },
    async startPipeline(input) {
      const pipeline = db.getPipeline(input.pipelineId);
      if (!pipeline) throw Object.assign(new Error('Pipeline not found.'), { statusCode: 404 });
      await beforePipelineStart(pipeline);
      runInBackground(db.activity, `Live pipeline "${pipeline.title}"`, pipelineOrchestrator.execute(pipeline.id));
      broadcast({ type: 'state.updated' });
    },
    async approvePipelineGate(input) {
      const pipeline = db.getPipeline(input.pipelineId);
      if (!pipeline) throw Object.assign(new Error('Pipeline not found.'), { statusCode: 404 });
      runInBackground(
        db.activity,
        `Live pipeline gate "${pipeline.title}"`,
        pipelineOrchestrator.execute(pipeline.id, {
          approveGateForStageId: input.stageId,
          judgeProvider: input.judgeProvider,
        })
      );
      broadcast({ type: 'state.updated' });
    },
    async stopPipeline(input) {
      pipelineOrchestrator.stop(input.pipelineId);
      broadcast({ type: 'state.updated' });
    },
    async runRoutine(input) {
      const routine = db.getRoutine(input.routineId);
      if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
      if (savesReadings(routine)) {
        const work = routineEngine.measure(routine.id, { force: true });
        runInBackground(db.activity, `Routine "${routine.title}"`, work);
        broadcast({ type: 'state.updated' });
        return { started: true };
      }
      await routineEngine.invokeRoutine(routine.id, {});
      broadcast({ type: 'state.updated' });
      return { started: true };
    },
    async toggleRoutine(input) {
      const routine = db.getRoutine(input.routineId);
      if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
      if (routine.enabled !== input.enabled) {
        routineEngine.toggleRoutine(routine.id);
        broadcast({ type: 'state.updated' });
      }
    },
    async updateRoutineSchedule(input) {
      const routine = db.getRoutine(input.routineId);
      if (!routine) throw Object.assign(new Error('Routine not found.'), { statusCode: 404 });
      db.upsertRoutine({
        ...routine,
        triggerKind: 'schedule',
        cronExpr: input.cronExpr,
        updatedAt: new Date().toISOString(),
      });
      broadcast({ type: 'state.updated' });
    },
    async createGoal(input) {
      const goal = createGoalRecord(db, input);
      broadcast({ type: 'state.updated' });
      return { goalId: goal.id, title: goal.title };
    },
    async saveMemory(input) {
      const created = db.memories.create(
        { role: 'owner', projectId: input.projectId, scope: 'project' },
        {
          text: input.text,
          kind: input.kind || 'note',
          pinned: Boolean(input.pinned),
          archived: false,
          review: 'approved',
        }
      );
      return { memoryId: created.id, kind: created.kind };
    },
  }, fetch, async () => {
    const status = await cloud.status();
    if (!status.signedIn || !status.device) return null;
    const token = await cloud.accessToken();
    return token && { access_token: token.access_token, deviceId: status.device.id };
  });
  onStateBroadcast = () => {
    try {
      liveService.reconcileWatchedRecords();
    } catch {
      // Never block primary broadcasts on Live follow-up checks.
    }
  };
  const extension = registerExtension?.({
    app, db, git, orchestrator, broadcast,
    refreshReport: (routine) => routineEngine.refreshReport(routine),
  });
  const smartShip = new SmartShipService(db, git, broadcast);
  const ruleSyncSvc = new RuleSyncService(db, broadcast);

  // Zero-Friction Bootstrap: Pre-trust local ~/code/* repos & ~/.rodeo/worktrees/* across Claude, Codex, and Antigravity
  pretrustLocalWorkspaces([repoRoot, ...db.listProjects(false).flatMap((p) => p.repos)]);

  // Only a cold session host owns recovery. Listener restarts never open the database.
  db.db
    .prepare("UPDATE runs SET status = 'idle' WHERE session_kind = 'solo' AND status = 'running'")
    .run();
  pipelineOrchestrator.reconcilePipelinesOnStartup();

  // Quick initial discovery + deep historical full-transcript indexing
  discovery.scanAll();
  for (const solo of db.listSolos(700)) {
    if (solo.provider === 'codex' && solo.origin === 'rodeo' && solo.status === 'idle' && solo.nativeId)
      indexer.refreshSingleSoloFromDisk(solo);
  }
  db.syncSessionsToRuns();
  refreshProjectIcons();
  refreshProjectSuggestions();
  setImmediate(() => {
    indexer.indexAllIncremental();
    broadcast({ type: 'state.updated' });
  });
  db.activity.record('History', 'Session discovery complete · watching for updates');
  discovery.startWatching();
  routineEngine.start();
  db.activity.record('Scheduler', 'Scheduler started · ' + db.listRoutines().filter(r => r.enabled && hasCronSchedule(r)).length + ' active cron schedules');

  // ---- REST ROUTES ----
  app.get('/api/health', async () => ({ ok: true, repoRoot }));

  const accounts = accountManager(() => broadcast({ type: 'state.updated' }), {
    agyModel: () => db.versions.agents().agy.model,
  });
  registerAccounts(app, accounts);
  registerAcpRoutes(app, db, () => broadcast({ type: 'state.updated' }));

  app.get('/api/system/models', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return modelChoices(resolveCliBinary('agy'));
  });

  app.put('/api/system/agents', async (req, reply) => {
    const parsed = z.object({
      baseVersion: z.number().int().positive(),
      settings: agentSchema,
    }).strict().safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Check the selected agent, model IDs and reasoning effort.' });
    }
    const { baseVersion, settings } = parsed.data;
    db.versions.commit('Updated agent defaults', () => db.versions.writeAgents(settings), baseVersion);
    broadcast({ type: 'state.updated' });
    return { settings, version: db.versions.current() };
  });

  app.put('/api/system/mr-review', async (req, reply) => {
    const parsed = z.object({
      baseVersion: z.number().int().positive(),
      settings: mrReviewSchema,
    }).strict().safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message || 'Check the review criteria and reply format.',
      });
    }
    const { baseVersion, settings } = parsed.data;
    db.versions.commit('Updated code review checks', () => db.versions.writeMrReview(settings), baseVersion);
    broadcast({ type: 'state.updated' });
    return { settings, version: db.versions.current() };
  });

  app.put('/api/preferences/launch', async (req, reply) => {
    const parsed = z.object({
      projectId: z.string().max(200),
      provider: runProviderSchema.or(z.literal('')),
      pipeline: z.boolean(),
      mode: z.enum(['auto', 'solo']).optional(),
      gateMode: z.enum(['auto', 'plan_inbox', 'worktree_inbox']),
      worktree: z.boolean(),
      agentOptions: launchAgentOptionsSchema,
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Check the launch preferences.' });
    db.saveLaunchPreferences(parsed.data);
    return parsed.data;
  });

  registerLibrary(app, db);
  app.get('/api/system/inventory', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return getSystemInventory(db.listProjects(false));
  });

  const tokenHistory = new TokenHistory(db.db);
  app.get('/api/system/token-usage', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return tokenHistory.read();
  });

  app.get<{ Params: { provider: string }; Querystring: { refresh?: string } }>(
    '/api/system/quota/:provider', async (req, reply) => {
      const { provider } = req.params;
      if (provider !== 'claude' && provider !== 'codex' && provider !== 'agy') {
        return reply.code(400).send({ error: 'Unknown provider' });
      }
      reply.header('Cache-Control', 'no-store');
      return getAgentQuota(provider, req.query.refresh === '1');
    }
  );

  let snapshotCache: { key: string; json: string; etag: string } | undefined;
  let lastWorkQueueObj: WorkQueue | undefined;
  let workQueueSeq = 0;
  let runtimeProbeCache: {
    bucket: string;
    claudeBin: string | null;
    codexBin: string | null;
    agyBin: string | null;
    claudeVm: boolean;
    codexVm: boolean;
    agyVm: boolean;
    bootstrap: ReturnType<typeof getBootstrapStatus>;
  } | undefined;

  app.get('/api/snapshot', { onSend: workspaceResponse }, async (req, reply) => {
    const liveClaudeMap = scanLiveClaudeProcesses();
    const currentWorkQueue = integrations.workQueue();
    if (currentWorkQueue !== lastWorkQueueObj) {
      lastWorkQueueObj = currentWorkQueue;
      workQueueSeq++;
    }
    const probeBucket = `${Math.floor(Date.now() / 15_000)}:${httpMutationSeq}`;
    if (!runtimeProbeCache || runtimeProbeCache.bucket !== probeBucket) {
      runtimeProbeCache = {
        bucket: probeBucket,
        claudeBin: resolveCliBinary('claude'),
        codexBin: resolveCliBinary('codex'),
        agyBin: resolveCliBinary('agy'),
        claudeVm: isolatedProviderConfigured('claude'),
        codexVm: isolatedProviderConfigured('codex'),
        agyVm: isolatedProviderConfigured('agy'),
        bootstrap: getBootstrapStatus(),
      };
    }
    const cacheKey = [
      db.changeStamp(),
      eventsRevision(),
      httpMutationSeq,
      projectSuggestionsSeq,
      workQueueSeq,
      probeBucket,
      orchestrator.activeSoloSignature(),
      ptyMgr.activeSignature(),
      routineEngine.activeSignature(),
      hasActiveAgents() ? '1' : '0',
      extension?.busy?.() ? '1' : '0',
      liveClaudeSignature(liveClaudeMap),
    ].join('|');

    if (snapshotCache && snapshotCache.key === cacheKey) {
      if (matchesEtag(req.headers['if-none-match'], snapshotCache.etag)) {
        reply.header('Cache-Control', 'private, no-cache');
        reply.header('Vary', 'Accept-Encoding');
        reply.header('ETag', snapshotCache.etag);
        return reply.code(304).send();
      }
      reply.header('ETag', snapshotCache.etag);
      return reply.type('application/json; charset=utf-8').send(snapshotCache.json);
    }

    const { claudeBin, codexBin, agyBin, claudeVm, codexVm, agyVm, bootstrap } = runtimeProbeCache;

    const solos = db.listSolos(140).map((s) => {
      const isHeadlessRunning = isSoloActive(s.id);
      let effectiveStatus = s.status;
      if (effectiveStatus === 'running' && !isHeadlessRunning) {
        effectiveStatus = 'idle';
      } else if (isHeadlessRunning && effectiveStatus !== 'running') {
        effectiveStatus = 'running';
      }

      const liveClaude = s.nativeId ? liveClaudeMap.get(s.nativeId) : undefined;
      const ptyInfo = ptyMgr.getAgentPtyForTarget(s.id, s.nativeId);
      const turnMatch = s.diffStat.match(/^(\d+)\s+(?:turns|prompts)/);
      const totalTurns = turnMatch ? Number(turnMatch[1]) : 0;

      let liveState: 'rodeo_headless' | 'rodeo_pty' | 'external_cli' | 'offline' = 'offline';
      let liveStatusText = 'Saved';
      let livePid: number | undefined;

      if (isHeadlessRunning) {
        liveState = 'rodeo_headless';
        liveStatusText = 'Running Web turn';
      } else if (ptyInfo) {
        liveState = 'rodeo_pty';
        livePid = ptyInfo.pid || liveClaude?.pid;
        liveStatusText = `TUI Active${livePid ? ` • PID ${livePid}` : ''}`;
      } else if (liveClaude) {
        liveState = 'external_cli';
        livePid = liveClaude.pid;
        liveStatusText = `Live PID ${liveClaude.pid} (${liveClaude.status})`;
      }

      return {
        ...s,
        status: effectiveStatus,
        telemetry: {
          nativeId: s.nativeId,
          shortId: s.nativeId ? s.nativeId.slice(0, 8) : s.id.slice(0, 8),
          sessionName: liveClaude?.name,
          cliVersion: liveClaude?.version,
          gitBranch: s.branchName,
          projectRootCwd: s.worktreePath || s.cwd,
          totalTurns,
          loadedTurns: 0,
          liveState,
          livePid,
          liveStatusText,
          transcriptPath: s.transcriptPath,
        },
      };
    });

    const soloById = new Map(solos.map((s) => [s.id, s]));
    const runs = db.listSnapshotRuns(180).map((r) => {
      const linkedSolo = r.sessionId ? soloById.get(r.sessionId) : undefined;
      if (!linkedSolo) return r;
      return {
        ...r,
        status: linkedSolo.status,
        branchName: linkedSolo.branchName || r.branchName,
        diffStat: linkedSolo.diffStat || r.diffStat,
        nativeId: linkedSolo.nativeId || r.nativeId,
        liveState: linkedSolo.telemetry?.liveState,
        totalTurns: linkedSolo.telemetry?.totalTurns,
      };
    });

    const projects = db.listProjects();
    const approvals = db.listPendingApprovals();
    const bridgedInbox: InboxItem[] = [
      ...db.listOpenInbox(),
      ...approvals.map((a) => ({
        id: `app-inb-${a.id}`,
        projectId: db.matchProjectForCwd(a.cwd, projects),
        sessionId: a.targetId,
        kind: 'plan_approval' as const,
        categoryLabel: isAcp(a.provider) ? 'ACP permission' : 'Command Gate',
        title: `${a.title}: ${a.command}`,
        summary: `Requested by ${a.agentLabel} in ${a.cwd}`,
        primaryAction: 'acknowledge' as const,
        primaryLabel: isAcp(a.provider) ? 'Allow once' : 'Approve Command',
        repoPath: a.cwd,
        status: 'open' as const,
        createdAt: a.createdAt,
      })),
    ];

    const snapshotPayload: DashboardSnapshot = {
      ...(extension?.snapshot(solos) ?? { goals: [], investigationsEnabled: false }),
      machinePlatform,
      systemVersion: db.versions.current(),
      acpAgents: db.acp.list(),
      agentDefaults: db.versions.agents(),
      mrReview: db.versions.mrReview(),
      launchPreferences: db.launchPreferences(),
      projects,
      // A project added by hand hides its suggestion before the next scan.
      workQueue: withWorkItemRuns(currentWorkQueue, runs),
      projectSuggestions: projectSuggestions.filter(s => !isCovered(s.repoPath, projects)),
      routines: routineViews(db, projects, (id) => routineEngine.isRunning(id)),
      runs,
      runsTotal: db.countRuns(),
      inbox: [
        ...bridgedInbox.map(item => ({ type: 'action' as const, ...item })),
        ...db.listBriefings(150).map(item => ({ type: 'briefing' as const, ...item })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      pipelines: db.listSnapshotPipelines(),
      solos,
      approvals,
      rules: db.listRules(),
      runtimes: {
        claude: {
          installed: Boolean(claudeBin),
          vmAuthConfigured: claudeVm,
          path: claudeBin ?? undefined,
          activeCount: orchestrator.getActiveCount('claude') + ptyMgr.activeCountFor('claude'),
        },
        codex: {
          installed: Boolean(codexBin),
          vmAuthConfigured: codexVm,
          path: codexBin ?? undefined,
          activeCount: orchestrator.getActiveCount('codex') + ptyMgr.activeCountFor('codex'),
        },
        agy: {
          installed: Boolean(agyBin),
          vmAuthConfigured: agyVm,
          path: agyBin ?? undefined,
          activeCount: orchestrator.getActiveCount('agy') + ptyMgr.activeCountFor('agy'),
        },
      },
      bootstrap,
      defaultRepoPath: repoRoot,
    };
    const json = JSON.stringify(snapshotPayload);
    const etag = 'W/"' + crypto.createHash('sha256').update(json).digest('base64url') + '"';
    snapshotCache = { key: cacheKey, json, etag };
    reply.header('ETag', etag);
    return reply.type('application/json; charset=utf-8').send(json);
  });

  app.post('/api/bootstrap/pretrust', async () => {
    const status = pretrustLocalWorkspaces([repoRoot]);
    broadcast({ type: 'state.updated' });
    return { ok: true, bootstrap: status };
  });

  app.get<{
    Params: { id: string };
    Querystring: { q?: string; touch?: string; limit?: string; tools?: string };
  }>(
    '/api/sessions/:id',
    { onSend: workspaceResponse },
    async (req, reply) => {
      const rawId = req.params.id;
      const runRecord = db.getRun(rawId);
      const id = runRecord?.sessionId || rawId;

      if (req.query.touch === '1') {
        db.touchTargetUsed(id);
      }
      const pipeline = db.getPipeline(id);
      if (pipeline) return { kind: 'pipeline' as const, pipeline, run: runRecord };

      let solo = db.getSolo(id, false);
      if (
        !solo &&
        runRecord &&
        (runRecord.sessionKind === 'ship' || runRecord.id.startsWith('run-goal-'))
      ) {
        const syntheticSolo: SoloSession = {
          id: runRecord.id,
          provider: 'claude',
          title: runRecord.title,
          summary: runRecord.outcomeSummary,
          origin: 'rodeo',
          cwd: runRecord.repoPath,
          branchName: runRecord.branchName,
          leaseMode: 'idle',
          status: runRecord.status,
          diffStat: runRecord.diffStat,
          updatedAt: runRecord.updatedAt,
          createdAt: runRecord.createdAt,
          messages: [
            {
              id: `${runRecord.id}-m1`,
              targetId: runRecord.id,
              author: runRecord.originLabel,
              provider: 'system',
              roleKind: 'tool',
              text: `\`\`\`bash\n${runRecord.instruction}\n\`\`\``,
              createdAt: runRecord.createdAt,
            },
            {
              id: `${runRecord.id}-m2`,
              targetId: runRecord.id,
              author: 'Rodeo Deterministic Runner',
              provider: 'system',
              roleKind: 'assistant',
              text: runRecord.outcomeSummary,
              createdAt: runRecord.updatedAt,
            },
          ],
        };
        return { kind: 'solo' as const, solo: syntheticSolo, run: runRecord };
      }
      if (!solo) return reply.code(404).send({ error: 'Session not found' });

      // Always sync latest turns from the native CLI transcript on disk first
      // so Web turns AND Live TUI turns appear together in 100% unified chronological order!
      indexer.refreshSingleSoloFromDisk(solo);
      const acpProvider = isAcp(solo.provider);
      solo = db.getSolo(id, acpProvider) || solo;
      solo.queuedMessages = db.soloQueue.list(solo.id);
      solo.settings = orchestrator.soloSettings(solo);

      const isHeadlessRunning = isSoloActive(solo.id);
      if (solo.status === 'running' && !isHeadlessRunning) {
        solo.status = 'idle';
        db.db
          .prepare("UPDATE solo_sessions SET status = 'idle', lease_mode = 'idle' WHERE id = ?")
          .run(solo.id);
      } else if (isHeadlessRunning) {
        solo.status = 'running';
      }

      const includeTools = req.query.tools !== '0';
      if (isAcp(solo.provider) && !includeTools) {
        for (const message of solo.messages ?? []) delete message.steps;
      }
      const maxLoad = req.query.limit ? Number(req.query.limit) : solo.provider === 'agy' ? Infinity : 1000;
      const indexedMsgs = isAcp(solo.provider) ? [] : indexer.loadIndexedSessionMessages(
        solo.id,
        solo.provider,
        req.query.q,
        maxLoad,
        includeTools
      );

      if (indexedMsgs.length > 0) {
        solo.messages = sessionMessages(indexedMsgs, solo, isHeadlessRunning);
      } else if (!acpProvider) {
        const stored = db.listMessages(solo.id);
        if (stored.length > 0) {
          solo.messages = stored;
        } else if (solo.origin === 'discovered') {
          solo.messages = discovery.loadTranscriptPreview(solo);
        }
      }

      const totalTurns = Math.max(
        indexer.getSessionTurnCount(solo.id, includeTools),
        (solo.messages || []).length
      );
      const ptyInfo = ptyMgr.getAgentPtyForTarget(solo.id, solo.nativeId);
      const liveClaudeMap = scanLiveClaudeProcesses();

      solo.telemetry = buildSoloTelemetry({
        solo,
        streamContext: streamContext(solo.id),
        totalTurns,
        loadedTurns: (solo.messages || []).length,
        hasRodeoPty: Boolean(ptyInfo),
        rodeoPtyPid: ptyInfo?.pid,
        isRunningHeadless: isHeadlessRunning,
        liveClaudeMap,
      });
      // Always expose canonical project root CWD so Live TUI `--resume` binds to the exact project directory!
      solo.cwd = solo.telemetry.projectRootCwd;

      const run = db.getRun(solo.id);
      solo.canChangeAutonomy = canChangeAutonomy(solo, run);
      return { kind: 'solo' as const, solo, run: run ? { ...run, status: solo.status } : runRecord };
    }
  );

  // Keep full transcript scans off the session refresh path.
  app.get<{ Params: { id: string } }>('/api/sessions/:id/cost', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const solo = db.getSolo(req.params.id, false);
    if (!solo || isAcp(solo.provider)) return {};
    return sessionCost(sessionTranscriptPath(solo), solo.provider).catch(() => ({}));
  });

  app.post('/api/discovery/rescan', async () => {
    discovery.scanAll();
    db.syncSessionsToRuns();
    const iconsUpdated = refreshProjectIcons();
    refreshProjectSuggestions();
    const stats = indexer.indexAllIncremental();
    broadcast({ type: 'state.updated' });
    return { ok: true, stats, projectSuggestions: projectSuggestions.length, iconsUpdated };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/icon', async (req, reply) => {
    const project = db.getProject(req.params.id);
    if (!project) return reply.code(404).send({ error: 'Project not found.' });
    const repoIcon = discoverRepoIcon(project.repos);
    if (repoIcon) {
      db.setProjectIcon(project.id, repoIcon);
      broadcast({ type: 'state.updated' });
      return { ok: true, icon: repoIcon };
    }
    const others = db
      .listProjects(false)
      .filter((p) => p.id !== project.id)
      .flatMap((p) => (p.icon?.kind === 'vector' ? [p.icon.color] : []));
    const agentSettings = db.versions.agents();
    if (resolveCliBinary(agentSettings.provider)) {
      try {
        const designed = await designProjectIconsWithAi(
          [project],
          previewAgent(agentSettings).complete,
          [...others, ...(project.icon?.kind === 'vector' ? [project.icon.color] : [])]
        );
        const aiIcon = designed.get(project.id);
        if (aiIcon) {
          db.setProjectIcon(project.id, aiIcon);
          broadcast({ type: 'state.updated' });
          return { ok: true, icon: aiIcon };
        }
      } catch {
        // Fall back to a fresh distinct vector sigil below.
      }
    }
    const fallback = generateHeuristicProjectIcon(
      project.name,
      project.repos,
      new Set([
        ...others.map((c) => c.toLowerCase()),
        ...(project.icon?.kind === 'vector' ? [project.icon.color.toLowerCase()] : []),
      ]),
      String(Date.now())
    );
    db.setProjectIcon(project.id, fallback);
    broadcast({ type: 'state.updated' });
    return { ok: true, icon: fallback };
  });

  app.get('/api/integrations', async () => integrations.settings());

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/integrations/:id', async (req, reply) => {
    const id = req.params.id;
    if (!isIntegrationId(id)) return reply.code(404).send({ error: 'Unknown integration' });
    const settings = integrations.update(id, req.body ?? {});
    db.activity.record('Server', `Updated ${id} integration settings`);
    void integrations.refresh({ settingsChanged: true });
    return settings;
  });

  app.post<{ Params: { id: string } }>('/api/integrations/:id/test', async (req, reply) => {
    const id = req.params.id;
    if (!isIntegrationId(id)) return reply.code(404).send({ error: 'Unknown integration' });
    try {
      return { ok: true, account: await integrations.test(id) };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post('/api/integrations/refresh', async () => withWorkItemRuns(await integrations.refresh()));

  app.post<{ Body: { itemId?: string; dismissed?: boolean } }>('/api/integrations/dismiss', async (req) => {
    integrations.dismiss(String(req.body?.itemId), req.body?.dismissed !== false);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { itemId?: string; head?: string } }>('/api/integrations/:id/approve', async (req, reply) => {
    const source = req.params.id;
    if (!isReviewSource(source)) return reply.code(404).send({ error: 'Unknown review integration' });
    const item = await integrations.approve(String(req.body?.itemId), source, req.body?.head);
    db.activity.record('Server', `Approved ${item.reference} on ${source === 'gitlab' ? 'GitLab' : 'GitHub'}`);
    return { ok: true };
  });

  // Resolve both new and repeat reviews against the enabled queue, never a caller-supplied URL.
  app.post<{ Params: { id: string }; Body: { itemId?: string; runId?: string; provider?: ProviderId } }>('/api/integrations/:id/review', async (req, reply) => {
    const source = req.params.id;
    if (!isReviewSource(source)) return reply.code(404).send({ error: 'Unknown review integration' });
    const key = req.body?.runId ? db.workItemForRun(req.body.runId) : undefined;
    const item = integrations.workQueue().items.find(i => i.source === source &&
      (req.body?.runId ? reviewKey(i) === key : i.id === req.body?.itemId));
    if (!item?.mr) return reply.code(404).send({ error: 'This request is no longer in the queue. Refresh and try again.' });
    const projects = db.listProjects(false);
    const repo = findLocalRepo(item.mr.projectPath, projects.flatMap(p => p.repos), item.mr.host);
    const mrReview = db.versions.mrReview();

    const previous = req.body?.runId || db.workItemRuns().get(reviewKey(item))?.[0]?.runId;
    const run = previous ? db.getRun(previous) : undefined;
    if (run?.sessionId && db.getSolo(run.sessionId, false)) {
      if (isSoloActive(run.sessionId))
        return reply.code(409).send({ error: 'This review is still running. Wait for it to finish, then review again.' });
      if (db.soloQueue.has(run.sessionId))
        return reply.code(409).send({ error: 'Resume or remove queued messages before reviewing again.' });
      db.touchTargetUsed(run.sessionId);
      db.touchWorkItemRun(run.id);
      const originalRepo = run.worktreePath && repo === run.repoPath ? repo : undefined;
      void orchestrator.sendSoloTurn(run.sessionId, reReviewPrompt(item, originalRepo, mrReview), true, 'autonomous').catch(error => {
        broadcast({ type: 'toast', level: 'warn', message: String(error) });
      });
      broadcast({ type: 'state.updated' });
      return { ok: true, runId: run.id, repoPath: originalRepo ?? null, reused: true };
    }

    const project = repo ? projects.find(p => p.repos.includes(repo)) : undefined;
    // Without a local clone, run in an empty folder so the review cannot touch another repository.
    const scratch = path.join(RODEO_HOME, 'reviews');
    if (!repo) fs.mkdirSync(scratch, { recursive: true });
    const launched = await app.inject({
      headers: { host: 'localhost', authorization: 'Bearer ' + token },
      method: 'POST',
      url: '/api/runs/launch',
      payload: {
        projectId: project?.id,
        repoPath: repo ?? scratch,
        provider: req.body?.provider || (mrReview.provider || undefined),
        mode: 'solo',
        instruction: reviewPrompt(item, repo, mrReview),
        title: `Review ${source === 'gitlab' ? item.project + '!' + item.mr.iid : item.reference}: ${item.title}`.slice(0, 120),
        useWorktree: !!repo,
        gateMode: 'auto',
      },
    });
    if (launched.statusCode !== 200) return reply.code(launched.statusCode).send(launched.json());
    const body = launched.json() as { run?: { id: string }; targetId: string };
    const runId = body.run?.id || body.targetId;
    db.linkWorkItemRun(reviewKey(item), runId);
    db.setRunPrUrl(runId, item.url);
    broadcast({ type: 'state.updated' });
    return { ok: true, runId, repoPath: repo ?? null, reused: false };
  });

  app.post<{ Body: { repoPath?: string } }>('/api/projects/suggestions/accept', async (req, reply) => {
    refreshProjectSuggestions();
    const suggestion = projectSuggestions.find(s => s.repoPath === req.body?.repoPath);
    if (!suggestion) return reply.code(404).send({ error: 'This suggestion is no longer available. Rescan and try again.' });
    const base = suggestion.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'project';
    const id = db.availableProjectId(base);
    const created = await app.inject({
      headers: { host: 'localhost', authorization: 'Bearer ' + token },
      method: 'POST',
      url: '/api/projects',
      payload: {
        id,
        name: suggestion.name,
        primaryRepo: suggestion.repoPath,
        repos: [suggestion.repoPath],
        githubRemote: suggestion.githubRemote,
        icon: suggestion.icon,
      },
    });
    if (created.statusCode !== 200) return reply.code(created.statusCode).send(created.json());
    const createdProject = created.json().project as Project;
    if (createdProject.icon?.kind === 'vector' && createdProject.icon.source === 'heuristic') {
      upgradeIconsInBackground([createdProject]);
    }
    const roots = new Map<string, string | null>();
    const moved = db.moveSessionsToProject(id, dir => repoRootFor(dir, roots) === suggestion.repoPath);
    refreshProjectSuggestions();
    broadcast({ type: 'state.updated' });
    return { project: created.json().project, moved };
  });

  app.post<{ Body: { repoPath?: string } }>('/api/projects/suggestions/dismiss', async (req, reply) => {
    if (!req.body?.repoPath) return reply.code(400).send({ error: 'repoPath is required' });
    db.dismissProjectSuggestion(req.body.repoPath);
    refreshProjectSuggestions();
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  // ============================================================================
  // RODEO V2 ENDPOINTS: PROJECTS, GOALS, ROUTINES, RUNS, INBOX & SMART SHIP
  // ============================================================================

  app.put<{ Params: { id: string } }>('/api/runs/:id/ticket', async (req, reply) => {
    const run = db.getRun(req.params.id);
    if (!run?.sessionId || (run.sessionKind !== 'solo' && run.sessionKind !== 'pipeline'))
      return reply.code(404).send({ error: 'Session not found.' });
    const parsed = z.object({ url: z.string().nullable() }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Provide a ticket URL or null to unlink.' });
    const ticket = parsed.data.url === null ? null : manualTicket(parsed.data.url, integrations.workQueue().items);
    if (run.sessionKind === 'pipeline') {
      const pipeline = db.getPipeline(run.sessionId);
      if (pipeline?.githubIssue && pipeline.githubIssue.id !== ticket?.id) {
        // Replacing the link also withdraws any pending GitHub assignment.
        delete pipeline.githubIssue;
        db.upsertPipeline(pipeline);
        if (pipeline.status === 'draft' && pipeline.approvalInboxId) {
          db.db.prepare("UPDATE inbox_entries SET summary = ? WHERE id = ? AND status = 'open'")
            .run(pipeline.planRationale || pipeline.strategySummary || pipeline.title, pipeline.approvalInboxId);
        }
      }
    }
    db.setRunTicket(run.id, ticket);
    broadcast({ type: 'state.updated' });
    return { ok: true, ticket };
  });

  const referenceCatalog = () => launchReferences(db, extension?.references());
  app.get('/api/runs/references', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return referenceCatalog().map(({ resolve, ...label }) => label);
  });

  app.get<{ Params: { dir: string; file: string } }>('/api/attachments/:dir/:file', async (req, reply) => {
    const found = await readAttachment(RODEO_HOME, req.params.dir, req.params.file);
    if (!found) return reply.code(404).send({ error: 'Attachment not found' });
    return reply.type(found.type).header('Cache-Control', 'private, max-age=86400').send(found.data);
  });

  app.post<{
    Body: {
      projectId?: string;
      goalId?: string;
      provider?: RunProvider;
      mode?: 'auto' | 'solo' | 'pipeline';
      pipelinePattern?: import('@rodeo/protocol').PipelinePattern;
      contenders?: RunProvider[];
      judgeProvider?: import('@rodeo/protocol').PipelineTaskProvider;
      useAiArchitect?: boolean;
      githubIssueId?: string;
      ticketId?: string;
      ticketUrl?: string;
      mentions?: unknown;
      memories?: unknown;
      instruction: string;
      images?: LaunchAttachment[];
      texts?: string[];
      title?: string;
      repoPath?: string;
      useWorktree?: boolean;
      gateMode?: RoutineGateMode;
      settings?: unknown;
    };
  }>('/api/runs/launch', { bodyLimit: launchBodyLimit }, async (req, reply) => {
    const instruction = (req.body.instruction || '').trim();
    if (!instruction) return reply.code(400).send({ error: 'instruction is required' });

    const proj =
      req.body.projectId && req.body.projectId !== 'all'
        ? db.getProject(req.body.projectId)
        : db.listProjects(false)[0];
    if (req.body.projectId && req.body.projectId !== 'all' && !proj)
      return reply.code(409).send({ error: 'Project unavailable. Choose another project.' });
    const repoPath = req.body.repoPath || (proj && launchRepository(proj, instruction, path.basename)) || repoRoot;

    const references = req.body.mentions != null || instruction.includes('@[')
      ? { mentions: req.body.mentions, entries: req.body.mentions ? referenceCatalog() : [] }
      : undefined;

    const projectId = proj?.id || db.matchProjectForCwd(repoPath);
    const { githubIssueId, ticketId, ticketUrl } = req.body;
    if ([githubIssueId, ticketId, ticketUrl].filter(value => value !== undefined).length > 1)
      return reply.code(400).send({ error: 'Choose one ticket for this session.' });
    const githubIssue = githubIssueId !== undefined ? integrations.githubIssueForLaunch(githubIssueId, projectId) : undefined;
    const ticket = githubIssue || ticketId !== undefined
      ? queuedTicket(githubIssue?.id ?? ticketId, integrations.workQueue().items)
      : ticketUrl !== undefined ? manualTicket(ticketUrl, integrations.workQueue().items) : undefined;
    const provider = req.body.provider || db.versions.agents().provider;
    if (!runProviderSchema.safeParse(provider).success)
      return reply.code(400).send({ error: 'Invalid agent.' });
    if (isAcp(provider) && req.body.settings !== undefined)
      return reply.code(400).send({ error: 'Configure model options in the ACP command arguments.' });
    const settings = req.body.settings === undefined || isAcp(provider)
      ? undefined
      : launchOptionsSchema(provider).safeParse(req.body.settings);
    if (settings && !settings.success) {
      return reply.code(400).send({ error: 'Choose a model and effort that ' + agentName(provider) + ' supports.' });
    }

    if (req.body.memories !== undefined && (!proj || proj.id !== req.body.projectId || req.body.repoPath !== undefined))
      return reply.code(400).send({ error: 'Memory requires a registered project and its own repository.' });
    const memory = req.body.memories === undefined
      ? await autoMemoryAsync(db, projectId, repoPath, instruction)
      : await launchMemoryAsync(db, projectId, instruction, req.body.memories);
    const { prompt: requestPrompt, imagePaths, filePaths, discard } = await prepareLaunch(
      RODEO_HOME, instruction, req.body.images, req.body.texts, references
    );
    const prompt = requestPrompt + memory;
    const failedLaunch = async (error: unknown): Promise<never> => {
      await discard();
      throw error;
    };

    // Unified smart intake: Rodeo analyzes the author's description + repository to decide
    // between a direct Solo run and a bespoke dynamic Pipeline.
    // Every Pipeline ALWAYS lands at the Approval Gate (status: 'draft') before execution.
    const requestedMode = req.body.mode || 'auto';

    if (requestedMode === 'pipeline' && req.body.pipelinePattern) {
      try {
        const { pipeline, run } = pipelineOrchestrator.createDraft({
          projectId,
          githubIssue,
          ticket,
          goalId: req.body.goalId || undefined,
          title: req.body.title || instruction.slice(0, 72),
          objective: prompt,
          repoPath,
          pattern: req.body.pipelinePattern,
          contenders: req.body.contenders,
          workspacePolicy: req.body.useWorktree === false ? 'readonly' : undefined,
          judgeProvider: req.body.judgeProvider,
          imagePaths,
          origin: 'quick_launch',
        });
        return {
          ok: true,
          run,
          pipeline: db.getPipeline(pipeline.id) || pipeline,
          reasoning: pipeline.planRationale,
          targetId: pipeline.id,
          targetKind: 'pipeline' as const,
        };
      } catch (err) {
        return failedLaunch(err);
      }
    }

    const intake = await pipelineOrchestrator
      .intakeRequest({
        projectId,
        githubIssue,
        ticket,
        goalId: req.body.goalId || undefined,
        title: req.body.title,
        objective: prompt,
        repoPath,
        preferredProvider: isAcp(req.body.provider) ? undefined : req.body.provider,
        useWorktreePreference: req.body.useWorktree,
        forceRoute:
          requestedMode === 'solo' || (isAcp(provider) && requestedMode === 'auto')
            ? 'solo'
            : requestedMode === 'pipeline'
              ? 'pipeline'
              : undefined,
        imagePaths,
        origin: 'quick_launch',
      })
      .catch(failedLaunch);

    if (intake.route === 'pipeline') {
      return {
        ok: true,
        run: intake.run,
        pipeline: db.getPipeline(intake.pipeline.id) || intake.pipeline,
        reasoning: intake.pipeline.planRationale,
        targetId: intake.pipeline.id,
        targetKind: 'pipeline' as const,
      };
    }

    if (githubIssue) await integrations.startGithubIssue(githubIssue, projectId).catch(failedLaunch);
    const solo = await orchestrator.dispatchSolo({
      provider,
      settings: settings?.data,
      title: req.body.title || intake.title || instruction.slice(0, 64),
      ticket,
      prompt,
      imagePaths,
      filePaths,
      repoPath,
      useWorktree: intake.useWorktree,
      autonomyMode: getBootstrapStatus().defaultAutonomy,
      projectId,
      goalId: req.body.goalId || undefined,
      runOrigin: 'quick_launch',
      runOriginLabel: 'Rodeo · Solo',
      gateMode: req.body.gateMode,
      memory: false,
    }).catch(failedLaunch);
    return {
      ok: true,
      solo,
      run: db.getRun(solo.id),
      reasoning: intake.reasoning,
      targetId: solo.id,
      targetKind: 'solo' as const,
    };
  });

  // ---- SAVED DEFINITIONS ----
  registerDefinitionRoutes(app, db, broadcast, undefined, id => routineEngine.isRunning(id), goalsEnabled);
  registerTransferRoutes(app, db, () => {
    broadcast({ type: 'state.updated' });
    setImmediate(() => {
      discovery.scanAll();
      indexer.indexAllIncremental();
      db.syncSessionsToRuns();
      refreshProjectSuggestions();
      broadcast({ type: 'state.updated' });
    });
  });
  registerUpgradeRoutes(app, db, broadcast, undefined, undefined, goalsEnabled);
  const cloud = new CloudAccount(RODEO_HOME);
  const paths = sessionPaths();
  const mesh = new Mesh(cloud, RODEO_HOME, { socket: paths.mesh, e2eSocket: paths.e2e });
  const pairing = new DevicePairing(RODEO_HOME, cloud, mesh.trustedDevices);
  const alerts = new RunAlerts(RODEO_HOME, cloud, mesh);
  const browserE2e = new BrowserE2eManager(RODEO_HOME, cloud, mesh.trustedDevices, {
    onApprovalRequested: (challengeId) => alerts.notify('approval', challengeId, { review: 'browser' }),
    onStateChanged: () => broadcast({ type: 'work.ready' }),
  });
  registerFileRoutes(app, db, {
    transcript(solo) {
      if (isAcp(solo.provider)) return [];
      const indexed = indexer.loadIndexedSessionMessages(solo.id, solo.provider, undefined, Infinity, false);
      return indexed.length || solo.origin !== 'discovered' ? indexed : discovery.loadTranscriptPreview(solo);
    },
    changedFiles: root => git.getDiffSummary(root).files.map(f => f.path),
  });
  registerCloudRoutes(app, cloud, mesh, pairing, browserE2e);
  registerAdminHealthRoutes(app, {
    db,
    rodeoHome: RODEO_HOME,
    getMeshStatus: () => mesh.status(),
    getRealtimeStats: () => ({
      ...realtimeStats(),
      activePtys: ptyMgr.activeCount(),
    }),
    isAuthorized: async () => {
      const status = await cloud.status().catch(() => ({ signedIn: false as const }));
      return isFounderIdentity(status.signedIn ? status.account : null);
    },
  });
  registerRunAlerts(app, alerts);
  const workReady = () => broadcast({ type: 'work.ready' });
  db.onInboxItem = workReady;
  db.onApprovalRequested = (id, provider) => {
    alerts.approval(id, true);
    alerts.notify('approval', id, { provider, review: 'command' });
    workReady();
  };
  db.onApprovalResolved = id => alerts.approval(id, false);
  orchestrator.onSoloSettled = (solo, stats) => {
    alerts.settled(solo, stats);
    if (runEvent(solo)) workReady();
  };
  orchestrator.onSoloRunning = (id, provider, title, prompt) => alerts.running(id, provider, title, prompt);
  orchestrator.onSoloProgress = progress => alerts.progress(progress);
  pipelineOrchestrator.onPipelineRunning = (id, pipeline) => alerts.pipeline(id, pipeline);
  pipelineOrchestrator.onPipelineSettled = workReady;
  void mesh.resume();

  // ---- ROUTINES ----
  app.post<{ Params: { id: string } }>('/api/routines/:id/toggle', async (req) => {
    const routine = routineEngine.toggleRoutine(req.params.id);
    return { routine };
  });

  app.post<{
    Params: { id: string };
    Body?: { repoOverride?: string; focusOverride?: string };
  }>('/api/routines/:id/invoke', async (req, reply) => {
    const routine = db.getRoutine(req.params.id);
    if (!routine) return reply.code(404).send({ error: 'Routine not found' });
    if (savesReadings(routine)) {
      // A command can take minutes. The page shows it running, then its result.
      const work = routineEngine.measure(routine.id, { force: true });
      runInBackground(db.activity, `Routine "${routine.title}"`, work);
      broadcast({ type: 'state.updated' });
      return { ok: true };
    }
    const res = await routineEngine.invokeRoutine(routine.id, {
      repoOverride: req.body?.repoOverride,
      focusOverride: req.body?.focusOverride,
    });
    return { ok: true, ...res };
  });

  app.post<{ Body?: { projectId?: string; shape?: string } }>('/api/routines/run', async (req, reply) => {
    const shape = req.body?.shape;
    if (shape !== 'command' && shape !== 'metrics')
      return reply.code(400).send({ error: 'Choose commands or metrics.' });
    const started = routineEngine.runAll(req.body?.projectId, shape);
    broadcast({ type: 'state.updated' });
    return { ok: true, started };
  });

  app.get<{ Params: { id: string } }>('/api/inbox/:id/briefing', async (req, reply) => {
    return db.briefingBody(req.params.id) ?? reply.code(404).send({ error: 'Briefing not found' });
  });

  app.post<{ Params: { id: string }; Body: { status: string } }>('/api/inbox/:id/briefing', async (req, reply) => {
    const status = req.body?.status;
    if (status !== 'unread' && status !== 'read' && status !== 'archived' && status !== 'restore')
      return reply.code(400).send({ error: 'Invalid briefing status' });
    if (!db.setBriefingStatus(req.params.id, status))
      return reply.code(404).send({ error: 'Briefing not found' });
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  // ---- INBOX ----
  app.post<{
    Params: { id: string };
    Body: { action: 'approve_resume' | 'spawn_fix' | 'acknowledge' | 'dismiss'; note?: string };
  }>('/api/inbox/:id/resolve', async (req, reply) => {
    const { id } = req.params;

    // Handle bridged approvals transparently
    if (id.startsWith('app-inb-')) {
      // Only the primary action approves. An unknown action must never run a command.
      const action = req.body?.action;
      if (action !== 'acknowledge' && action !== 'dismiss')
        return reply.code(400).send({ error: 'Approve or dismiss this request.' });
      await orchestrator.executeApprovedCommand(id.slice('app-inb-'.length), action === 'acknowledge');
      return { ok: true };
    }
    const item = db.getInboxItem(id);
    if (!item) return reply.code(404).send({ error: 'Inbox item not found' });
    if (item.status !== 'open') return { ok: true, alreadyResolved: true };

    const handledByExtension = await extension?.resolveInboxItem?.(item, req.body);
    if (handledByExtension) {
      broadcast({ type: 'state.updated' });
      return handledByExtension;
    }

    if (req.body.action === 'approve_resume' && item.sessionId) {
      const pendingPipeline = db.getPipeline(item.sessionId);
      if (pendingPipeline) await beforePipelineStart(pendingPipeline);
      if (!db.resolveInboxItem(id, 'resolved')) {
        return { ok: true, alreadyResolved: true };
      }
      if (pendingPipeline) {
        runInBackground(db.activity, 'Pipeline resume', pipelineOrchestrator.execute(pendingPipeline.id));
        broadcast({ type: 'state.updated' });
        return { ok: true, resumedSessionId: item.runId || pendingPipeline.id };
      }
      await ptyMgr.releaseAgentPtysForTarget(item.sessionId);
      runInBackground(
        db.activity,
        'Solo resume',
        orchestrator.sendSoloTurn(
          item.sessionId,
          req.body.note?.trim() ||
            'Approved — proceed with the plan, apply the changes, and run verification tests.',
          true
        )
      );
      broadcast({ type: 'state.updated' });
      return { ok: true, resumedSessionId: item.sessionId };
    }

    if (req.body.action === 'spawn_fix') {
      if (!db.resolveInboxItem(id, 'resolved')) {
        return { ok: true, alreadyResolved: true };
      }
      const fix = item.kind === 'routine_failed' && item.routineId ? await routineEngine.fix(item.routineId) : undefined;
      if (fix) return { ok: true, spawnedSessionId: fix.id };
      const proj = db.getProject(item.projectId);
      const repoPath = item.repoPath || proj?.primaryRepo || repoRoot;
      const solo = await orchestrator.dispatchSolo({
        provider: db.versions.agents().provider,
        title: `Investigate: ${item.title}`,
        prompt: `Investigate and fix the anomaly flagged below:\n\nTitle: ${item.title}\nSummary: ${item.summary}`,
        repoPath,
        useWorktree: true,
        autonomyMode: 'autonomous',
        projectId: item.projectId,
        goalId: item.goalId,
        runOrigin: 'routine_fix',
        runOriginLabel: 'Inbox Escalation Fix',
        gateMode: 'worktree_inbox',
      });
      return { ok: true, spawnedSessionId: solo.id };
    }

    if (!db.resolveInboxItem(id, req.body.action === 'dismiss' ? 'dismissed' : 'resolved')) {
      return { ok: true, alreadyResolved: true };
    }
    // Closing a plan without approval leaves its queue paused for an explicit resume.
    if (item.kind === 'plan_approval' && item.sessionId) {
      const solo = db.getSolo(item.sessionId, false);
      if (solo?.status === 'awaiting_approval') {
        db.upsertSolo({ ...solo, status: 'idle' });
        const run = db.getRun(solo.id);
        if (run) db.upsertRun({ ...run, status: 'idle' });
      }
    }
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  // ---- ZERO-AI SMART SHIP ----
  app.get<{ Querystring: { projectId: string; repoPath?: string } }>(
    '/api/ship/preview',
    async (req) => {
      return smartShip.previewCommitAndPush(req.query.projectId, req.query.repoPath);
    }
  );

  app.post<{
    Body: {
      projectId: string;
      repoPath?: string;
      files: string[];
      commitMessage: string;
      push?: boolean;
      inboxId?: string;
    };
  }>('/api/ship/commit-push', async (req, reply) => {
    try {
      return await smartShip.executeCommitAndPush(req.body);
    } catch (err: any) {
      return reply.code(400).send({ error: err?.message || 'Commit & push failed' });
    }
  });

  app.post<{
    Body: { projectId: string; commandId: string; inboxId?: string };
  }>('/api/ship/command', async (req, reply) => {
    try {
      return await smartShip.executeProjectCommand(req.body);
    } catch (err: any) {
      return reply.code(400).send({ error: err?.message || 'Ship command failed' });
    }
  });

  registerVideoUploads(app, RODEO_HOME);

  // ---- SOLOS ----
  const autonomyMode = z.enum(['supervised', 'autonomous']);
  // A phone can lose the reply to a launch that started. Its launch ID names the
  // session, so asking again or sending again finds that session, even after a restart.
  const launchID = z.string().uuid().toLowerCase();
  const launching = new Map<string, Promise<SoloSession>>();
  app.get<{ Params: { id: string } }>('/api/solos/launches/:id', async (req, reply) => {
    const launch = launchID.safeParse(req.params.id);
    if (!launch.success) return reply.code(400).send({ error: 'Invalid launch ID.' });
    const id = 'solo-' + launch.data.slice(0, 8);
    if (launching.has(id)) return { status: 'pending' };
    const solo = db.getSolo(id);
    return solo ? { status: 'started', solo } : { status: 'missing' };
  });

  // Older hosts silently ignore unknown fields on /api/solos. Give attachment clients a distinct URL.
  for (const path of ['/api/solos', '/api/solos/attachments', '/api/solos/references']) {
    app.post<{
      Body: {
        provider?: RunProvider;
        title?: string;
        prompt: string;
        mentions?: unknown;
        images?: LaunchAttachment[];
        texts?: string[];
        repoPath?: string;
        useWorktree?: boolean;
        autonomyMode?: AutonomyMode;
        settings?: AgentOptions;
        launchId?: string;
      };
    }>(path, { bodyLimit: launchBodyLimit }, async (req, reply) => {
      const provider = req.body.provider || db.versions.agents().provider;
      if (!runProviderSchema.safeParse(provider).success)
        return reply.code(400).send({ error: 'Invalid agent.' });
      if (isAcp(provider) && req.body.settings !== undefined)
        return reply.code(400).send({ error: 'Configure model options in the ACP command arguments.' });
      const settings = req.body.settings === undefined || isAcp(provider)
        ? undefined
        : launchOptionsSchema(provider).safeParse(req.body.settings);
      if (settings && !settings.success)
        return reply.code(400).send({ error: 'Choose a model and effort that ' + agentName(provider) + ' supports.' });
      if (req.body.autonomyMode !== undefined && !autonomyMode.safeParse(req.body.autonomyMode).success)
        return reply.code(400).send({ error: 'Invalid autonomy mode.' });
      if (typeof req.body.prompt !== 'string' || !req.body.prompt.trim())
        return reply.code(400).send({ error: 'A prompt is required.' });
      const launch = launchID.optional().safeParse(req.body.launchId);
      if (!launch.success) return reply.code(400).send({ error: 'Invalid launch ID.' });
      const id = launch.data && 'solo-' + launch.data.slice(0, 8);
      const earlier = id && (launching.get(id) ?? db.getSolo(id));
      if (earlier) return { solo: await earlier };
      const start = async () => {
        // Reference launches use their own route so older hosts fail instead of dropping context.
        const { prompt, imagePaths, filePaths, discard } = path === '/api/solos/references'
          ? await prepareFollowUp(RODEO_HOME, { ...req.body, text: req.body.prompt }, referenceCatalog)
          : await prepareLaunch(RODEO_HOME, req.body.prompt, req.body.images, req.body.texts);
        try {
          return await orchestrator.dispatchSolo({
            id,
            provider,
            settings: settings?.data,
            title: req.body.title?.trim() || req.body.prompt.trim().slice(0, 64),
            prompt,
            imagePaths,
            filePaths,
            repoPath: req.body.repoPath || repoRoot,
            useWorktree: req.body.useWorktree ?? false,
            autonomyMode: req.body.autonomyMode ?? getBootstrapStatus().defaultAutonomy,
            memory: req.body.prompt,
          });
        } catch (error) {
          await discard();
          throw error;
        }
      };
      const work = start();
      if (!id) return { solo: await work };
      launching.set(id, work);
      try {
        return { solo: await work };
      } finally {
        launching.delete(id);
      }
    });
  }

  app.post<{ Params: { id: string }; Body: { autonomyMode: AutonomyMode } }>(
    '/api/solos/:id/autonomy', async (req, reply) => {
      const mode = autonomyMode.safeParse(req.body?.autonomyMode);
      if (!mode.success) return reply.code(400).send({ error: 'Invalid autonomy mode.' });
      const solo = db.getSolo(req.params.id, false);
      if (!solo) return reply.code(404).send({ error: 'Session not found.' });
      if (!canChangeAutonomy(solo, db.getRun(solo.id)))
        return reply.code(409).send({ error: 'Change permissions on an idle solo session with no queued messages or active agent terminal.' });
      db.db.prepare('UPDATE solo_sessions SET autonomy_mode = ? WHERE id = ?').run(mode.data, solo.id);
      broadcast({ type: 'state.updated' });
      return { ok: true };
    }
  );

  app.post<{ Params: { id: string }; Body: AgentOptions }>('/api/solos/:id/settings', async (req, reply) => {
    const solo = db.getSolo(req.params.id, false);
    if (!solo) return reply.code(404).send({ error: 'Session not found.' });
    if (isAcp(solo.provider))
      return reply.code(400).send({ error: 'Configure model options in the ACP command arguments.' });
    const settings = launchOptionsSchema(solo.provider).safeParse(req.body);
    if (!settings.success)
      return reply.code(400).send({ error: 'Choose a model and effort that ' + agentName(solo.provider) + ' supports.' });
    db.db.prepare('UPDATE solo_sessions SET agent_model = ?, agent_effort = ? WHERE id = ?')
      .run(settings.data.model, settings.data.effort, solo.id);
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/solos/:id/stop', async (req) => {
    const killed = orchestrator.stopTarget(db.getSolo(req.params.id, false)?.id ?? req.params.id);
    return { ok: true, killed };
  });

  app.post<{
    Params: { id: string };
    Body: { text?: string; images?: LaunchAttachment[]; texts?: string[]; mentions?: unknown };
  }>('/api/solos/:id/messages', { bodyLimit: launchBodyLimit }, async (req, reply) => {
    const { id } = req.params;
    const { discard, ...message } = await prepareFollowUp(RODEO_HOME, req.body, referenceCatalog);
    const solo = db.getSolo(id, false);
    if (!solo) {
      await discard();
      return reply.code(404).send({ error: 'Session not found' });
    }
    try {
      db.touchTargetUsed(solo.id);
      const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
      const files = req.body.images?.filter(item => typeof item !== 'string').length ?? 0;
      const videos = (req.body.images?.length ?? 0) - message.imagePaths.length - files;
      const preview = [
        videos && (videos === 1 ? '1 video' : `${videos} videos`),
        text.length > 240 ? text.slice(0, 239) + '…' : text,
        req.body.texts?.length && 'Pasted text',
        files && (files === 1 ? '1 file' : `${files} files`),
        message.imagePaths.length && (message.imagePaths.length === 1 ? '1 image' : `${message.imagePaths.length} images`),
      ].filter(Boolean).join(' · ');
      return await orchestrator.submitSoloMessage(solo, message, preview);
    } catch (error) {
      await discard();
      throw error;
    }
  });

  type QueueParams = { Params: { id: string; messageId: string } };
  for (const action of ['resume', 'retry']) {
    app.post<QueueParams>(`/api/solos/:id/queue/:messageId/${action}`, async (req, reply) => {
      const solo = db.getSolo(req.params.id, false);
      if (!solo) return reply.code(404).send({ error: 'Session not found' });
      return orchestrator.resumeSoloQueue(solo, req.params.messageId, action === 'retry');
    });
  }

  app.post<QueueParams>('/api/solos/:id/queue/:messageId/remove', async (req, reply) => {
    const solo = db.getSolo(req.params.id, false);
    if (!solo) return reply.code(404).send({ error: 'Session not found' });
    const removed = db.soloQueue.remove(solo.id, req.params.messageId);
    if (!removed) return reply.code(409).send({ error: 'This message is no longer queued.' });
    broadcast({ type: 'state.updated' });
    await discardQueuedAttachments(RODEO_HOME, removed.attachmentDir);
    return { ok: true };
  });

  // ---- GIT WORKTREE & DIFF ----
  // Sessions whose worktree still holds uncommitted files or unmerged commits.
  const sessionChanges = new SessionChanges(db);
  app.get('/api/solos/changes', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { sessions: await sessionChanges.list() };
  });

  app.get<{ Querystring: { path?: string; base?: string } }>('/api/git/diff', async (req, reply) => {
    const targetPath = req.query.path || repoRoot;
    const root = workspaceRoot(db, targetPath, true);
    if (!root) {
      return reply.code(403).send({ error: 'Diff path must reside inside a registered project or Rodeo worktree.' });
    }
    return git.getReviewDiff(targetPath, req.query.base || 'main');
  });

  app.post<{
    Body: {
      targetId?: string;
      worktreePath: string;
      repoPath: string;
      branchName: string;
      baseBranch?: string;
      commitTitle?: string;
    };
  }>('/api/git/merge', async (req) => {
    // Use the host's record of a managed worktree. Clients cannot see the
    // source repository of a session or the branch it started from.
    const tree = db.worktrees.get(req.body.worktreePath);
    const branchName = tree?.branchName ?? req.body.branchName;
    const res = git.mergeWorktree({
      worktreePath: req.body.worktreePath,
      repoPath: tree?.repoPath ?? req.body.repoPath,
      branchName,
      baseBranch: tree ? tree.baseBranch : req.body.baseBranch || 'main',
      commitTitle: req.body.commitTitle || `Rodeo merge ${branchName}`,
    });
    sessionChanges.clear();
    broadcast({ type: 'state.updated' });
    broadcast({ type: 'toast', message: res.message, level: res.ok ? 'success' : 'warn' });
    return res;
  });

  // ---- APPROVALS ----
  const createApprovalSchema = z.object({
    targetType: z.literal('solo'),
    targetId: z.string().min(1).max(200),
    provider: runProviderSchema,
    agentLabel: z.string().min(1).max(120),
    title: z.string().min(1).max(240),
    command: z.string().min(1).max(8000),
    cwd: z.string().min(1).max(4096),
  }).strict();

  app.post('/api/approvals', async (req, reply) => {
    if (meshSockets.has(req.raw.socket)) {
      return reply.code(403).send({ error: 'Command approvals can only be created from authenticated loopback.' });
    }
    const parsed = createApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid approval payload.' });
    }
    const root = workspaceRoot(db, parsed.data.cwd, true);
    if (!root) {
      return reply.code(403).send({ error: 'Approval cwd must reside inside a registered project or Rodeo worktree.' });
    }
    const approval = db.createApproval(parsed.data);
    broadcast({ type: 'state.updated' });
    return { approval };
  });

  app.post<{
    Params: { id: string };
    Body: { allow: boolean };
  }>('/api/approvals/:id/resolve', async (req, reply) => {
    const parsed = z.object({ allow: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Allow or deny this request.' });
    const output = await orchestrator.executeApprovedCommand(req.params.id, parsed.data.allow);
    return { ok: true, output };
  });

  // ---- SELF-IMPROVEMENT RULES ----
  app.post<{
    Body: {
      title: string;
      ruleContent: string;
      impact?: string;
      targetRepo?: string;
      targets?: RuleTargetFile[];
    };
  }>('/api/rules', async (req, reply) => {
    if (!workspaceRoot(db, req.body.targetRepo || repoRoot) ||
        (req.body.targets !== undefined && (!Array.isArray(req.body.targets) || req.body.targets.some(t => !ruleTargets.has(t))))) {
      return reply.code(400).send({ error: 'Choose a registered repository and supported rule files.' });
    }
    const rule: LearnedRule = {
      id: `rule-${crypto.randomUUID().slice(0, 8)}`,
      title: req.body.title,
      source: 'Authored in Self-Improvement Lab',
      targets: req.body.targets || ['CLAUDE.md', 'AGENTS.md', '.gemini/rules/rodeo-learned.md'],
      ruleContent: req.body.ruleContent,
      impact: req.body.impact || 'Shared instruction across Claude, Codex, and Antigravity',
      status: 'proposed',
      targetRepo: req.body.targetRepo || repoRoot,
      createdAt: new Date().toISOString(),
    };
    db.versions.commit(`Created rule · ${rule.title}`, () => db.upsertRule(rule));
    broadcast({ type: 'state.updated' });
    return { rule };
  });

  app.post<{ Body: { targetId: string } }>('/api/rules/distill', async (req) => {
    const rule = await orchestrator.distillRuleFromTarget(req.body.targetId);
    return { rule };
  });

  app.post<{ Params: { id: string } }>('/api/rules/:id/sync', async (req) => {
    return ruleSyncSvc.syncRuleToFiles(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/rules/:id/dismiss', async (req) => {
    ruleSyncSvc.dismissRule(req.params.id);
    return { ok: true };
  });

  // ---- ROUTINE RSI BLUEPRINT DRAFTER ----
  app.post<{
    Body: { title: string; targetRepo?: string; goalHint?: string };
  }>('/api/routines/blueprint/draft', async (req) => {
    return draftStructuredRsiBlueprint({
      settings: db.versions.agents(),
      title: (req.body.title || 'New Routine').trim(),
      goalHint: req.body.goalHint?.trim(),
      targetRepo: (req.body.targetRepo || repoRoot).trim(),
    });
  });

  // ---- HISTORICAL FULL-TRANSCRIPT SEARCH ----
  app.get('/api/search/stats', async () => indexer.getStats());

  app.get<{
    Querystring: {
      q?: string;
      provider?: string;
      role?: string;
      repo?: string;
      sort?: SessionSortMode;
      hideInternal?: string;
      limit?: string;
    };
  }>('/api/search', async (req) => {
    const hits = indexer.search({
      query: req.query.q || '',
      provider: req.query.provider,
      role: req.query.role,
      repo: req.query.repo,
      sort: req.query.sort,
      hideInternal: req.query.hideInternal !== '0',
      limit: req.query.limit ? Number(req.query.limit) : 45,
    });
    return { hits, stats: indexer.getStats() };
  });

  // ---- WEBSOCKET MULTIPLEXER ----
  const clientWsSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('session.watch'), mode: z.enum(['summary', 'delta']) }),
    z.object({
      type: z.literal('pty.attach'),
      ptyKey: z.string().min(1).max(400),
      provider: z.enum(['zsh', 'agy', 'claude', 'codex']),
      cwd: z.string().min(1).max(4096),
      nativeSessionId: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/).max(200).optional(),
      autonomyMode: z.enum(['autonomous', 'supervised']).optional(),
      forceInteractive: z.boolean().optional(),
      cols: z.number().int().min(10).max(1000).optional(),
      rows: z.number().int().min(2).max(500).optional(),
    }),
    z.object({ type: z.literal('pty.replay'), ptyKey: z.string().min(1).max(400) }),
    z.object({ type: z.literal('pty.detach'), ptyKey: z.string().min(1).max(400) }),
    z.object({ type: z.literal('pty.input'), ptyKey: z.string().min(1).max(400), data: z.string().max(65536) }),
    z.object({
      type: z.literal('pty.resize'),
      ptyKey: z.string().min(1).max(400),
      cols: z.number().int().min(10).max(1000),
      rows: z.number().int().min(2).max(500),
    }),
    z.object({ type: z.literal('pty.kill'), ptyKey: z.string().min(1).max(400) }),
  ]);

  const attachWorkspaceSocket = (socket: import('ws').WebSocket, progress?: string, nativeLive = false) => {
    const { terminals, watch } = connect(socket, progress, nativeLive);

    socket.on('message', (raw: Buffer) => {
      try {
        const parsed = clientWsSchema.safeParse(JSON.parse(raw.toString('utf8')));
        if (!parsed.success) return;
        const msg = parsed.data;
        if (msg.type === 'session.watch') {
          watch(msg.mode);
        } else if (msg.type === 'pty.attach') {
          const targetPrefix = msg.ptyKey.split(':')[0];
          if (targetPrefix) db.touchTargetUsed(targetPrefix);
          const run = db.getRun(targetPrefix);
          const pipeline = run?.sessionKind === 'pipeline' ? db.getPipeline(targetPrefix) : undefined;
          const unavailable = (message: string) =>
            socket.send(JSON.stringify({ type: 'pty.output', ptyKey: msg.ptyKey, data: message + '\r\n' }));
          if (pipeline && !pipeline.promotedWorktreePath && pipeline.stages.some(s => s.workspacePolicy !== 'readonly'))
            return unavailable('Choose a pipeline result before opening its terminal.');
          const cwd = pipeline?.promotedWorktreePath || run?.worktreePath || msg.cwd;
          if (!workspaceRoot(db, cwd, true)) {
            return unavailable('Choose an available project repository or Rodeo worktree.');
          }
          const tree = db.worktrees.get(cwd);
          let workspace;
          if (tree) {
            if (tree.setup && tree.setup.status !== 'ready') return unavailable(tree.setup.message);
            const reason = git.verifyWorktree(tree.repoPath, cwd, tree.branchName);
            if (reason) return unavailable(reason);
            if (tree.variables) {
              try { workspace = worktreeEnvironment(tree.repoPath, tree.variables); }
              catch { return unavailable('Check the required worktree environment variables.'); }
            }
          }
          // Older clients always request autonomous mode, even for supervised follow-ups.
          const supervised = msg.provider !== 'zsh' &&
            db.getSolo(run?.sessionId || targetPrefix, false)?.autonomyMode === 'supervised';
          const { ringBuffer } = ptyMgr.attachOrSpawn({
            ptyKey: msg.ptyKey,
            provider: msg.provider,
            cwd,
            workspace,
            nativeSessionId: msg.nativeSessionId,
            autonomyMode: supervised ? 'supervised' : msg.autonomyMode,
            forceInteractive: msg.forceInteractive,
            mirrorOnly: run?.origin === 'problem',
            cols: msg.cols,
            rows: msg.rows,
          });
          terminals.add(msg.ptyKey);
          if (ringBuffer) {
            socket.send(
              JSON.stringify({
                type: 'pty.output',
                ptyKey: msg.ptyKey,
                data: ringBuffer,
              } satisfies ServerWsMessage)
            );
          }
          broadcast({ type: 'state.updated' });
        } else if (msg.type === 'pty.replay') {
          const buffer = ptyMgr.replay(msg.ptyKey);
          if (buffer !== undefined) terminals.add(msg.ptyKey);
          // Reset the terminal before replay so old lines don't appear twice.
          const data = buffer === undefined
            ? '\r\n[Terminal ended while disconnected. Use Reconnect to start another.]\r\n'
            : '\x1bc' + buffer;
          socket.send(JSON.stringify({ type: 'pty.output', ptyKey: msg.ptyKey, data } satisfies ServerWsMessage));
        } else if (msg.type === 'pty.detach') {
          terminals.delete(msg.ptyKey);
        } else if (msg.type === 'pty.input') {
          ptyMgr.writeInput(msg.ptyKey, msg.data);
        } else if (msg.type === 'pty.resize') {
          ptyMgr.resize(msg.ptyKey, msg.cols, msg.rows);
        } else if (msg.type === 'pty.kill') {
          ptyMgr.kill(msg.ptyKey);
          broadcast({ type: 'state.updated' });
        }
      } catch {
        // ignore malformed frames
      }
    });
  };

  app.get<{ Querystring: { progress?: string } }>('/ws', { websocket: true }, (socket, request) => {
    attachWorkspaceSocket(socket, request.query.progress, supportsNativeLive(request));
  });

  registerBrowserE2eRoutes(app, browserE2e, mesh, attachWorkspaceSocket);

  // ---- STATIC FRONTEND IN PRODUCTION ----
  await registerWebStaticRoutes(app, webDist);

  return {
    app,
    busy: () => hasPendingWork() || hasActiveAgents() || ptyMgr.hasSessions() || orchestrator.hasActiveTurns()
      || accounts.busy() || aiIconInFlight.size > 0 || !!extension?.busy(),
    async close() {
      db.activity.record('Server', 'Session host idle · shutting down');
      ptyMgr.closeAll();
      indexer.stop();
      routineEngine.stop();
      integrations.stop();
      browserE2e.close();
      mesh.stop();
      await discovery.stop();
      await app.close();
      db.db.close();
    },
  };
}
