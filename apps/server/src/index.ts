import { Integrations, findLocalRepo, reReviewPrompt, reviewPrompt } from './services/integrations.js';
import { isCovered, repoRootFor, suggestProjects } from './services/projectSuggestions.js';
import {
  designProjectIconsWithAi,
  discoverRepoIcon,
  generateHeuristicProjectIcon,
  syncProjectIcons,
} from './services/projectIcons.js';
import { previewAgent } from './services/previewAgent.js';
import { accountManager, registerAccounts } from './apple/accounts.js';
import { agentSchema, modelChoices } from './services/agentDefaults.js';
import { mrReviewSchema } from './services/mrReview.js';
import { z } from 'zod';
import { registerSystemLog } from './db/systemLog.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { registerWebStaticRoutes } from './webStatic.js';
import type { WebSocket } from 'ws';
import {
  compileRsiBlueprint,
  hasCronSchedule,
  type ActiveMonitor,
  type AutonomyMode,
  type ClientWsMessage,
  type DashboardSnapshot,
  type InboxItem,
  type LearnedRule,
  type Playbook,
  type Project,
  type ProviderId,
  type RoutineGateMode,
  type RsiBlueprint,
  type RsiLoop,
  type RuleTargetFile,
  type ServerWsMessage,
  type SessionSortMode,
  type SoloSession,
  type TaskMasterRoutePlan,
  type WorkspaceMode,
  type ProjectSuggestion,
  type WorkQueue,
} from '@rodeo/protocol';
import { launchReferences } from './services/launchReferences.js';
import { launchBodyLimit, prepareFollowUp, prepareLaunch, readAttachment } from './services/launchImages.js';
import { RODEO_HOME, RodeoDb } from './db/database.js';
import { LocalSessionDiscovery } from './discovery/localScanner.js';
import { sessionMessages } from './discovery/sessionMessages.js';
import { HistoricalSearchIndexer } from './discovery/historicalIndexer.js';
import {
  buildSoloTelemetry,
  scanLiveClaudeProcesses,
} from './discovery/liveSessionTelemetry.js';
import { GitService } from './git/gitService.js';
import { PtyManager } from './pty/ptyManager.js';
import { hasActiveAgents, isTargetProcessActive, resolveCliBinary } from './adapters/cliRunner.js';
import { getBootstrapStatus, pretrustLocalWorkspaces } from './adapters/agentBootstrap.js';
import { SwarmOrchestrator } from './orchestrator/swarmOrchestrator.js';
import { PipelineOrchestrator } from './orchestrator/pipelineOrchestrator.js';
import { registerPipelineRoutes } from './pipelineRoutes.js';
import { TaskMasterService } from './orchestrator/taskMaster.js';
import { draftStructuredRsiBlueprint } from './orchestrator/rsiDrafter.js';
import { MonitorService } from './services/monitorService.js';
import { PlaybookScheduler } from './services/playbookScheduler.js';
import { reportSettings, setupNeeded } from './services/productReport.js';
import { RoutineEngine } from './services/routineEngine.js';
import { getAgentQuota } from './services/agentQuota.js';
import { getSystemInventory } from './services/systemInventory.js';
import { registerUpgradeRoutes } from './upgradeRoutes.js';
import { registerDefinitionRoutes } from './definitionRoutes.js';
import { RuleSyncService } from './services/ruleSyncService.js';
import { SmartShipService } from './services/smartShipService.js';

import { hasPendingWork, runInBackground, trackHandlers } from './runtime/work.js';

