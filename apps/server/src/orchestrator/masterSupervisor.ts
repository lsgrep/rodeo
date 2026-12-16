import type { AgentDefaults } from '@rodeo/protocol';
import type { MasterVerdict, ProviderId, Swarm } from '@rodeo/protocol';
import { runHeadlessAgentTurn } from '../adapters/cliRunner.js';

export interface MasterJudgment {
  verdict: MasterVerdict;
  headline: string;
  handoffOrGuidance: string;
  authCommands: string[];
  decisionOptions: string[];
  masterSessionId?: string;
}

/**
 * Extracts concrete CLI authentication commands from worker output and supplements
 * standard cloud/VCS login commands when a tool reports expired or missing credentials.
 */
export function detectAuthCommandsFromText(text: string): string[] {
  const cmds = new Set<string>();

  // Extract inline backticked auth commands from worker markdown
  const backtickMatches = text.matchAll(
    /`((?:databricks auth login|gcloud auth|bash [^\n`]*(?:reauth|login)[^\n`]*\.sh|gh auth login|glab auth login|claude login|codex login|agy login)[^`\n]*)`/gi
  );
  for (const m of backtickMatches) {
    const cleaned = m[1].trim();
    // Replace placeholder `<profile>` with DEFAULT or concrete hint if generic
    if (!cleaned.includes('<')) {
      cmds.add(cleaned);
    }
  }

  const lower = text.toLowerCase();
  if (
    (lower.includes('needs login') ||
      lower.includes('no cached credentials') ||
      lower.includes('requires login') ||
      lower.includes('token expired') ||
      lower.includes('unauthenticated')) &&
    cmds.size === 0
  ) {
    if (lower.includes('databricks')) {
      cmds.add('databricks auth login');
    }
    if (lower.includes('gcloud') || lower.includes('gke') || lower.includes('kubectl')) {
      cmds.add('gcloud auth login && gcloud auth application-default login');
    }
    if (lower.includes('github') || lower.includes('gh auth')) {
      cmds.add('gh auth login');
    }
    if (lower.includes('gitlab') || lower.includes('glab')) {
      cmds.add('glab auth login');
    }
  }

  return Array.from(cmds);
}

export interface SupervisorCoordinatorPlan {
  replyToUser: string;
  action:
    | 'reply_only'
    | 'run_pipeline_from'
    | 'run_specific_members'
    | 'add_member_and_run'
    | 'stop_all'
    | 'close_swarm';
  startIndex?: number;
  memberIndices?: number[];
  directiveForWorkers?: string;
  resolveOpenEscalations?: boolean;
  newMember?: {
    provider: ProviderId;
    role: string;
    instruction: string;
  };
  masterSessionId?: string;
}

export class MasterSupervisor {
  constructor(private agents?: () => AgentDefaults) {}
  /**
   * Evaluates a completed worker stage and decides whether to proceed to the next stage,
   * auto-retry once with corrective guidance, escalate interactive auth to the user,
   * escalate a human decision, or mark the swarm complete.
   */
  public async evaluateAfterStage(params: {
    swarm: Swarm;
    completedIndex: number;
    workerOutput: string;
    workerExitCode: number;
    alreadyRetried: boolean;
    onSessionId?: (id: string) => void;
    onAnsiStream?: (slotKey: string, chunk: string) => void;
  }): Promise<MasterJudgment> {
    const {
      swarm,
      completedIndex,
      workerOutput,
      workerExitCode,
      alreadyRetried,
      onSessionId,
      onAnsiStream,
    } = params;
    const member = swarm.members[completedIndex];
    const isLastStage = completedIndex >= swarm.members.length - 1;
    const detectedAuth = detectAuthCommandsFromText(workerOutput);

    // Deterministic fast-check if worker explicitly hit an interactive SSO/auth gate
    const explicitAuthBlock =
      /\bNEEDS LOGIN\b|\bHold Phase 2\b|\bno cached credentials\b|\brequires login\b|\bretry outside the sandbox failed\b/i.test(
        workerOutput
      );

    const masterProvider: ProviderId = swarm.masterProvider || 'agy';

    const rosterSummary = swarm.members
      .map((m, idx) => `Stage ${idx + 1}: ${m.label} (${m.role}) — status=${m.status}`)
      .join('\n');

    const prompt = [
      `You are Rodeo, coordinating the agents in this swarm.`,
      `Swarm Title: ${swarm.title}`,
      `Swarm Objective: ${swarm.objective}`,
      `Roster:\n${rosterSummary}`,
      `Just Finished: Stage ${completedIndex + 1} — ${member?.label} (${member?.role}), exitCode=${workerExitCode}, isLastStage=${isLastStage}, alreadyRetried=${alreadyRetried}`,
      `Stage ${completedIndex + 1} Output (truncated):\n${workerOutput.slice(0, 3500)}`,
      `Evaluate Stage ${completedIndex + 1}'s status and output strictly as a single JSON object (no markdown fences) with these keys:`,
      `{`,
      `  "verdict": "proceed" | "retry_with_guidance" | "escalate_auth" | "escalate_decision" | "complete" | "abort_failed",`,
      `  "headline": "Concise 1-sentence supervisor judgment",`,
      `  "handoffOrGuidance": "Key findings to pass to the next stage, OR specific fix guidance if retrying, OR clear explanation of what failed / what the human needs to do",`,
      `  "authCommands": ["exact terminal command(s) the human should run if verdict is escalate_auth, else []"],`,
      `  "decisionOptions": ["2-3 clickable choices if verdict is escalate_decision, else []"]`,
      `}`,
      `Rules:`,
      `- Choose "escalate_auth" whenever the agent cannot proceed because credentials/SSO/Okta/Databricks/gcloud/VictoriaLogs/GitLab login or VPN is missing or expired.`,
      `- Choose "escalate_decision" ONLY when human judgment is genuinely required before proceeding (e.g. destructive/prod action, conflicting evidence, or missing user requirement).`,
      `- Choose "retry_with_guidance" ONLY if alreadyRetried is false AND the worker made a recoverable tool/query error it can fix itself without human login.`,
      `- Choose "abort_failed" when the stage suffered an unrecoverable failure (e.g. CLI crash, missing binary, broken target, empty/error exit after retry, or total failure with no usable output and NOT a fixable login prompt) so Rodeo can auto-close pure failures instead of leaving broken swarms open.`,
      `- Choose "complete" if isLastStage is true (and no escalation/failure occurred) OR the entire swarm objective is already fully satisfied.`,
      `- Otherwise choose "proceed".`,
    ].join('\n\n');

    try {
      const res = await runHeadlessAgentTurn({
        targetId: swarm.id,
        slotKey: `${swarm.id}:master`,
        roleLabel: 'Rodeo',
        provider: masterProvider,
        settings: this.agents?.()[masterProvider],
        cwd: swarm.worktreePath,
        prompt,
        nativeSessionId: swarm.masterSessionId,
        autonomyMode: 'autonomous',
        onSessionId,
        onAnsiStream,
      });

      const match = res.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        let verdict: MasterVerdict = parsed.verdict || (isLastStage ? 'complete' : 'proceed');
        if (verdict === 'retry_with_guidance' && alreadyRetried) {
          verdict = workerExitCode !== 0 ? 'abort_failed' : isLastStage ? 'complete' : 'proceed';
        }
        if (explicitAuthBlock && verdict === 'proceed') {
          verdict = 'escalate_auth';
        }

        const mergedAuth = Array.from(
          new Set([
            ...(Array.isArray(parsed.authCommands) ? parsed.authCommands.map(String) : []),
            ...detectedAuth,
          ])
        ).filter(Boolean);

        return {
          verdict,
          headline: String(parsed.headline || `Evaluated Stage ${completedIndex + 1}`),
          handoffOrGuidance: String(parsed.handoffOrGuidance || ''),
          authCommands: mergedAuth,
          decisionOptions: Array.isArray(parsed.decisionOptions)
            ? parsed.decisionOptions.map(String).filter(Boolean)
            : [],
          masterSessionId: res.nativeSessionId || swarm.masterSessionId,
        };
      }
    } catch {
      // Fall back to deterministic supervisor below if master CLI call fails
    }

    if (explicitAuthBlock) {
      return {
        verdict: 'escalate_auth',
        headline: `Stage ${completedIndex + 1} (${member?.label}) is blocked on external authentication.`,
        handoffOrGuidance:
          'Complete interactive login in the Auth Helper Terminal below, then click "Auth Complete — Resume Swarm".',
        authCommands:
          detectedAuth.length > 0
            ? detectedAuth
            : [
                'gcloud auth login && gcloud auth application-default login',
                'databricks auth login',
                'gh auth login',
              ],
        decisionOptions: [],
      };
    }

    if (workerExitCode !== 0 && (!workerOutput.trim() || workerOutput.trim().length < 180)) {
      return {
        verdict: alreadyRetried ? 'abort_failed' : 'retry_with_guidance',
        headline: `Stage ${completedIndex + 1} (${member?.label}) exited with code ${workerExitCode}.`,
        handoffOrGuidance: workerOutput.trim() || 'Process exited with non-zero status and no output.',
        authCommands: [],
        decisionOptions: [],
      };
    }

    return {
      verdict: isLastStage ? 'complete' : 'proceed',
      headline: isLastStage
        ? 'All swarm stages completed.'
        : `Stage ${completedIndex + 1} complete — handing off to Stage ${completedIndex + 2}.`,
      handoffOrGuidance: '',
      authCommands: [],
      decisionOptions: [],
    };
  }

  /**
   * On-demand Master Supervisor health & status audit of an entire Swarm.
   */
  public async auditSwarmStatus(
    swarm: Swarm,
    hooks?: {
      onSessionId?: (id: string) => void;
      onAnsiStream?: (slotKey: string, chunk: string) => void;
    }
  ): Promise<MasterJudgment> {
    const masterProvider: ProviderId = swarm.masterProvider || 'agy';
    const recentMsgs = swarm.messages
      .slice(-8)
      .map((m) => `[${m.author}]: ${m.text.slice(0, 600)}`)
      .join('\n\n');

    const roster = swarm.members
      .map((m, i) => `Stage ${i + 1}: ${m.label} (${m.role}) | status=${m.status} | activity=${m.activity}`)
      .join('\n');

    const prompt = [
      `You are Rodeo, inspecting the health and progress of this swarm.`,
      `Swarm: ${swarm.title}`,
      `Objective: ${swarm.objective}`,
      `Current Swarm Status: ${swarm.status}`,
      `Members:\n${roster}`,
      `Recent Swarm Board Messages:\n${recentMsgs}`,
      `Output strictly a JSON object (no markdown fences):`,
      `{`,
      `  "verdict": "proceed" | "escalate_auth" | "escalate_decision" | "complete",`,
      `  "headline": "1-sentence assessment of where the swarm stands right now",`,
      `  "handoffOrGuidance": "Concrete next action or summary of blockers/progress",`,
      `  "authCommands": ["any CLI login commands needed if blocked on auth, else []"],`,
      `  "decisionOptions": ["2-3 suggested actions/decisions for the human coordinator"]`,
      `}`,
    ].join('\n\n');

    const res = await runHeadlessAgentTurn({
      targetId: swarm.id,
      slotKey: `${swarm.id}:master`,
      roleLabel: 'Rodeo audit',
      provider: masterProvider,
      settings: this.agents?.()[masterProvider],
      cwd: swarm.worktreePath,
      prompt,
      nativeSessionId: swarm.masterSessionId,
      autonomyMode: 'autonomous',
      onSessionId: hooks?.onSessionId,
      onAnsiStream: hooks?.onAnsiStream,
    });

    const match = res.text.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        return {
          verdict: parsed.verdict || 'proceed',
          headline: String(parsed.headline || 'Rodeo checked the swarm status'),
          handoffOrGuidance: String(parsed.handoffOrGuidance || res.text),
          authCommands: Array.isArray(parsed.authCommands) ? parsed.authCommands.map(String) : [],
          decisionOptions: Array.isArray(parsed.decisionOptions)
            ? parsed.decisionOptions.map(String)
            : [],
          masterSessionId: res.nativeSessionId || swarm.masterSessionId,
        };
      } catch {
        // fallback
      }
    }

    return {
      verdict: 'proceed',
      headline: 'Rodeo finished the audit',
      handoffOrGuidance: res.text.slice(0, 800),
      authCommands: detectAuthCommandsFromText(res.text),
      decisionOptions: [],
      masterSessionId: res.nativeSessionId || swarm.masterSessionId,
    };
  }

  /**
   * Handles direct natural-language conversation from the human to the Swarm Supervisor!
   * Decides what to reply to the user AND which worker stages to dispatch, add, skip, or stop.
   */
  public async handleUserMessageToSupervisor(
    swarm: Swarm,
    userInstruction: string,
    hooks?: {
      imagePaths?: string[];
      onSessionId?: (id: string) => void;
      onAnsiStream?: (slotKey: string, chunk: string) => void;
    }
  ): Promise<SupervisorCoordinatorPlan> {
    const masterProvider: ProviderId = swarm.masterProvider || 'agy';
    const roster = swarm.members
      .map(
        (m, i) =>
          `Index ${i} (Stage ${i + 1}): provider=${m.provider}, label=${m.label}, role="${m.role}", status=${m.status}, activity="${m.activity}"`
      )
      .join('\n');

    const recentMsgs = swarm.messages
      .slice(-10)
      .map((m) => `[${m.author}]: ${m.text.slice(0, 650)}`)
      .join('\n\n');

    const prompt = [
      `You are Rodeo, coordinating the agents in this swarm. The human user is talking directly to YOU to steer the swarm.`,
      `Swarm Title: ${swarm.title}`,
      `Swarm Objective: ${swarm.objective}`,
      `Current Swarm Status: ${swarm.status} (pausedMemberIndex=${swarm.pausedMemberIndex ?? 'none'})`,
      `Current Worker Roster:\n${roster}`,
      `Recent Swarm Board History:\n${recentMsgs}`,
      `Human User's Message to You:\n"${userInstruction}"`,
      `Decide how to respond to the user and what orchestration action to take. Output strictly ONE JSON object (no markdown fences) with this exact shape:`,
      `{`,
      `  "replyToUser": "Your direct, concise response to the user explaining what you are doing (or answering their question).",`,
      `  "action": "reply_only" | "run_pipeline_from" | "run_specific_members" | "add_member_and_run" | "stop_all" | "close_swarm",`,
      `  "startIndex": 0,`,
      `  "memberIndices": [0],`,
      `  "directiveForWorkers": "Clear, specific instructions to pass to the worker(s) incorporating the user's steer (e.g. 'Skip Databricks profiles X and Y and proceed with verified sources').",`,
      `  "resolveOpenEscalations": true,`,
      `  "newMember": { "provider": "codex" | "claude" | "agy", "role": "Role Title", "instruction": "Role brief" }`,
      `}`,
      `Action Selection Rules:`,
      `- Use "reply_only" if the user is just asking you a status/summary question and does NOT want workers to run right now.`,
      `- Use "run_pipeline_from" (setting "startIndex" to 0..N-1) if the user wants to continue/resume/re-run from a stage through the rest of the pipeline (e.g., "skip those 2 profiles and continue", "I logged in, go ahead", "restart from stage 2").`,
      `- Use "run_specific_members" (setting "memberIndices", e.g. [0] or [1, 2]) if the user wants ONLY specific worker(s) to do a targeted task without running the entire pipeline.`,
      `- Use "add_member_and_run" (populating "newMember") if the user asks to bring in an extra worker/agent for a new subtask.`,
      `- Use "stop_all" if the user asks to stop/cancel/pause everything.`,
      `- Use "close_swarm" if the user asks to close, archive, dismiss, or kill this swarm completely.`,
      `- Set "resolveOpenEscalations": true whenever the user's message unblocks or overrides a previous auth/decision pause.`,
    ].join('\n\n');

    const res = await runHeadlessAgentTurn({
      targetId: swarm.id,
      slotKey: `${swarm.id}:master`,
      roleLabel: 'Rodeo',
      provider: masterProvider,
      settings: this.agents?.()[masterProvider],
      cwd: swarm.worktreePath,
      prompt,
      imagePaths: hooks?.imagePaths,
      nativeSessionId: swarm.masterSessionId,
      autonomyMode: 'autonomous',
      onSessionId: hooks?.onSessionId,
      onAnsiStream: hooks?.onAnsiStream,
    });

    const match = res.text.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        return {
          replyToUser: String(parsed.replyToUser || 'Understood — updating swarm execution.'),
          action: parsed.action || 'reply_only',
          startIndex: typeof parsed.startIndex === 'number' ? parsed.startIndex : undefined,
          memberIndices: Array.isArray(parsed.memberIndices)
            ? parsed.memberIndices.map(Number).filter((n: number) => !Number.isNaN(n))
            : undefined,
          directiveForWorkers: parsed.directiveForWorkers
            ? String(parsed.directiveForWorkers)
            : userInstruction,
          resolveOpenEscalations: Boolean(parsed.resolveOpenEscalations),
          newMember:
            parsed.newMember && parsed.newMember.provider && parsed.newMember.role
              ? {
                  provider: parsed.newMember.provider as ProviderId,
                  role: String(parsed.newMember.role),
                  instruction: String(parsed.newMember.instruction || userInstruction),
                }
              : undefined,
          masterSessionId: res.nativeSessionId || swarm.masterSessionId,
        };
      } catch {
        // fallback below
      }
    }

    return {
      replyToUser: res.text.trim() || 'Received instruction.',
      action: 'reply_only',
      masterSessionId: res.nativeSessionId || swarm.masterSessionId,
    };
  }
}
