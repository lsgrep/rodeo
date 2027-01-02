import { prepareWorktree } from '../services/worktreeSetup.js';
import { workspaceRoot } from '../services/workspaceAccess.js';
import { captureOutputs } from '../services/fileSnapshots.js';
import { captureEnabled, queueMemory } from '../services/memoryCapture.js';
import { autoMemoryAsync, memoryFile, withoutMemory } from '../services/memoryRecall.js';
import { runInBackground } from '../runtime/work.js';
import { withDefaults } from '../services/agentDefaults.js';
import { agentMeasurements, metricInstructions, metricSummary } from '../services/goalMetrics.js';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { agentName, isAcp, launchPromptBlocks, type RunProvider } from '@rodeo/protocol';
import type {
  AgentOptions,
  AutonomyMode,
  LearnedRule,
  LiveRunProgress,
  ProviderId,
  RoutineGateMode,
  RunOrigin,
  RunRecord,
  ServerWsMessage,
  SoloSession,
  SwarmMessage,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { FollowUp } from '../db/soloQueue.js';
import type { GitService } from '../git/gitService.js';
import { cancelProcessesForTarget, isTargetProcessActive, runHeadlessAgentTurn } from '../adapters/cliRunner.js';
import { ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';
import { inspectJsonlTelemetry } from '../discovery/liveSessionTelemetry.js';

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};

type RecordUserMessage = boolean | { queuedId: string; retry?: boolean; onRecorded?: () => void };
type TurnAttachments = { imagePaths?: string[]; filePaths?: string[] };

export interface RunStats {
  elapsedSeconds: number;
  changedFiles?: number;
  queuePaused: boolean;
}

export class SessionOrchestrator {
  onSoloSettled?: (solo: SoloSession, stats: RunStats) => void;
  onSoloRunning?: (id: string, provider: RunProvider | null, title?: string, prompt?: string) => void;
  onSoloProgress?: (progress: LiveRunProgress) => void;
  private activeRuns = new Map<RunProvider, number>([
    ['claude', 0],
    ['codex', 0],
    ['agy', 0],
  ]);
  private startingSolos = new Set<string>();
  private inFlightSolos = new Map<string, Promise<void>>();
  private cancelledTargets = new Set<string>();
  private pendingGateModes = new Map<string, RoutineGateMode>();

  constructor(
    private db: RodeoDb,
    private git: GitService,
    private broadcast: (msg: ServerWsMessage) => void,
    private onReleaseSlotPty?: (slotOrTargetKey: string) => Promise<void> | void,
    private onEmitSlotAnsi?: (slotKey: string, ansiChunk: string) => void,
    private goalsEnabled = true
  ) {}

  // A turn owns its slot while handing off from an interactive terminal, before spawn,
  // and throughout post-turn git diff / DB status finalization.
  public hasActiveTurns() {
    return this.startingSolos.size > 0 || this.inFlightSolos.size > 0 ||
      [...this.activeRuns.values()].some(count => count > 0);
  }

  public isStartingSolo(id: string) {
    return this.startingSolos.has(id) || this.inFlightSolos.has(id);
  }

  public activeSoloSignature(): string {
    const c = this.getActiveCount('claude');
    const x = this.getActiveCount('codex');
    const a = this.getActiveCount('agy');
    if (!c && !x && !a && !this.startingSolos.size && !this.inFlightSolos.size) return '0';
    return `${c},${x},${a}:${[...this.startingSolos, ...this.inFlightSolos.keys()].sort().join(',')}`;
  }

  public isManagedTranscriptPath(filePath: string): boolean {
    if (!this.inFlightSolos.size && !this.startingSolos.size) return false;
    for (const id of [...this.inFlightSolos.keys(), ...this.startingSolos]) {
      if (filePath.includes(id)) return true;
      const solo = this.db.getSolo(id, false);
      if (!solo) continue;
      if (solo.transcriptPath && path.resolve(solo.transcriptPath) === path.resolve(filePath)) return true;
      if (solo.nativeId && filePath.includes(solo.nativeId)) return true;
    }
    return false;
  }

  public waitForSolo(id: string): Promise<void> | undefined {
    return this.inFlightSolos.get(id);
  }

  public getActiveCount(provider: ProviderId): number {
    return this.activeRuns.get(provider) || 0;
  }

  private bumpRun(provider: RunProvider, delta: number) {
    this.activeRuns.set(provider, Math.max(0, (this.activeRuns.get(provider) || 0) + delta));
  }

  public stopTarget(targetId: string): number {
    this.cancelledTargets.add(targetId);
    const killed = cancelProcessesForTarget(targetId);

    const solo = this.db.getSolo(targetId, false);
    if (solo && solo.status === 'running') {
      this.db.upsertSolo({
        ...solo,
        status: 'idle',
        leaseMode: 'idle',
        updatedAt: new Date().toISOString(),
      });
    }

    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: `Stopped active run (${killed} process${killed === 1 ? '' : 'es'} terminated)`,
      level: 'warn',
    });
    return killed;
  }

  public async dispatchSolo(params: {
    id?: string;
    provider: RunProvider;
    title?: string;
    prompt: string;
    imagePaths?: string[];
    filePaths?: string[];
    repoPath: string;
    origin?: SoloSession['origin'];
    useWorktree?: boolean;
    isolatedPrototype?: boolean;
    preparedWorktree?: Awaited<ReturnType<GitService['provisionWorktree']>>;
    autonomyMode?: AutonomyMode;
    projectId?: string;
    goalId?: string;
    routineId?: string;
    runOrigin?: RunOrigin;
    runOriginLabel?: string;
    ticket?: RunRecord['ticket'];
    gateMode?: RoutineGateMode;
    externalEventId?: string;
    settings?: AgentOptions;
    // The request to match memories against, or false when the caller settled memory already.
    memory?: string | false;
  }): Promise<SoloSession> {
    if (isAcp(params.provider)) {
      this.db.acp.check(params.provider, !!params.imagePaths?.length);
      if (!workspaceRoot(this.db, params.repoPath || this.db.defaultRepoPath, true))
        throw Object.assign(Error('Choose an available project repository or Rodeo worktree.'), { statusCode: 400 });
      if (params.isolatedPrototype || params.runOrigin === 'problem') throw Error('ACP agents cannot run in an isolated container.');
    }
    const request = withoutMemory(params.prompt);
    const title = params.title?.trim() || request.trim().slice(0, 64);
    const baseRepo = path.resolve(params.repoPath || this.db.defaultRepoPath);
    const projectId = params.projectId || this.db.matchProjectForCwd(baseRepo);
    const wt = params.preparedWorktree ?? (
      params.useWorktree === true
        ? await this.git.provisionWorktree(baseRepo, title, `rodeo/${params.provider}`)
        : {
            repoPath: baseRepo,
            worktreePath: baseRepo,
            branchName: this.git.getCurrentBranch(baseRepo),
            baseBranch: 'main',
            isolated: false,
          });

    const isolated = params.isolatedPrototype || params.runOrigin === 'problem';
    if ((params.useWorktree || isolated) && (!wt.isolated || wt.repoPath === wt.worktreePath))
      throw Object.assign(Error('Could not provision an isolated worktree. No agent started.'), { statusCode: 409 });
    if (!isolated && !isAcp(params.provider)) ensureWorkspacesTrusted([wt.repoPath, wt.worktreePath]);

    const recalled =
      params.memory === false || isolated
        ? ''
        : await autoMemoryAsync(this.db, projectId, wt.repoPath, params.memory ?? params.prompt);
    let effectivePrompt = params.prompt + recalled;
    const filePaths = effectivePrompt.includes(memoryFile(this.db, projectId))
      ? [...(params.filePaths ?? []), memoryFile(this.db, projectId)]
      : params.filePaths;
    const goal = this.goalsEnabled && params.goalId ? this.db.getGoal(params.goalId) : undefined;
    if (goal && !isolated) {
      const hasLedger = effectivePrompt.includes('### 0. Goal Target & Prior Runs Ledger');
      if (!hasLedger) {
        effectivePrompt = this.db.buildGoalLedgerPromptContext(goal.id) + '\n\n---\n\n' + effectivePrompt;
      }
      if (goal.additionalMetrics?.length) {
        effectivePrompt += '\n\n' + metricInstructions(goal);
      } else if (goal.metricLabel && !hasLedger) {
        effectivePrompt += '\n\nAt the end of your response, if you measured the target metric, emit:\n`RODEO_METRIC: <value> | SUMMARY: <1-sentence outcome>`';
      }
    }

    const id = params.id ?? `solo-${crypto.randomUUID().slice(0, 8)}`;
    // VM runs use disposable guest snapshots. Never run their setup on the host.
    if (wt.isolated && !isolated) {
      this.db.worktrees.track({
        projectId, sessionId: id, repoPath: wt.repoPath, worktreePath: wt.worktreePath,
        branchName: wt.branchName, baseBranch: wt.baseBranch,
      }, {
        autonomy: params.autonomyMode, imagePaths: params.imagePaths, filePaths,
        gateMode: params.gateMode,
      });
    }
    this.cancelledTargets.delete(id);
    if (params.gateMode && params.gateMode !== 'auto') {
      this.pendingGateModes.set(id, params.gateMode);
    }

    const now = new Date().toISOString();
    this.db.upsertSolo({
      id,
      provider: params.provider,
      settings: isAcp(params.provider) ? undefined
        : withDefaults(params.provider, this.db.versions.agents()[params.provider], params.settings),
      autonomyMode: params.autonomyMode,
      title,
      summary: request.slice(0, 140),
      origin: params.origin || 'rodeo',
      cwd: wt.worktreePath,
      worktreePath: wt.isolated ? wt.worktreePath : undefined,
      branchName: wt.branchName,
      leaseMode: 'structured',
      status: 'running',
      diffStat: wt.isolated ? 'Clean worktree' : 'In-place repo',
      createdAt: now,
      updatedAt: now,
    });
    if (params.gateMode && params.gateMode !== 'auto') {
      this.db.setSoloPendingGate(id, params.gateMode);
    }

    const runRecord: RunRecord = {
      id: `run-${id}`,
      projectId,
      goalId: params.goalId,
      routineId: params.routineId,
      sessionId: id,
      sessionKind: 'solo',
      provider: params.provider,
      origin: params.runOrigin || 'quick_launch',
      originLabel: params.runOriginLabel || 'Quick Launch · Solo',
      title,
      instruction: effectivePrompt,
      status: 'running',
      repoPath: wt.repoPath,
      worktreePath: wt.isolated ? wt.worktreePath : undefined,
      branchName: wt.branchName,
      diffStat: wt.isolated ? 'Clean worktree' : 'In-place repo',
      outcomeSummary: 'Running…',
      externalEventId: params.externalEventId,
      createdAt: now,
      updatedAt: now,
    };
    this.db.upsertRun(runRecord);
    if (params.ticket) this.db.setRunTicket(runRecord.id, params.ticket);

    this.db.addMessage({
      targetId: id,
      author: 'You',
      provider: 'user',
      text: effectivePrompt,
      toolSummary: `${wt.isolated ? `Worktree ${wt.branchName}` : `In-place ${wt.worktreePath}`} · ${isolated ? 'Isolated container' : isAcp(params.provider) ? 'ACP' : 'Pre-trusted'}`,
    });
    this.startingSolos.add(id);
    this.broadcast({ type: 'state.updated' });

    runInBackground(
      this.db.activity,
      'Solo turn',
      this.sendSoloTurn(
        id,
        effectivePrompt,
        false,
        params.autonomyMode || 'autonomous',
        { imagePaths: params.imagePaths, filePaths },
        isolated
      )
    );
    return this.db.getSolo(id)!;
  }

  public retrySetup(id: string) {
    const run = this.db.getRun(id);
    const tree = run?.worktreePath && this.db.worktrees.get(run.worktreePath);
    if (!run || !tree || tree.sessionId !== id || !tree.launch || tree.setup?.status !== 'failed' || this.isStartingSolo(id))
      throw Object.assign(Error('There is no failed Solo setup to retry.'), { statusCode: 409 });
    const { autonomy, imagePaths, filePaths, gateMode } = tree.launch;
    if (gateMode && gateMode !== 'auto') this.pendingGateModes.set(id, gateMode);
    this.db.worktrees.save({ ...tree, setup: { status: 'running', message: 'Retrying worktree setup…' } });
    this.db.upsertRun({ ...run, status: 'running', outcomeSummary: 'Retrying worktree setup…', updatedAt: new Date().toISOString() });
    runInBackground(this.db.activity, 'Retry worktree setup',
      this.sendSoloTurn(id, run.instruction, false, autonomy, { imagePaths, filePaths }));
  }

  public soloSettings(solo: SoloSession) {
    const { provider, settings, nativeId, worktreePath } = solo;
    if (isAcp(provider)) return undefined;
    if (settings) return settings;
    // Older and discovered native threads keep the CLI's choice until edited.
    if (nativeId) return { model: '', effort: '' };
    const launch = worktreePath ? this.db.worktrees.get(worktreePath)?.launch : undefined;
    return withDefaults(provider, this.db.versions.agents()[provider], launch?.settings);
  }

  public async submitSoloMessage(solo: SoloSession, message: FollowUp, preview: string) {
    const { id, provider, worktreeSetup } = solo;
    const active = this.isStartingSolo(id);
    if (!active && isTargetProcessActive(id))
      throw Object.assign(Error('Another agent is using this session.'), { statusCode: 409 });
    if (worktreeSetup && worktreeSetup.status !== 'ready' && !(active && worktreeSetup.status === 'running'))
      throw Object.assign(Error(worktreeSetup.message), { statusCode: 409 });

    if (isAcp(provider)) this.db.acp.check(provider, !!message.imagePaths.length);
    const wait = active || solo.status === 'awaiting_approval' || this.db.soloQueue.has(id);
    // Persist even if the previous turn just ended and this message can start immediately.
    const queuedId = this.db.soloQueue.add(id, preview, message);
    if (wait) {
      this.broadcast({ type: 'state.updated' });
      return { ok: true, queued: true, queuedId };
    }
    try {
      return await this.startFollowUp(id, { ...message, id: queuedId });
    } catch (error) {
      this.db.soloQueue.remove(id, queuedId);
      throw error;
    }
  }

  public async resumeSoloQueue(solo: SoloSession, firstId: string, retry = false) {
    const next = this.db.soloQueue.first(solo.id);
    if (!next || next.id !== firstId || next.interrupted !== retry || this.isStartingSolo(solo.id) || isTargetProcessActive(solo.id))
      throw Object.assign(Error('The queue has changed. Refresh the session.'), { statusCode: 409 });
    if (solo.status === 'awaiting_approval')
      throw Object.assign(Error('Approve the plan in Inbox first.'), { statusCode: 409 });
    return this.startFollowUp(solo.id, next);
  }

  // HTTP callers only wait for the user row. The host owns the rest of the turn.
  private async startFollowUp(id: string, message: FollowUp & { id: string; interrupted?: boolean }) {
    await new Promise<void>((resolve, reject) => {
      void this.sendSoloTurn(id, message.prompt, { queuedId: message.id, retry: message.interrupted, onRecorded: resolve },
        'autonomous', message).catch(reject);
    });
    return { ok: true };
  }

  public async sendSoloTurn(
    soloId: string,
    prompt: string,
    recordUserMsg: RecordUserMessage = true,
    autonomy: AutonomyMode = 'autonomous',
    attachments: TurnAttachments = {},
    isolatedPrototype = false
  ) {
    // Serialize concurrent turns on the same solo session to prevent dual worktree writers (DEF-04).
    const existing = this.inFlightSolos.get(soloId);
    if (existing) {
      throw Object.assign(new Error('This solo session is already running a turn.'), { statusCode: 409 });
    }
    const started = performance.now();
    let changedFiles: number | undefined;
    const turn = this.runSoloTurnInternal(
      soloId,
      prompt,
      recordUserMsg,
      autonomy,
      attachments,
      isolatedPrototype
    ).then(async result => {
      // Keep the same lease and waitForSolo promise through every handoff.
      // Stop, failure and plan approval leave unstarted messages on disk.
      while (result?.advance && !this.cancelledTargets.has(soloId)) {
        const next = this.db.soloQueue.first(soloId);
        if (!next || next.interrupted) break;
        try {
          result = await this.runSoloTurnInternal(soloId, next.prompt, { queuedId: next.id },
            autonomy, next, isolatedPrototype);
        } catch (error) {
          this.broadcast({ type: 'toast', level: 'warn', message: `Queue paused. ${(error as Error).message}` });
          break;
        }
      }
      changedFiles = result?.changedFiles;
    });
    this.inFlightSolos.set(soloId, turn);
    try {
      await turn;
      // One notification after all automatically queued follow-ups, never on stop.
      if (this.onSoloSettled && !this.cancelledTargets.has(soloId)) {
        const last = this.db.getSolo(soloId, false);
        if (last) this.onSoloSettled(last, {
          elapsedSeconds: Math.round((performance.now() - started) / 1000),
          changedFiles,
          queuePaused: this.db.soloQueue.has(soloId),
        });
      }
    } finally {
      if (this.inFlightSolos.get(soloId) === turn) {
        this.inFlightSolos.delete(soloId);
        // Also close the activity on cancellation or a failed handoff.
        this.onSoloRunning?.(soloId, null);
      }
      this.startingSolos.delete(soloId);
      this.broadcast({ type: 'state.updated' });
    }
  }

  private async runSoloTurnInternal(
    soloId: string,
    prompt: string,
    recordUserMsg: RecordUserMessage = true,
    autonomy: AutonomyMode = 'autonomous',
    { imagePaths, filePaths }: TurnAttachments = {},
    isolatedPrototype = false
  ) {
    this.cancelledTargets.delete(soloId);
    const solo = this.db.getSolo(soloId, false);
    if (!solo) throw new Error('Session not found');
    // A queued message may resume after a restart, outside the original launch call.
    if (solo.autonomyMode === 'supervised') autonomy = 'supervised';

    if (solo.worktreeSetup?.status === 'removed')
      throw Object.assign(Error(solo.worktreeSetup.message), { statusCode: 409 });
    if (recordUserMsg && solo.worktreeSetup && solo.worktreeSetup.status !== 'ready')
      throw Object.assign(Error('Finish worktree setup before sending a follow-up.'), { statusCode: 409 });

    // A native transcript must never redirect an isolated turn to the main checkout.
    const jsonlMeta = inspectJsonlTelemetry(solo.transcriptPath);
    const sourceRun = this.db.getRun(soloId);
    isolatedPrototype ||= sourceRun?.origin === 'problem';
    if (isolatedPrototype && !solo.worktreePath) throw Error('The isolated worktree is no longer available.');
    const targetDir = solo.worktreePath || jsonlMeta.projectRootCwd || solo.cwd;
    const provider = solo.provider;
    const settings = this.soloSettings(solo);
    if (recordUserMsg && isAcp(provider)) this.db.acp.check(provider, !!imagePaths?.length);
    const label = isAcp(provider) ? agentName(provider) : PROVIDER_LABELS[provider];
    if (!isolatedPrototype && !isAcp(provider)) ensureWorkspacesTrusted([targetDir]);

    const history = (isolatedPrototype || isAcp(provider)) && recordUserMsg
      ? this.db.listMessages(soloId, 8).map(m => ({ author: m.author, text: m.text.slice(-5000) }))
      : [];
    const queued = typeof recordUserMsg === 'object' ? recordUserMsg : undefined;
    const attempt = queued && this.db.soloQueue.claim(soloId, queued.queuedId, !!queued.retry);
    if (recordUserMsg) {
      const um = this.db.addMessage({
        id: attempt?.userId,
        targetId: soloId,
        author: 'You',
        provider: 'user',
        text: prompt,
      });
      queued?.onRecorded?.();
      this.broadcast({ type: 'message.created', targetId: soloId, message: um });
    }

    const updatedAt = new Date().toISOString();
    this.db.upsertSolo({
      ...solo,
      status: 'running',
      leaseMode: 'structured',
      updatedAt,
    });
    // Bring a resumed session back into the limited snapshot before its first progress event.
    if (recordUserMsg && sourceRun?.sessionKind === 'solo') {
      this.db.upsertRun({ ...sourceRun, status: 'running', updatedAt });
    }
    if (!solo.isInternalSubrun) this.onSoloRunning?.(soloId, provider, solo.title, prompt);
    this.broadcast({ type: 'state.updated' });

    const placeholder = this.db.addMessage({
      id: attempt?.replyId,
      targetId: soloId,
      author: label,
      provider: solo.provider,
      text: '…',
    });
    this.broadcast({ type: 'message.created', targetId: soloId, message: placeholder });
    const finishReply = (text: string, tools?: string, steps?: SwarmMessage['steps']) => {
      const save = () => this.db.updateMessageText(placeholder.id, text, tools, steps);
      if (queued) this.db.soloQueue.finish(queued.queuedId, placeholder.id, save);
      else save();
    };

    const capture = !isolatedPrototype && !solo.isInternalSubrun && sourceRun?.sessionKind === 'solo'
      && (targetDir === sourceRun.repoPath || (targetDir === sourceRun.worktreePath
        && this.db.worktrees.get(targetDir)?.projectId === sourceRun.projectId))
      && captureEnabled(this.db, sourceRun);
    const guardedPrompt = isolatedPrototype
      ? [
          'You are in a disposable container. The working directory contains a project snapshot. File changes return to a review worktree on successful completion. Use the HTTPS proxy for public web access.',
          ...(history.length ? ['Prior conversation for context only', JSON.stringify(history)] : []),
          prompt,
        ].join('\n\n')
      : prompt
          + (solo.provider === 'codex' ? launchPromptBlocks.codexToolingSuffix : '');

    this.bumpRun(solo.provider, 1);
    let acc = '';
    let latestToolSummary: string | undefined;
    let lastDeltaFlushMs = 0;
    let deltaFlushTimer: NodeJS.Timeout | undefined;
    const clearDeltaFlush = () => {
      if (deltaFlushTimer) {
        clearTimeout(deltaFlushTimer);
        deltaFlushTimer = undefined;
      }
    };
    const flushStreamToDb = () => {
      clearDeltaFlush();
      lastDeltaFlushMs = Date.now();
      this.db.updateMessageText(placeholder.id, acc || 'Running tools…', latestToolSummary);
    };
    const scheduleStreamFlush = () => {
      const elapsed = Date.now() - lastDeltaFlushMs;
      if (lastDeltaFlushMs === 0 || elapsed >= 2500) {
        flushStreamToDb();
      } else if (!deltaFlushTimer) {
        deltaFlushTimer = setTimeout(flushStreamToDb, 2500 - elapsed);
        deltaFlushTimer.unref();
      }
    };
    let pendingWsDelta = '';
    let lastWsDeltaSentMs = 0;
    let wsDeltaTimer: NodeJS.Timeout | undefined;
    const flushWsDelta = () => {
      if (wsDeltaTimer) {
        clearTimeout(wsDeltaTimer);
        wsDeltaTimer = undefined;
      }
      if (!pendingWsDelta) return;
      const chunk = pendingWsDelta;
      pendingWsDelta = '';
      lastWsDeltaSentMs = Date.now();
      this.broadcast({
        type: 'message.delta',
        targetId: soloId,
        messageId: placeholder.id,
        delta: chunk,
      });
    };
    const queueWsDelta = (delta: string) => {
      pendingWsDelta += delta;
      const elapsed = Date.now() - lastWsDeltaSentMs;
      if (lastWsDeltaSentMs === 0 || elapsed >= 25) {
        flushWsDelta();
      } else if (!wsDeltaTimer) {
        wsDeltaTimer = setTimeout(flushWsDelta, 25 - elapsed);
        wsDeltaTimer.unref();
      }
    };
    this.startingSolos.add(soloId);
    try {
      await this.onReleaseSlotPty?.(soloId);
      if (solo.nativeId) await this.onReleaseSlotPty?.(solo.nativeId);
      const tree = solo.worktreePath && !isolatedPrototype && this.db.worktrees.get(solo.worktreePath);
      const workspace = tree ? await prepareWorktree(this.db, this.git, tree, soloId, setup => {
        this.db.updateMessageText(placeholder.id, setup.message);
        const run = this.db.getRun(soloId);
        if (run) this.db.upsertRun({ ...run, outcomeSummary: setup.message, updatedAt: new Date().toISOString() });
        this.broadcast({ type: 'state.updated' });
      }, () => this.cancelledTargets.has(soloId)) : undefined;
      this.startingSolos.delete(soloId);
      if (this.cancelledTargets.has(soloId)) {
        finishReply('Stopped before launch.');
        return;
      }
      if (queued) this.db.soloQueue.dispatch(queued.queuedId, placeholder.id);
      const res = await runHeadlessAgentTurn({
        targetId: soloId,
        projectMcp: isolatedPrototype ? undefined : this.db.projectMcp.begin(solo, targetDir),
        messageId: placeholder.id,
        slotKey: soloId,
        roleLabel: label,
        settings,
        acp: isAcp(provider) ? {
          ...this.db.acp.turn(provider, soloId, targetDir, this.broadcast, autonomy === 'supervised'),
          history: history.length ? JSON.stringify(history) : undefined,
        } : undefined,
        provider: solo.provider,
        cwd: targetDir,
        workspace,
        prompt: guardedPrompt,
        imagePaths,
        filePaths,
        isolatedPrototype,
        nativeSessionId: isolatedPrototype ? undefined : solo.nativeId,
        autonomyMode: autonomy,
        onSessionId: (nativeId) => {
          this.db.linkSoloNativeId(soloId, solo.provider, nativeId);
          void this.onReleaseSlotPty?.(nativeId);
          this.broadcast({ type: 'state.updated' });
        },
        onAnsiStream: (slotKey, data) => {
          if (this.onEmitSlotAnsi) {
            this.onEmitSlotAnsi(slotKey, data);
          } else {
            this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
          }
        },
        onDelta: (delta) => {
          acc += delta;
          scheduleStreamFlush();
          queueWsDelta(delta);
        },
        onTool: (toolSummary) => {
          flushWsDelta();
          latestToolSummary = toolSummary;
          scheduleStreamFlush();
        },
        onProgress: (progress) => {
          if (progress.phase !== 'responding') flushWsDelta();
          if (!solo.isInternalSubrun) this.onSoloProgress?.(progress);
          this.broadcast({ type: 'session.progress', progress });
        },
      });
      flushWsDelta();
      clearDeltaFlush();
      let branchWarning: string | undefined;
      if (tree && tree.sessionId === soloId && !tree.pipelineId && res.exitCode === 0 && !this.cancelledTargets.has(soloId)) {
        branchWarning = await this.git.restoreMergedBranch(tree.repoPath, tree.worktreePath, tree.branchName,
          () => this.cancelledTargets.has(soloId));
      }
      finishReply(res.text, branchWarning ? [res.toolSummary, branchWarning].filter(Boolean).join(' · ') : res.toolSummary, res.steps);

      const latest = this.db.getSolo(soloId, false);
      if (latest) {
        const diff = await this.git.getDiffSummaryAsync(latest.worktreePath || latest.cwd);
        const cancelled = this.cancelledTargets.has(soloId);
        if (!cancelled && res.exitCode === 0) captureOutputs(this.db, { id: soloId }, res.finalAnswer || res.text);
        const gateMode = this.pendingGateModes.get(soloId) ?? this.db.getSoloPendingGate(soloId);
        const nextStatus = cancelled
          ? 'idle'
          : res.exitCode !== 0
            ? 'error'
            : gateMode === 'plan_inbox'
              ? 'awaiting_approval'
              : diff.files.length > 0
                ? 'ready'
                : 'completed';

        const metricMatch = res.text.match(
          /RODEO_METRIC:\s*([^\n|]+?)(?:\s*\|\s*SUMMARY:\s*([^\n]+))?$/im
        );
        const existingRun = this.db.getRun(soloId);
        const linked = existingRun?.goalId ? this.db.getGoal(existingRun.goalId) : undefined;
        const measurements = linked?.additionalMetrics?.length ? agentMeasurements(linked, res.text) : undefined;
        const measuredValue = measurements ? metricSummary(measurements) : metricMatch?.[1]?.trim();
        const extractedSummary =
          res.failure ||
          metricMatch?.[2]?.trim() ||
          (res.finalAnswer || res.text)
            .replace(/RODEO_METRICS?:[^\n]*/gi, '')
            .replace(/[#*`>]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 190);
        const prMatch = res.text.match(/https?:\/\/github\.com\/[^\s)\]]+\/pull\/\d+/i);
        const prUrl = prMatch?.[0];

        const nowIso = new Date().toISOString();
        // The gate, status and Inbox action must survive a restart together.
        if (gateMode && !cancelled && res.exitCode === 0 && !existingRun)
          throw new Error('Cannot complete a gated session without its run.');
        const consumeGate = gateMode && (cancelled || res.exitCode === 0);
        let updatedRun: RunRecord | undefined;
        this.db.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.upsertSolo({
            ...latest,
            nativeId: res.nativeSessionId || latest.nativeId,
            summary: (extractedSummary || latest.summary).slice(0, 160),
            status: nextStatus,
            leaseMode: 'idle',
            diffStat: diff.diffStat,
            updatedAt: nowIso,
          });

          if (existingRun) {
            updatedRun = {
              ...existingRun,
              status: nextStatus,
              branchName: diff.branch || existingRun.branchName,
              diffStat: diff.diffStat,
              outcomeSummary: extractedSummary || existingRun.outcomeSummary,
              measuredValue: measuredValue || existingRun.measuredValue,
              prUrl: prUrl || existingRun.prUrl,
              updatedAt: nowIso,
            };
            this.db.upsertRun(updatedRun);
            if (updatedRun.origin === 'routine_cron' && !res.failure && !res.interrupted) {
              this.db.deliverBriefing(updatedRun, res.finalAnswer || res.text);
            }

            if (
              this.goalsEnabled &&
              updatedRun.goalId &&
              !cancelled &&
              nextStatus !== 'error' &&
              !isolatedPrototype &&
              updatedRun.origin !== 'problem'
            ) {
              const unmergedWorktree = Boolean(
                latest.worktreePath && latest.worktreePath !== existingRun.repoPath
              );
              const recorded = this.db.recordGoalMetric(
                updatedRun.goalId,
                {
                  runId: updatedRun.id,
                  sessionId: soloId,
                  title: updatedRun.title,
                  measuredValue: unmergedWorktree ? undefined : measuredValue,
                  measurements: unmergedWorktree ? undefined : measurements,
                  prUrl: updatedRun.prUrl,
                  summary: updatedRun.outcomeSummary,
                  createdAt: nowIso,
                },
                'agent'
              );
              if (
                !unmergedWorktree &&
                measurements &&
                recorded?.measuredValue &&
                recorded.measuredValue !== updatedRun.measuredValue
              ) {
                updatedRun.measuredValue = recorded.measuredValue;
                this.db.upsertRun(updatedRun);
              }
            }

            if (!cancelled && nextStatus !== 'error' && gateMode) {
              if (updatedRun.origin === 'routine_ci') {
                this.db.createInboxItem({
                  projectId: updatedRun.projectId,
                  goalId: updatedRun.goalId,
                  routineId: updatedRun.routineId,
                  runId: updatedRun.id,
                  sessionId: soloId,
                  kind: 'ci_fix_ready',
                  categoryLabel: 'GitHub CI Auto-Fix',
                  title: `${updatedRun.title} (${diff.diffStat})`,
                  summary: updatedRun.outcomeSummary,
                  primaryAction: 'ship_commit_push',
                  primaryLabel: 'Commit & Push Fix',
                  repoPath: latest.worktreePath || latest.cwd,
                });
              } else if (gateMode === 'plan_inbox') {
                this.db.createInboxItem({
                  projectId: updatedRun.projectId,
                  goalId: updatedRun.goalId,
                  routineId: updatedRun.routineId,
                  runId: updatedRun.id,
                  sessionId: soloId,
                  kind: 'plan_approval',
                  categoryLabel: 'Plan Gate',
                  title: updatedRun.title,
                  summary: updatedRun.outcomeSummary,
                  primaryAction: 'resume_approve',
                  primaryLabel: 'Approve & Resume',
                  repoPath: latest.worktreePath || latest.cwd,
                });
              } else if (this.goalsEnabled && updatedRun.goalId) {
                this.db.createInboxItem({
                  projectId: updatedRun.projectId,
                  goalId: updatedRun.goalId,
                  routineId: updatedRun.routineId,
                  runId: updatedRun.id,
                  sessionId: soloId,
                  kind: 'goal_scorecard',
                  categoryLabel: 'Goal Scorecard',
                  title: `${updatedRun.title}${updatedRun.measuredValue ? ` — ${updatedRun.measuredValue}` : ''}`,
                  summary: updatedRun.outcomeSummary,
                  primaryAction: diff.files.length > 0 ? 'ship_commit_push' : 'acknowledge',
                  primaryLabel: diff.files.length > 0 ? 'Ship Changes' : 'Acknowledge',
                  measuredValue: updatedRun.measuredValue,
                  repoPath: latest.worktreePath || latest.cwd,
                });
              } else if (updatedRun.origin === 'routine_fix' && updatedRun.routineId) {
                const changed = diff.files.length > 0;
                this.db.createInboxItem({
                  projectId: updatedRun.projectId,
                  routineId: updatedRun.routineId,
                  runId: updatedRun.id,
                  sessionId: soloId,
                  kind: 'ci_fix_ready',
                  categoryLabel: 'Routine fix',
                  title: changed ? `${updatedRun.title} (${diff.diffStat})` : updatedRun.title,
                  summary: updatedRun.outcomeSummary,
                  primaryAction: changed ? 'ship_commit_push' : 'acknowledge',
                  primaryLabel: changed ? 'Commit & Push Fix' : 'Acknowledge',
                  repoPath: latest.worktreePath || latest.cwd,
                });
              }
            }
          }
          if (consumeGate) this.db.setSoloPendingGate(soloId, null);
          this.db.db.exec('COMMIT');
        } catch (error) {
          try { this.db.db.exec('ROLLBACK'); } catch { /* SQLite may have rolled back already. */ }
          throw error;
        }
        if (consumeGate) this.pendingGateModes.delete(soloId);
        if (updatedRun && capture && res.finalAnswer && !res.failure && !res.interrupted && updatedRun.projectId === sourceRun.projectId)
          queueMemory(this.db, updatedRun, res.finalAnswer);
        return {
          advance: nextStatus === 'completed' || nextStatus === 'ready',
          // The patch may be truncated independently of the file list. Git
          // can also collapse an untracked directory into one status entry.
          changedFiles: diff.isGitRepo && !diff.error && !diff.files.some(f => f.path.endsWith('/'))
            ? diff.files.length : undefined,
        };
      }
    } catch (err: any) {
      clearDeltaFlush();
      const latest = this.db.getSolo(soloId, false);
      if (latest) {
        this.db.upsertSolo({
          ...latest,
          status: 'error',
          leaseMode: 'idle',
          updatedAt: new Date().toISOString(),
        });
      }
      const message = acc || `Error: ${err?.message || 'Turn failed'}`;
      finishReply(message);
      const tree = solo.worktreePath && this.db.worktrees.get(solo.worktreePath);
      if (tree && tree.setup?.status === 'running')
        this.db.worktrees.save({ ...tree, setup: { status: 'failed', message: 'Worktree setup could not start.' } });
      const run = this.db.getRun(soloId);
      if (run) this.db.upsertRun({ ...run, status: 'error', outcomeSummary: message.slice(0, 190), updatedAt: new Date().toISOString() });
      this.pendingGateModes.delete(soloId);
    } finally {
      clearDeltaFlush();
      this.db.projectMcp.finish(soloId);
      this.startingSolos.delete(soloId);
      this.bumpRun(solo.provider, -1);
    }
  }

  public async executeApprovedCommand(approvalId: string, allow: boolean): Promise<string> {
    const approval = this.db.getApproval(approvalId);
    if (!approval) throw new Error('Approval not found');
    // ACP tool descriptions are untrusted display text. Only answer the pending RPC.
    if (isAcp(approval.provider)) return this.db.acp.resolve(approvalId, allow === true);
    // Claim the pending request first. A repeated or late answer never runs the command.
    if (!this.db.resolveApproval(approvalId, allow === true ? 'approved' : 'denied'))
      throw Object.assign(Error('This request was already answered.'), { statusCode: 409 });

    if (allow !== true) {
      this.db.addMessage({
        targetId: approval.targetId,
        author: 'Rodeo Gatekeeper',
        provider: 'system',
        text: `Denied command: \`${approval.command}\``,
      });
      this.broadcast({ type: 'state.updated' });
      return 'Command denied';
    }

    return new Promise((resolve) => {
      exec(approval.command, { cwd: approval.cwd, timeout: 60_000 }, (err, stdout, stderr) => {
        const out = (stdout + '\n' + stderr).trim().slice(0, 2000) || '(exit 0)';
        this.db.addMessage({
          targetId: approval.targetId,
          author: `Approved Command (${approval.agentLabel})`,
          provider: approval.provider,
          text: `\`\`\`\n$ ${approval.command}\n${out}\n\`\`\``,
          toolSummary: err ? `Exit ${err.code || 1}` : 'Exit 0 ✓',
        });
        this.broadcast({ type: 'state.updated' });
        resolve(out);
      });
    });
  }

  public async distillRuleFromTarget(targetId: string): Promise<LearnedRule> {
    const solo = this.db.getSolo(targetId, true);
    const titleBase = solo?.title || targetId;
    const repoPath = solo?.cwd || this.db.defaultRepoPath;
    const msgs = this.db
      .listMessages(targetId)
      .slice(-10)
      .map((m) => `[${m.author}]: ${m.text.slice(0, 400)}`)
      .join('\n');

    let ruleTitle = `Lesson from "${titleBase.slice(0, 40)}"`;
    let ruleBody = `- Maintain strict verification and isolated boundaries when modifying modules touched in "${titleBase}".`;
    let impact = 'Captured from active Rodeo session into shared agent instructions';

    if (msgs.trim()) {
      const prompt = [
        'Distill ONE concise, high-leverage engineering rule or reusable convention from the session transcript below so future Claude Code, Codex, and Antigravity sessions avoid mistakes.',
        'Respond strictly as JSON with keys: {"title": "...", "ruleContent": "- ...", "impact": "..."} and no markdown fences.',
        `Transcript:\n${msgs}`,
      ].join('\n\n');

      const res = await runHeadlessAgentTurn({
        settings: this.db.versions.agents().agy,
        provider: 'agy',
        cwd: repoPath,
        prompt,
        autonomyMode: 'autonomous',
      });

      const jsonMatch = res.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed.title) ruleTitle = String(parsed.title);
          if (parsed.ruleContent) ruleBody = String(parsed.ruleContent);
          if (parsed.impact) impact = String(parsed.impact);
        } catch {
          // fallback
        }
      }
    }

    const rule: LearnedRule = {
      id: `rule-${crypto.randomUUID().slice(0, 8)}`,
      title: ruleTitle,
      source: `Distilled from "${titleBase}"`,
      targets: ['CLAUDE.md', 'AGENTS.md', '.gemini/rules/rodeo-learned.md'],
      ruleContent: ruleBody,
      impact,
      status: 'proposed',
      targetRepo: repoPath,
      createdAt: new Date().toISOString(),
    };
    this.db.versions.commit(`Distilled rule · ${rule.title}`, () => this.db.upsertRule(rule));
    this.broadcast({ type: 'state.updated' });
    this.broadcast({ type: 'toast', message: `Distilled new rule: ${rule.title}`, level: 'success' });
    return rule;
  }
}