export async function createSessionHost(
  repoRoot: string,
  webDist: string
) {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket);
  trackHandlers(app);

  const clients = new Set<WebSocket>();
  const progress = new Map<string, Extract<ServerWsMessage, { type: 'session.progress' }>>();
  const broadcast = (msg: ServerWsMessage) => {
    if (msg.type === 'session.progress') {
      const { targetId, phase } = msg.progress;
      if (phase === 'done') progress.delete(targetId);
      else progress.set(targetId, msg);
    }
    const payload = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  };

  const db = new RodeoDb(repoRoot);
  registerSystemLog(app, db.activity);
  db.activity.record('Server', 'Starting Rodeo · configuration v' + db.versions.current());
  const git = new GitService();
  const indexer = new HistoricalSearchIndexer(db);
  const integrations = new Integrations(
    () => db.integrationSettings(),
    settings => db.saveIntegrationSettings(settings),
    RODEO_HOME,
    undefined,
    undefined,
    () => broadcast({ type: 'state.updated' }),
  );
  integrations.start();
  // Attach the latest Rodeo review run to each merge request in the queue.
  const withReviewRuns = (queue: WorkQueue): WorkQueue => {
    const links = db.workItemRuns();
    return {
      ...queue,
      items: queue.items.map(item => {
        const reviewRuns = (links.get(item.reference) ?? []).flatMap(link => {
          const run = db.getRun(link.runId);
          if (!run) return [];
          // Runs linked before the MR link was stored get it the first time the queue shows them.
          if (!run.prUrl) db.setRunPrUrl(run.id, item.url);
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
    if (needsAi.length) upgradeIconsInBackground(needsAi);
    return updated;
  };
  const refreshProjectSuggestions = () => {
    projectSuggestions = suggestProjects(
      db.listSolos(700).filter(solo => !solo.isInternalSubrun),
      db.listProjects(false),
      db.dismissedProjectSuggestions(),
    );
  };
  const discovery = new LocalSessionDiscovery(db, () => {
    db.syncSessionsToRuns();
    refreshProjectSuggestions();
    indexer.indexAllIncremental();
    broadcast({ type: 'state.updated' });
  });
  const ptyMgr = new PtyManager(broadcast, () => db.versions.agents());
  const orchestrator = new SwarmOrchestrator(
    db,
    git,
    broadcast,
    (slotOrNativeKey) => ptyMgr.releaseAgentPtysForTarget(slotOrNativeKey, slotOrNativeKey),
    (slotKey, data) => ptyMgr.emitHeadlessMirrorChunk(slotKey, data)
  );
  const pipelineOrchestrator = new PipelineOrchestrator(db, git, broadcast, {
    onReleaseSlotPty: (slotOrNativeKey) =>
      ptyMgr.releaseAgentPtysForTarget(slotOrNativeKey, slotOrNativeKey),
    onEmitSlotAnsi: (slotKey, data) => ptyMgr.emitHeadlessMirrorChunk(slotKey, data),
  });
  registerPipelineRoutes(app, db, pipelineOrchestrator, async (p) => {
    const solo = await orchestrator.dispatchSolo({
      provider: p.provider,
      title: p.title,
      prompt: p.prompt,
      imagePaths: p.imagePaths,
      repoPath: p.repoPath,
      useWorktree: p.useWorktree,
      autonomyMode: 'autonomous',
      projectId: p.projectId,
      runOrigin: 'quick_launch',
      runOriginLabel: 'Rodeo · Solo',
    });
    return { solo, run: db.getRun(solo.id) };
  });
  const isSoloActive = (id: string) => orchestrator.isStartingSolo(id) || isTargetProcessActive(id);
  const taskMaster = new TaskMasterService(db, indexer, orchestrator);
  const monitorSvc = new MonitorService(db, orchestrator, broadcast);
  const playbookScheduler = new PlaybookScheduler(db, orchestrator, broadcast);
  const routineEngine = new RoutineEngine(db, orchestrator, broadcast);
  const smartShip = new SmartShipService(db, git, broadcast);
  const ruleSyncSvc = new RuleSyncService(db, broadcast);

  // Zero-Friction Bootstrap: Pre-trust local ~/code/* repos & ~/.rodeo-core/worktrees/* across Claude, Codex, and Antigravity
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
  // Resolve icons locally on startup. Generating an icon with an agent requires a user action.
  syncProjectIcons(db);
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
        error: parsed.error.issues[0]?.message || 'Check the MR review checks and reply format.',
      });
    }
    const { baseVersion, settings } = parsed.data;
    db.versions.commit('Updated MR review checks', () => db.versions.writeMrReview(settings), baseVersion);
    broadcast({ type: 'state.updated' });
    return { settings, version: db.versions.current() };
  });

  app.put('/api/preferences/launch', async (req, reply) => {
    const parsed = z.object({
      projectId: z.string().max(200),
      provider: z.enum(['', 'claude', 'codex', 'agy']),
      pipeline: z.boolean(),
      gateMode: z.enum(['auto', 'plan_inbox', 'worktree_inbox']),
      worktree: z.boolean(),
    }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Check the launch preferences.' });
    db.saveLaunchPreferences(parsed.data);
    return parsed.data;
  });

  app.get('/api/system/inventory', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return getSystemInventory(db.listProjects(false));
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

  app.get('/api/snapshot', async (): Promise<DashboardSnapshot> => {
    const claudeBin = resolveCliBinary('claude');
    const codexBin = resolveCliBinary('codex');
    const agyBin = resolveCliBinary('agy');
    const liveClaudeMap = scanLiveClaudeProcesses();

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
    const runs = db.listRuns(180).map((r) => {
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

    const approvals = db.listPendingApprovals();
    const escalations = db.listOpenEscalations();
    const bridgedInbox: InboxItem[] = [
      ...db.listOpenInbox(),
      ...escalations.map((e) => ({
        id: `esc-inb-${e.id}`,
        projectId: db.listProjects(false)[0]?.id || 'rodeo',
        sessionId: e.targetId,
        kind: 'auth_or_escalation' as const,
        categoryLabel: e.kind === 'auth' ? 'Auth Required' : 'Decision Needed',
        title: e.title,
        summary: e.summary,
        primaryAction: 'acknowledge' as const,
        primaryLabel: 'Resolve',
        status: 'open' as const,
        createdAt: e.createdAt,
      })),
      ...approvals.map((a) => ({
        id: `app-inb-${a.id}`,
        projectId: db.matchProjectForCwd(a.cwd),
        sessionId: a.targetId,
        kind: 'plan_approval' as const,
        categoryLabel: 'Command Gate',
        title: `${a.title}: ${a.command}`,
        summary: `Requested by ${a.agentLabel} in ${a.cwd}`,
        primaryAction: 'acknowledge' as const,
        primaryLabel: 'Approve Command',
        repoPath: a.cwd,
        status: 'open' as const,
        createdAt: a.createdAt,
      })),
    ];

    return {
      systemVersion: db.versions.current(),
      agentDefaults: db.versions.agents(),
      mrReview: db.versions.mrReview(),
      launchPreferences: db.launchPreferences(),
      projects: db.listProjects(true),
      // A project added by hand hides its suggestion before the next scan.
      workQueue: withReviewRuns(integrations.workQueue()),
      projectSuggestions: projectSuggestions.filter(s => !isCovered(s.repoPath, db.listProjects(false))),
      routines: db.listRoutines(),
      runs,
      runsTotal: db.countRuns(),
      inbox: bridgedInbox,
      savedChecks: db.listSavedChecks().map(check=>check.reportSources
        ? {...check,setupNeeded:setupNeeded(reportSettings(check.projectId,db.getProject(check.projectId)),check.reportSources)}
        : check),
      swarms: db.listSwarms(),
      pipelines: db.listPipelines(),
      solos,
      approvals,
      escalations,
      playbooks: db.listPlaybooks(),
      monitors: db.listMonitors(),
      rules: db.listRules(),
      rsiLoops: db.listRsiLoops(),
      runtimes: {
        claude: {
          installed: Boolean(claudeBin),
          path: claudeBin ?? undefined,
          activeCount: orchestrator.getActiveCount('claude') + ptyMgr.activeCountFor('claude'),
        },
        codex: {
          installed: Boolean(codexBin),
          path: codexBin ?? undefined,
          activeCount: orchestrator.getActiveCount('codex') + ptyMgr.activeCountFor('codex'),
        },
        agy: {
          installed: Boolean(agyBin),
          path: agyBin ?? undefined,
          activeCount: orchestrator.getActiveCount('agy') + ptyMgr.activeCountFor('agy'),
        },
      },
      bootstrap: getBootstrapStatus(),
      defaultRepoPath: repoRoot,
    };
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
    async (req, reply) => {
      const rawId = req.params.id;
      const runRecord = db.getRun(rawId);
      const id = runRecord?.sessionId || rawId;

      if (req.query.touch === '1') {
        db.touchTargetUsed(id);
      }
      const pipeline = db.getPipeline(id);
      if (pipeline) return { kind: 'pipeline' as const, pipeline, run: runRecord };
      const swarm = db.getSwarm(id);
      if (swarm) return { kind: 'swarm' as const, swarm, run: runRecord };

      let solo = db.getSolo(id, true);
      if (!solo && runRecord && (runRecord.sessionKind === 'ship' || runRecord.sessionKind === 'check')) {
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
      solo = db.getSolo(id, true) || solo;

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
      const maxLoad = req.query.limit ? Number(req.query.limit) : solo.provider === 'agy' ? Infinity : 220;
      const indexedMsgs = indexer.loadIndexedSessionMessages(
        solo.id,
        solo.provider,
        req.query.q,
        maxLoad,
        includeTools
      );

      if (indexedMsgs.length > 0) {
        solo.messages = sessionMessages(indexedMsgs, solo, isHeadlessRunning);
      } else if ((!solo.messages || solo.messages.length === 0) && solo.origin === 'discovered') {
        solo.messages = discovery.loadTranscriptPreview(solo);
      }

      const totalTurns = Math.max(
        indexer.getSessionTurnCount(solo.id, includeTools),
        (solo.messages || []).length
      );
      const ptyInfo = ptyMgr.getAgentPtyForTarget(solo.id, solo.nativeId);
      const liveClaudeMap = scanLiveClaudeProcesses();

      solo.telemetry = buildSoloTelemetry({
        solo,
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
      return { kind: 'solo' as const, solo, run: run ? { ...run, status: solo.status } : runRecord };
    }
  );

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
    if (id !== 'gitlab' && id !== 'jira') return reply.code(404).send({ error: 'Unknown integration' });
    const settings = integrations.update(id, req.body ?? {});
    db.activity.record('Server', `Updated ${id} integration settings`);
    void integrations.refresh();
    return settings;
  });

  app.post<{ Params: { id: string } }>('/api/integrations/:id/test', async (req, reply) => {
    const id = req.params.id;
    if (id !== 'gitlab' && id !== 'jira') return reply.code(404).send({ error: 'Unknown integration' });
    try {
      return { ok: true, account: await integrations.test(id) };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post('/api/integrations/refresh', async () => withReviewRuns(await integrations.refresh()));

  app.post<{ Body: { itemId?: string; dismissed?: boolean } }>('/api/integrations/dismiss', async (req) => {
    integrations.dismiss(String(req.body?.itemId), req.body?.dismissed !== false);
    return { ok: true };
  });

  app.post<{ Body: { itemId?: string } }>('/api/integrations/gitlab/approve', async (req) => {
    const item = await integrations.approve(String(req.body?.itemId));
    db.activity.record('Server', `Approved ${item.reference} on GitLab`);
    return { ok: true };
  });

  // Start a code review run for a merge request, in a worktree of the local clone when one exists.
  // Review a merge request. The first review starts a session; later reviews continue the latest session.
  app.post<{ Body: { itemId?: string; runId?: string; provider?: ProviderId } }>('/api/integrations/gitlab/review', async (req, reply) => {
    const key = req.body?.runId ? db.workItemForRun(req.body.runId) : undefined;
    const item = key
      ? integrations.workQueue().items.find(i => i.reference === key)
      : integrations.item(String(req.body?.itemId));
    if (!item?.mr) return reply.code(404).send({ error: 'This merge request is no longer open or no longer in the queue. Refresh and try again.' });
    const projects = db.listProjects(false);
    const repo = findLocalRepo(item.mr.projectPath, projects.flatMap(p => p.repos));
    const mrReview = db.versions.mrReview();

    const previous = req.body?.runId ?? db.workItemRuns().get(item.reference)?.[0]?.runId;
    const run = previous ? db.getRun(previous) : undefined;
    if (run?.sessionId && db.getSolo(run.sessionId, false)) {
      if (isSoloActive(run.sessionId))
        return reply.code(409).send({ error: 'This review is still running. Wait for it to finish, then review again.' });
      db.touchTargetUsed(run.sessionId);
      db.touchWorkItemRun(run.id);
      void orchestrator.sendSoloTurn(run.sessionId, reReviewPrompt(item, repo, mrReview), true, 'autonomous').catch(error => {
        broadcast({ type: 'toast', level: 'warn', message: String(error) });
      });
      broadcast({ type: 'state.updated' });
      return { ok: true, runId: run.id, repoPath: repo ?? null, reused: true };
    }

    const project = repo ? projects.find(p => p.repos.includes(repo)) : undefined;
    // Without a local clone, run in an empty folder so the review cannot touch another repository.
    const scratch = path.join(RODEO_HOME, 'reviews');
    if (!repo) fs.mkdirSync(scratch, { recursive: true });
    const launched = await app.inject({
      method: 'POST',
      url: '/api/runs/launch',
      payload: {
        projectId: project?.id,
        repoPath: repo ?? scratch,
        provider: req.body?.provider || (mrReview.provider || undefined),
        mode: 'solo',
        instruction: reviewPrompt(item, repo, mrReview),
        title: `Review ${item.project}!${item.mr.iid}: ${item.title}`.slice(0, 120),
        useWorktree: !!repo,
        gateMode: 'auto',
      },
    });
    if (launched.statusCode !== 200) return reply.code(launched.statusCode).send(launched.json());
    const body = launched.json() as { run?: { id: string }; targetId: string };
    const runId = body.run?.id || body.targetId;
    db.linkWorkItemRun(item.reference, runId);
    // The run page links back to the merge request through the run's PR link.
    db.setRunPrUrl(runId, item.url);
    broadcast({ type: 'state.updated' });
    return { ok: true, runId, repoPath: repo ?? null, reused: false };
  });

  app.post<{ Body: { repoPath?: string } }>('/api/projects/suggestions/accept', async (req, reply) => {
    refreshProjectSuggestions();
    const suggestion = projectSuggestions.find(s => s.repoPath === req.body?.repoPath);
    if (!suggestion) return reply.code(404).send({ error: 'This suggestion is no longer available. Rescan and try again.' });
    const base = suggestion.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'project';
    let id = base;
    for (let n = 2; db.getProject(id); n++) id = `${base}-${n}`;
    const created = await app.inject({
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
  // RODEO V2 ENDPOINTS: PROJECTS, ROUTINES, RUNS, INBOX & SMART SHIP
  // ============================================================================

  app.get('/api/runs/references', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return launchReferences(db).map(({ resolve, ...label }) => label);
  });

  app.get<{ Params: { dir: string; file: string } }>('/api/attachments/:dir/:file', async (req, reply) => {
    const found = await readAttachment(RODEO_HOME, req.params.dir, req.params.file);
    if (!found) return reply.code(404).send({ error: 'Attachment not found' });
    return reply.type(found.type).header('Cache-Control', 'private, max-age=86400').send(found.data);
  });

  app.post<{
    Body: {
      projectId?: string;
      provider?: ProviderId;
      mode?: 'auto' | 'solo' | 'pipeline';
      pipelinePattern?: import('@rodeo/protocol').PipelinePattern;
      contenders?: ProviderId[];
      judgeProvider?: import('@rodeo/protocol').PipelineTaskProvider;
      useAiArchitect?: boolean;
      mentions?: unknown;
      instruction: string;
      images?: string[];
      texts?: string[];
      title?: string;
      repoPath?: string;
      useWorktree?: boolean;
      gateMode?: RoutineGateMode;
    };
  }>('/api/runs/launch', { bodyLimit: launchBodyLimit }, async (req, reply) => {
    const instruction = (req.body.instruction || '').trim();
    if (!instruction) return reply.code(400).send({ error: 'instruction is required' });

    const proj =
      (req.body.projectId && req.body.projectId !== 'all'
        ? db.getProject(req.body.projectId)
        : undefined) || db.listProjects(false)[0];
    let repoPath = req.body.repoPath || proj?.primaryRepo || repoRoot;

    const references = req.body.mentions != null || instruction.includes('@[')
      ? { mentions: req.body.mentions, entries: req.body.mentions ? launchReferences(db) : [] }
      : undefined;

    // Prefer a repository named in the instruction.
    if (!req.body.repoPath && proj && proj.repos.length > 1) {
      const lower = instruction.replace(/@\[[^\]]*\]/g, '').toLowerCase();
      for (const candidateRepo of proj.repos) {
        const base = path.basename(candidateRepo).toLowerCase();
        if (
          lower.includes(base) ||
          (base.includes('cli') && /\bcli\b/.test(lower))
        ) {
          repoPath = candidateRepo;
          break;
        }
      }
    }

    const projectId = proj?.id || db.matchProjectForCwd(repoPath);
    const provider: ProviderId = req.body.provider || db.versions.agents().provider;

    const { prompt, imagePaths, discard } = await prepareLaunch(
      RODEO_HOME, instruction, req.body.images, req.body.texts, references
    );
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
        title: req.body.title,
        objective: prompt,
        repoPath,
        preferredProvider: req.body.provider,
        useWorktreePreference: req.body.useWorktree,
        forceRoute:
          requestedMode === 'solo'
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

    const solo = await orchestrator.dispatchSolo({
      provider: req.body.provider || intake.provider || provider,
      title: req.body.title || intake.title || instruction.slice(0, 64),
      prompt,
      imagePaths,
      repoPath,
      useWorktree:
        typeof req.body.useWorktree === 'boolean' ? req.body.useWorktree : intake.useWorktree,
      autonomyMode: 'autonomous',
      projectId,
      runOrigin: 'quick_launch',
      runOriginLabel: 'Rodeo · Solo',
      gateMode: req.body.gateMode,
    }).catch(failedLaunch);
    return {
      ok: true,
      run: db.getRun(solo.id),
      reasoning: intake.reasoning,
      targetId: solo.id,
      targetKind: 'solo' as const,
    };
  });

  // ---- SAVED DEFINITIONS ----
  registerDefinitionRoutes(app, db, broadcast);
  registerUpgradeRoutes(app, db, broadcast);

  // ---- ROUTINES ----
  app.post<{ Params: { id: string } }>('/api/routines/:id/toggle', async (req) => {
    const routine = routineEngine.toggleRoutine(req.params.id);
    return { routine };
  });

  app.post<{
    Params: { id: string };
    Body?: { repoOverride?: string; focusOverride?: string };
  }>('/api/routines/:id/invoke', async (req) => {
    const res = await routineEngine.invokeRoutine(req.params.id, {
      repoOverride: req.body?.repoOverride,
      focusOverride: req.body?.focusOverride,
    });
    return { ok: true, ...res };
  });

  app.delete<{ Params: { id: string } }>('/api/routines/:id', async (req) => {
    db.versions.commit('Deleted routine', () => db.deleteRoutine(req.params.id));
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  // ---- INBOX ----
  app.post<{
    Params: { id: string };
    Body: { action: 'approve_resume' | 'spawn_fix' | 'acknowledge' | 'dismiss'; note?: string };
  }>('/api/inbox/:id/resolve', async (req, reply) => {
    const { id } = req.params;

    // Handle bridged approvals & escalations transparently
    if (id.startsWith('app-inb-')) {
      const appId = id.slice('app-inb-'.length);
      await orchestrator.executeApprovedCommand(appId, req.body.action !== 'dismiss');
      return { ok: true };
    }
    if (id.startsWith('esc-inb-')) {
      const escId = id.slice('esc-inb-'.length);
      await orchestrator.resolveEscalationAndResume({
        escalationId: escId,
        action: req.body.action === 'dismiss' ? 'dismiss' : 'resume',
        note: req.body.note,
      });
      return { ok: true };
    }

    const item = db.getInboxItem(id);
    if (!item) return reply.code(404).send({ error: 'Inbox item not found' });

    if (req.body.action === 'approve_resume' && item.sessionId) {
      db.resolveInboxItem(id, 'resolved');
      const pendingPipeline = db.getPipeline(item.sessionId);
      if (pendingPipeline) {
        runInBackground(db.activity, 'Pipeline resume', pipelineOrchestrator.execute(pendingPipeline.id));
        broadcast({ type: 'state.updated' });
        return { ok: true, resumedSessionId: item.runId || pendingPipeline.id };
      }
      ptyMgr.releaseAgentPtysForTarget(item.sessionId);
      void orchestrator.sendSoloTurn(
        item.sessionId,
        req.body.note?.trim() ||
          'Approved — proceed with the plan, apply the changes, and run verification tests.',
        true
      );
      broadcast({ type: 'state.updated' });
      return { ok: true, resumedSessionId: item.sessionId };
    }

    if (req.body.action === 'spawn_fix') {
      db.resolveInboxItem(id, 'resolved');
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
        runOrigin: 'routine_check',
        runOriginLabel: 'Inbox Escalation Fix',
        gateMode: 'worktree_inbox',
      });
      return { ok: true, spawnedSessionId: solo.id };
    }

    db.resolveInboxItem(id, req.body.action === 'dismiss' ? 'dismissed' : 'resolved');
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

  // ---- SAVED CHECKS ----
  app.post<{ Body?: { projectId?: string; checkId?: string } }>('/api/checks/run', async (req) => {
    const executed = await routineEngine.runProjectChecksNow(req.body?.projectId,req.body?.checkId);
    return { ok: true, executed };
  });

  // ---- TASK MASTER INTELLIGENT INTAKE & ROUTER ----
  app.post<{
    Body: { rawInput: string; autoDispatch?: boolean; preferredProvider?: ProviderId };
  }>('/api/task-master/intake', async (req, reply) => {
    const rawInput = (req.body.rawInput || '').trim();
    if (!rawInput) {
      return reply.code(400).send({ error: 'rawInput is required' });
    }
    return taskMaster.handleIntake({
      rawInput,
      autoDispatch: req.body.autoDispatch !== false,
      preferredProvider: req.body.preferredProvider || db.versions.agents().provider,
    });
  });

  app.post<{
    Body: { plan: TaskMasterRoutePlan };
  }>('/api/task-master/execute-plan', async (req, reply) => {
    if (!req.body?.plan) {
      return reply.code(400).send({ error: 'plan is required' });
    }
    const launched = await taskMaster.executePlan(req.body.plan);
    broadcast({ type: 'state.updated' });
    return launched;
  });

  // ---- SWARMS & SOLOS ----
  app.post<{
    Body: {
      title?: string;
      objective: string;
      repoPath?: string;
      pattern?: 'collaborative' | 'arena' | 'playbook';
      masterProvider?: ProviderId;
      workspaceMode?: WorkspaceMode;
      autonomyMode?: AutonomyMode;
      members?: { provider: ProviderId; role: string; instruction?: string }[];
    };
  }>('/api/swarms', async (req) => {
    const swarm = await orchestrator.dispatchSwarm({
      title: req.body.title,
      objective: req.body.objective,
      repoPath: req.body.repoPath || repoRoot,
      pattern: req.body.pattern || 'collaborative',
      masterProvider: req.body.masterProvider,
      workspaceMode: req.body.workspaceMode,
      autonomyMode: req.body.autonomyMode,
      members: req.body.members,
    });
    return { swarm };
  });

  app.post<{ Params: { id: string } }>('/api/swarms/:id/master-audit', async (req) => {
    const judgment = await orchestrator.runMasterAuditOnSwarm(req.params.id);
    return { ok: true, judgment };
  });

  app.post<{
    Params: { id: string };
    Body: { masterProvider: ProviderId };
  }>('/api/swarms/:id/master-provider', async (req, reply) => {
    const sw = db.getSwarm(req.params.id);
    if (!sw) return reply.code(404).send({ error: 'Swarm not found' });
    sw.masterProvider = req.body.masterProvider;
    sw.updatedAt = new Date().toISOString();
    db.upsertSwarm(sw);
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.post<{
    Params: { id: string };
    Body: { action: 'resume' | 'dismiss'; note?: string };
  }>('/api/escalations/:id/resolve', async (req) => {
    await orchestrator.resolveEscalationAndResume({
      escalationId: req.params.id,
      action: req.body.action,
      note: req.body.note,
    });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/swarms/:id/stop', async (req) => {
    const killed = orchestrator.stopTarget(req.params.id);
    return { ok: true, killed };
  });

  app.post<{
    Params: { id: string };
    Body?: { permanent?: boolean; reason?: string };
  }>('/api/swarms/:id/close', async (req) => {
    return orchestrator.closeSwarm(req.params.id, {
      permanent: Boolean(req.body?.permanent),
      reason: req.body?.reason,
    });
  });

  app.post<{ Params: { id: string } }>('/api/swarms/:id/reopen', async (req, reply) => {
    const sw = db.getSwarm(req.params.id);
    if (!sw) return reply.code(404).send({ error: 'Swarm not found' });
    sw.status = 'idle';
    sw.closedAt = undefined;
    sw.closeReason = undefined;
    sw.updatedAt = new Date().toISOString();
    db.upsertSwarm(sw);
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.post<{
    Body?: { includeStalled?: boolean; permanent?: boolean };
  }>('/api/swarms/close-failed', async (req) => {
    const closedCount = orchestrator.closeFailedSwarms({
      includeStalled: Boolean(req.body?.includeStalled),
      permanent: Boolean(req.body?.permanent),
    });
    return { ok: true, closedCount };
  });

  app.post<{ Params: { id: string; idx: string } }>(
    '/api/swarms/:id/members/:idx/retry',
    async (req) => {
      runInBackground(db.activity, 'Swarm retry', orchestrator.retrySwarmMember(req.params.id, Number(req.params.idx)));
      return { ok: true };
    }
  );

  app.post<{
    Params: { id: string };
    Body: { target?: string; text?: string; images?: string[]; texts?: string[] };
  }>('/api/swarms/:id/messages', { bodyLimit: launchBodyLimit }, async (req, reply) => {
    const { id } = req.params;
    if (!db.getSwarm(id)) return reply.code(404).send({ error: 'Swarm not found' });
    const { prompt, imagePaths, discard } = await prepareFollowUp(RODEO_HOME, req.body);
    try {
      db.touchTargetUsed(id);
      await orchestrator.sendMessageToSwarm(id, req.body.target || '@swarm', prompt, imagePaths);
    } catch (error) {
      await discard();
      throw error;
    }
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/swarms/:id', async (req) => {
    db.deleteSwarm(req.params.id);
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  app.post<{
    Body: {
      provider?: ProviderId;
      title?: string;
      prompt: string;
      repoPath?: string;
      useWorktree?: boolean;
      autonomyMode?: AutonomyMode;
    };
  }>('/api/solos', async (req) => {
    const solo = await orchestrator.dispatchSolo({
      provider: req.body.provider || db.versions.agents().provider,
      title: req.body.title,
      prompt: req.body.prompt,
      repoPath: req.body.repoPath || repoRoot,
      useWorktree: req.body.useWorktree ?? false,
      autonomyMode: req.body.autonomyMode,
    });
    return { solo };
  });

  app.post<{ Params: { id: string } }>('/api/solos/:id/stop', async (req) => {
    const killed = orchestrator.stopTarget(req.params.id);
    return { ok: true, killed };
  });

  app.post<{
    Params: { id: string };
    Body: { text?: string; images?: string[]; texts?: string[] };
  }>('/api/solos/:id/messages', { bodyLimit: launchBodyLimit }, async (req, reply) => {
    const { id } = req.params;
    const { prompt, imagePaths, discard } = await prepareFollowUp(RODEO_HOME, req.body);
    if (!db.getSolo(id, false)) {
      await discard();
      return reply.code(404).send({ error: 'Session not found' });
    }
    db.touchTargetUsed(id);
    // sendSoloTurn releases the terminal and records the turn before starting the CLI.
    void orchestrator.sendSoloTurn(id, prompt, true, 'autonomous', imagePaths).catch(async error => {
      await discard();
      broadcast({ type: 'toast', level: 'warn', message: String(error) });
    });
    return { ok: true };
  });

  // ---- GIT WORKTREE & DIFF ----
  app.get<{ Querystring: { path?: string; base?: string } }>('/api/git/diff', async (req) => {
    const targetPath = req.query.path || repoRoot;
    return git.getDiffSummary(targetPath, req.query.base || 'main');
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
    const res = git.mergeWorktree({
      worktreePath: req.body.worktreePath,
      repoPath: req.body.repoPath,
      branchName: req.body.branchName,
      baseBranch: req.body.baseBranch || 'main',
      commitTitle: req.body.commitTitle || `Rodeo merge ${req.body.branchName}`,
    });
    if (res.ok && req.body.targetId) {
      const sw = db.getSwarm(req.body.targetId);
      if (sw) {
        sw.status = 'merged';
        sw.updatedAt = new Date().toISOString();
        db.upsertSwarm(sw);
      }
    }
    broadcast({ type: 'state.updated' });
    broadcast({ type: 'toast', message: res.message, level: res.ok ? 'success' : 'warn' });
    return res;
  });

  // ---- APPROVALS ----
  app.post<{
    Body: {
      targetType: 'swarm' | 'solo';
      targetId: string;
      provider: ProviderId;
      agentLabel: string;
      title: string;
      command: string;
      cwd: string;
    };
  }>('/api/approvals', async (req) => {
    const approval = db.createApproval(req.body);
    broadcast({ type: 'state.updated' });
    return { approval };
  });

  app.post<{
    Params: { id: string };
    Body: { allow: boolean };
  }>('/api/approvals/:id/resolve', async (req) => {
    const output = await orchestrator.executeApprovedCommand(req.params.id, req.body.allow);
    return { ok: true, output };
  });

  // ---- PLAYBOOKS ----
  app.post<{
    Body: {
      id?: string;
      title: string;
      tag?: string;
      description: string;
      defaultRepoPath?: string;
      steps: Playbook['steps'];
      cronSchedule?: string;
    };
  }>('/api/playbooks', async (req) => {
    const pb: Playbook = {
      id: req.body.id || `pb-${crypto.randomUUID().slice(0, 8)}`,
      title: req.body.title,
      tag: req.body.tag || 'Custom Playbook',
      description: req.body.description,
      defaultRepoPath: req.body.defaultRepoPath,
      steps: req.body.steps,
      cronSchedule: req.body.cronSchedule,
      createdAt: new Date().toISOString(),
    };
    db.upsertPlaybook(pb);
    broadcast({ type: 'state.updated' });
    return { playbook: pb };
  });

  app.post<{
    Params: { id: string };
    Body: { repoPath?: string; workspaceMode?: WorkspaceMode };
  }>('/api/playbooks/:id/invoke', async (req, reply) => {
    const pb = db.getPlaybook(req.params.id);
    if (!pb) return reply.code(404).send({ error: 'Playbook not found' });
    const targetRepo = req.body?.repoPath?.trim() || pb.defaultRepoPath || repoRoot;
    const swarm = await orchestrator.invokePlaybook(pb, targetRepo, req.body?.workspaceMode);
    return { swarm };
  });

  app.post<{
    Params: { id: string };
    Body: {
      cronSchedule?: string;
      workspaceMode?: WorkspaceMode;
      autonomyMode?: AutonomyMode;
      defaultRepoPath?: string;
    };
  }>('/api/playbooks/:id/config', async (req, reply) => {
    const pb = db.getPlaybook(req.params.id);
    if (!pb) return reply.code(404).send({ error: 'Playbook not found' });
    const updated: Playbook = {
      ...pb,
      cronSchedule:
        req.body.cronSchedule !== undefined
          ? req.body.cronSchedule === 'off'
            ? undefined
            : req.body.cronSchedule
          : pb.cronSchedule,
      workspaceMode: req.body.workspaceMode || pb.workspaceMode,
      autonomyMode: req.body.autonomyMode || pb.autonomyMode,
      defaultRepoPath: req.body.defaultRepoPath ?? pb.defaultRepoPath,
    };
    db.upsertPlaybook(updated);
    broadcast({ type: 'state.updated' });
    return { playbook: updated };
  });

  app.delete<{ Params: { id: string } }>('/api/playbooks/:id', async (req) => {
    db.deletePlaybook(req.params.id);
    broadcast({ type: 'state.updated' });
    return { ok: true };
  });

  // ---- MONITORS ----
  app.post<{ Body: Partial<ActiveMonitor> & { title: string } }>('/api/monitors', async (req) => {
    const m: ActiveMonitor = {
      id: req.body.id || `mon-${crypto.randomUUID().slice(0, 8)}`,
      title: req.body.title,
      triggerType: req.body.triggerType || 'command',
      triggerConfig: req.body.triggerConfig || 'Custom command monitor',
      checkCommand: req.body.checkCommand || 'git status --short',
      targetRepo: req.body.targetRepo || repoRoot,
      dispatchProvider: req.body.dispatchProvider || 'codex',
      dispatchLabel: req.body.dispatchLabel || 'Codex Watchdog',
      promptTemplate:
        req.body.promptTemplate ||
        'Investigate the monitor trigger output below in an isolated worktree:\n\n{{OUTPUT}}',
      enabled: req.body.enabled ?? true,
      lastStatus: 'Armed',
      triggerCount: 0,
    };
    db.upsertMonitor(m);
    broadcast({ type: 'state.updated' });
    return { monitor: m };
  });

  app.post<{ Params: { id: string } }>('/api/monitors/:id/toggle', async (req) => {
    const monitor = monitorSvc.toggleMonitor(req.params.id);
    return { monitor };
  });

  app.post<{ Params: { id: string } }>('/api/monitors/:id/trigger', async (req) => {
    const result = await monitorSvc.evaluateMonitor(req.params.id, true);
    return result;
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
  }>('/api/rules', async (req) => {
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

  // ---- RECURSIVE SELF-IMPROVEMENT (RSI) LOOPS ----
  app.post<{
    Body: { title: string; targetRepo?: string; objectiveHint?: string };
  }>('/api/rsi-loops/draft', async (req) => {
    return draftStructuredRsiBlueprint({
      settings: db.versions.agents(),
      title: (req.body.title || 'New RSI Loop').trim(),
      targetRepo: (req.body.targetRepo || repoRoot).trim(),
      objectiveHint: (req.body.objectiveHint || req.body.title || '').trim(),
    });
  });

  app.post<{
    Body: {
      id?: string;
      title: string;
      tag?: string;
      description?: string;
      provider?: ProviderId;
      targetRepo?: string;
      workspaceMode?: WorkspaceMode;
      blueprint: RsiBlueprint;
    };
  }>('/api/rsi-loops', async (req) => {
    const existing = req.body.id ? db.getRsiLoop(req.body.id) : undefined;
    const title = req.body.title.trim();
    const targetRepo = req.body.targetRepo?.trim() || existing?.targetRepo || repoRoot;
    const loop: RsiLoop = {
      id: existing?.id || `rsi-${crypto.randomUUID().slice(0, 8)}`,
      title,
      tag: req.body.tag?.trim() || existing?.tag || 'Structured RSI Loop',
      description: req.body.description?.trim() || existing?.description || title,
      provider: req.body.provider || existing?.provider || db.versions.agents().provider,
      targetRepo,
      workspaceMode: req.body.workspaceMode || existing?.workspaceMode || 'worktree',
      blueprint: req.body.blueprint,
      promptTemplate: compileRsiBlueprint({ title, targetRepo }, req.body.blueprint),
      runCount: existing?.runCount || 0,
      lastRunAt: existing?.lastRunAt,
      lastSessionId: existing?.lastSessionId,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    db.upsertRsiLoop(loop);
    broadcast({ type: 'state.updated' });
    return { loop };
  });

  app.post<{
    Params: { id: string };
    Body?: {
      focusOverride?: string;
      provider?: ProviderId;
      workspaceMode?: WorkspaceMode;
    };
  }>('/api/rsi-loops/:id/run', async (req, reply) => {
    const loop = db.getRsiLoop(req.params.id);
    if (!loop) return reply.code(404).send({ error: 'RSI Loop not found' });

    const focus = (req.body?.focusOverride || '').trim();
    const composedPrompt = compileRsiBlueprint(
      { title: loop.title, targetRepo: loop.targetRepo },
      loop.blueprint,
      focus || undefined
    );

    const provider = req.body?.provider || loop.provider || db.versions.agents().provider;
    const wsMode = req.body?.workspaceMode || loop.workspaceMode || 'worktree';

    const solo = await orchestrator.dispatchSolo({
      provider,
      title: `🧬 RSI: ${loop.title.slice(0, 52)}${focus ? ` (${focus.slice(0, 22)})` : ''}`,
      prompt: composedPrompt,
      repoPath: loop.targetRepo,
      useWorktree: wsMode === 'worktree',
      autonomyMode: 'autonomous',
    });

    const updated: RsiLoop = {
      ...loop,
      runCount: (loop.runCount || 0) + 1,
      lastRunAt: new Date().toISOString(),
      lastSessionId: solo.id,
    };
    db.upsertRsiLoop(updated);
    broadcast({ type: 'state.updated' });
    return { ok: true, solo, loop: updated };
  });

  app.delete<{ Params: { id: string } }>('/api/rsi-loops/:id', async (req) => {
    db.deleteRsiLoop(req.params.id);
    broadcast({ type: 'state.updated' });
    return { ok: true };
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
  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    for (const event of progress.values()) socket.send(JSON.stringify(event));

    socket.on('message', (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as ClientWsMessage;
        if (msg.type === 'pty.attach') {
          const targetPrefix = msg.ptyKey.split(':')[0];
          if (targetPrefix) db.touchTargetUsed(targetPrefix);
          const { ringBuffer } = ptyMgr.attachOrSpawn({
            ptyKey: msg.ptyKey,
            provider: msg.provider,
            cwd: msg.cwd,
            nativeSessionId: msg.nativeSessionId,
            autonomyMode: msg.autonomyMode,
            forceInteractive: msg.forceInteractive,
            cols: msg.cols,
            rows: msg.rows,
          });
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
          // Reset the terminal before replay so old lines don't appear twice.
          const data = buffer === undefined
            ? '\r\n[Terminal ended while disconnected. Use Reconnect to start another.]\r\n'
            : '\x1bc' + buffer;
          socket.send(JSON.stringify({ type: 'pty.output', ptyKey: msg.ptyKey, data } satisfies ServerWsMessage));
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

    socket.on('close', () => {
      clients.delete(socket);
    });
  });

  // ---- STATIC FRONTEND IN PRODUCTION ----
  await registerWebStaticRoutes(app, webDist);

  return {
    app,
    busy: () => hasPendingWork() || hasActiveAgents() || ptyMgr.hasSessions() || orchestrator.hasActiveTurns()
      || accounts.busy() || aiIconInFlight.size > 0,
    async close() {
      db.activity.record('Server', 'Session host idle · shutting down');
      routineEngine.stop();
      monitorSvc.stopLoop();
      playbookScheduler.stop();
      integrations.stop();
      await discovery.stop();
      await app.close();
      db.db.close();
    },
  };
}
