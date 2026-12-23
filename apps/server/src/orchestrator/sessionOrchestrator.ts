import { runInBackground } from '../runtime/work.js';
import { withDefaults } from '../services/agentDefaults.js';
import { agentMeasurements, metricInstructions, metricSummary } from '../services/goalMetrics.js';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AgentOptions,
  AutonomyMode,
  LearnedRule,
  ProviderId,
  RoutineGateMode,
  RunOrigin,
  RunRecord,
  ServerWsMessage,
  SoloSession,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { GitService } from '../git/gitService.js';
import { cancelProcessesForTarget, runHeadlessAgentTurn } from '../adapters/cliRunner.js';
import { ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';
import { inspectJsonlTelemetry } from '../discovery/liveSessionTelemetry.js';

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};

export class SessionOrchestrator {
  private activeRuns = new Map<ProviderId, number>([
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
    provider: ProviderId;
    title?: string;
    prompt: string;
    imagePaths?: string[];
    repoPath: string;
    origin?: SoloSession['origin'];
    useWorktree?: boolean;
    isolatedPrototype?: boolean;
    preparedWorktree?: ReturnType<GitService['provisionWorktree']>;
    autonomyMode?: AutonomyMode;
    projectId?: string;
    goalId?: string;
    routineId?: string;
    runOrigin?: RunOrigin;
    runOriginLabel?: string;
    gateMode?: RoutineGateMode;
    externalEventId?: string;
    settings?: AgentOptions;
  }): Promise<SoloSession> {
    const title = params.title?.trim() || params.prompt.trim().slice(0, 64);
    const baseRepo = path.resolve(params.repoPath || this.db.defaultRepoPath);
    const projectId = params.projectId || this.db.matchProjectForCwd(baseRepo);
    const wt = params.preparedWorktree ?? (
      params.useWorktree === true
        ? this.git.provisionWorktree(baseRepo, title, `rodeo/${params.provider}`)
        : {
            repoPath: baseRepo,
            worktreePath: baseRepo,
            branchName: this.git.getCurrentBranch(baseRepo),
            baseBranch: 'main',
            isolated: false,
          });

    const isolated = params.isolatedPrototype || params.runOrigin === 'problem';
    if (isolated) {
      if (!wt.isolated || wt.repoPath === wt.worktreePath)
        throw new Error('Automatic prototypes require a separate Git worktree.');
    } else ensureWorkspacesTrusted([wt.repoPath, wt.worktreePath]);

    let effectivePrompt = params.prompt;
    const goal = params.goalId && this.db.getGoal(params.goalId);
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

    const id = `solo-${crypto.randomUUID().slice(0, 8)}`;
    this.cancelledTargets.delete(id);
    if (params.gateMode && params.gateMode !== 'auto') {
      this.pendingGateModes.set(id, params.gateMode);
    }

    const now = new Date().toISOString();
    this.db.upsertSolo({
      id,
      provider: params.provider,
      settings: withDefaults(params.provider, this.db.versions.agents()[params.provider], params.settings),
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

    this.db.addMessage({
      targetId: id,
      author: 'You',
      provider: 'user',
      text: effectivePrompt,
      toolSummary: `${wt.isolated ? `Worktree ${wt.branchName}` : `In-place ${wt.worktreePath}`} · ${isolated ? 'Apple VM' : 'Pre-trusted'}`,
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
        params.imagePaths,
        isolated
      )
    );
    return this.db.getSolo(id)!;
  }

  public soloSettings(solo: SoloSession): AgentOptions {
    if (solo.settings) return solo.settings;
    // Existing native sessions keep the CLI's own choices until edited.
    return solo.nativeId ? { model: '', effort: '' } : this.db.versions.agents()[solo.provider];
  }

  public async sendSoloTurn(
    soloId: string,
    prompt: string,
    recordUserMsg = true,
    autonomy: AutonomyMode = 'autonomous',
    imagePaths?: string[],
    isolatedPrototype = false
  ) {
    // Serialize concurrent turns on the same solo session to prevent dual worktree writers (DEF-04).
    const existing = this.inFlightSolos.get(soloId);
    if (existing) {
      throw new Error('This solo session is already running a turn.');
    }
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
    isolatedPrototype ||= this.db.getRun(soloId)?.origin === 'problem';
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
        settings: this.soloSettings(solo),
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
        const linked = existingRun?.goalId ? this.db.getGoal(existingRun.goalId) : undefined;
        const measurements = linked?.additionalMetrics?.length ? agentMeasurements(linked, res.text) : undefined;
        const measuredValue = measurements ? metricSummary(measurements) : metricMatch?.[1]?.trim();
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

          if (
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
            } else if (updatedRun.goalId) {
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
