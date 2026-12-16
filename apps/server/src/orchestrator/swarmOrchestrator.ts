import { runInBackground } from '../runtime/work.js';
import { withImagePaths } from '../services/launchImages.js';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AutonomyMode,
  LearnedRule,
  Playbook,
  ProviderId,
  RoutineGateMode,
  RunOrigin,
  RunRecord,
  ServerWsMessage,
  SoloSession,
  Swarm,
  SwarmMember,
  WorkspaceMode,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { GitService } from '../git/gitService.js';
import { cancelProcessesForTarget, runHeadlessAgentTurn } from '../adapters/cliRunner.js';
import { ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';
import { inspectJsonlTelemetry } from '../discovery/liveSessionTelemetry.js';
import { MasterSupervisor } from './masterSupervisor.js';

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};

export class SwarmOrchestrator {
  private activeRuns = new Map<ProviderId, number>([
    ['claude', 0],
    ['codex', 0],
    ['agy', 0],
  ]);
  private startingSolos = new Set<string>();
  private inFlightSolos = new Map<string, Promise<void>>();
  private cancelledTargets = new Set<string>();
  private pendingGateModes = new Map<string, RoutineGateMode>();
  private supervisor = new MasterSupervisor(() => this.db.versions.agents());

  constructor(
    private db: RodeoDb,
    private git: GitService,
    private broadcast: (msg: ServerWsMessage) => void,
    private onReleaseSlotPty?: (slotOrTargetKey: string) => Promise<void> | void,
    private onEmitSlotAnsi?: (slotKey: string, ansiChunk: string) => void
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

  public waitForSolo(id: string): Promise<void> | undefined {
    return this.inFlightSolos.get(id);
  }

  public getActiveCount(provider: ProviderId): number {
    return this.activeRuns.get(provider) || 0;
  }

  private bumpRun(provider: ProviderId, delta: number) {
    this.activeRuns.set(provider, Math.max(0, (this.activeRuns.get(provider) || 0) + delta));
  }

  public stopTarget(targetId: string): number {
    this.cancelledTargets.add(targetId);
    const killed = cancelProcessesForTarget(targetId);

    const swarm = this.db.getSwarm(targetId);
    if (swarm) {
      swarm.status = 'idle';
      for (const m of swarm.members) {
        if (m.status === 'running') {
          m.status = 'idle';
          m.activity = 'Stopped by user';
        }
      }
      swarm.updatedAt = new Date().toISOString();
      this.db.upsertSwarm(swarm);
    } else {
      const solo = this.db.getSolo(targetId, false);
      if (solo && solo.status === 'running') {
        this.db.upsertSolo({
          ...solo,
          status: 'idle',
          leaseMode: 'idle',
          updatedAt: new Date().toISOString(),
        });
      }
    }

    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: `Stopped active run (${killed} process${killed === 1 ? '' : 'es'} terminated)`,
      level: 'warn',
    });
    return killed;
  }

  /**
   * Closes (archives) or permanently deletes a Swarm, releasing active processes, PTYs,
   * open escalations/approvals, and clean temporary worktrees.
   */
  public closeSwarm(
    swarmId: string,
    opts?: { permanent?: boolean; reason?: string; autoClosed?: boolean }
  ): { ok: boolean; deleted: boolean; worktreeCleaned: boolean } {
    this.cancelledTargets.add(swarmId);
    cancelProcessesForTarget(swarmId);

    const swarm = this.db.getSwarm(swarmId);
    if (!swarm) {
      return { ok: false, deleted: false, worktreeCleaned: false };
    }

    this.onReleaseSlotPty?.(swarmId);
    this.onReleaseSlotPty?.(`${swarmId}:master`);
    this.onReleaseSlotPty?.(`${swarmId}:zsh`);
    swarm.members.forEach((_, idx) => {
      this.onReleaseSlotPty?.(`${swarmId}:member:${idx}`);
    });

    const reason =
      opts?.reason || (opts?.autoClosed ? 'Auto-closed after pure failure' : 'Closed by user');
    this.db.dismissTargetGates(swarmId, reason);

    const worktreeCleaned = this.git.cleanupIsolatedWorktree({
      worktreePath: swarm.worktreePath,
      repoPath: swarm.repoPath,
      force: Boolean(opts?.permanent),
    });

    if (opts?.permanent) {
      this.db.deleteSwarm(swarmId);
      this.broadcast({ type: 'state.updated' });
      return { ok: true, deleted: true, worktreeCleaned };
    }

    const now = new Date().toISOString();
    swarm.status = 'closed';
    swarm.masterStatus = 'idle';
    swarm.closedAt = now;
    swarm.closeReason = reason;
    swarm.updatedAt = now;
    for (const m of swarm.members) {
      if (m.status === 'running' || m.status === 'awaiting_approval') {
        m.status = opts?.autoClosed ? 'error' : 'closed';
      }
    }
    this.db.upsertSwarm(swarm);

    this.db.addMessage({
      targetId: swarmId,
      author: 'Rodeo System',
      provider: 'system',
      text: `🔒 **Swarm Closed**: ${reason}${worktreeCleaned ? ' (cleaned temporary worktree)' : ''}`,
    });

    this.broadcast({ type: 'state.updated' });
    return { ok: true, deleted: false, worktreeCleaned };
  }

  /**
   * Bulk-closes swarms that failed or stalled without producing usable deliverables.
   */
  public closeFailedSwarms(opts?: { includeStalled?: boolean; permanent?: boolean }): number {
    let count = 0;
    for (const sw of this.db.listSwarms()) {
      if (sw.status === 'closed' || sw.status === 'running' || sw.status === 'collaborating') {
        continue;
      }
      const hasError =
        sw.status === 'error' || sw.members.some((m) => m.status === 'error');
      const isStalledStage1 =
        Boolean(opts?.includeStalled) &&
        (sw.status === 'awaiting_approval' ||
          sw.pausedMemberIndex === 0 ||
          sw.members.every(
            (m) =>
              m.activity.startsWith('Queued') ||
              m.activity.startsWith('Paused') ||
              m.status === 'error'
          ));
      if (hasError || isStalledStage1) {
        this.closeSwarm(sw.id, {
          permanent: opts?.permanent,
          reason: hasError ? 'Bulk-closed failed swarm' : 'Bulk-closed stalled swarm',
        });
        count++;
      }
    }
    return count;
  }

  public async dispatchSwarm(params: {
    title?: string;
    objective: string;
    imagePaths?: string[];
    repoPath: string;
    pattern: 'collaborative' | 'arena' | 'playbook';
    masterProvider?: ProviderId;
    workspaceMode?: WorkspaceMode;
    autonomyMode?: AutonomyMode;
    members?: { provider: ProviderId; role: string; instruction?: string }[];
  }): Promise<Swarm> {
    const now = new Date().toISOString();
    const title = params.title?.trim() || params.objective.trim().slice(0, 56);
    const baseRepo = path.resolve(params.repoPath || this.db.defaultRepoPath);
    const wsMode: WorkspaceMode =
      params.workspaceMode || (params.pattern === 'playbook' ? 'in-place' : 'worktree');
    const autonomy: AutonomyMode = params.autonomyMode || 'autonomous';

    const wt =
      wsMode === 'worktree'
        ? this.git.provisionWorktree(
            baseRepo,
            title,
            params.pattern === 'arena' ? 'rodeo/arena' : 'rodeo/swarm'
          )
        : {
            repoPath: this.git.getRepoRoot(baseRepo),
            worktreePath: baseRepo,
            branchName: this.git.getCurrentBranch(baseRepo),
            baseBranch: this.git.getCurrentBranch(baseRepo),
            isolated: false,
          };

    // Pre-trust both the base repo and target worktree across Claude, Codex, and Antigravity!
    ensureWorkspacesTrusted([wt.repoPath, wt.worktreePath]);

    const defaultMembers: { provider: ProviderId; role: string; instruction?: string }[] =
      params.members && params.members.length > 0
        ? params.members
        : params.pattern === 'arena'
          ? [
              { provider: 'claude', role: 'Contender A (Claude)' },
              { provider: 'codex', role: 'Contender B (Codex)' },
              { provider: 'agy', role: 'Contender C (Antigravity)' },
            ]
          : [
              {
                provider: 'claude',
                role: 'Lead Architect',
                instruction:
                  'Analyze the codebase & problem, propose a clear technical plan, and outline tasks for @codex and @agy.',
              },
              {
                provider: 'codex',
                role: 'Implementer',
                instruction:
                  'Follow the architect plan on the shared board, inspect or update the relevant code in this workspace, and summarize changes.',
              },
              {
                provider: 'agy',
                role: 'Verifier & Reviewer',
                instruction:
                  'Review the implementation & git state on the shared board, check edge cases/tests, and report verification status.',
              },
            ];

    const swarmId = `swarm-${crypto.randomUUID().slice(0, 8)}`;
    this.cancelledTargets.delete(swarmId);

    const members: SwarmMember[] = defaultMembers.map((m, idx) => ({
      id: `${swarmId}-m${idx + 1}`,
      provider: m.provider,
      label: PROVIDER_LABELS[m.provider],
      role: m.role,
      status: 'idle',
      activity: 'Queued (Pre-trusted & Zero-Prompt Ready)',
      worktreePath: wt.worktreePath,
    }));

    const swarmMeta: Omit<Swarm, 'messages'> = {
      id: swarmId,
      title,
      objective: params.objective,
      pattern: params.pattern,
      masterProvider: params.masterProvider || 'agy',
      masterSummary: 'Rodeo is monitoring stage changes and sign-in status…',
      repoPath: wt.repoPath,
      worktreePath: wt.worktreePath,
      branchName: wt.branchName,
      baseBranch: wt.baseBranch,
      status: 'collaborating',
      diffStat: wt.isolated ? 'Clean worktree' : 'In-place repo',
      members,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertSwarm(swarmMeta);
    const initMsg = this.db.addMessage({
      targetId: swarmId,
      author: 'You (Coordinator)',
      provider: 'user',
      text: params.objective,
      toolSummary: `${
        wt.isolated ? `Isolated worktree ${wt.branchName}` : `In-place ${wt.worktreePath}`
      } • Pre-trusted • ${autonomy === 'autonomous' ? 'Unattended Auto' : 'Supervised'}`,
    });
    this.broadcast({ type: 'message.created', targetId: swarmId, message: initMsg });
    this.broadcast({ type: 'state.updated' });

    runInBackground(this.db.activity, 'Swarm execution',
      this.executeSwarmPipeline(swarmId, 0, defaultMembers, autonomy, '', params.imagePaths));

    return this.db.getSwarm(swarmId)!;
  }

  private async executeSwarmPipeline(
    swarmId: string,
    startIndex: number,
    stepInstructions: { provider: ProviderId; role: string; instruction?: string }[],
    autonomy: AutonomyMode = 'autonomous',
    initialMasterGuidance = '',
    imagePaths?: string[]
  ) {
    const swarm = this.db.getSwarm(swarmId);
    if (!swarm) return;

    const emitSlotAnsi = (slotKey: string, data: string) => {
      if (this.onEmitSlotAnsi) {
        this.onEmitSlotAnsi(slotKey, data);
      } else {
        this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
      }
    };

    const runMember = async (
      idx: number,
      masterGuidance = ''
    ): Promise<{ text: string; exitCode: number }> => {
      if (this.cancelledTargets.has(swarmId)) return { text: '', exitCode: 130 };
      const current = this.db.getSwarm(swarmId);
      if (!current) return { text: '', exitCode: 1 };
      const member = current.members[idx];
      if (!member) return { text: '', exitCode: 1 };

      member.status = 'running';
      member.activity = 'Executing unattended (supervised by Swarm Master)…';
      current.status = 'collaborating';
      current.pausedMemberIndex = undefined;
      current.updatedAt = new Date().toISOString();
      this.db.upsertSwarm(current);
      this.broadcast({ type: 'state.updated' });

      const boardContext = this.db
        .listMessages(swarmId)
        .slice(-8)
        .map((m) => `[${m.author}]: ${m.text.slice(0, 750)}`)
        .join('\n\n');

      const roleDirective =
        stepInstructions[idx]?.instruction ||
        `Contribute from your role as ${member.role}. Be concise and actionable.`;

      const composedPrompt = [
        `You are ${member.label} acting as "${member.role}" inside a Master-Supervised Rodeo Swarm.`,
        `Workspace path: ${current.worktreePath} (branch: ${current.branchName})`,
        `Overall Swarm Objective: ${current.objective}`,
        `Your Role Directive: ${roleDirective}`,
        masterGuidance ? `Handoff notes from Rodeo:\n${masterGuidance}` : '',
        `Recent Shared Swarm Board Transcript:\n${boardContext}`,
        `If any required external system (Databricks, gcloud/GKE, VictoriaLogs, GitLab) fails authentication, explicitly state "NEEDS LOGIN" and include the exact CLI login command in backticks so Rodeo can escalate an interactive auth helper to the human.`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const placeholder = this.db.addMessage({
        targetId: swarmId,
        author: `${member.label} (${member.role})`,
        provider: member.provider,
        text: '…',
      });
      this.broadcast({ type: 'message.created', targetId: swarmId, message: placeholder });

      await this.onReleaseSlotPty?.(`${swarmId}:member:${idx}`);
      this.bumpRun(member.provider, 1);
      let acc = '';
      try {
        const res = await runHeadlessAgentTurn({
          targetId: swarmId,
          messageId: placeholder.id,
          slotKey: `${swarmId}:member:${idx}`,
          roleLabel: member.role,
          settings: this.db.versions.agents()[member.provider],
          provider: member.provider,
          cwd: current.worktreePath,
          prompt: withImagePaths(composedPrompt, imagePaths),
          imagePaths,
          nativeSessionId: member.nativeSessionId,
          autonomyMode: autonomy,
          onSessionId: (nativeId) => {
            const liveSw = this.db.getSwarm(swarmId);
            if (liveSw && liveSw.members[idx] && liveSw.members[idx].nativeSessionId !== nativeId) {
              liveSw.members[idx].nativeSessionId = nativeId;
              this.db.upsertSwarm(liveSw);
              this.broadcast({ type: 'state.updated' });
            }
          },
          onAnsiStream: emitSlotAnsi,
          onDelta: (delta) => {
            acc += delta;
            this.db.updateMessageText(placeholder.id, acc);
            this.broadcast({
              type: 'message.delta',
              targetId: swarmId,
              messageId: placeholder.id,
              delta,
            });
          },
          onTool: (toolSummary) => {
            this.db.updateMessageText(placeholder.id, acc || 'Running tools…', toolSummary);
          },
          onProgress: (progress) => {
            this.broadcast({ type: 'session.progress', progress });
          },
        });

        this.db.updateMessageText(placeholder.id, res.text, res.toolSummary);

        const refreshed = this.db.getSwarm(swarmId);
        if (refreshed) {
          const m = refreshed.members[idx];
          if (m) {
            const looksFatalOut =
              res.exitCode !== 0 &&
              (!res.text.trim() ||
                /^(Error:|Traceback|failed to initialize|\[.*CLI not found)/i.test(res.text.trim()) ||
                res.text.trim().length < 180);
            m.status = looksFatalOut ? 'error' : 'idle';
            m.nativeSessionId = res.nativeSessionId || m.nativeSessionId;
            m.activity =
              (looksFatalOut ? `❌ Exit ${res.exitCode}: ` : '') +
              (res.toolSummary || res.text.replace(/\s+/g, ' ').slice(0, 62) || 'Failed');
          }
          const diff = this.git.getDiffSummary(refreshed.worktreePath, refreshed.baseBranch);
          refreshed.diffStat = diff.diffStat;
          refreshed.updatedAt = new Date().toISOString();
          this.db.upsertSwarm(refreshed);
        }
        return { text: res.text, exitCode: res.exitCode };
      } finally {
        this.bumpRun(member.provider, -1);
        this.broadcast({ type: 'state.updated' });
      }
    };

    if (swarm.pattern === 'arena') {
      await Promise.all(swarm.members.map((_, idx) => runMember(idx, initialMasterGuidance)));
    } else {
      let carryGuidance = initialMasterGuidance;
      const retriedStages = new Set<number>();

      for (let i = startIndex; i < swarm.members.length; i++) {
        if (this.cancelledTargets.has(swarmId)) break;

        const out = await runMember(i, carryGuidance);
        if (this.cancelledTargets.has(swarmId)) break;

        const latestSwarm = this.db.getSwarm(swarmId);
        if (!latestSwarm) break;

        latestSwarm.masterStatus = 'running';
        latestSwarm.masterActivity = `Evaluating Stage ${i + 1} output…`;
        this.db.upsertSwarm(latestSwarm);
        this.broadcast({ type: 'state.updated' });

        // Master Supervisor evaluates worker result & session status
        await this.onReleaseSlotPty?.(`${swarmId}:master`);
        const judgment = await this.supervisor.evaluateAfterStage({
          swarm: latestSwarm,
          completedIndex: i,
          workerOutput: out.text,
          workerExitCode: out.exitCode,
          alreadyRetried: retriedStages.has(i),
          onSessionId: (masterSid) => {
            const swNow = this.db.getSwarm(swarmId);
            if (swNow && swNow.masterSessionId !== masterSid) {
              swNow.masterSessionId = masterSid;
              this.db.upsertSwarm(swNow);
              this.broadcast({ type: 'state.updated' });
            }
          },
          onAnsiStream: emitSlotAnsi,
        });

        const updatedSwarm = this.db.getSwarm(swarmId);
        if (!updatedSwarm) break;
        updatedSwarm.masterStatus = 'idle';
        updatedSwarm.masterSessionId = judgment.masterSessionId || updatedSwarm.masterSessionId;
        updatedSwarm.masterActivity = judgment.headline;
        updatedSwarm.masterSummary = judgment.headline;

        if (judgment.verdict === 'retry_with_guidance' && !retriedStages.has(i)) {
          retriedStages.add(i);
          this.db.upsertSwarm(updatedSwarm);
          const retryMsg = this.db.addMessage({
            targetId: swarmId,
            author: `👑 Swarm Master (${PROVIDER_LABELS[updatedSwarm.masterProvider || 'agy']})`,
            provider: 'system',
            text: `**Auto-Retry Stage ${i + 1}**: ${judgment.headline}\n\nGuidance: ${judgment.handoffOrGuidance}`,
          });
          this.broadcast({ type: 'message.created', targetId: swarmId, message: retryMsg });
          carryGuidance = judgment.handoffOrGuidance;
          i -= 1; // Re-run stage i once
          continue;
        }

        if (judgment.verdict === 'escalate_auth' || judgment.verdict === 'escalate_decision') {
          updatedSwarm.status = 'awaiting_approval';
          updatedSwarm.pausedMemberIndex = i;
          if (updatedSwarm.members[i]) {
            updatedSwarm.members[i].status = 'awaiting_approval';
            updatedSwarm.members[i].activity =
              judgment.verdict === 'escalate_auth'
                ? '🔑 Escalated: Waiting for Human Auth'
                : '⚖️ Escalated: Waiting for Human Decision';
          }
          for (let j = i + 1; j < updatedSwarm.members.length; j++) {
            updatedSwarm.members[j].activity = `Paused by Master until Stage ${i + 1} escalation resolves`;
          }
          updatedSwarm.updatedAt = new Date().toISOString();
          this.db.upsertSwarm(updatedSwarm);

          this.db.createEscalation({
            targetType: 'swarm',
            targetId: swarmId,
            swarmTitle: updatedSwarm.title,
            blockedMemberIndex: i,
            kind: judgment.verdict === 'escalate_auth' ? 'auth' : 'decision',
            severity: 'high',
            title: judgment.headline,
            summary:
              judgment.handoffOrGuidance ||
              (judgment.verdict === 'escalate_auth'
                ? 'External credentials expired. Complete authentication in the interactive terminal and resume.'
                : 'Human coordinator judgment needed before continuing.'),
            authCommands: judgment.authCommands.length > 0 ? judgment.authCommands : undefined,
            options: judgment.decisionOptions.length > 0 ? judgment.decisionOptions : undefined,
          });

          const escMsg = this.db.addMessage({
            targetId: swarmId,
            author: `👑 Swarm Master (${PROVIDER_LABELS[updatedSwarm.masterProvider || 'agy']})`,
            provider: 'system',
            text:
              judgment.verdict === 'escalate_auth'
                ? `🔑 **Escalated for Human Auth**: ${judgment.headline}\n\n${judgment.handoffOrGuidance}${
                    judgment.authCommands.length
                      ? `\n\nSuggested Auth Commands:\n${judgment.authCommands.map((c) => `- \`${c}\``).join('\n')}`
                      : ''
                  }`
                : `⚖️ **Escalated for Human Decision**: ${judgment.headline}\n\n${judgment.handoffOrGuidance}`,
          });
          this.broadcast({ type: 'message.created', targetId: swarmId, message: escMsg });
          this.broadcast({
            type: 'toast',
            message: `👑 Master Escalation on "${updatedSwarm.title}": ${judgment.headline}`,
            level: 'warn',
          });
          this.broadcast({ type: 'state.updated' });
          return;
        }

        if (judgment.verdict === 'abort_failed') {
          if (updatedSwarm.members[i]) {
            updatedSwarm.members[i].status = 'error';
            updatedSwarm.members[i].activity = `❌ Failed: ${judgment.headline.slice(0, 56)}`;
          }
          const diff = this.git.getDiffSummary(updatedSwarm.worktreePath, updatedSwarm.baseBranch);
          const isPureFailure = i === 0 && diff.files.length === 0;
          updatedSwarm.status = 'error';
          updatedSwarm.updatedAt = new Date().toISOString();
          this.db.upsertSwarm(updatedSwarm);

          if (isPureFailure) {
            this.closeSwarm(swarmId, {
              autoClosed: true,
              reason: `Auto-closed pure failure at Stage 1: ${judgment.headline}`,
            });
            this.broadcast({
              type: 'toast',
              message: `🧹 Auto-closed failed swarm "${updatedSwarm.title}" (${judgment.headline})`,
              level: 'warn',
            });
          } else {
            const failMsg = this.db.addMessage({
              targetId: swarmId,
              author: `👑 Swarm Master (${PROVIDER_LABELS[updatedSwarm.masterProvider || 'agy']})`,
              provider: 'system',
              text: `❌ **Pipeline Halted at Stage ${i + 1}**: ${judgment.headline}\n\n${judgment.handoffOrGuidance}`,
            });
            this.broadcast({ type: 'message.created', targetId: swarmId, message: failMsg });
            this.broadcast({
              type: 'toast',
              message: `❌ Swarm "${updatedSwarm.title}" failed at Stage ${i + 1}`,
              level: 'warn',
            });
            this.broadcast({ type: 'state.updated' });
          }
          return;
        }

        if (judgment.verdict === 'complete') {
          this.db.upsertSwarm(updatedSwarm);
          if (judgment.handoffOrGuidance) {
            const doneMsg = this.db.addMessage({
              targetId: swarmId,
              author: `👑 Swarm Master (${PROVIDER_LABELS[updatedSwarm.masterProvider || 'agy']})`,
              provider: 'system',
              text: `✅ **Master Synthesis**: ${judgment.headline}\n\n${judgment.handoffOrGuidance}`,
            });
            this.broadcast({ type: 'message.created', targetId: swarmId, message: doneMsg });
          }
          break;
        }

        // verdict === 'proceed'
        this.db.upsertSwarm(updatedSwarm);
        carryGuidance = judgment.handoffOrGuidance;
        if (i < swarm.members.length - 1 && judgment.headline) {
          const handoffMsg = this.db.addMessage({
            targetId: swarmId,
            author: `👑 Swarm Master (${PROVIDER_LABELS[updatedSwarm.masterProvider || 'agy']})`,
            provider: 'system',
            text: `↪ **Stage ${i + 1} → Stage ${i + 2} Handoff**: ${judgment.headline}${
              judgment.handoffOrGuidance ? `\n\n${judgment.handoffOrGuidance}` : ''
            }`,
          });
          this.broadcast({ type: 'message.created', targetId: swarmId, message: handoffMsg });
        }
      }
    }

    const doneSwarm = this.db.getSwarm(swarmId);
    if (doneSwarm && !this.cancelledTargets.has(swarmId) && doneSwarm.status !== 'closed') {
      const diff = this.git.getDiffSummary(doneSwarm.worktreePath, doneSwarm.baseBranch);
      const allErrored =
        doneSwarm.members.length > 0 && doneSwarm.members.every((m) => m.status === 'error');
      if (allErrored && diff.files.length === 0) {
        this.closeSwarm(swarmId, {
          autoClosed: true,
          reason: 'Auto-closed: all swarm stages failed with no changes',
        });
        this.broadcast({
          type: 'toast',
          message: `🧹 Auto-closed failed swarm "${doneSwarm.title}" (pure failure)`,
          level: 'warn',
        });
        return;
      }
      doneSwarm.status =
        doneSwarm.status === 'error'
          ? 'error'
          : diff.files.length > 0
            ? 'ready'
            : 'idle';
      doneSwarm.diffStat = diff.diffStat;
      doneSwarm.updatedAt = new Date().toISOString();
      this.db.upsertSwarm(doneSwarm);
      this.broadcast({ type: 'state.updated' });
    }
  }

  /**
   * Runs an on-demand Master Supervisor inspection of any Swarm (including already-idle/stuck swarms)
   * and automatically raises an Auth/Decision Escalation card if the swarm is blocked!
   */
  public async runMasterAuditOnSwarm(swarmId: string) {
    const swarm = this.db.getSwarm(swarmId);
    if (!swarm) throw new Error('Swarm not found');

    swarm.masterStatus = 'running';
    swarm.masterActivity = 'Auditing swarm status & auth blockers…';
    this.db.upsertSwarm(swarm);
    this.broadcast({ type: 'state.updated' });

    this.onReleaseSlotPty?.(`${swarmId}:master`);
    const judgment = await this.supervisor.auditSwarmStatus(swarm, {
      onSessionId: (masterSid) => {
        const swNow = this.db.getSwarm(swarmId);
        if (swNow && swNow.masterSessionId !== masterSid) {
          swNow.masterSessionId = masterSid;
          this.db.upsertSwarm(swNow);
          this.broadcast({ type: 'state.updated' });
        }
      },
      onAnsiStream: (slotKey, data) => {
        this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
      },
    });
    const refreshed = this.db.getSwarm(swarmId);
    if (!refreshed) return judgment;

    refreshed.masterStatus = 'idle';
    refreshed.masterSessionId = judgment.masterSessionId || refreshed.masterSessionId;
    refreshed.masterActivity = judgment.headline;
    refreshed.masterSummary = judgment.headline;

    if (judgment.verdict === 'escalate_auth' || judgment.verdict === 'escalate_decision') {
      const blockedIdx = refreshed.pausedMemberIndex ?? 0;
      refreshed.status = 'awaiting_approval';
      refreshed.pausedMemberIndex = blockedIdx;
      this.db.createEscalation({
        targetType: 'swarm',
        targetId: swarmId,
        swarmTitle: refreshed.title,
        blockedMemberIndex: blockedIdx,
        kind: judgment.verdict === 'escalate_auth' ? 'auth' : 'decision',
        severity: 'high',
        title: judgment.headline,
        summary: judgment.handoffOrGuidance,
        authCommands: judgment.authCommands.length ? judgment.authCommands : undefined,
        options: judgment.decisionOptions.length ? judgment.decisionOptions : undefined,
      });
    }

    refreshed.updatedAt = new Date().toISOString();
    this.db.upsertSwarm(refreshed);

    const auditMsg = this.db.addMessage({
      targetId: swarmId,
      author: `👑 Swarm Master (${PROVIDER_LABELS[refreshed.masterProvider || 'agy']})`,
      provider: 'system',
      text: `**Status Audit (${judgment.verdict.toUpperCase()})**: ${judgment.headline}\n\n${judgment.handoffOrGuidance}`,
    });
    this.broadcast({ type: 'message.created', targetId: swarmId, message: auditMsg });
    this.broadcast({ type: 'state.updated' });
    return judgment;
  }

  /**
   * Resolves an open Auth or Decision escalation and automatically resumes the Swarm pipeline!
   */
  public async resolveEscalationAndResume(params: {
    escalationId: string;
    action: 'resume' | 'dismiss';
    note?: string;
  }) {
    const esc = this.db.getEscalation(params.escalationId);
    if (!esc) throw new Error('Escalation not found');

    if (params.action === 'dismiss') {
      this.db.resolveEscalation(esc.id, 'dismissed', params.note);
      this.broadcast({ type: 'state.updated' });
      return;
    }

    const note =
      params.note?.trim() ||
      (esc.kind === 'auth'
        ? 'Human completed authentication in terminal. Re-run preflight/stage and proceed.'
        : 'Approved to proceed.');

    this.db.resolveEscalation(esc.id, 'resolved', note);

    if (esc.targetType === 'swarm') {
      const swarm = this.db.getSwarm(esc.targetId);
      if (swarm) {
        this.cancelledTargets.delete(swarm.id);
        const resumeIdx = esc.blockedMemberIndex ?? swarm.pausedMemberIndex ?? 0;
        if (esc.kind === 'auth' && swarm.members[resumeIdx]) {
          // Reset native thread ID so re-running after auth avoids stale thread locks
          swarm.members[resumeIdx].nativeSessionId = undefined;
          this.db.upsertSwarm(swarm);
        }
        const userMsg = this.db.addMessage({
          targetId: swarm.id,
          author: 'You (Escalation Resolved)',
          provider: 'user',
          text: `✓ Resolved ${esc.kind.toUpperCase()} escalation: ${note} — Resuming Swarm from Stage ${resumeIdx + 1}.`,
        });
        this.broadcast({ type: 'message.created', targetId: swarm.id, message: userMsg });

        const stepDefs = swarm.members.map((m) => ({
          provider: m.provider,
          role: m.role,
        }));
        runInBackground(this.db.activity, 'Swarm resume', this.executeSwarmPipeline(
          swarm.id,
          resumeIdx,
          stepDefs,
          'autonomous',
          `Human coordinator resolved escalation (${esc.title}): ${note}`
        ));
      }
    }
    this.broadcast({ type: 'state.updated' });
  }

  public async retrySwarmMember(swarmId: string, memberIdx: number) {
    this.cancelledTargets.delete(swarmId);
    const swarm = this.db.getSwarm(swarmId);
    if (!swarm || !swarm.members[memberIdx]) throw new Error('Swarm stage not found');
    // Clear stale native thread ID on manual retry to avoid Codex thread-writer-lock collisions
    swarm.members[memberIdx].nativeSessionId = undefined;
    this.db.upsertSwarm(swarm);
    await this.executeSingleSwarmMemberTurn(
      swarmId,
      memberIdx,
      `Re-run your stage role ("${swarm.members[memberIdx].role}") for objective: ${swarm.objective}`
    );
  }

  public async sendMessageToSwarm(swarmId: string, _target: string, text: string, imagePaths?: string[]) {
    this.cancelledTargets.delete(swarmId);
    const swarm = this.db.getSwarm(swarmId);
    if (!swarm) throw new Error('Swarm not found');

    const userMsg = this.db.addMessage({
      targetId: swarmId,
      author: 'You → Rodeo',
      provider: 'user',
      text,
    });
    this.broadcast({ type: 'message.created', targetId: swarmId, message: userMsg });

    // Route ALL human swarm messages through the 👑 Swarm Supervisor!
    void (async () => {
      const cur = this.db.getSwarm(swarmId);
      if (!cur) return;
      const masterProv = cur.masterProvider || 'agy';
      cur.masterStatus = 'running';
      cur.masterActivity = 'Coordinating your instruction…';
      cur.updatedAt = new Date().toISOString();
      this.db.upsertSwarm(cur);
      this.broadcast({ type: 'state.updated' });

      this.onReleaseSlotPty?.(`${swarmId}:master`);
      this.bumpRun(masterProv, 1);
      try {
        const plan = await this.supervisor.handleUserMessageToSupervisor(cur, text, {
          imagePaths,
          onSessionId: (masterSid) => {
            const swNow = this.db.getSwarm(swarmId);
            if (swNow && swNow.masterSessionId !== masterSid) {
              swNow.masterSessionId = masterSid;
              this.db.upsertSwarm(swNow);
              this.broadcast({ type: 'state.updated' });
            }
          },
          onAnsiStream: (slotKey, data) => {
            this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
          },
        });

        const afterPlan = this.db.getSwarm(swarmId);
        if (!afterPlan) return;

        afterPlan.masterStatus = 'idle';
        afterPlan.masterSessionId = plan.masterSessionId || afterPlan.masterSessionId;
        afterPlan.masterSummary = plan.replyToUser.slice(0, 180);
        afterPlan.masterActivity = `Action: ${plan.action}`;
        afterPlan.updatedAt = new Date().toISOString();

        if (plan.resolveOpenEscalations || plan.action !== 'reply_only') {
          for (const esc of this.db.listOpenEscalations()) {
            if (esc.targetId === swarmId) {
              this.db.resolveEscalation(esc.id, 'resolved', text);
            }
          }
        }

        const actionTag =
          plan.action === 'reply_only'
            ? undefined
            : plan.action === 'run_pipeline_from'
              ? `Dispatching pipeline from Stage ${(plan.startIndex ?? 0) + 1}`
              : plan.action === 'run_specific_members'
                ? `Dispatching Stage(s) ${(plan.memberIndices || [0]).map((n) => n + 1).join(', ')}`
                : plan.action === 'add_member_and_run' && plan.newMember
                  ? `Adding ${PROVIDER_LABELS[plan.newMember.provider]} (${plan.newMember.role})`
                  : plan.action;

        const supMsg = this.db.addMessage({
          targetId: swarmId,
          author: `Rodeo (${PROVIDER_LABELS[masterProv]})`,
          provider: 'system',
          text: plan.replyToUser,
          toolSummary: actionTag,
        });
        this.broadcast({ type: 'message.created', targetId: swarmId, message: supMsg });

        if (plan.action === 'close_swarm') {
          this.db.upsertSwarm(afterPlan);
          this.closeSwarm(swarmId, { reason: 'Closed via Rodeo' });
          return;
        }

        if (plan.action === 'stop_all') {
          this.db.upsertSwarm(afterPlan);
          this.stopTarget(swarmId);
          return;
        }

        if (plan.action === 'add_member_and_run' && plan.newMember) {
          const newIdx = afterPlan.members.length;
          afterPlan.members.push({
            id: `${swarmId}-m${newIdx + 1}`,
            provider: plan.newMember.provider,
            label: PROVIDER_LABELS[plan.newMember.provider],
            role: plan.newMember.role,
            status: 'idle',
            activity: 'Added by Rodeo',
            worktreePath: afterPlan.worktreePath,
          });
          this.db.upsertSwarm(afterPlan);
          this.broadcast({ type: 'state.updated' });
          await this.executeSingleSwarmMemberTurn(
            swarmId,
            newIdx,
            plan.directiveForWorkers || plan.newMember.instruction,
            imagePaths
          );
          return;
        }

        if (plan.action === 'run_pipeline_from') {
          const startIdx = Math.max(
            0,
            Math.min(
              afterPlan.members.length - 1,
              plan.startIndex ?? afterPlan.pausedMemberIndex ?? 0
            )
          );
          if (afterPlan.members[startIdx]?.status === 'awaiting_approval') {
            afterPlan.members[startIdx].nativeSessionId = undefined;
          }
          afterPlan.pausedMemberIndex = undefined;
          this.db.upsertSwarm(afterPlan);
          this.broadcast({ type: 'state.updated' });

          const stepDefs = afterPlan.members.map((m) => ({
            provider: m.provider,
            role: m.role,
          }));
          await this.executeSwarmPipeline(
            swarmId,
            startIdx,
            stepDefs,
            'autonomous',
            plan.directiveForWorkers || text,
            imagePaths
          );
          return;
        }

        if (plan.action === 'run_specific_members') {
          this.db.upsertSwarm(afterPlan);
          this.broadcast({ type: 'state.updated' });
          const targets =
            plan.memberIndices && plan.memberIndices.length > 0 ? plan.memberIndices : [0];
          for (const idx of targets) {
            if (this.cancelledTargets.has(swarmId) || !afterPlan.members[idx]) continue;
            await this.executeSingleSwarmMemberTurn(
              swarmId,
              idx,
              plan.directiveForWorkers || text,
              imagePaths
            );
          }
          return;
        }

        this.db.upsertSwarm(afterPlan);
        this.broadcast({ type: 'state.updated' });
      } finally {
        this.bumpRun(masterProv, -1);
        this.broadcast({ type: 'state.updated' });
      }
    })();
  }

  private async executeSingleSwarmMemberTurn(swarmId: string, idx: number, latestInstruction: string, imagePaths?: string[]) {
    const current = this.db.getSwarm(swarmId);
    if (!current || !current.members[idx]) return;
    const member = current.members[idx];
    member.status = 'running';
    member.activity = 'Executing unattended…';
    current.status = 'collaborating';
    current.updatedAt = new Date().toISOString();
    this.db.upsertSwarm(current);
    this.broadcast({ type: 'state.updated' });

    const history = this.db
      .listMessages(swarmId)
      .slice(-8)
      .map((m) => `[${m.author}]: ${m.text.slice(0, 650)}`)
      .join('\n\n');

    const prompt = [
      `You are ${member.label} (${member.role}) in an unattended Rodeo Swarm at ${current.worktreePath}.`,
      `Recent Swarm Board:\n${history}`,
      `Latest Coordinator Instruction: ${latestInstruction}`,
      `Respond concisely and execute the requested work.`,
    ].join('\n\n');

    const placeholder = this.db.addMessage({
      targetId: swarmId,
      author: `${member.label} (${member.role})`,
      provider: member.provider,
      text: '…',
    });
    this.broadcast({ type: 'message.created', targetId: swarmId, message: placeholder });

    this.onReleaseSlotPty?.(`${swarmId}:member:${idx}`);
    this.bumpRun(member.provider, 1);
    let acc = '';
    try {
      const res = await runHeadlessAgentTurn({
        targetId: swarmId,
        slotKey: `${swarmId}:member:${idx}`,
        roleLabel: member.role,
        settings: this.db.versions.agents()[member.provider],
        provider: member.provider,
        cwd: current.worktreePath,
        prompt: withImagePaths(prompt, imagePaths),
        imagePaths,
        nativeSessionId: member.nativeSessionId,
        autonomyMode: 'autonomous',
        onSessionId: (nativeId) => {
          const liveSw = this.db.getSwarm(swarmId);
          if (liveSw && liveSw.members[idx] && liveSw.members[idx].nativeSessionId !== nativeId) {
            liveSw.members[idx].nativeSessionId = nativeId;
            this.db.upsertSwarm(liveSw);
            this.broadcast({ type: 'state.updated' });
          }
        },
        onAnsiStream: (slotKey, data) => {
          this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
        },
        onDelta: (delta) => {
          acc += delta;
          this.db.updateMessageText(placeholder.id, acc);
          this.broadcast({
            type: 'message.delta',
            targetId: swarmId,
            messageId: placeholder.id,
            delta,
          });
        },
        onTool: (toolSummary) => {
          this.db.updateMessageText(placeholder.id, acc || 'Executing tools…', toolSummary);
        },
      });
      this.db.updateMessageText(placeholder.id, res.text, res.toolSummary);

      const after = this.db.getSwarm(swarmId);
      if (after && after.members[idx]) {
        after.members[idx].status = 'idle';
        after.members[idx].nativeSessionId = res.nativeSessionId || after.members[idx].nativeSessionId;
        after.members[idx].activity = res.toolSummary || res.text.replace(/\s+/g, ' ').slice(0, 58);
        const diff = this.git.getDiffSummary(after.worktreePath, after.baseBranch);
        after.diffStat = diff.diffStat;
        after.status = diff.files.length > 0 ? 'ready' : 'idle';
        after.updatedAt = new Date().toISOString();
        this.db.upsertSwarm(after);
      }
    } finally {
      this.bumpRun(member.provider, -1);
      this.broadcast({ type: 'state.updated' });
    }
  }

  public async dispatchSolo(params: {
    provider: ProviderId;
    title?: string;
    prompt: string;
    imagePaths?: string[];
    repoPath: string;
    origin?: SoloSession['origin'];
    useWorktree?: boolean;
    isolatedPrototype?: boolean;
    autonomyMode?: AutonomyMode;
    projectId?: string;
    routineId?: string;
    runOrigin?: RunOrigin;
    runOriginLabel?: string;
    gateMode?: RoutineGateMode;
    externalEventId?: string;
  }): Promise<SoloSession> {
    const title = params.title?.trim() || params.prompt.trim().slice(0, 64);
    const baseRepo = path.resolve(params.repoPath || this.db.defaultRepoPath);
    const projectId = params.projectId || this.db.matchProjectForCwd(baseRepo);
    const isolated = params.isolatedPrototype;
    const wt = params.useWorktree === true
      ? this.git.provisionWorktree(baseRepo, title, `rodeo/${params.provider}`, isolated)
      : {
          repoPath: baseRepo,
          worktreePath: baseRepo,
          branchName: this.git.getCurrentBranch(baseRepo),
          baseBranch: 'main',
          isolated: false,
        };

    if (isolated) {
      if (!wt.isolated || wt.repoPath === wt.worktreePath)
        throw new Error('Automatic prototypes require a separate Git worktree.');
    } else ensureWorkspacesTrusted([wt.repoPath, wt.worktreePath]);

    const effectivePrompt = params.prompt;
    const id = `solo-${crypto.randomUUID().slice(0, 8)}`;
    this.cancelledTargets.delete(id);
    if (params.gateMode && params.gateMode !== 'auto') {
      this.pendingGateModes.set(id, params.gateMode);
    }

    const now = new Date().toISOString();
    this.db.upsertSolo({
      id,
      provider: params.provider,
      title,
      summary: params.prompt.slice(0, 140),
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

    const runRecord: RunRecord = {
      id: `run-${id}`,
      projectId,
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

    this.db.addMessage({
      targetId: id,
      author: 'You',
      provider: 'user',
      text: effectivePrompt,
      toolSummary: `${wt.isolated ? `Worktree ${wt.branchName}` : `In-place ${wt.worktreePath}`} · ${isolated ? 'Apple VM' : 'Pre-trusted'}`,
    });
    this.startingSolos.add(id);
    this.broadcast({ type: 'state.updated' });

    void this.sendSoloTurn(
      id, effectivePrompt, false, params.autonomyMode || 'autonomous', params.imagePaths, isolated
    );
    return this.db.getSolo(id)!;
  }

  public async sendSoloTurn(
    soloId: string,
    prompt: string,
    recordUserMsg = true,
    autonomy: AutonomyMode = 'autonomous',
    imagePaths?: string[],
    isolatedPrototype = false
  ) {
    const turn = this.runSoloTurnInternal(
      soloId,
      prompt,
      recordUserMsg,
      autonomy,
      imagePaths,
      isolatedPrototype
    );
    this.inFlightSolos.set(soloId, turn);
    try {
      await turn;
    } finally {
      if (this.inFlightSolos.get(soloId) === turn) {
        this.inFlightSolos.delete(soloId);
      }
      this.startingSolos.delete(soloId);
    }
  }

  private async runSoloTurnInternal(
    soloId: string,
    prompt: string,
    recordUserMsg = true,
    autonomy: AutonomyMode = 'autonomous',
    imagePaths?: string[],
    isolatedPrototype = false
  ) {
    this.cancelledTargets.delete(soloId);
    const solo = this.db.getSolo(soloId, false);
    if (!solo) throw new Error('Session not found');

    // Always use project root CWD from native transcript when resuming so Claude locates the exact project slug
    const jsonlMeta = inspectJsonlTelemetry(solo.transcriptPath);
    if (isolatedPrototype && !solo.worktreePath) throw Error('The isolated worktree is no longer available.');
    const targetDir = isolatedPrototype ? solo.worktreePath! : jsonlMeta.projectRootCwd || solo.worktreePath || solo.cwd;
    if (!isolatedPrototype) ensureWorkspacesTrusted([targetDir]);

    const history = isolatedPrototype && recordUserMsg
      ? this.db.listMessages(soloId, 8).map(m => ({ author: m.author, text: m.text.slice(-5000) }))
      : [];
    if (recordUserMsg) {
      const um = this.db.addMessage({
        targetId: soloId,
        author: 'You',
        provider: 'user',
        text: prompt,
      });
      this.broadcast({ type: 'message.created', targetId: soloId, message: um });
    }

    this.db.upsertSolo({
      ...solo,
      status: 'running',
      leaseMode: 'structured',
      updatedAt: new Date().toISOString(),
    });
    this.broadcast({ type: 'state.updated' });

    const placeholder = this.db.addMessage({
      targetId: soloId,
      author: PROVIDER_LABELS[solo.provider],
      provider: solo.provider,
      text: '…',
    });
    this.broadcast({ type: 'message.created', targetId: soloId, message: placeholder });

    const cliToolingGuardrail =
      '\n\n[CLI Tooling Rule: Prefer local CLI tools, unit test runners, git, and GitHub CLI (`gh`) over desktop GUI or browser automation.]';
    const guardedPrompt = isolatedPrototype
      ? [
          'You are in a disposable Apple VM. The working directory contains a project snapshot. File changes return to a review worktree on successful completion. Use the HTTPS proxy for public web access.',
          ...(history.length ? ['Prior conversation for context only', JSON.stringify(history)] : []),
          prompt,
        ].join('\n\n')
      : solo.provider === 'codex' ? prompt + cliToolingGuardrail : prompt;

    this.bumpRun(solo.provider, 1);
    let acc = '';
    this.startingSolos.add(soloId);
    try {
      await this.onReleaseSlotPty?.(soloId);
      if (solo.nativeId) await this.onReleaseSlotPty?.(solo.nativeId);
      this.startingSolos.delete(soloId);
      if (this.cancelledTargets.has(soloId)) {
        this.db.updateMessageText(placeholder.id, 'Stopped before launch.');
        return;
      }
      const res = await runHeadlessAgentTurn({
        targetId: soloId,
        messageId: placeholder.id,
        slotKey: soloId,
        roleLabel: PROVIDER_LABELS[solo.provider],
        settings: this.db.versions.agents()[solo.provider],
        provider: solo.provider,
        cwd: targetDir,
        prompt: guardedPrompt,
        imagePaths,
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
          this.db.updateMessageText(placeholder.id, acc);
          this.broadcast({
            type: 'message.delta',
            targetId: soloId,
            messageId: placeholder.id,
            delta,
          });
        },
        onTool: (toolSummary) => {
          this.db.updateMessageText(placeholder.id, acc || 'Running tools…', toolSummary);
        },
        onProgress: (progress) => {
          this.broadcast({ type: 'session.progress', progress });
        },
      });
      this.db.updateMessageText(placeholder.id, res.text, res.toolSummary);

      const latest = this.db.getSolo(soloId, false);
      if (latest) {
        const diff = this.git.getDiffSummary(latest.worktreePath || latest.cwd);
        const cancelled = this.cancelledTargets.has(soloId);
        const gateMode = this.pendingGateModes.get(soloId);
        this.pendingGateModes.delete(soloId);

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
        const measuredValue = metricMatch?.[1]?.trim();
        const extractedSummary =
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
          const updatedRun: RunRecord = {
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

          if (!cancelled && nextStatus !== 'error' && gateMode) {
            if (updatedRun.origin === 'routine_ci') {
              this.db.createInboxItem({
                projectId: updatedRun.projectId,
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
            }
          }
        }
      }
    } catch (err: any) {
      const latest = this.db.getSolo(soloId, false);
      if (latest) {
        this.db.upsertSolo({
          ...latest,
          status: 'error',
          leaseMode: 'idle',
          updatedAt: new Date().toISOString(),
        });
      }
      this.db.updateMessageText(placeholder.id, acc || `Error: ${err?.message || 'Turn failed'}`);
    } finally {
      this.startingSolos.delete(soloId);
      this.bumpRun(solo.provider, -1);
      this.broadcast({ type: 'state.updated' });
    }
  }

  public async invokePlaybook(
    playbook: Playbook,
    repoPath?: string,
    workspaceModeOverride?: WorkspaceMode
  ): Promise<Swarm> {
    const now = new Date().toISOString();
    const targetRepo = repoPath?.trim() || playbook.defaultRepoPath || this.db.defaultRepoPath;
    const wsMode = workspaceModeOverride || playbook.workspaceMode || 'in-place';

    this.db.upsertPlaybook({
      ...playbook,
      lastRunAt: now,
      lastRunSummary: `Last invoked ${new Date().toLocaleTimeString()} (${wsMode})`,
    });

    return this.dispatchSwarm({
      title: `Playbook: ${playbook.title}`,
      objective: playbook.description,
      repoPath: targetRepo,
      pattern: 'playbook',
      workspaceMode: wsMode,
      autonomyMode: playbook.autonomyMode || 'autonomous',
      members: playbook.steps.map((s) => ({
        provider: s.provider,
        role: s.role,
        instruction: s.instruction,
      })),
    });
  }

  public async executeApprovedCommand(approvalId: string, allow: boolean): Promise<string> {
    const approval = this.db.getApproval(approvalId);
    if (!approval) throw new Error('Approval not found');
    this.db.resolveApproval(approvalId, allow ? 'approved' : 'denied');

    if (!allow) {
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
    const swarm = this.db.getSwarm(targetId);
    const solo = !swarm ? this.db.getSolo(targetId, true) : undefined;
    const titleBase = swarm?.title || solo?.title || targetId;
    const repoPath = swarm?.repoPath || solo?.cwd || this.db.defaultRepoPath;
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
