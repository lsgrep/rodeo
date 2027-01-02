import { githubTicket } from '../services/tickets.js';
import { WorktreeCleanup } from '../services/worktreeCleanup.js';
import { prepareWorktree, type WorktreeEnvironment } from '../services/worktreeSetup.js';
import { captureOutputs } from '../services/fileSnapshots.js';
import { queueMemory } from '../services/memoryCapture.js';
import { withoutMemory } from '../services/memoryRecall.js';
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  agentName, isAcp, type RunProvider,
  buildPipelinePreset,
  maxPipelineStages,
  type AgentOptions,
  type LiveStepItem,
  type ApproachCard,
  type IntakeRouteSuggestion,
  type Pipeline,
  type PipelineCheckResult,
  type PipelineJudgment,
  type PipelineJudgmentScore,
  type PipelinePattern,
  type PipelinePlanPatch,
  type PipelineRecommendation,
  type PipelineStage,
  type PipelineTask,
  type PipelineTaskProvider,
  type ProviderId,
  type RunOrigin,
  type RunRecord,
  type ServerWsMessage,
} from '@rodeo/protocol';
import {
  cancelProcessesForTarget,
  registerTargetProcess,
  resolveCliBinary,
  runHeadlessAgentTurn,
} from '../adapters/cliRunner.js';
import { buildUnattendedAgentEnv, ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';
import type { RodeoDb } from '../db/database.js';
import type { GitService } from '../git/gitService.js';
import { withImagePaths } from '../services/launchImages.js';
import { previewAgent } from '../services/previewAgent.js';

const execFileAsync = promisify(execFile);

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};

const IGNORED_DIRS = new Set([
  '.git',
  '.rodeo',
  '.gemini',
  '.claude',
  'node_modules',
  'dist',
  'build',
  'target',
  'coverage',
  '.next',
  '.turbo',
  '__pycache__',
]);

export interface PipelineAgentTurnParams {
  workspace?: WorktreeEnvironment;
  targetId: string;
  messageId?: string;
  slotKey: string;
  roleLabel: string;
  provider: RunProvider;
  settings?: AgentOptions;
  cwd: string;
  prompt: string;
  imagePaths?: string[];
  readonlyMode?: boolean;
  timeoutMs?: number;
  onSessionId?: (nativeId: string) => void;
  onDelta?: (delta: string) => void;
  onTool?: (toolSummary: string) => void;
}

export interface PipelineAgentTurnResult {
  text: string;
  finalAnswer?: string;
  exitCode: number;
  interrupted?: boolean;
  nativeSessionId?: string;
  toolSummary?: string;
  steps?: LiveStepItem[];
}

export type PipelineTurnRunner = (
  params: PipelineAgentTurnParams
) => Promise<PipelineAgentTurnResult>;

export type PipelineCheckRunner = (
  cwd: string,
  command: string,
  baseCommit?: string,
  targetId?: string,
  workspace?: WorktreeEnvironment
) => Promise<PipelineCheckResult>;

export interface RepoTopologySnapshot {
  repoRoot: string;
  modules: string[];
  topFiles: string[];
  availableChecks: string[];
  recentCommits: string[];
}

function collectRepoTopologySnapshot(repoRoot: string, git: GitService): RepoTopologySnapshot {
  const modules: string[] = [];
  const topFiles: string[] = [];
  try {
    const entries = fs.readdirSync(repoRoot, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name)) continue;
      if (ent.isFile()) {
        topFiles.push(ent.name);
      } else if (ent.isDirectory()) {
        if (['packages', 'apps', 'services', 'crates', 'libs'].includes(ent.name)) {
          try {
            const children = fs.readdirSync(path.join(repoRoot, ent.name), { withFileTypes: true });
            for (const ch of children) {
              if (ch.isDirectory() && !ch.name.startsWith('.') && !IGNORED_DIRS.has(ch.name)) {
                modules.push(`${ent.name}/${ch.name}`);
              }
            }
          } catch {
            modules.push(ent.name);
          }
        } else {
          modules.push(ent.name);
        }
      }
    }
  } catch {
    // non-existent or unreadable directory
  }

  let recentCommits: string[] = [];
  if (git.isGitRepo(repoRoot)) {
    try {
      const log = execFileSync('git', ['log', '-n', '5', '--oneline'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (log) recentCommits = log.split('\n').slice(0, 5);
    } catch {
      // empty git history
    }
  }

  return {
    repoRoot,
    modules: modules.slice(0, 18),
    topFiles: topFiles.slice(0, 18),
    availableChecks: git.listAvailableChecks(repoRoot),
    recentCommits,
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]) as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(raw.slice(first, last + 1)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

function redactProviderIdentity(text: string): string {
  return text
    .replace(
      /\b(Claude Code|Claude|Anthropic|Sonnet|Opus|Haiku|OpenAI Codex|OpenAI|Codex|GPT-?[0-9a-z.-]*|Antigravity|AGY|Gemini|Google)\b/gi,
      'the agent'
    )
    .replace(/([a-zA-Z0-9_-]+-s\d+t\d+)-(claude|codex|agy)\b/gi, '$1-agent')
    .replace(/\/rodeo\/pipeline\/[^/\s"'`]+-(claude|codex|agy)\b/gi, '/rodeo/pipeline/candidate')
    .slice(-18000);
}

function stripStructuredMarkers(rawText: string): string {
  return rawText
    .replace(/\n*`?RODEO_JUDGE_JSON:`?\s*(?:```(?:json)?\s*)?\{[\s\S]*$/i, '')
    .replace(/\n*`?RODEO_APPROACH_JSON:`?\s*(?:```(?:json)?\s*)?\{[\s\S]*$/i, '')
    .trim();
}

function extractTaggedJson(
  rawText: string,
  tag: 'RODEO_APPROACH_JSON' | 'RODEO_JUDGE_JSON'
): Record<string, unknown> | null {
  const re = new RegExp(
    `${tag}:\\s*(?:\`\`\`(?:json)?\\s*)?(\\{[\\s\\S]*?\\})(?:\\s*\`\`\`|\\s*$|\\n\\n)`,
    'i'
  );
  const m = rawText.match(re);
  if (!m) return null;
  try {
    return JSON.parse(m[1]) as Record<string, unknown>;
  } catch {
    return extractJsonObject(m[1]);
  }
}

function splitRepairPreamble(rawText: string): { deliverableText: string; repairNote?: string } {
  const body = stripStructuredMarkers(rawText);
  const headingMatch = body.match(
    /^#{1,4}\s*(?:Check Failure Diagnosis[^\n]*|Auto-Repair[^\n]*)\n([\s\S]*?)(?=\n#{1,4}\s+\S)/i
  );
  if (headingMatch) {
    const rest = body.slice(headingMatch[0].length).trim();
    if (rest.length > 80) {
      const repairLine = headingMatch[1]
        .replace(/[#>*`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
      return { deliverableText: rest, repairNote: repairLine || 'Repaired worktree verification check.' };
    }
  }
  return { deliverableText: body };
}

function looksLikeCheckRepairOnlyText(text: string): boolean {
  const sample = stripStructuredMarkers(text).slice(0, 700);
  if (!sample) return false;
  const mentionsMissingDeps =
    /\b(node_modules|@types\/node|npm ci|package-lock\.json|type definition file|TS2688)\b/i.test(
      sample
    );
  const startsWithCheckFix =
    /^(?:`?npm run (?:typecheck|build|test)`?\s+(?:now\s+)?pass|#{1,4}\s*Check Failure|Cause:\s*The worktree had no|Hydrated missing worktree dependencies)/i.test(
      sample.trim()
    );
  return mentionsMissingDeps && (startsWithCheckFix || sample.length < 950);
}

function summarizeRepairTurn(repairText: string, failedCommands: string[]): string {
  const parsed = extractTaggedJson(repairText, 'RODEO_APPROACH_JSON');
  if (parsed) {
    const fix = parsed.fix || parsed.mechanism || parsed.summary;
    if (typeof fix === 'string' && fix.trim()) {
      return fix.trim().slice(0, 220);
    }
  }
  const firstLine = stripStructuredMarkers(repairText)
    .replace(/[#>*`]/g, '')
    .split(/\n+/)
    .map((l) => l.trim())
    .find((l) => l.length > 12);
  if (firstLine) return firstLine.slice(0, 220);
  return `Auto-repaired verification check${failedCommands.length > 1 ? 's' : ''} (${failedCommands.join(', ')})`;
}

function clipAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

export function parseApproachCard(rawText: string, changedFiles: string[]): ApproachCard {
  const { deliverableText } = splitRepairPreamble(rawText);
  const parsed = extractTaggedJson(rawText, 'RODEO_APPROACH_JSON');
  if (parsed && typeof parsed.summary === 'string' && parsed.summary.trim()) {
    const rawSummary = parsed.summary.trim();
    const cleanSummary = rawSummary.replace(
      /^Hydrated missing worktree dependencies[^.;]*?(?:alongside\s+|so[^.;]*?alongside\s+)/i,
      'Produced '
    );
    const rawMechanism = typeof parsed.mechanism === 'string' ? parsed.mechanism.trim() : '';
    const cleanMechanism = rawMechanism
      .replace(/^Installed lockfile-pinned workspace node_modules[^;.]*[;.]\s*/i, '')
      .trim();

    if (!looksLikeCheckRepairOnlyText(cleanSummary) || deliverableText.length < 120) {
      return {
        summary: clipAtWord(cleanSummary.charAt(0).toUpperCase() + cleanSummary.slice(1), 420),
        mechanism: clipAtWord(
          cleanMechanism || rawMechanism || 'See deliverable report and diff for details.',
          600
        ),
        tradeoffs: clipAtWord(
          String(parsed.tradeoffs || 'Balanced scope, tradeoffs, and verification.').trim(),
          500
        ),
        filesChanged: changedFiles.slice(0, 24),
      };
    }
  }

  const cleaned = deliverableText
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*`]/g, '')
    .trim();
  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 20);

  // If paragraph 0 is just "I wrote X at path...", prefer the substantive finding paragraph right after it
  let leadIdx = 0;
  if (
    paragraphs.length >= 2 &&
    /^I (?:wrote|created|added|updated|integrated)\b/i.test(paragraphs[0]) &&
    paragraphs[0].length < 280
  ) {
    leadIdx = 1;
  }

  return {
    summary: clipAtWord(
      paragraphs[leadIdx] || paragraphs[0] || cleaned.slice(0, 280) || 'Completed task run.',
      420
    ),
    mechanism: clipAtWord(
      paragraphs[leadIdx + 1] ||
      (leadIdx === 1 ? paragraphs[0] : undefined) ||
      (changedFiles.length > 0
        ? `Delivered ${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'}: ${changedFiles.slice(0, 5).join(', ')}`
        : 'Analyzed repository context and produced deliverable report.'),
      600
    ),
    tradeoffs: clipAtWord(
      paragraphs[leadIdx + 2] ||
      paragraphs.find((p, i) => i > leadIdx + 1 && /\b(limit|risk|tradeoff|caveat|assumption)\b/i.test(p)) ||
      'Inspect full deliverable report and diff for detailed tradeoffs and assumptions.',
      500
    ),
    filesChanged: changedFiles.slice(0, 24),
  };
}

function matchesAllowedPath(filePath: string, patterns: string[]): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return patterns.some((raw) => {
    const p = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p) return true;
    if (p.endsWith('/**')) {
      const prefix = p.slice(0, -3);
      return normalized === prefix || normalized.startsWith(prefix + '/');
    }
    if (p.endsWith('/*')) {
      const prefix = p.slice(0, -2);
      return normalized.startsWith(prefix + '/') && !normalized.slice(prefix.length + 1).includes('/');
    }
    if (p.endsWith('/')) {
      return normalized.startsWith(p);
    }
    return normalized === p || normalized.startsWith(p + '/');
  });
}

function sanitizeStages(
  rawStages: unknown[],
  idPrefix: string,
  fallbackProviders: ProviderId[],
  stageLimit = 6
): PipelineStage[] {
  const validProviders = new Set(['claude', 'codex', 'agy', 'deferred']);
  const validKinds = new Set(['work', 'verify', 'judge', 'integrate', 'synthesize']);
  const validWs = new Set([
    'readonly',
    'isolated_worktrees',
    'shared_worktree',
    'integration_worktree',
  ]);
  const validVis = new Set(['blinded', 'upstream', 'blinded_anonymized']);
  const validGates = new Set(['auto', 'pause_before', 'pause_after']);
  const pool: ProviderId[] =
    fallbackProviders.length > 0 ? fallbackProviders : ['claude', 'codex', 'agy'];

  return rawStages.slice(0, stageLimit).map((rawStage: any, sIdx) => {
    const stageId =
      typeof rawStage?.id === 'string' && rawStage.id.trim()
        ? rawStage.id.trim()
        : `${idPrefix}-s${sIdx + 1}-${crypto.randomUUID().slice(0, 4)}`;
    const kind = validKinds.has(rawStage?.kind) ? rawStage.kind : 'work';
    const workspacePolicy = validWs.has(rawStage?.workspacePolicy)
      ? rawStage.workspacePolicy
      : kind === 'judge'
        ? 'readonly'
        : kind === 'integrate' || kind === 'synthesize'
          ? 'integration_worktree'
          : 'isolated_worktrees';
    const visibility = validVis.has(rawStage?.visibility)
      ? rawStage.visibility
      : kind === 'judge'
        ? 'blinded_anonymized'
        : sIdx === 0
          ? 'blinded'
          : 'upstream';
    const rawTasks =
      Array.isArray(rawStage?.tasks) && rawStage.tasks.length > 0 ? rawStage.tasks.slice(0, 6) : [{}];

    const tasks: PipelineTask[] = rawTasks.map((rawTask: any, tIdx: number) => {
      const prov = (validProviders.has(rawTask?.provider) || isAcp(rawTask?.provider))
        ? (rawTask.provider as PipelineTaskProvider)
        : kind === 'judge'
          ? 'deferred'
          : pool[tIdx % pool.length];
      return {
        id:
          typeof rawTask?.id === 'string' && rawTask.id.trim()
            ? rawTask.id.trim()
            : `${stageId}-t${tIdx + 1}`,
        label:
          typeof rawTask?.label === 'string' && rawTask.label.trim()
            ? rawTask.label.trim()
            : prov === 'deferred'
              ? 'Judge (Choose After Prior Stage)'
              : `${agentName(prov)} Task`,
        provider: prov,
        agentOptions: rawTask?.agentOptions,
        instruction:
          typeof rawTask?.instruction === 'string' && rawTask.instruction.trim()
            ? rawTask.instruction.trim()
            : 'Execute assigned stage deliverable.',
        allowedPaths: Array.isArray(rawTask?.allowedPaths)
          ? rawTask.allowedPaths.filter((x: unknown): x is string => typeof x === 'string' && !!x.trim())
          : undefined,
        inputTaskIds: Array.isArray(rawTask?.inputTaskIds)
          ? rawTask.inputTaskIds.filter((x: unknown): x is string => typeof x === 'string' && !!x.trim())
          : undefined,
        status: 'draft',
      };
    });

    const rawGate = validGates.has(rawStage?.gate) ? rawStage.gate : 'auto';
    const gate =
      tasks.some((t) => t.provider === 'deferred') && rawGate === 'auto'
        ? 'pause_before'
        : rawGate;

    return {
      id: stageId,
      title:
        typeof rawStage?.title === 'string' && rawStage.title.trim()
          ? rawStage.title.trim()
          : `${sIdx + 1}. Stage ${sIdx + 1}`,
      kind,
      workspacePolicy,
      visibility,
      gate,
      continueRule:
        rawStage?.continueRule === 'min_two_settled' || (kind === 'work' && tasks.length >= 2 && visibility === 'blinded')
          ? 'min_two_settled'
          : 'all_succeeded',
      dynamicExpand: Boolean(rawStage?.dynamicExpand),
      dynamicPolicy:
        rawStage?.dynamicPolicy === 'auto_run' ? 'auto_run' : rawStage?.dynamicExpand ? 'pause_for_approval' : undefined,
      autoRepairOnCheckFail:
        typeof rawStage?.autoRepairOnCheckFail === 'boolean'
          ? rawStage.autoRepairOnCheckFail
          : workspacePolicy !== 'readonly',
      branchFromUpstream: Boolean(rawStage?.branchFromUpstream),
      status: 'pending',
      tasks,
    };
  });
}

async function defaultCheckRunner(
  cwd: string,
  command: string,
  baseCommit?: string,
  targetId?: string,
  workspace?: WorktreeEnvironment
): Promise<PipelineCheckResult> {
  const start = Date.now();
  const trimmed = command.trim();
  if (trimmed === 'git diff --check') {
    try {
      const args = ['diff', '--no-ext-diff', '--no-textconv', '--check'];
      if (baseCommit) args.push(baseCommit);
      args.push('--');
      const { stdout, stderr } = await execFileAsync('git', args, { cwd, timeout: 60_000 });
      return {
        command: trimmed,
        status: 'pass',
        exitCode: 0,
        durationMs: Date.now() - start,
        output: (stdout || stderr || 'No whitespace or conflict marker issues.').trim().slice(-3000),
      };
    } catch (err: any) {
      return {
        command: trimmed,
        status: typeof err?.code === 'number' ? 'fail' : 'unknown',
        exitCode: typeof err?.code === 'number' ? err.code : 1,
        durationMs: Date.now() - start,
        output: String(err?.stdout || err?.stderr || err?.message || 'git diff --check failed')
          .trim()
          .slice(-3000),
      };
    }
  }

  const npmMatch = /^(npm|pnpm|yarn|bun)\s+run\s+([a-zA-Z0-9_.:-]+)$/.exec(trimmed);
  const makeMatch = /^make\s+([a-zA-Z0-9_.-]+)$/.exec(trimmed);
  if (!npmMatch && !makeMatch) {
    return {
      command: trimmed,
      status: 'unknown',
      exitCode: null,
      durationMs: 0,
      output: 'Skipped unrecognized check command format.',
    };
  }
  const bin = npmMatch ? npmMatch[1] : 'make';
  const args = npmMatch ? ['run', npmMatch[2]] : [makeMatch![1]];
  const manifestFile = npmMatch ? 'package.json' : 'Makefile';
  if (baseCommit) {
    try {
      await execFileAsync('git', ['diff', '--quiet', baseCommit, '--', manifestFile], { cwd, timeout: 15_000 });
    } catch {
      return {
        command: trimmed,
        status: 'unknown',
        exitCode: null,
        durationMs: Date.now() - start,
        output: `Refused host check execution because ${manifestFile} was modified relative to baseline ${baseCommit.slice(0, 8)}.`,
      };
    }
  }

  return new Promise<PipelineCheckResult>((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildUnattendedAgentEnv({ CI: '1', FORCE_COLOR: '0' }, workspace?.env),
    });
    const unregister = targetId ? registerTargetProcess(targetId, child) : undefined;
    let log = '';
    let timedOut = false;
    const append = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-12000);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try { child.kill(sig); } catch { /* already exited */ }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), 3000).unref();
    }, 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      unregister?.();
      resolve({
        command: trimmed,
        status: 'unknown',
        exitCode: null,
        durationMs: Date.now() - start,
        output: `Could not start ${bin}: ${err.message}`,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      unregister?.();
      resolve({
        command: trimmed,
        status: timedOut ? 'fail' : code === 0 ? 'pass' : 'fail',
        exitCode: code,
        durationMs: Date.now() - start,
        output: (timedOut ? 'Timed out after 120s.\n' : '') + log.trim().slice(-3500),
      });
    });
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class PipelineOrchestrator {
  onPipelineRunning?: (id: string, pipeline: Pipeline | null) => void;
  onPipelineSettled?: () => void;
  public readonly cleanup: WorktreeCleanup;
  private cancelledPipelines = new Set<string>();
  private activePipelines = new Set<string>();
  private turnRunner: PipelineTurnRunner;
  private checkRunner: PipelineCheckRunner;
  private hasCustomTurnRunner: boolean;

  constructor(
    private db: RodeoDb,
    private git: GitService,
    private broadcast: (msg: ServerWsMessage) => void,
    opts?: {
      onReleaseSlotPty?: (slotKey: string) => Promise<void> | void;
      onEmitSlotAnsi?: (slotKey: string, ansiChunk: string) => void;
      turnRunner?: PipelineTurnRunner;
      checkRunner?: PipelineCheckRunner;
      busyWorktree?: (dir: string, session: string) => boolean;
    }
  ) {
    this.cleanup = new WorktreeCleanup(db, git, (dir, session, pipeline) =>
      Boolean((pipeline && this.isRunning(pipeline)) || opts?.busyWorktree?.(dir, session)));
    this.hasCustomTurnRunner = Boolean(opts?.turnRunner);
    this.checkRunner = opts?.checkRunner ?? defaultCheckRunner;
    this.turnRunner =
      opts?.turnRunner ??
      (async (params) => {
        const provider = params.provider;
        if (!isAcp(provider)) await opts?.onReleaseSlotPty?.(params.slotKey);
        const defaults = isAcp(provider) ? undefined : this.db.versions.agents()[provider];
        return runHeadlessAgentTurn({
          targetId: params.targetId,
          messageId: params.messageId,
          slotKey: params.slotKey,
          roleLabel: params.roleLabel,
          settings: defaults && {
            model: params.settings?.model || defaults.model,
            effort: params.settings?.effort || defaults.effort,
          },
          acp: isAcp(provider)
            ? this.db.acp.turn(provider, params.targetId, params.cwd, this.broadcast, false, params.readonlyMode)
            : undefined,
          provider,
          cwd: params.cwd,
          workspace: params.workspace,
          prompt: withImagePaths(params.prompt, params.imagePaths),
          imagePaths: params.imagePaths,
          autonomyMode: 'autonomous',
          onSessionId: params.onSessionId,
          onAnsiStream: (slotKey, chunk) => {
            if (opts?.onEmitSlotAnsi) opts.onEmitSlotAnsi(slotKey, chunk);
            else this.broadcast({ type: 'pty.output', ptyKey: slotKey, data: chunk });
          },
          onDelta: params.onDelta,
          onTool: params.onTool,
          onProgress: (progress) => {
            this.broadcast({ type: 'session.progress', progress });
          },
        });
      });
  }

  public isRunning(pipelineId: string): boolean {
    return this.activePipelines.has(pipelineId);
  }

  private installedProviders(): ProviderId[] {
    if (this.hasCustomTurnRunner) return ['claude', 'codex', 'agy'];
    const found = (['claude', 'codex', 'agy'] as ProviderId[]).filter((p) =>
      Boolean(resolveCliBinary(p))
    );
    return found.length > 0 ? found : ['claude', 'codex', 'agy'];
  }

  private pickPlannerProvider(preferred?: ProviderId): ProviderId | null {
    if (this.hasCustomTurnRunner) return preferred || this.db.versions.agents().provider;
    const candidates: ProviderId[] = [
      ...(preferred ? [preferred] : []),
      this.db.versions.agents().provider,
      'claude',
      'codex',
      'agy',
    ];
    for (const c of candidates) {
      if (resolveCliBinary(c)) return c;
    }
    return null;
  }

  /**
   * Executes a pure read-only JSON planning turn without persisting CLI sessions on disk
   * or leaking internal architect prompts into `LocalSessionDiscovery` / `Runs`.
   */
  private async runPlannerJsonTurn(params: {
    targetId: string;
    roleLabel: string;
    provider: ProviderId;
    cwd: string;
    prompt: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown> | null> {
    const timeout = params.timeoutMs ?? 35_000;
    if (this.hasCustomTurnRunner) {
      const res = await withTimeout(
        this.turnRunner({
          targetId: params.targetId,
          slotKey: params.targetId,
          roleLabel: params.roleLabel,
          provider: params.provider,
          cwd: params.cwd,
          prompt: params.prompt,
          readonlyMode: true,
          timeoutMs: timeout,
        }),
        timeout,
        params.roleLabel
      );
      return extractJsonObject(res.finalAnswer || res.text);
    }

    const currentAgents = this.db.versions.agents();
    const providerOptions = currentAgents[params.provider];
    const agentSettings = {
      ...currentAgents,
      provider: params.provider,
      [params.provider]: {
        model: providerOptions.model,
        effort: providerOptions.effort || 'low',
      },
    };
    const raw = await withTimeout(
      previewAgent(agentSettings).complete(params.prompt),
      timeout,
      params.roleLabel
    );
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    if (typeof raw === 'string') {
      return extractJsonObject(raw);
    }
    return null;
  }

  /**
   * Analyzes any raw author description and decides whether Rodeo should run it as a
   * direct Solo job OR propose a bespoke, dynamic multi-stage Pipeline behind an Approval Gate.
   */
  public async intakeRequest(params: {
    projectId?: string;
    githubIssue?: Pipeline['githubIssue'];
    ticket?: Pipeline['ticket'];
    goalId?: string;
    problemId?: string;
    title?: string;
    objective: string;
    repoPath: string;
    preferredProvider?: ProviderId;
    useWorktreePreference?: boolean;
    forceRoute?: 'solo' | 'pipeline';
    imagePaths?: string[];
    origin?: RunOrigin;
  }): Promise<
    | {
        route: 'solo';
        provider: ProviderId;
        useWorktree: boolean;
        title: string;
        reasoning: string;
      }
    | {
        route: 'pipeline';
        pipeline: Pipeline;
        run: RunRecord;
      }
  > {
    const resolvedRepo = this.git.isGitRepo(params.repoPath)
      ? this.git.getRepoRoot(params.repoPath)
      : path.resolve(params.repoPath);
    const explicitProviderSelected = Boolean(params.preferredProvider);
    const defaultProvider = params.preferredProvider || this.db.versions.agents().provider;
    const installed = this.installedProviders();

    if (params.forceRoute === 'solo') {
      return {
        route: 'solo',
        provider: defaultProvider,
        useWorktree: params.useWorktreePreference ?? true,
        title: params.title?.trim() || withoutMemory(params.objective).trim().slice(0, 72),
        reasoning: 'Direct Solo execution requested.',
      };
    }

    const repoSnap = collectRepoTopologySnapshot(resolvedRepo, this.git);
    const plannerProvider = this.pickPlannerProvider(params.preferredProvider);
    let aiSuggestion: IntakeRouteSuggestion | null = null;

    if (plannerProvider) {
      aiSuggestion = await this.invokeDynamicIntakeArchitect({
        objective: params.objective,
        repoSnap,
        installedProviders: installed,
        defaultProvider,
        plannerProvider,
        explicitProviderSelected,
        hasAttachments: Boolean(params.imagePaths?.length),
        forcePipeline: params.forceRoute === 'pipeline',
      }).catch(() => null);
    }

    // In auto mode, trust the AI Architect's semantic judgment — and if no planner CLI responded,
    // default safely to Solo rather than guessing with brittle keyword heuristics.
    if (params.forceRoute !== 'pipeline' && (!aiSuggestion || aiSuggestion.route === 'solo')) {
      return {
        route: 'solo',
        provider: defaultProvider,
        useWorktree: params.useWorktreePreference ?? true,
        title: params.title?.trim() || aiSuggestion?.title || withoutMemory(params.objective).trim().slice(0, 72),
        reasoning:
          aiSuggestion?.reasoning ||
          `Single-agent execution with ${agentName(defaultProvider)}.`,
      };
    }

    // Build dynamic Pipeline draft (ALWAYS gated behind status: 'draft' + Inbox Approval Gate!)
    const { pipeline, run } = this.createDraft({
      projectId: params.projectId,
      githubIssue: params.githubIssue,
      ticket: params.ticket,
      goalId: params.goalId,
      problemId: params.problemId,
      title: params.title || aiSuggestion?.title,
      objective: params.objective,
      repoPath: resolvedRepo,
      pattern: aiSuggestion?.pipeline?.pattern ?? 'compare',
      strategySummary: aiSuggestion?.pipeline?.strategySummary,
      rationale: aiSuggestion?.reasoning,
      plannerSource: aiSuggestion?.pipeline ? 'ai' : 'heuristic',
      stages: aiSuggestion?.pipeline?.stages,
      contenders: aiSuggestion?.pipeline ? undefined : installed,
      workspacePolicy: aiSuggestion?.pipeline
        ? undefined
        : params.useWorktreePreference === false
          ? 'readonly'
          : 'isolated_worktrees',
      criteria: aiSuggestion?.pipeline?.criteria,
      checkCommands: aiSuggestion?.pipeline?.checkCommands,
      imagePaths: params.imagePaths,
      origin: params.origin,
    });

    return { route: 'pipeline', pipeline, run };
  }

  private async invokeDynamicIntakeArchitect(params: {
    objective: string;
    repoSnap: RepoTopologySnapshot;
    installedProviders: ProviderId[];
    defaultProvider: ProviderId;
    plannerProvider: ProviderId;
    explicitProviderSelected?: boolean;
    hasAttachments?: boolean;
    forcePipeline: boolean;
  }): Promise<IntakeRouteSuggestion | null> {
    const {
      objective,
      repoSnap,
      installedProviders,
      defaultProvider,
      plannerProvider,
      explicitProviderSelected,
      hasAttachments,
      forcePipeline,
    } = params;

    const prompt = [
      `You are Rodeo's Execution Architect. Do NOT run any shell tools, file reads, or edits — analyze the author's intent semantically (in whatever human language they wrote) using the repository snapshot below, and respond immediately with ONE JSON object.`,
      `Decide whether this request is best executed as a focused single-agent "solo" run OR a multi-agent/multi-stage "pipeline" (which pauses at Rodeo's Approval Gate before execution).`,
      forcePipeline
        ? `NOTE: The author explicitly opened the multi-agent Pipeline designer — set "route" to "pipeline" and design the sharpest stage topology for their objective.`
        : [
            `FIRST-PRINCIPLES ROUTING JUDGMENT (reason about actual intent — NEVER match keywords mechanically):`,
            `1. Intent vs. Subject Matter: Distinguish HOW the author wants work executed from WHAT feature they are discussing. Mentioning domain terms like "pipeline", "arena", "judge", "workflow", or "agents" because the task edits Rodeo's own pipeline UI, a CI/data pipeline, or documentation is a normal single-owner task -> choose "solo".`,
            explicitProviderSelected
              ? `2. Explicit Agent Chosen: The author explicitly selected "${defaultProvider}" in the UI picker${hasAttachments ? ' (with attached screenshot/context)' : ''}. Strongly prefer "route": "solo" with "${defaultProvider}" unless the author's message itself asks to run/compare multiple agents or coordinate multi-stage parallel work.`
              : `2. Default Preference for "solo": Choose "solo" whenever one capable agent with unified context in a single workspace is faster and cleaner — UI/UX improvements, single-feature additions, bugfixes, refactors, code reviews, or direct questions.`,
            `3. When to Choose "pipeline": Choose "pipeline" ONLY when multi-agent orchestration genuinely improves the outcome: (a) the author asks (in any language) for multiple agents/models, independent evaluations/perspectives, a comparison/bake-off, or a judge/synthesis; (b) open-ended strategic, product, or architectural decisions with high uncertainty where comparing independent approaches adds real signal; or (c) a genuinely broad multi-subsystem buildout where staging discovery/interface-freeze -> parallel isolated worktrees across distinct modules (${repoSnap.modules.join(', ') || 'subsystems'}) -> integration materially outperforms one agent.`,
          ].join('\n'),
      `INSTALLED AGENTS: ${JSON.stringify(installedProviders)} (default: "${defaultProvider}"). Strengths: "claude" excels at architecture, synthesis, & UI/UX; "codex" excels at surgical backend/systems code, algorithms, & verification; "agy" (Antigravity) excels at cross-cutting research, UI/product reasoning, testing, & impartial auditing. "deferred" is valid ONLY on a "judge" stage task when the human should pick who judges after seeing Stage 1 outputs.`,
      `REPOSITORY SNAPSHOT (${path.basename(repoSnap.repoRoot)}):`,
      `- Workspace modules / directories: ${JSON.stringify(repoSnap.modules)}`,
      `- Top-level files: ${JSON.stringify(repoSnap.topFiles)}`,
      `- Available deterministic check commands: ${JSON.stringify(repoSnap.availableChecks)}`,
      `- Recent commits: ${JSON.stringify(repoSnap.recentCommits)}`,
      `DYNAMIC PIPELINE TOPOLOGY PRINCIPLES (apply when route === "pipeline"):`,
      `- A pipeline has 1..5 ordered stages; tasks inside a stage run CONCURRENTLY.`,
      `- stage.kind: "work" | "judge" | "integrate" | "synthesize" | "verify"`,
      `- stage.workspacePolicy: "readonly" (evaluations, strategy, brainstorming, design comparisons, audits — 0 worktree clones) | "isolated_worktrees" (1 git worktree per parallel coding task) | "integration_worktree" (clean merge worktree) | "shared_worktree"`,
      `- Match workspacePolicy to task nature semantically: if the request asks to evaluate, brainstorm, analyze strategy/monetization/architecture, or audit WITHOUT writing code, use pattern "compare" and Stage 1 workspacePolicy "readonly" with independent contenders answering the question, followed by a "judge" or "synthesize" stage ("readonly"). Never invent fake code-module splits for non-coding questions.`,
      `- Language: Write "title", "reasoning", "strategySummary", "criteria", and stage titles/instructions in the SAME human language as the author's request.`,
      `- stage.visibility: "blinded" (contenders cannot see siblings) | "upstream" (receives prior stage outputs/diffs) | "blinded_anonymized" (shuffles upstream contenders as Candidate A/B/C for impartial Judge)`,
      `- stage.gate: "auto" | "pause_before" | "pause_after"`,
      `- stage.dynamicExpand: set true on a discovery/contract Stage 1 when Rodeo should dynamically rewrite/expand downstream parallel tasks based on what Stage 1 discovers in the code!`,
      `- stage.branchFromUpstream: set true when parallel tasks in Stage K+1 should branch from Stage K's committed scaffold/types.`,
      `- task.allowedPaths: optional glob array (e.g. ["apps/server/**"]) when splitting disjoint subsystems.`,
      `AUTHOR REQUEST:\n"""\n${objective.trim()}\n"""`,
      `For "solo", return only route, title, and reasoning. The launch settings already determine the agent and workspace.`,
      `Output strictly ONE raw JSON object (no markdown commentary) with this schema:`,
      `{`,
      `  "route": "solo" | "pipeline",`,
      `  "title": "Concise 4-9 word mission title",`,
      `  "reasoning": "1-2 crisp sentences explaining WHY Rodeo recommends Solo or this specific Pipeline topology for this request",`,
      `  "pipeline": {`,
      `    "pattern": "dynamic" | "compare" | "split_integrate" | "sequential",`,
      `    "strategySummary": "Short flow badge, e.g. 'Claude + Codex Isolated Fix → Blinded AGY Judge' or 'Freeze Protocol → Parallel Server & Web → Integrate'",`,
      `    "criteria": ["Specific acceptance criterion 1", "Criterion 2", "Criterion 3"],`,
      `    "checkCommands": ["subset of available check commands"],`,
      `    "stages": [`,
      `      {`,
      `        "id": "s1",`,
      `        "title": "1. Specific Stage Title",`,
      `        "kind": "work"|"judge"|"integrate"|"synthesize",`,
      `        "workspacePolicy": "readonly"|"isolated_worktrees"|"integration_worktree"|"shared_worktree",`,
      `        "visibility": "blinded"|"upstream"|"blinded_anonymized",`,
      `        "gate": "auto"|"pause_before"|"pause_after",`,
      `        "dynamicExpand": boolean,`,
      `        "branchFromUpstream": boolean,`,
      `        "tasks": [`,
      `          { "id": "s1-t1", "label": "Specific Role Label", "provider": "claude"|"codex"|"agy"|"deferred", "instruction": "Concrete repo-specific directive", "allowedPaths": ["optional/glob/**"] }`,
      `        ]`,
      `      }`,
      `    ]`,
      `  }`,
      `}`,
    ].join('\n\n');

    const turnId = `intake-${crypto.randomUUID().slice(0, 8)}`;
    const parsed = await this.runPlannerJsonTurn({
      targetId: turnId,
      roleLabel: 'Rodeo Execution Architect',
      provider: plannerProvider,
      cwd: repoSnap.repoRoot,
      prompt,
      timeoutMs: 15_000,
    });
    if (!parsed) return null;

    const route = parsed.route === 'solo' && !forcePipeline ? 'solo' : 'pipeline';
    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 96)
        : withoutMemory(objective).trim().slice(0, 72);
    const reasoning =
      typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
        ? parsed.reasoning.trim().slice(0, 500)
        : 'Planned by Rodeo Execution Architect.';

    if (route === 'solo') return { route, title, reasoning };

    const rawPipe = (parsed.pipeline || {}) as Record<string, unknown>;
    if (!Array.isArray(rawPipe.stages) || rawPipe.stages.length === 0) {
      return null;
    }

    const stages = sanitizeStages(rawPipe.stages, 'stg', installedProviders);
    const allowedChecks = new Set(repoSnap.availableChecks);
    const checkCommands = Array.isArray(rawPipe.checkCommands)
      ? rawPipe.checkCommands.filter(
          (c): c is string => typeof c === 'string' && allowedChecks.has(c)
        )
      : undefined;
    const criteria =
      Array.isArray(rawPipe.criteria) && rawPipe.criteria.length > 0
        ? rawPipe.criteria
            .filter((c): c is string => typeof c === 'string' && !!c.trim())
            .slice(0, 8)
        : [
            'Directly satisfies the stated objective and handles edge cases.',
            'Passes repository verification checks cleanly without regressions.',
          ];

    const pattern: PipelinePattern =
      rawPipe.pattern === 'compare' ||
      rawPipe.pattern === 'split_integrate' ||
      rawPipe.pattern === 'sequential' ||
      rawPipe.pattern === 'custom' ||
      rawPipe.pattern === 'dynamic'
        ? rawPipe.pattern
        : 'dynamic';

    const strategySummary =
      typeof rawPipe.strategySummary === 'string' && rawPipe.strategySummary.trim()
        ? rawPipe.strategySummary.trim().slice(0, 140)
        : stages.map((s) => s.title.replace(/^\d+\.\s*/, '')).join(' → ');

    return {
      route: 'pipeline',
      title,
      reasoning,
      pipeline: {
        pattern,
        strategySummary,
        criteria,
        checkCommands,
        stages,
      },
    };
  }

  private syncRunRecord(
    pipeline: Pipeline,
    outcomeOverride?: string,
    launch?: Partial<Pick<RunRecord, 'origin' | 'originLabel' | 'routineId' | 'externalEventId'>>
  ): RunRecord {
    const existing = this.db.getRun(`run-${pipeline.id}`) || this.db.getRun(pipeline.id);
    const runStatus: RunRecord['status'] =
      pipeline.status === 'running'
        ? 'running'
        : pipeline.status === 'draft' ||
            pipeline.status === 'paused_at_gate' ||
            pipeline.status === 'awaiting_pick'
          ? 'awaiting_approval'
          : pipeline.status === 'completed'
            ? pipeline.promotedWorktreePath
              ? 'ready'
              : 'completed'
            : pipeline.status === 'error'
              ? 'error'
              : 'closed';

    const firstProvider: RunProvider =
      pipeline.stages
        .flatMap((s) => s.tasks)
        .map((t) => t.provider)
        .find((p): p is RunProvider => isAcp(p) || p === 'claude' || p === 'codex' || p === 'agy') ||
      this.db.versions.agents().provider;

    const promotedTask = pipeline.promotedTaskId
      ? pipeline.stages.flatMap((s) => s.tasks).find((t) => t.id === pipeline.promotedTaskId)
      : undefined;

    const defaultSummary =
      pipeline.status === 'draft'
        ? `Awaiting approval · ${pipeline.strategySummary || `${pipeline.stages.length}-stage pipeline`}`
        : pipeline.status === 'paused_at_gate'
          ? 'Paused at stage gate — review outputs or choose Judge to continue'
          : pipeline.status === 'awaiting_pick'
            ? 'Solutions & comparison ready — promote a winner or synthesize hybrid'
            : pipeline.status === 'completed'
              ? promotedTask
                ? `Promoted ${promotedTask.label}${promotedTask.diffStat ? ` (${promotedTask.diffStat})` : ''}`
                : 'Pipeline completed'
              : pipeline.status === 'running'
                ? 'Executing pipeline stage…'
                : 'Pipeline stopped';

    const record: RunRecord = {
      id: existing?.id || `run-${pipeline.id}`,
      projectId: pipeline.projectId,
      goalId: pipeline.goalId,
      routineId: existing?.routineId ?? launch?.routineId,
      externalEventId: existing?.externalEventId ?? launch?.externalEventId,
      sessionId: pipeline.id,
      sessionKind: 'pipeline',
      provider: firstProvider,
      origin: existing?.origin ?? launch?.origin ?? 'quick_launch',
      originLabel: existing?.originLabel ?? launch?.originLabel ?? 'Rodeo Pipeline',
      title: pipeline.title,
      instruction: pipeline.objective,
      status: runStatus,
      repoPath: pipeline.repoPath,
      worktreePath: pipeline.promotedWorktreePath || existing?.worktreePath,
      branchName: pipeline.promotedBranchName || pipeline.baseBranch,
      diffStat:
        promotedTask?.diffStat ||
        `${pipeline.stages.length} stages · ${pipeline.stages.reduce((n, s) => n + s.tasks.length, 0)} tasks`,
      outcomeSummary: outcomeOverride || defaultSummary,
      createdAt: existing?.createdAt || pipeline.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.db.upsertRun(record);
    if (pipeline.routineGateMode === 'worktree_inbox' && pipeline.status === 'completed' &&
        promotedTask?.status === 'completed' && record.routineId) {
      // Reconciliation can sync a completed run again after the owner has reviewed it.
      const id = `inb-${pipeline.id}-${promotedTask.id}`;
      if (!this.db.getInboxItem(id)) {
        const changed = !!promotedTask.worktreePath && !!promotedTask.approachCard?.filesChanged.length;
        this.db.createInboxItem({
          id,
          projectId: record.projectId,
          goalId: record.goalId,
          routineId: record.routineId,
          runId: record.id,
          sessionId: pipeline.id,
          kind: 'ci_fix_ready',
          categoryLabel: record.origin === 'routine_ci' ? 'GitHub CI Auto-Fix' : 'Routine review',
          title: `${record.title} (${record.diffStat})`,
          summary: promotedTask.approachCard?.summary || record.outcomeSummary,
          primaryAction: changed ? 'ship_commit_push' : 'acknowledge',
          primaryLabel: changed ? 'Commit & Push' : 'Acknowledge',
          repoPath: promotedTask.worktreePath ?? pipeline.repoPath,
        });
      }
    }
    if (pipeline.status === 'completed' && !pipeline.problemId && promotedTask?.status === 'completed'
      && promotedTask.resultExcerpt && !promotedTask.scopeViolations?.length
      && !promotedTask.checks?.some(check => check.status !== 'pass')
      && !this.cancelledPipelines.has(pipeline.id)) {
      queueMemory(this.db, record, promotedTask.resultExcerpt);
    }
    return record;
  }

  private saveResult(pipeline: Pipeline) {
    // A crash between these writes must not leave a completed routine without its review.
    this.db.db.exec('SAVEPOINT pipeline_result');
    try {
      this.db.upsertPipeline(pipeline);
      this.syncRunRecord(pipeline);
      this.db.db.exec('RELEASE pipeline_result');
    } catch (error) {
      this.db.db.exec('ROLLBACK TO pipeline_result; RELEASE pipeline_result');
      throw error;
    }
  }

  private ensureApprovalInboxGate(pipeline: Pipeline, runId: string, routineId?: string): string {
    if (pipeline.approvalInboxId) {
      const existing = this.db.getInboxItem(pipeline.approvalInboxId);
      if (existing && existing.status === 'open') return existing.id;
    }
    const summary = pipeline.planRationale || pipeline.strategySummary ||
      `${pipeline.stages.length} stages proposed by Rodeo — review topology & approve to launch.`;
    const item = this.db.createInboxItem({
      projectId: pipeline.projectId,
      goalId: pipeline.goalId,
      runId,
      routineId,
      sessionId: pipeline.id,
      kind: 'plan_approval',
      categoryLabel: 'Pipeline Approval Gate',
      title: `Approve Pipeline: ${pipeline.title}`,
      summary: pipeline.githubIssue
        ? `Approval will assign ${pipeline.githubIssue.reference} to you and mark it in progress on GitHub. ${summary}`
        : summary,
      primaryAction: 'resume_approve',
      primaryLabel: 'Approve & Launch',
      repoPath: pipeline.repoPath,
    });
    return item.id;
  }

  private resolveApprovalInboxGate(pipeline: Pipeline, resolution: 'resolved' | 'dismissed' = 'resolved') {
    if (pipeline.approvalInboxId) {
      try {
        this.db.resolveInboxItem(pipeline.approvalInboxId, resolution);
      } catch {
        // already resolved
      }
    }
    for (const item of this.db.listOpenInbox()) {
      if (item.sessionId === pipeline.id && item.kind === 'plan_approval') {
        this.db.resolveInboxItem(item.id, resolution);
      }
    }
  }

  /**
   * Interactive launches and plan-gated routines require approval before execution.
   * Other routines are dispatched by the scheduler under their saved gate policy.
   */
  public createDraft(params: {
    projectId?: string;
    githubIssue?: Pipeline['githubIssue'];
    ticket?: Pipeline['ticket'];
    goalId?: string;
    problemId?: string;
    title?: string;
    objective: string;
    repoPath: string;
    pattern?: PipelinePattern;
    strategySummary?: string;
    rationale?: string;
    plannerSource?: 'ai' | 'heuristic';
    stages?: PipelineStage[];
    contenders?: RunProvider[];
    workspacePolicy?: 'readonly' | 'isolated_worktrees';
    judgeProvider?: PipelineTaskProvider;
    criteria?: string[];
    checkCommands?: string[];
    imagePaths?: string[];
    origin?: RunOrigin;
    originLabel?: string;
    routineId?: string;
    routineGateMode?: Pipeline['routineGateMode'];
    externalEventId?: string;
  }): { pipeline: Pipeline; run: RunRecord } {
    const now = new Date().toISOString();
    const resolvedRepo = this.git.isGitRepo(params.repoPath)
      ? this.git.getRepoRoot(params.repoPath)
      : path.resolve(params.repoPath);
    const projectId = params.projectId || this.db.matchProjectForCwd(resolvedRepo);
    const baseBranch = this.git.getCurrentBranch(resolvedRepo);
    const repoSnap = collectRepoTopologySnapshot(resolvedRepo, this.git);
    const availableChecks = repoSnap.availableChecks;
    const installed = this.installedProviders();
    const id = `pipe-${crypto.randomUUID().slice(0, 8)}`;
    const pattern = params.pattern || 'compare';
    const wsPolicy = params.workspacePolicy || 'isolated_worktrees';
    const contenders =
      params.contenders && params.contenders.length >= 2 ? params.contenders : installed;
    const judgeProvider = params.judgeProvider ?? 'deferred';

    const request = withoutMemory(params.objective);
    const built = buildPipelinePreset({
      idPrefix: id,
      pattern,
      objective: request,
      repoModules: repoSnap.modules,
      criteria: params.criteria,
      contenders,
      workspacePolicy: wsPolicy,
      judgeProvider,
      wantsDynamicDiscoveryFirst: pattern === 'dynamic',
    });

    const stages =
      params.stages && params.stages.length > 0
        ? sanitizeStages(params.stages, id, installed, params.routineId ? maxPipelineStages : undefined)
        : built.stages;
    const criteria =
      params.criteria && params.criteria.length > 0 ? params.criteria : built.criteria;
    const strategySummary =
      params.strategySummary ||
      (params.stages && params.stages.length > 0
        ? stages.map((s) => s.title.replace(/^\d+\.\s*/, '')).join(' → ')
        : built.strategySummary);

    const anyWorktreeStage = stages.some((s) => s.workspacePolicy !== 'readonly');
    const defaultChecks =
      params.checkCommands ??
      (!anyWorktreeStage
        ? []
        : availableChecks.includes('npm run typecheck')
          ? ['git diff --check', 'npm run typecheck']
          : availableChecks.slice(0, 1));

    const title =
      params.title?.trim() ||
      request.replace(/\s+/g, ' ').trim().slice(0, 72) ||
      'Dynamic Pipeline';

    const needsApproval = !params.routineId ||
      (params.routineGateMode !== 'auto' && params.routineGateMode !== 'worktree_inbox');
    const pipeline: Pipeline = {
      id,
      projectId,
      githubIssue: params.githubIssue,
      ticket: params.ticket ?? githubTicket(params.githubIssue),
      goalId: params.goalId,
      problemId: params.problemId,
      routineGateMode: params.routineGateMode,
      title,
      objective: params.objective.trim(),
      criteria,
      checkCommands: defaultChecks,
      availableChecks,
      pattern,
      strategySummary,
      planRationale:
        params.rationale ||
        'Proposed multi-stage pipeline — review stages below and approve to launch.',
      plannerSource: params.plannerSource || 'heuristic',
      planRevision: 1,
      planHistory: [
        {
          revision: 1,
          note:
            params.plannerSource === 'ai'
              ? 'Rodeo Architect proposed dynamic pipeline'
              : 'Initial pipeline topology draft',
          createdAt: now,
          pattern,
          strategySummary,
          objective: params.objective.trim(),
          criteria: structuredClone(criteria),
          checkCommands: [...defaultChecks],
          stages: structuredClone(stages),
        },
      ],
      repoPath: resolvedRepo,
      baseBranch,
      status: needsApproval ? 'draft' : 'running',
      imagePaths: params.imagePaths,
      stages,
      createdAt: now,
      updatedAt: now,
    };

    this.db.upsertPipeline(pipeline);
    const run = this.syncRunRecord(pipeline, undefined, params);
    if (pipeline.ticket) {
      this.db.setRunTicket(run.id, pipeline.ticket);
      run.ticket = pipeline.ticket;
    }
    if (needsApproval) {
      pipeline.approvalInboxId = this.ensureApprovalInboxGate(pipeline, run.id, run.routineId);
      this.db.upsertPipeline(pipeline);
    }
    this.broadcast({ type: 'state.updated' });
    return { pipeline, run };
  }

  /**
   * Discards an unapproved draft Pipeline (e.g. when the user decides at the Approval Gate
   * to run the request as a single Solo session instead).
   */
  public discardDraft(pipelineId: string) {
    const existing = this.db.getPipeline(pipelineId);
    if (!existing) return;
    this.resolveApprovalInboxGate(existing, 'dismissed');
    this.db.deletePipeline(pipelineId);
    this.broadcast({ type: 'state.updated' });
  }

  public updatePlan(pipelineId: string, patch: PipelinePlanPatch): Pipeline {
    const existing = this.db.getPipeline(pipelineId);
    if (!existing) throw new Error('Pipeline not found.');
    if (this.activePipelines.has(pipelineId)) {
      throw new Error('Pause or wait for the active stage to settle before editing topology.');
    }

    const now = new Date().toISOString();
    let nextStages = existing.stages;
    if (patch.stages) {
      if (existing.status === 'draft') {
        nextStages = patch.stages;
      } else {
        const byId = new Map(patch.stages.map((s) => [s.id, s]));
        const preserved: PipelineStage[] = [];
        for (const s of existing.stages) {
          if (s.status === 'completed') {
            preserved.push(s);
          } else if (byId.has(s.id)) {
            preserved.push(byId.get(s.id)!);
          }
        }
        for (const s of patch.stages) {
          if (!preserved.some((p) => p.id === s.id)) {
            preserved.push(s);
          }
        }
        nextStages = preserved;
      }
    }

    const nextRevision = existing.planRevision + 1;
    const nextPattern = patch.pattern ?? existing.pattern;
    const nextObjective = patch.objective?.trim() || existing.objective;
    const nextCriteria = patch.criteria ?? existing.criteria;
    const nextChecks = patch.checkCommands ?? existing.checkCommands;
    const nextStrategy =
      patch.strategySummary ||
      nextStages.map((s) => s.title.replace(/^\d+\.\s*/, '')).join(' → ');

    const snapshot = {
      revision: nextRevision,
      note: patch.note?.trim() || 'Edited pipeline topology',
      createdAt: now,
      pattern: nextPattern,
      strategySummary: nextStrategy,
      objective: nextObjective,
      criteria: structuredClone(nextCriteria),
      checkCommands: [...nextChecks],
      stages: structuredClone(nextStages),
    };

    const updated: Pipeline = {
      ...existing,
      title: patch.title?.trim() || existing.title,
      objective: nextObjective,
      pattern: nextPattern,
      strategySummary: nextStrategy,
      criteria: nextCriteria,
      checkCommands: nextChecks,
      stages: nextStages,
      planRevision: nextRevision,
      planHistory: [...(existing.planHistory || []).slice(-14), snapshot],
      updatedAt: now,
    };

    this.db.upsertPipeline(updated);
    this.syncRunRecord(updated);
    this.broadcast({ type: 'state.updated' });
    return updated;
  }

  public restorePlanRevision(pipelineId: string, revision: number): Pipeline {
    const existing = this.db.getPipeline(pipelineId);
    if (!existing) throw new Error('Pipeline not found.');
    if (existing.status !== 'draft') {
      throw new Error('Full revision restore is only available before execution starts.');
    }
    const snap = existing.planHistory?.find((h) => h.revision === revision);
    if (!snap) throw new Error(`Revision ${revision} not found.`);
    return this.updatePlan(pipelineId, {
      pattern: snap.pattern,
      strategySummary: snap.strategySummary,
      objective: snap.objective,
      criteria: structuredClone(snap.criteria),
      checkCommands: [...snap.checkCommands],
      stages: structuredClone(snap.stages),
      note: `Restored revision ${revision}`,
    });
  }

  public async iteratePlanWithPrompt(
    pipelineId: string,
    feedback: string,
    plannerProvider?: ProviderId
  ): Promise<Pipeline> {
    const existing = this.db.getPipeline(pipelineId);
    if (!existing) throw new Error('Pipeline not found.');
    if (this.activePipelines.has(pipelineId)) {
      throw new Error('Wait for the active stage to finish before reshaping the topology.');
    }
    const baseRevision = existing.planRevision ?? 0;

    const provider: ProviderId =
      this.pickPlannerProvider(plannerProvider) || this.db.versions.agents().provider;
    const editableStages =
      existing.status === 'draft'
        ? existing.stages
        : existing.stages.filter((s) => s.status !== 'completed');

    const prompt = [
      `You are Rodeo's Dynamic Pipeline Architect. Do NOT edit any repository files or run mutating commands.`,
      `Reshape the Pipeline plan below according to the user's feedback.`,
      `Valid providers: "claude" | "codex" | "agy" | "deferred" ("deferred" is allowed on "judge" stage tasks when the user wants to choose the judge after earlier stages finish).`,
      `Valid stage kinds: "work" | "verify" | "judge" | "integrate" | "synthesize".`,
      `Valid workspacePolicy: "readonly" | "isolated_worktrees" | "shared_worktree" | "integration_worktree".`,
      `Valid visibility: "blinded" | "upstream" | "blinded_anonymized".`,
      `Valid gate: "auto" | "pause_before" | "pause_after".`,
      `Optional dynamic flags on a stage: "dynamicExpand": boolean (dynamically refines downstream tasks from this stage's findings), "branchFromUpstream": boolean, "autoRepairOnCheckFail": boolean.`,
      `Available repository check commands: ${JSON.stringify(existing.availableChecks || [])}`,
      `CURRENT PIPELINE TOPOLOGY:\n${JSON.stringify(
        {
          title: existing.title,
          pattern: existing.pattern,
          strategySummary: existing.strategySummary,
          objective: existing.objective,
          criteria: existing.criteria,
          checkCommands: existing.checkCommands,
          editableStages,
        },
        null,
        2
      )}`,
      `USER FEEDBACK TO APPLY:\n"""\n${feedback.trim()}\n"""`,
      `Return strictly ONE JSON object (no markdown commentary outside JSON) with keys:`,
      `{ "title": string, "pattern": "dynamic"|"compare"|"split_integrate"|"sequential"|"custom", "strategySummary": string, "objective": string, "rationale": string, "criteria": string[], "checkCommands": string[], "stages": PipelineStage[] }`,
    ].join('\n\n');

    const parsed = await this.runPlannerJsonTurn({
      targetId: `${pipelineId}:planner`,
      roleLabel: 'Pipeline Topology Planner',
      provider,
      cwd: existing.repoPath,
      prompt,
      timeoutMs: 45_000,
    });
    if (!parsed || !Array.isArray(parsed.stages) || parsed.stages.length === 0) {
      throw new Error('Planner did not return a valid pipeline topology. Try direct controls or rephrase.');
    }
    const currentAfterPlan = this.db.getPipeline(pipelineId);
    if (
      !currentAfterPlan ||
      (currentAfterPlan.planRevision ?? 0) !== baseRevision ||
      this.activePipelines.has(pipelineId)
    ) {
      throw Object.assign(
        new Error('The pipeline plan changed while the planner was running. Review the latest plan and try again.'),
        { statusCode: 409 }
      );
    }

    const sanitizedStages = sanitizeStages(
      parsed.stages,
      pipelineId,
      this.installedProviders()
    );
    const allowedChecks = new Set(existing.availableChecks || []);
    const nextChecks = Array.isArray(parsed.checkCommands)
      ? parsed.checkCommands.filter(
          (c): c is string => typeof c === 'string' && (allowedChecks.size === 0 || allowedChecks.has(c))
        )
      : existing.checkCommands;

    const updated = this.updatePlan(pipelineId, {
      title: typeof parsed.title === 'string' ? parsed.title : existing.title,
      pattern:
        parsed.pattern === 'dynamic' ||
        parsed.pattern === 'compare' ||
        parsed.pattern === 'split_integrate' ||
        parsed.pattern === 'sequential' ||
        parsed.pattern === 'custom'
          ? parsed.pattern
          : 'dynamic',
      strategySummary:
        typeof parsed.strategySummary === 'string' && parsed.strategySummary.trim()
          ? parsed.strategySummary.trim()
          : undefined,
      objective: typeof parsed.objective === 'string' ? parsed.objective : existing.objective,
      criteria:
        Array.isArray(parsed.criteria) && parsed.criteria.length > 0
          ? parsed.criteria.filter((c): c is string => typeof c === 'string' && !!c.trim())
          : existing.criteria,
      checkCommands: nextChecks,
      stages: sanitizedStages,
      note: `Reshaped topology: ${feedback.trim().slice(0, 90)}`,
    });

    if (typeof parsed.rationale === 'string' && parsed.rationale.trim()) {
      updated.planRationale = parsed.rationale.trim();
      this.db.upsertPipeline(updated);
      this.broadcast({ type: 'state.updated' });
    }
    return updated;
  }

  /**
   * Dynamically refines pending downstream stages right after a `dynamicExpand` stage finishes,
   * using the completed stage's actual codebase findings!
   */
  private async adaptDownstreamStagesFromFindings(
    pipelineId: string,
    completedStageIndex: number
  ): Promise<{ adapted: boolean; pauseForApproval: boolean }> {
    const pipeline = this.db.getPipeline(pipelineId);
    if (!pipeline) return { adapted: false, pauseForApproval: false };
    const completedStage = pipeline.stages[completedStageIndex];
    const pendingStages = pipeline.stages.slice(completedStageIndex + 1);
    if (!completedStage?.dynamicExpand || pendingStages.length === 0) {
      return { adapted: false, pauseForApproval: false };
    }

    const plannerProvider = this.pickPlannerProvider();
    if (!plannerProvider) return { adapted: false, pauseForApproval: false };

    const findingsDossier = completedStage.tasks
      .filter((t) => t.status === 'completed')
      .map((t) =>
        [
          `### ${t.label}`,
          t.approachCard ? `Summary: ${t.approachCard.summary}\nMechanism: ${t.approachCard.mechanism}` : '',
          t.resultExcerpt ? `Findings:\n${t.resultExcerpt.slice(-8000)}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      )
      .join('\n\n---\n\n');

    if (!findingsDossier.trim()) return { adapted: false, pauseForApproval: false };

    const prompt = [
      `You are Rodeo's Dynamic Stage Adapter. Stage ${completedStageIndex + 1} ("${completedStage.title}") just finished investigating the codebase.`,
      `Do NOT edit any files. Using Stage ${completedStageIndex + 1}'s actual findings below, dynamically refine or expand the remaining downstream stages so each task has concrete file scopes, clear interfaces, and the right degree of parallelism (spawn more parallel tasks if independent subsystems were found, or collapse unnecessary tasks if the change is localized).`,
      `INSTALLED AGENTS: ${JSON.stringify(this.installedProviders())}`,
      `OVERALL OBJECTIVE:\n${pipeline.objective}`,
      `STAGE ${completedStageIndex + 1} FINDINGS:\n${findingsDossier}`,
      `CURRENT REMAINING DOWNSTREAM STAGES:\n${JSON.stringify(pendingStages, null, 2)}`,
      `Return strictly ONE JSON object: { "adaptationNote": "1-sentence summary of how downstream stages were adapted", "downstreamStages": PipelineStage[] }`,
    ].join('\n\n');

    try {
      const parsed = await this.runPlannerJsonTurn({
        targetId: `${pipelineId}:dynamic-adapt`,
        roleLabel: 'Dynamic Stage Adapter',
        provider: plannerProvider,
        cwd: pipeline.repoPath,
        prompt,
        timeoutMs: 35_000,
      });
      if (!parsed || !Array.isArray(parsed.downstreamStages) || parsed.downstreamStages.length === 0) {
        return { adapted: false, pauseForApproval: false };
      }
      const note =
        typeof parsed.adaptationNote === 'string' && parsed.adaptationNote.trim()
          ? parsed.adaptationNote.trim().slice(0, 240)
          : `Dynamically refined stages from "${completedStage.title}" findings`;

      const refined = sanitizeStages(
        parsed.downstreamStages,
        `${pipelineId}-dyn`,
        this.installedProviders()
      );
      // Preserve owner safety settings (P-1): never let the LLM self-grant auto_run or silently weaken gates/readonly.
      let scopeExpanded = false;
      for (let i = 0; i < refined.length; i++) {
        const orig = pendingStages[i];
        if (orig) {
          if (orig.gate === 'pause_before' || orig.gate === 'pause_after') {
            refined[i].gate = orig.gate;
          }
          if (orig.workspacePolicy === 'readonly' && refined[i].workspacePolicy !== 'readonly') {
            refined[i].workspacePolicy = 'readonly';
            scopeExpanded = true;
          }
          if (refined[i].dynamicPolicy === 'auto_run' && orig.dynamicPolicy !== 'auto_run') {
            refined[i].dynamicPolicy = 'pause_for_approval';
          }
        } else {
          if (refined[i].dynamicPolicy === 'auto_run') {
            refined[i].dynamicPolicy = 'pause_for_approval';
          }
          if (
            pendingStages.every((s) => s.workspacePolicy === 'readonly') &&
            refined[i].workspacePolicy !== 'readonly'
          ) {
            scopeExpanded = true;
          }
        }
      }
      if (refined[0]) {
        refined[0].dynamicAdaptationNote = note;
      }

      const fresh = this.db.getPipeline(pipelineId);
      if (!fresh || this.cancelledPipelines.has(pipelineId)) {
        return { adapted: false, pauseForApproval: false };
      }
      const lockedPrefix = fresh.stages.slice(0, completedStageIndex + 1);
      const mergedStages = [...lockedPrefix, ...refined];
      const nextRev = fresh.planRevision + 1;
      const nextStrategy = mergedStages.map((s) => s.title.replace(/^\d+\.\s*/, '')).join(' → ');
      const now = new Date().toISOString();

      fresh.stages = mergedStages;
      fresh.strategySummary = nextStrategy;
      fresh.planRevision = nextRev;
      fresh.planHistory = [
        ...(fresh.planHistory || []).slice(-14),
        {
          revision: nextRev,
          note: `Dynamic adaptation: ${note}`,
          createdAt: now,
          pattern: fresh.pattern,
          strategySummary: nextStrategy,
          objective: fresh.objective,
          criteria: structuredClone(fresh.criteria),
          checkCommands: [...fresh.checkCommands],
          stages: structuredClone(mergedStages),
        },
      ];
      fresh.updatedAt = now;
      this.db.upsertPipeline(fresh);
      this.syncRunRecord(fresh, note);
      this.broadcast({ type: 'state.updated' });

      return {
        adapted: true,
        pauseForApproval: scopeExpanded || completedStage.dynamicPolicy === 'pause_for_approval',
      };
    } catch {
      return { adapted: false, pauseForApproval: false };
    }
  }

  /**
   * Approves the initial Approval Gate (or a mid-flight stage gate) and executes stages.
   */
  public async execute(
    pipelineId: string,
    opts?: {
      approveGateForStageId?: string;
      judgeProvider?: RunProvider;
      judgeAgentOptions?: AgentOptions;
      judgeInstruction?: string;
    }
  ): Promise<Pipeline> {
    const initial = this.db.getPipeline(pipelineId);
    if (!initial) throw new Error('Pipeline not found.');
    if (this.activePipelines.has(pipelineId)) return initial;

    this.cancelledPipelines.delete(pipelineId);
    this.activePipelines.add(pipelineId);

    try {
      let pipeline = initial;
      if (!pipeline.baseCommit) {
        if (pipeline.stages.some(stage => stage.workspacePolicy !== 'readonly')) {
          const base = await this.git.freshWorktreeBase(pipeline.repoPath);
          const current = this.db.getPipeline(pipelineId);
          if (!current || this.cancelledPipelines.has(pipelineId)) return current ?? initial;
          pipeline = { ...current, ...base };
        } else {
          pipeline.baseCommit = this.git.getHeadCommit(pipeline.repoPath);
        }
      }
      this.resolveApprovalInboxGate(pipeline, 'resolved');
      if (pipeline.stages.some(s => s.tasks.some(t => !isAcp(t.provider)))) ensureWorkspacesTrusted([pipeline.repoPath]);

      if (opts?.judgeProvider) {
        const targetStage =
          (opts.approveGateForStageId
            ? pipeline.stages.find((s) => s.id === opts.approveGateForStageId)
            : undefined) ||
          pipeline.stages.find(
            (s) =>
              s.status !== 'completed' &&
              (s.kind === 'judge' || s.tasks.some((t) => t.provider === 'deferred'))
          );
        if (targetStage) {
          for (const task of targetStage.tasks) {
            if (task.provider === 'deferred' || targetStage.kind === 'judge') {
              task.provider = opts.judgeProvider;
              task.label = `${agentName(opts.judgeProvider)} Judge`;
              if (opts.judgeAgentOptions) {
                task.agentOptions = opts.judgeAgentOptions;
              }
              if (opts.judgeInstruction?.trim()) {
                task.instruction = opts.judgeInstruction.trim();
              }
            }
          }
        }
      }

      pipeline.status = 'running';
      pipeline.updatedAt = new Date().toISOString();
      this.db.upsertPipeline(pipeline);
      this.syncRunRecord(pipeline);
      this.broadcast({ type: 'state.updated' });

      for (let sIdx = 0; sIdx < pipeline.stages.length; sIdx++) {
        const stage = pipeline.stages[sIdx];
        if (!stage || stage.status === 'completed' || stage.status === 'skipped') continue;

        const hasDeferredProvider = stage.tasks.some((t) => !t.provider || t.provider === 'deferred');
        const gateApproved =
          opts?.approveGateForStageId === stage.id ||
          Boolean(opts?.judgeProvider && stage.kind === 'judge');

        if (
          hasDeferredProvider ||
          (stage.gate === 'pause_before' && !gateApproved && stage.status !== 'paused')
        ) {
          stage.status = 'paused';
          pipeline.status = 'paused_at_gate';
          pipeline.activeStageId = stage.id;
          pipeline.updatedAt = new Date().toISOString();
          this.db.upsertPipeline(pipeline);
          this.syncRunRecord(
            pipeline,
            hasDeferredProvider
              ? `Waiting to choose Judge agent for "${stage.title}"`
              : `Paused before "${stage.title}"`
          );
          this.broadcast({ type: 'state.updated' });
          return pipeline;
        }

        let upstreamCommitSha: string | undefined;
        if (stage.branchFromUpstream) {
          const upstream = pipeline.stages[sIdx - 1];
          const task = upstream?.tasks.find(t => t.status === 'completed' && t.worktreePath);
          let failure = task?.worktreePath
            ? this.git.verifyWorktree(pipeline.repoPath, task.worktreePath, task.branchName)
            : 'No completed upstream worktree is available.';
          if (!failure && task?.worktreePath) {
            try {
              upstreamCommitSha = this.git.snapshotWorktree(task.worktreePath, `chore(rodeo): freeze ${upstream.title}`);
            } catch {
              failure = `Could not commit the results of "${upstream.title}".`;
            }
          }
          if (!upstreamCommitSha) {
            // Falling back to the base commit would silently drop the upstream work.
            stage.status = 'failed';
            pipeline.status = 'error';
            pipeline.activeStageId = stage.id;
            pipeline.updatedAt = new Date().toISOString();
            this.db.upsertPipeline(pipeline);
            this.syncRunRecord(
              pipeline,
              `${failure} Check the upstream worktree before retrying "${stage.title}".`
            );
            this.broadcast({ type: 'state.updated' });
            return pipeline;
          }
        }

        stage.status = 'running';
        pipeline.activeStageId = stage.id;
        pipeline.status = 'running';
        for (const t of stage.tasks) {
          if (t.status !== 'completed') t.status = 'queued';
        }
        pipeline.updatedAt = new Date().toISOString();
        this.db.upsertPipeline(pipeline);
        this.onPipelineRunning?.(pipelineId, pipeline);
        this.syncRunRecord(
          pipeline,
          `Running ${stage.title} (${stage.tasks.length} ${stage.tasks.length === 1 ? 'task' : 'parallel tasks'})…`
        );
        this.broadcast({ type: 'state.updated' });

        const pendingIndices = stage.tasks
          .map((t, idx) => (t.status === 'completed' ? -1 : idx))
          .filter((idx) => idx >= 0);

        // Shared/integration worktrees must never have concurrent writers (DEF-21).
        const serializeWorktreeWriters =
          (stage.workspacePolicy === 'shared_worktree' ||
            stage.workspacePolicy === 'integration_worktree') &&
          pendingIndices.length > 1;
        if (serializeWorktreeWriters) {
          for (const taskIdx of pendingIndices) {
            if (this.cancelledPipelines.has(pipelineId) || !this.db.getPipeline(pipelineId)) break;
            await this.runStageTask(pipelineId, sIdx, taskIdx, upstreamCommitSha);
            if (stage.workspacePolicy === 'shared_worktree' &&
                this.db.getPipeline(pipelineId)?.stages[sIdx].tasks[taskIdx].status !== 'completed') break;
          }
        } else {
          await Promise.allSettled(
            pendingIndices.map((taskIdx) =>
              this.runStageTask(pipelineId, sIdx, taskIdx, upstreamCommitSha)
            )
          );
        }

        // stop() already saved the pause. A delete also removed the pipeline and run.
        // After either await, respect that decision without writing back a stale snapshot.
        const afterTasks = this.db.getPipeline(pipelineId);
        if (!afterTasks) return { ...pipeline, status: 'closed' };
        if (this.cancelledPipelines.has(pipelineId)) return afterTasks;
        pipeline = afterTasks;
        const refreshedStage = pipeline.stages[sIdx];
        const completedCount = refreshedStage.tasks.filter((t) => t.status === 'completed').length;
        const requiredCount =
          refreshedStage.continueRule === 'min_two_settled'
            ? Math.min(2, refreshedStage.tasks.length)
            : refreshedStage.tasks.length;

        if (completedCount < requiredCount || refreshedStage.tasks.some(t => t.worktreeSetup?.status === 'failed')) {
          refreshedStage.status = 'failed';
          pipeline.status = 'error';
          pipeline.updatedAt = new Date().toISOString();
          this.db.upsertPipeline(pipeline);
          this.syncRunRecord(
            pipeline,
            `${refreshedStage.title} failed (${completedCount}/${refreshedStage.tasks.length} tasks succeeded)`
          );
          this.broadcast({ type: 'state.updated' });
          return pipeline;
        }

        refreshedStage.status = 'completed';
        pipeline.updatedAt = new Date().toISOString();
        this.db.upsertPipeline(pipeline);
        this.onPipelineRunning?.(pipelineId, pipeline);
        this.broadcast({ type: 'state.updated' });

        // Mid-flight dynamic stage adaptation if `dynamicExpand` is enabled on this stage!
        let dynamicPaused = false;
        if (refreshedStage.dynamicExpand && sIdx < pipeline.stages.length - 1) {
          const dyn = await this.adaptDownstreamStagesFromFindings(pipelineId, sIdx);
          const afterPlanning = this.db.getPipeline(pipelineId);
          if (!afterPlanning) return { ...pipeline, status: 'closed' };
          if (this.cancelledPipelines.has(pipelineId)) return afterPlanning;
          dynamicPaused = dyn.adapted && dyn.pauseForApproval;
          pipeline = afterPlanning;
        }

        const nextStage = pipeline.stages[sIdx + 1];
        if ((refreshedStage.gate === 'pause_after' || dynamicPaused) && nextStage) {
          pipeline.status = 'paused_at_gate';
          pipeline.activeStageId = nextStage.id;
          nextStage.status = 'paused';
          pipeline.updatedAt = new Date().toISOString();
          this.db.upsertPipeline(pipeline);
          this.syncRunRecord(
            pipeline,
            dynamicPaused
              ? `Dynamically expanded "${nextStage.title}" from Stage ${sIdx + 1} findings — approve to continue`
              : `Completed ${refreshedStage.title} — paused before ${nextStage.title}`
          );
          this.broadcast({ type: 'state.updated' });
          return pipeline;
        }
      }

      const candidateWorktreeTasks = pipeline.stages
        .filter((s) => s.kind === 'work' || s.kind === 'synthesize' || s.kind === 'integrate')
        .flatMap((s) => s.tasks)
        .filter((t) => t.status === 'completed');

      let lastMultiContenderWorkIdx = -1;
      let lastSynthOrIntegrateIdx = -1;
      pipeline.stages.forEach((s, idx) => {
        if (
          s.kind === 'work' &&
          s.visibility === 'blinded' &&
          s.tasks.filter((t) => t.status === 'completed').length >= 2
        ) {
          lastMultiContenderWorkIdx = idx;
        }
        if (
          (s.kind === 'synthesize' || s.kind === 'integrate') &&
          s.tasks.some((t) => t.status === 'completed')
        ) {
          lastSynthOrIntegrateIdx = idx;
        }
      });

      const latestSynthOrIntegrate = pipeline.stages
        .filter((s) => s.kind === 'synthesize' || s.kind === 'integrate')
        .flatMap((s) => s.tasks)
        .findLast((t) => t.status === 'completed');

      const latestJudgment = pipeline.stages
        .filter((s) => s.kind === 'judge')
        .flatMap((s) => s.tasks)
        .map((t) => t.judgment)
        .findLast(Boolean);

      const mergedAfterParallelSplit =
        Boolean(latestSynthOrIntegrate) && lastSynthOrIntegrateIdx > lastMultiContenderWorkIdx;
      const auditRequestedChanges =
        latestJudgment?.verdict === 'request_changes' ||
        latestJudgment?.recommendation.action === 'request_changes';

      if (auditRequestedChanges) {
        pipeline.status = 'awaiting_pick';
      } else if (latestSynthOrIntegrate && mergedAfterParallelSplit) {
        if (!this.promotionBlockReason(pipeline, latestSynthOrIntegrate, { allowActive: true })) {
          pipeline.promotedTaskId = latestSynthOrIntegrate.id;
          pipeline.promotedWorktreePath = latestSynthOrIntegrate.worktreePath;
          pipeline.promotedBranchName = latestSynthOrIntegrate.branchName;
          pipeline.status = 'completed';
        } else {
          pipeline.status = 'awaiting_pick';
        }
      } else if (
        (pipeline.pattern === 'compare' || lastMultiContenderWorkIdx >= 0) &&
        !pipeline.promotedTaskId &&
        candidateWorktreeTasks.length >= 2
      ) {
        pipeline.status = 'awaiting_pick';
      } else {
        const singleWinner = candidateWorktreeTasks.at(-1);
        if (singleWinner && !pipeline.promotedTaskId) {
          if (!this.promotionBlockReason(pipeline, singleWinner, { allowActive: true })) {
            pipeline.promotedTaskId = singleWinner.id;
            pipeline.promotedWorktreePath = singleWinner.worktreePath;
            pipeline.promotedBranchName = singleWinner.branchName;
            pipeline.status = 'completed';
          } else {
            pipeline.status = 'awaiting_pick';
          }
        } else {
          pipeline.status = 'completed';
        }
      }

      pipeline.activeStageId = undefined;
      pipeline.updatedAt = new Date().toISOString();
      this.saveResult(pipeline);
      this.broadcast({ type: 'state.updated' });
      return pipeline;
    } catch (error) {
      // A routine may fail before the first stage starts (e.g. origin is offline).
      // Respect a concurrent stop or delete instead of restoring the initial draft.
      const current = this.db.getPipeline(pipelineId);
      if (current?.routineGateMode && !this.cancelledPipelines.has(pipelineId) &&
          (current.status === 'draft' || current.status === 'running')) {
        current.status = 'error';
        current.activeStageId = undefined;
        current.updatedAt = new Date().toISOString();
        this.db.upsertPipeline(current);
        this.syncRunRecord(current, error instanceof Error ? error.message : 'Routine pipeline failed.');
        this.broadcast({ type: 'state.updated' });
      }
      throw error;
    } finally {
      const stopped = this.cancelledPipelines.has(pipelineId);
      this.activePipelines.delete(pipelineId);
      this.cancelledPipelines.delete(pipelineId);
      this.onPipelineRunning?.(pipelineId, null);
      if (!stopped) this.onPipelineSettled?.();
    }
  }

  private resolveUpstreamTasks(pipeline: Pipeline, stageIndex: number, task: PipelineTask): PipelineTask[] {
    const allPrior = pipeline.stages.slice(0, stageIndex).flatMap((s) => s.tasks);
    if (task.inputTaskIds && task.inputTaskIds.length > 0) {
      const idSet = new Set(task.inputTaskIds);
      return allPrior.filter((t) => idSet.has(t.id) && t.status === 'completed');
    }
    const stage = pipeline.stages[stageIndex];
    if (stage.kind === 'judge') {
      const targetWorkStage = pipeline.stages
        .slice(0, stageIndex)
        .findLast((s) => s.kind === 'work' || s.kind === 'synthesize' || s.kind === 'integrate');
      return (targetWorkStage?.tasks || []).filter((t) => t.status === 'completed');
    }
    const prevStage = pipeline.stages[stageIndex - 1];
    return (prevStage?.tasks || []).filter((t) => t.status === 'completed');
  }

  private async runStageTask(
    pipelineId: string,
    stageIndex: number,
    taskIndex: number,
    upstreamCommitSha?: string
  ): Promise<void> {
    const snap = this.db.getPipeline(pipelineId);
    if (!snap) return;
    const stage = snap.stages[stageIndex];
    const task = stage?.tasks[taskIndex];
    if (!stage || !task || !task.provider || task.provider === 'deferred') return;
    const provider = task.provider;
    const label = isAcp(provider) ? agentName(provider) : PROVIDER_LABELS[provider];
    const baseRef = upstreamCommitSha || snap.baseCommit;

    let cwd = snap.repoPath;
    let worktreePath: string | undefined = task.worktreePath;
    let branchName: string | undefined = task.branchName || snap.baseBranch;

    const prior = task.sessionId && this.db.getSolo(task.sessionId, false);
    const sessionId = prior && prior.provider === provider ? prior.id : `solo-${crypto.randomUUID().slice(0, 8)}`;
    if (stage.workspacePolicy !== 'readonly') {
      try {
        // Shared writers are serialized. Re-read the preceding task (including
        // earlier siblings) so retries don't create or prepare a second tree.
        if (!worktreePath && stage.workspacePolicy === 'shared_worktree') {
          const prev = snap.stages.slice(0, stageIndex + 1).flatMap(s => s.tasks)
            .findLast(t => t.worktreePath && t.status === 'completed');
          worktreePath = prev?.worktreePath;
          branchName = prev?.branchName;
        }
        if (!worktreePath) {
          const wt = this.git.provisionWorktreeAtCommit(
            snap.repoPath, `${pipelineId}-s${stageIndex + 1}t${taskIndex + 1}-${provider}`, baseRef
          );
          if (!wt.isolated || wt.worktreePath === snap.repoPath) throw Error('Could not create an isolated Git worktree.');
          worktreePath = wt.worktreePath;
          branchName = wt.branchName;
          this.db.worktrees.track({
            projectId: snap.projectId, pipelineId, sessionId, repoPath: wt.repoPath,
            worktreePath, branchName, baseBranch: snap.baseBranch,
          });
        }
        cwd = worktreePath;
        if (!isAcp(provider)) ensureWorkspacesTrusted([snap.repoPath, cwd]);
      } catch (error) {
        this.mutateTask(pipelineId, stageIndex, taskIndex, t => {
          t.status = 'failed';
          t.error = error instanceof Error ? error.message : 'Could not provision a worktree.';
          t.worktreeSetup = { status: 'failed', message: t.error };
        });
        return;
      }
    }

    if (this.cancelledPipelines.has(pipelineId) || !this.db.getPipeline(pipelineId)) return;

    const now = new Date().toISOString();
    this.db.upsertSolo({
      id: sessionId,
      provider,
      title: `${snap.title} · ${task.label}`,
      summary: task.instruction.slice(0, 140),
      origin: 'rodeo',
      isInternalSubrun: true,
      cwd,
      worktreePath,
      branchName,
      leaseMode: 'structured',
      status: 'running',
      diffStat: worktreePath ? 'Clean worktree' : 'Read-only',
      createdAt: now,
      updatedAt: now,
    });

    this.mutateTask(pipelineId, stageIndex, taskIndex, (t) => {
      t.status = 'running';
      t.sessionId = sessionId;
      t.worktreePath = worktreePath;
      t.branchName = branchName;
      t.baseCommitOverride = baseRef;
      t.startedAt = now;
      t.error = undefined;
      t.worktreeSetup = undefined;
    });

    const freshPipeline = this.db.getPipeline(pipelineId)!;
    const upstreams = this.resolveUpstreamTasks(freshPipeline, stageIndex, task);
    if (
      stage.workspacePolicy === 'readonly' &&
      stage.kind === 'judge' &&
      stage.visibility === 'upstream' &&
      upstreams.length === 1 &&
      upstreams[0].worktreePath &&
      fs.existsSync(upstreams[0].worktreePath)
    ) {
      cwd = upstreams[0].worktreePath;
    }
    let blindMap: Record<string, string> | undefined;
    let prompt: string;

    // Build anonymized upstream dossiers for ANY stage with visibility === 'blinded_anonymized' (DEF-01 & DEF-11).
    let anonymizedDossiers: string[] | undefined;
    if (stage.visibility === 'blinded_anonymized' && upstreams.length > 0) {
      const shuffled = [...upstreams];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      blindMap = {};
      anonymizedDossiers = shuffled.map((cand, idx) => {
        const anonLabel = `Candidate ${String.fromCharCode(65 + idx)}`;
        blindMap![anonLabel] = cand.id;
        const diff = cand.worktreePath
          ? this.git.getDiffSummary(
              cand.worktreePath,
              cand.baseCommitOverride || freshPipeline.baseCommit || freshPipeline.baseBranch,
              true
            )
          : undefined;
        const checkSummary =
          cand.checks && cand.checks.length > 0
            ? cand.checks
                .map(
                  (c) =>
                    `- \`${c.command}\`: **${c.status.toUpperCase()}** (exit ${c.exitCode ?? 'n/a'}, ${c.durationMs}ms)\n  ${redactProviderIdentity(c.output.slice(0, 500))}`
                )
                .join('\n')
            : '(No automated checks run — evaluate plan & code reasoning directly)';
        const redactedDiff = diff?.rawDiff
          ? redactProviderIdentity(diff.rawDiff.slice(0, 12000))
          : '';
        return [
          `### ${anonLabel}`,
          `**Approach Summary**: ${redactProviderIdentity(cand.approachCard?.summary || 'n/a')}`,
          `**Mechanism**: ${redactProviderIdentity(cand.approachCard?.mechanism || 'n/a')}`,
          `**Tradeoffs**: ${redactProviderIdentity(cand.approachCard?.tradeoffs || 'n/a')}`,
          `**Diff Stat**: ${redactProviderIdentity(cand.diffStat || diff?.diffStat || 'Read-only / No file edits')}`,
          `**Automated Verification Checks**:\n${checkSummary}`,
          redactedDiff ? `**Git Diff Excerpt**:\n\`\`\`diff\n${redactedDiff}\n\`\`\`` : '',
          `**Agent Report Excerpt**:\n${redactProviderIdentity(cand.resultExcerpt || '')}`,
        ]
          .filter(Boolean)
          .join('\n\n');
      });
    }

    if (stage.kind === 'judge' && stage.visibility === 'blinded_anonymized') {
      const candidateDossiers = anonymizedDossiers || [];
      prompt = [
        `You are an impartial, blinded Principal Engineering Judge evaluating ${candidateDossiers.length} independent solutions to the same problem.`,
        `Do NOT modify any files in the repository.`,
        `OVERALL OBJECTIVE:\n${freshPipeline.objective}`,
        `ACCEPTANCE CRITERIA (grade every candidate on each criterion in exact order):\n${freshPipeline.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
        `JUDGE DIRECTIVE:\n${task.instruction}`,
        `ANONYMIZED CANDIDATES:\n\n${candidateDossiers.join('\n\n---\n\n')}`,
        `Return strictly ONE JSON object (no markdown prose outside JSON) matching this exact schema:`,
        `{`,
        `  "comparisonSummary": "Clear explanation of how Candidate A, Candidate B, etc. solved the problem differently (mechanisms & key divergences)",`,
        `  "scores": [`,
        `    {`,
        `      "candidateLabel": "Candidate A",`,
        `      "verdicts": ["pass" | "partial" | "fail"],`,
        `      "rank": 1,`,
        `      "strengths": "Key strengths",`,
        `      "weaknesses": "Key weaknesses or risks"`,
        `    }`,
        `  ],`,
        `  "recommendation": {`,
        `    "action": "promote" | "synthesize" | "tie",`,
        `    "winnerLabel": "Candidate A (when action === promote)",`,
        `    "synthesisPlan": "Concrete step-by-step instructions naming what to combine from which candidate (when action === synthesize)",`,
        `    "sourceLabels": ["Candidate A", "Candidate B"]`,
        `  },`,
        `  "rationale": "Why this decision wins given verification checks and acceptance criteria"`,
        `}`,
      ].join('\n\n');
    } else {
      const upstreamSection =
        anonymizedDossiers && anonymizedDossiers.length > 0
          ? `ANONYMIZED UPSTREAM CANDIDATES:\n\n${anonymizedDossiers.join('\n\n---\n\n')}`
          : stage.visibility === 'upstream' && upstreams.length > 0
            ? `UPSTREAM STAGE DELIVERABLES:\n\n` +
              upstreams
                .map((u) => {
                  const diff = u.worktreePath
                    ? this.git.getDiffSummary(
                        u.worktreePath,
                        u.baseCommitOverride || freshPipeline.baseCommit || freshPipeline.baseBranch,
                        true
                      )
                    : undefined;
                  return [
                    `### ${u.label} (${u.provider && u.provider !== 'deferred' ? agentName(u.provider) : 'Task'})`,
                    u.branchName
                      ? `Branch: \`${u.branchName}\`${u.worktreePath ? ` · Worktree: \`${u.worktreePath}\`` : ''}`
                      : '',
                    u.approachCard
                      ? `Summary: ${u.approachCard.summary}\nMechanism: ${u.approachCard.mechanism}`
                      : '',
                    diff?.rawDiff ? `Patch Excerpt:\n\`\`\`diff\n${diff.rawDiff.slice(0, 10000)}\n\`\`\`` : '',
                    u.resultExcerpt ? `Report:\n${u.resultExcerpt.slice(0, 4000)}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n');
                })
                .join('\n\n---\n\n')
            : '';

      const scopeSection =
        task.allowedPaths && task.allowedPaths.length > 0
          ? `ALLOWED EDIT SCOPE: Only modify files matching: ${task.allowedPaths.map((p) => `\`${p}\``).join(', ')}. Do not touch files outside this scope.`
          : '';

      const wsRule =
        stage.workspacePolicy === 'readonly'
          ? `WORKSPACE RULE: Read-only planning/analysis stage. Inspect files and tools freely in \`${cwd}\`, but do NOT edit, write, or commit any files.`
          : `WORKSPACE PATH: \`${cwd}\` (isolated branch \`${branchName}\`). Implement and verify your changes directly in this workspace.`;

      if (stage.kind === 'judge') {
        prompt = [
          `You are acting as "${task.label}", an independent Principal Auditor inside a Rodeo Pipeline.`,
          `OVERALL OBJECTIVE:\n${freshPipeline.objective}`,
          `ACCEPTANCE CRITERIA (evaluate every criterion in order):\n${freshPipeline.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
          `AUDIT DIRECTIVE:\n${task.instruction}`,
          wsRule,
          upstreamSection,
          `Write a clear, evidence-backed Markdown audit report evaluating the upstream deliverable against each acceptance criterion, calling out concrete strengths, defects/risks, and exact required corrections.`,
          `At the very end of your response, append ONE single-line structured decision block starting with \`RODEO_JUDGE_JSON:\` followed by valid JSON:`,
          `RODEO_JUDGE_JSON: {"verdict":"approve"|"request_changes","headline":"1-2 sentence executive verdict and why","scores":[{"candidateLabel":${JSON.stringify(upstreams[0]?.label || 'Integrated Deliverable')},"verdicts":["pass"|"partial"|"fail"],"rank":1,"strengths":"what is solid and verified","weaknesses":"specific blockers or risks"}],"requiredChanges":["concrete change 1 (empty array if verdict === approve)"],"rationale":"why this decision holds given the evidence and acceptance criteria"}`,
        ]
          .filter(Boolean)
          .join('\n\n');
      } else {
        prompt = [
          `You are acting as "${task.label}" inside a Rodeo Pipeline.`,
          `OVERALL OBJECTIVE:\n${freshPipeline.objective}`,
          `ACCEPTANCE CRITERIA:\n${freshPipeline.criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
          `YOUR STAGE DIRECTIVE:\n${task.instruction}`,
          wsRule,
          scopeSection,
          upstreamSection,
          `At the very end of your response, include a concise structured summary on a single block starting with \`RODEO_APPROACH_JSON:\` followed by valid JSON:`,
          `RODEO_APPROACH_JSON: {"summary":"1-2 sentence core finding, thesis, or solution","mechanism":"key deliverables, design choices, or technical mechanism","tradeoffs":"main tradeoffs, open questions, or risks"}`,
        ]
          .filter(Boolean)
          .join('\n\n');
      }
    }

    const userMsg = this.db.addMessage({
      targetId: sessionId,
      author: 'Rodeo Pipeline',
      provider: 'user',
      text: prompt,
      toolSummary: `${stage.title} · ${worktreePath ? `Isolated ${branchName}` : 'Read-only'}`,
    });
    this.broadcast({ type: 'message.created', targetId: sessionId, message: userMsg });

    const placeholder = this.db.addMessage({
      targetId: sessionId,
      author: `${label} (${task.label})`,
      provider,
      text: '…',
    });
    this.broadcast({ type: 'message.created', targetId: sessionId, message: placeholder });

    let acc = '';
    try {
      let workspace: WorktreeEnvironment | undefined;
      if (stage.workspacePolicy !== 'readonly') {
        const tree = this.db.worktrees.get(cwd);
        if (tree) {
          workspace = await prepareWorktree(this.db, this.git, tree, sessionId, setup => {
            this.db.updateMessageText(placeholder.id, setup.message);
            this.mutateTask(pipelineId, stageIndex, taskIndex, t => { t.worktreeSetup = setup; });
          }, () => this.cancelledPipelines.has(pipelineId));
        } else {
          const reason = this.git.verifyWorktree(snap.repoPath, cwd, branchName);
          if (reason) throw Error(reason);
        }
        if (this.cancelledPipelines.has(pipelineId)) throw Error('Stopped before launch.');
      }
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
        if (lastDeltaFlushMs === 0 || elapsed >= 400) {
          flushStreamToDb();
        } else if (!deltaFlushTimer) {
          deltaFlushTimer = setTimeout(flushStreamToDb, 400 - elapsed);
          deltaFlushTimer.unref();
        }
      };
      let res: PipelineAgentTurnResult;
      try {
        res = await this.turnRunner({
          targetId: sessionId,
          messageId: placeholder.id,
          slotKey: sessionId,
          roleLabel: task.label,
          provider,
          settings: task.agentOptions,
          workspace,
          cwd,
          prompt,
          imagePaths: freshPipeline.imagePaths,
          readonlyMode: stage.workspacePolicy === 'readonly',
          onSessionId: (nativeId) => {
            this.db.linkSoloNativeId(sessionId, provider, nativeId);
          },
          onDelta: (delta) => {
            acc += delta;
            scheduleStreamFlush();
            this.broadcast({
              type: 'message.delta',
              targetId: sessionId,
              messageId: placeholder.id,
              delta,
            });
          },
          onTool: (toolSummary) => {
            latestToolSummary = toolSummary;
            scheduleStreamFlush();
          },
        });
      } finally {
        clearDeltaFlush();
      }

      let finalText = res.finalAnswer || res.text || acc;
      this.db.updateMessageText(placeholder.id, res.text || finalText, res.toolSummary, res.steps);

      // Fail whenever the agent exited non-zero or was interrupted (DEF-02).
      const isFatal = res.exitCode !== 0 || Boolean(res.interrupted);
      if (isFatal) {
        if (isAcp(provider)) throw Error(res.text.slice(-500));
        throw new Error(`Agent exited with code ${res.exitCode}${res.interrupted ? ' (interrupted)' : ''}.`);
      }

      let diffStat = stage.workspacePolicy === 'readonly' ? 'Plan only' : 'Clean';
      let changedFiles: string[] = [];
      let evidenceId: string | undefined;
      let scopeViolations: string[] | undefined;
      let checks: PipelineCheckResult[] | undefined;
      let repairedCount = 0;
      let repairNote: string | undefined;
      const primaryDeliverableText = finalText;

      const evaluateWorktree = async () => {
        const diff = this.git.getDiffSummary(
          cwd,
          baseRef || freshPipeline.baseCommit || freshPipeline.baseBranch,
          true
        );
        diffStat = diff.diffStat;
        changedFiles = diff.files.map((f) => f.path);
        evidenceId = crypto
          .createHash('sha256')
          .update(baseRef || freshPipeline.baseCommit || '')
          .update(finalText)
          .update(diff.rawDiff)
          .digest('hex')
          .slice(0, 16);

        if (task.allowedPaths && task.allowedPaths.length > 0) {
          const violations = changedFiles.filter((f) => !matchesAllowedPath(f, task.allowedPaths!));
          scopeViolations = violations.length > 0 ? violations : undefined;
        }

        if (freshPipeline.checkCommands.length > 0) {
          checks = [];
          for (const cmd of freshPipeline.checkCommands) {
            if (this.cancelledPipelines.has(pipelineId)) break;
            const result = await this.checkRunner(cwd, cmd, baseRef || freshPipeline.baseCommit, pipelineId, workspace);
            checks.push(workspace ? { ...result, output: workspace.redact(result.output) } : result);
          }
        }
      };

      if (stage.workspacePolicy !== 'readonly') {
        await evaluateWorktree();

        // Bounded dynamic self-repair turn when a verification check fails
        const failedChecks = (checks || []).filter((c) => c.status === 'fail');
        if (
          failedChecks.length > 0 &&
          stage.autoRepairOnCheckFail &&
          !this.cancelledPipelines.has(pipelineId)
        ) {
          const repairPrompt = [
            `Automated verification check(s) failed in your isolated worktree (\`${cwd}\`):`,
            ...failedChecks.map(
              (fc) => `### \`${fc.command}\` (exit ${fc.exitCode ?? 1})\n\`\`\`\n${fc.output.slice(0, 2500)}\n\`\`\``
            ),
            `Diagnose and fix these check failures cleanly, then end with an updated \`RODEO_APPROACH_JSON:\` summary block.`,
          ].join('\n\n');

          const repairPlaceholder = this.db.addMessage({
            targetId: sessionId,
            author: `${label} (Auto-Repair)`,
            provider,
            text: 'Repairing failed verification checks…',
          });
          this.broadcast({ type: 'message.created', targetId: sessionId, message: repairPlaceholder });

          const repairRes = await this.turnRunner({
            targetId: sessionId,
            messageId: repairPlaceholder.id,
            slotKey: sessionId,
            roleLabel: `${task.label} (Repair)`,
            provider,
            settings: task.agentOptions,
            workspace,
            cwd,
            prompt: repairPrompt,
            readonlyMode: false,
          });
          const repairText = repairRes.finalAnswer || repairRes.text;
          if (repairText?.trim()) {
            this.db.updateMessageText(repairPlaceholder.id, repairText, repairRes.toolSummary, repairRes.steps);
            repairNote = summarizeRepairTurn(
              repairText,
              failedChecks.map((fc) => fc.command)
            );
            // Preserve the primary deliverable report instead of clobbering it with a check-fix blurb!
            if (!primaryDeliverableText.trim()) {
              finalText = repairText;
            }
          }
          if (isAcp(provider) && (repairRes.interrupted || repairRes.exitCode)) throw Error(repairRes.text.slice(-500));
          repairedCount = 1;
          await evaluateWorktree();
        }
      }

      let judgment: PipelineJudgment | undefined;
      let approachCard: ApproachCard | undefined;

      if (stage.kind === 'judge') {
        judgment = this.parseJudgeOutput(
          finalText,
          provider,
          blindMap || {},
          upstreams,
          freshPipeline.criteria.length
        );
        approachCard = {
          summary: (judgment.headline || judgment.comparisonSummary).slice(0, 420),
          mechanism: judgment.rationale.slice(0, 500),
          tradeoffs:
            judgment.recommendation.action === 'synthesize'
              ? judgment.recommendation.plan.slice(0, 450)
              : judgment.recommendation.action === 'request_changes'
                ? judgment.recommendation.requiredChanges.join(' · ').slice(0, 450) ||
                  'Changes requested before promotion.'
                : `Recommended action: ${judgment.recommendation.action}`,
          filesChanged: [],
        };
      } else {
        const split = splitRepairPreamble(finalText);
        if (split.repairNote && !repairNote) repairNote = split.repairNote;
        approachCard = parseApproachCard(finalText, changedFiles);
        if (split.repairNote) {
          finalText = split.deliverableText;
        }
      }

      const finishedAt = new Date().toISOString();
      const soloNow = this.db.getSolo(sessionId, false);
      if (soloNow) {
        this.db.upsertSolo({
          ...soloNow,
          status: changedFiles.length > 0 ? 'ready' : 'completed',
          leaseMode: 'idle',
          diffStat,
          summary: approachCard.summary.slice(0, 160),
          updatedAt: finishedAt,
        });
      }

      this.mutateTask(pipelineId, stageIndex, taskIndex, (t) => {
        t.status = 'completed';
        t.repairedCount = repairedCount || undefined;
        t.repairNote = repairNote;
        t.diffStat = diffStat;
        t.evidenceId = evidenceId;
        t.resultExcerpt = stripStructuredMarkers(finalText).slice(-16000) || finalText.slice(-16000);
        t.approachCard = approachCard;
        t.checks = checks;
        t.scopeViolations = scopeViolations;
        t.judgment = judgment;
        t.finishedAt = finishedAt;
      });
      if (!this.cancelledPipelines.has(pipelineId)) {
        captureOutputs(this.db, { id: pipelineId, taskId: task.id }, finalText, approachCard.filesChanged);
      }
    } catch (err: any) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (!acc) this.db.updateMessageText(placeholder.id, errMsg);
      const finishedAt = new Date().toISOString();
      const soloNow = this.db.getSolo(sessionId, false);
      if (soloNow) {
        this.db.upsertSolo({
          ...soloNow,
          status: this.cancelledPipelines.has(pipelineId) ? 'idle' : 'error',
          leaseMode: 'idle',
          summary: errMsg.slice(0, 160),
          updatedAt: finishedAt,
        });
      }
      this.mutateTask(pipelineId, stageIndex, taskIndex, (t) => {
        if (this.cancelledPipelines.has(pipelineId)) return;
        t.status = 'failed';
        t.error = errMsg;
        t.finishedAt = finishedAt;
      });
    }
  }

  public parseJudgeOutput(
    rawText: string,
    judgeProvider: RunProvider,
    blindMap: Record<string, string>,
    upstreams: PipelineTask[],
    criteriaCount: number
  ): PipelineJudgment {
    const isBlindedComparison = Object.keys(blindMap).length > 0 || upstreams.length >= 2;
    const mode: 'comparison' | 'audit' = isBlindedComparison ? 'comparison' : 'audit';

    const taggedJudge = extractTaggedJson(rawText, 'RODEO_JUDGE_JSON');
    const taggedApproach = extractTaggedJson(rawText, 'RODEO_APPROACH_JSON');
    const cleanProse = stripStructuredMarkers(rawText);
    const rawWithoutApproach = rawText.replace(
      /\n*`?RODEO_APPROACH_JSON:`?\s*(?:```(?:json)?\s*)?\{[\s\S]*$/i,
      ''
    );
    const parsed = taggedJudge || extractJsonObject(rawWithoutApproach);

    const reverseMap = new Map<string, string>(
      Object.entries(blindMap).map(([anon, tid]) => [anon.toLowerCase(), tid])
    );
    const resolveTaskId = (label?: string): string | undefined => {
      if (!label) return undefined;
      const direct = blindMap[label] || reverseMap.get(label.trim().toLowerCase());
      if (direct) return direct;
      return upstreams.find(
        (u) => u.id === label || u.label.toLowerCase() === label.trim().toLowerCase()
      )?.id;
    };

    // Infer criterion verdicts from numbered Markdown section headings when prose audit was emitted
    const inferHeadingVerdicts = (): ('pass' | 'partial' | 'fail')[] => {
      const count = Math.max(1, criteriaCount);
      const headingMatches = [...cleanProse.matchAll(/^#{1,4}\s*(?:\d+[.)]\s*)?([^\n]+)$/gm)].map(
        (m) => m[1]
      );
      if (headingMatches.length === 0) {
        return Array.from({ length: count }, () => 'partial');
      }
      return Array.from({ length: count }, (_, idx) => {
        const h = (headingMatches[idx] || '').toLowerCase();
        if (/\b(fail|changes required|request changes|reject|broken|blocker)\b/.test(h)) {
          return 'fail';
        }
        if (/\b(partial|incomplete|caveat|conditional|warning)\b/.test(h)) {
          return 'partial';
        }
        if (/\b(pass|approved|clean|verified|complete)\b/.test(h)) {
          return 'pass';
        }
        return 'partial';
      });
    };

    const extractRequiredChangesFromProse = (): string[] => {
      const items: string[] = [];
      for (const m of cleanProse.matchAll(/^[-*]\s+\*\*([^*]{6,140})\*\*/gm)) {
        const lead = m[1].replace(/\.\s*$/, '').trim();
        if (lead && !items.includes(lead)) items.push(lead);
        if (items.length >= 6) break;
      }
      if (items.length === 0 && typeof taggedApproach?.mechanism === 'string') {
        items.push(taggedApproach.mechanism.trim().slice(0, 260));
      }
      return items;
    };

    const scores: PipelineJudgmentScore[] = [];
    if (parsed && Array.isArray(parsed.scores)) {
      for (const s of parsed.scores as any[]) {
        const candLabel = String(s?.candidateLabel || '');
        const taskId = resolveTaskId(candLabel) || upstreams[scores.length]?.id;
        if (!taskId) continue;
        const rawVerdicts = Array.isArray(s?.verdicts) ? s.verdicts : [];
        const verdicts: ('pass' | 'partial' | 'fail')[] = Array.from(
          { length: Math.max(1, criteriaCount) },
          (_, idx) => {
            const v = rawVerdicts[idx];
            return v === 'pass' || v === 'partial' || v === 'fail' ? v : 'partial';
          }
        );
        scores.push({
          taskId,
          candidateLabel: candLabel || upstreams[scores.length]?.label || `Candidate ${scores.length + 1}`,
          verdicts,
          rank: typeof s?.rank === 'number' && s.rank >= 1 ? s.rank : scores.length + 1,
          strengths: String(s?.strengths || 'Solid execution.').slice(0, 500),
          weaknesses: String(s?.weaknesses || 'None noted.').slice(0, 500),
        });
      }
    }

    const inferredVerdicts = inferHeadingVerdicts();
    const hasInferredFailInAudit = mode === 'audit' && inferredVerdicts.includes('fail');
    const hasExplicitAllPassInAudit =
      mode === 'audit' && inferredVerdicts.length > 0 && inferredVerdicts.every((v) => v === 'pass');
    const proseSignalsChanges =
      hasInferredFailInAudit ||
      /\b(verdict:\s*(?:fail|reject|request[ _-]?changes)|release decision:\s*(?:fail|reject|hold|request changes)|request changes|changes required|do not ship|must not (?:ship|merge|promote)|blocking defects?|needs corrections before)\b/i.test(
        `${String(taggedApproach?.summary || '')}\n${cleanProse}`
      );
    const proseSignalsExplicitApprove =
      !proseSignalsChanges &&
      (hasExplicitAllPassInAudit ||
        /\b(verdict:\s*(?:pass|approve|approved)|release decision:\s*(?:pass|approve|approved|ship))\b/i.test(
          `${String(taggedApproach?.summary || '')}\n${cleanProse}`
        ));
    const explicitVerdictRaw = String(parsed?.verdict || (parsed?.recommendation as any)?.action || '').toLowerCase();
    let verdict: PipelineJudgment['verdict'] =
      explicitVerdictRaw === 'request_changes' || explicitVerdictRaw === 'fail' || explicitVerdictRaw === 'reject'
        ? 'request_changes'
        : explicitVerdictRaw === 'approve'
          ? 'approve'
          : explicitVerdictRaw === 'synthesize'
            ? 'synthesize'
            : explicitVerdictRaw === 'tie'
              ? 'tie'
              : explicitVerdictRaw === 'promote'
                ? 'promote'
                : proseSignalsChanges
                  ? 'request_changes'
                  : mode === 'audit'
                    ? (proseSignalsExplicitApprove ? 'approve' : 'request_changes')
                    : 'tie';

    const extractedChanges = Array.isArray(parsed?.requiredChanges)
      ? (parsed.requiredChanges as unknown[])
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .slice(0, 8)
      : extractRequiredChangesFromProse();
    const requiredChanges =
      verdict === 'request_changes' && extractedChanges.length === 0 && !explicitVerdictRaw && !proseSignalsChanges
        ? ['Judge response omitted structured verdict (RODEO_JUDGE_JSON); inspect findings manually before promoting.']
        : extractedChanges;

    if (scores.length === 0) {
      upstreams.forEach((u, idx) => {
        const anon =
          Object.entries(blindMap).find(([, tid]) => tid === u.id)?.[0] ||
          (mode === 'audit' ? u.label : `Candidate ${String.fromCharCode(65 + idx)}`);
        scores.push({
          taskId: u.id,
          candidateLabel: anon,
          verdicts: mode === 'audit' ? inferredVerdicts : Array.from({ length: Math.max(1, criteriaCount) }, () => 'partial'),
          rank: idx + 1,
          strengths:
            (typeof taggedApproach?.tradeoffs === 'string' && mode === 'audit'
              ? taggedApproach.tradeoffs
              : u.approachCard?.summary) || 'Completed deliverable.',
          weaknesses:
            verdict === 'request_changes' && requiredChanges.length > 0
              ? requiredChanges.slice(0, 3).join(' · ').slice(0, 500)
              : 'See audit report below for detailed findings.',
        });
      });
    }

    scores.sort((a, b) => a.rank - b.rank);

    let recommendation: PipelineRecommendation =
      verdict === 'request_changes'
        ? {
            action: 'request_changes',
            taskId: scores[0]?.taskId || upstreams[0]?.id,
            requiredChanges,
          }
        : verdict === 'tie'
          ? {
              action: 'tie',
              summary: String(
                parsed?.rationale ||
                  'Judge response omitted an unambiguous winner; inspect candidate outputs manually before promoting.'
              ).slice(0, 600),
            }
          : {
              action: 'promote',
              taskId: scores[0]?.taskId || upstreams[0]?.id || '',
            };

    const rec = parsed?.recommendation as any;
    if (rec && typeof rec === 'object') {
      if (rec.action === 'synthesize' && typeof rec.synthesisPlan === 'string') {
        const sourceIds = Array.isArray(rec.sourceLabels)
          ? rec.sourceLabels
              .map((lbl: unknown) => resolveTaskId(String(lbl)))
              .filter((id: string | undefined): id is string => Boolean(id))
          : upstreams.map((u) => u.id);
        recommendation = {
          action: 'synthesize',
          plan: rec.synthesisPlan.slice(0, 2000),
          sourceTaskIds: sourceIds.length > 0 ? sourceIds : upstreams.map((u) => u.id),
        };
        verdict = 'synthesize';
      } else if (rec.action === 'tie') {
        recommendation = {
          action: 'tie',
          summary: String(rec.summary || parsed?.rationale || 'Candidates tied across criteria.').slice(0, 600),
        };
        verdict = 'tie';
      } else if (rec.action === 'request_changes') {
        recommendation = {
          action: 'request_changes',
          taskId: resolveTaskId(String(rec.winnerLabel || rec.taskId || '')) || upstreams[0]?.id,
          requiredChanges: Array.isArray(rec.requiredChanges)
            ? rec.requiredChanges.map((x: unknown) => String(x)).filter(Boolean)
            : requiredChanges,
        };
        verdict = 'request_changes';
      } else {
        const winId = resolveTaskId(String(rec.winnerLabel || rec.taskId || ''));
        if (winId) recommendation = { action: 'promote', taskId: winId };
      }
    }

    const firstParagraph = cleanProse
      .split(/\n{2,}/)
      .map((p) => p.replace(/[#>*`]/g, '').replace(/\s+/g, ' ').trim())
      .find((p) => p.length > 16);

    const headline = String(
      parsed?.headline ||
        taggedApproach?.summary ||
        firstParagraph ||
        (verdict === 'request_changes'
          ? 'Changes requested before promoting deliverable.'
          : 'Evaluated deliverable against acceptance criteria.')
    ).slice(0, 420);

    const comparisonSummary = String(
      parsed?.comparisonSummary || cleanProse || headline
    ).slice(0, 6000);

    const rationale = String(
      parsed?.rationale ||
        (taggedApproach?.mechanism
          ? `${String(taggedApproach.mechanism)}${taggedApproach.tradeoffs ? ` (${String(taggedApproach.tradeoffs)})` : ''}`
          : headline)
    ).slice(0, 1600);

    return {
      judgeProvider,
      mode,
      verdict,
      headline,
      blindMap,
      comparisonSummary,
      scores,
      recommendation,
      rationale,
      judgedAt: new Date().toISOString(),
    };
  }

  /**
   * Reconciles interrupted pipelines on daemon boot AND heals legacy pipeline tasks whose primary
   * deliverables were overwritten by an Auto-Repair check turn or legacy upstream audit parser.
   */
  public reconcilePipelinesOnStartup(): void {
    for (const pipe of this.db.listPipelines()) {
      let mutated = false;
      let restartSummary: string | undefined;

      if (pipe.status === 'running') {
        for (const stage of pipe.stages) {
          if (stage.status === 'running') {
            stage.status = 'paused';
            pipe.activeStageId = stage.id;
          }
          for (const task of stage.tasks) {
            if (task.status === 'running') task.status = 'queued';
          }
        }
        pipe.status = 'paused_at_gate';
        mutated = true;
        restartSummary = 'Paused on daemon restart — resume when ready';
        this.db.db
          .prepare(
            "UPDATE runs SET status = 'awaiting_approval', outcome_summary = ? WHERE session_id = ?"
          )
          .run(restartSummary, pipe.id);
      }

      for (let sIdx = 0; sIdx < pipe.stages.length; sIdx++) {
        const stage = pipe.stages[sIdx];
        for (const task of stage.tasks) {
          if (task.status !== 'completed') continue;

          // Refresh changedFiles from worktree if present on disk and missing
          let changedFiles = task.approachCard?.filesChanged || [];
          if (
            stage.workspacePolicy !== 'readonly' &&
            task.worktreePath &&
            fs.existsSync(task.worktreePath)
          ) {
            const diff = this.git.getDiffSummary(
              task.worktreePath,
              task.baseCommitOverride || pipe.baseCommit || pipe.baseBranch,
              true
            );
            if (diff.files.length > 0 && changedFiles.length === 0) {
              changedFiles = diff.files.map((f) => f.path);
              mutated = true;
            }
          }

          // Recover primary deliverable when Auto-Repair previously clobbered resultExcerpt/approachCard
          if (stage.kind !== 'judge' && task.sessionId) {
            const currentExcerpt = task.resultExcerpt || '';
            const currentSummary = task.approachCard?.summary || '';
            const split = splitRepairPreamble(currentExcerpt);

            if (split.repairNote && split.deliverableText !== stripStructuredMarkers(currentExcerpt)) {
              task.repairNote = task.repairNote || split.repairNote;
              task.resultExcerpt = split.deliverableText;
              task.approachCard = parseApproachCard(currentExcerpt, changedFiles);
              mutated = true;
            } else if (
              looksLikeCheckRepairOnlyText(currentExcerpt) ||
              looksLikeCheckRepairOnlyText(currentSummary)
            ) {
              const solo = this.db.getSolo(task.sessionId, true);
              const substantiveMsgs = (solo?.messages || []).filter(
                (m) =>
                  m.provider !== 'user' &&
                  !String(m.author || '').includes('Tool / Thinking') &&
                  !String(m.author || '').includes('(Auto-Repair)') &&
                  !looksLikeCheckRepairOnlyText(m.text || '') &&
                  (m.text || '').trim().length > 180
              );
              const primaryMsg = substantiveMsgs.at(-1);
              if (primaryMsg?.text) {
                if (!task.repairNote && currentSummary) {
                  task.repairNote = currentSummary.slice(0, 220);
                }
                task.resultExcerpt = stripStructuredMarkers(primaryMsg.text).slice(-16000);
                task.approachCard = parseApproachCard(primaryMsg.text, changedFiles);
                mutated = true;
              }
            } else if (changedFiles.length > 0 && (task.approachCard?.filesChanged?.length || 0) === 0 && task.approachCard) {
              task.approachCard.filesChanged = changedFiles.slice(0, 24);
              mutated = true;
            }
          }

          // Upgrade legacy judge/audit tasks that lacked mode/verdict metadata
          if (
            stage.kind === 'judge' &&
            task.provider &&
            task.provider !== 'deferred' &&
            task.resultExcerpt &&
            (!task.judgment || !task.judgment.mode)
          ) {
            const upstreams = this.resolveUpstreamTasks(pipe, sIdx, task);
            const prevBlindMap = task.judgment?.blindMap || {};
            task.judgment = this.parseJudgeOutput(
              task.resultExcerpt,
              task.provider,
              prevBlindMap,
              upstreams,
              pipe.criteria.length
            );
            task.resultExcerpt =
              stripStructuredMarkers(task.resultExcerpt) || task.resultExcerpt;
            task.approachCard = {
              summary: (task.judgment.headline || task.judgment.comparisonSummary).slice(0, 420),
              mechanism: task.judgment.rationale.slice(0, 500),
              tradeoffs:
                task.judgment.recommendation.action === 'request_changes'
                  ? task.judgment.recommendation.requiredChanges.join(' · ').slice(0, 450)
                  : `Recommended action: ${task.judgment.recommendation.action}`,
              filesChanged: [],
            };
            mutated = true;
          }
        }
      }

      if (mutated) {
        this.db.upsertPipeline(pipe);
        this.syncRunRecord(pipe, restartSummary);
      }
    }
  }

  private mutateTask(
    pipelineId: string,
    stageIndex: number,
    taskIndex: number,
    fn: (task: PipelineTask) => void
  ) {
    if (this.cancelledPipelines.has(pipelineId)) return;
    const latest = this.db.getPipeline(pipelineId);
    if (!latest) return;
    const target = latest.stages[stageIndex]?.tasks[taskIndex];
    if (!target) return;
    fn(target);
    latest.updatedAt = new Date().toISOString();
    this.db.upsertPipeline(latest);
    if (this.activePipelines.has(pipelineId)) this.onPipelineRunning?.(pipelineId, latest);
    this.broadcast({ type: 'state.updated' });
  }

  public promotionBlockReason(
    pipeline: Pipeline,
    task: PipelineTask,
    opts?: { allowActive?: boolean }
  ): string | undefined {
    if (
      (!opts?.allowActive && this.isRunning(pipeline.id)) ||
      task.status !== 'completed' ||
      task.worktreeSetup?.status === 'removed'
    ) {
      return 'Choose a completed task with an available workspace after the stage settles.';
    }
    if (task.scopeViolations && task.scopeViolations.length > 0) {
      return `Cannot promote "${task.label}" with out-of-scope file edits (${task.scopeViolations.slice(0, 3).join(', ')}).`;
    }
    if (pipeline.checkCommands.length > 0 && task.worktreePath) {
      for (const cmd of pipeline.checkCommands) {
        const match = task.checks?.find((c) => c.command === cmd);
        if (!match) {
          return `Cannot promote "${task.label}" before required check "${cmd}" has run.`;
        }
        if (match.status !== 'pass') {
          return `Cannot promote "${task.label}" because required check "${cmd}" returned ${match.status}.`;
        }
      }
    }
    return undefined;
  }

  public promoteTask(
    pipelineId: string,
    taskId: string,
    opts?: { cleanupUnselectedWorktrees?: boolean }
  ): Pipeline {
    const pipeline = this.db.getPipeline(pipelineId);
    if (!pipeline) throw new Error('Pipeline not found.');
    const winner = pipeline.stages.flatMap((s) => s.tasks).find((t) => t.id === taskId);
    if (!winner) throw new Error('Selected task not found in pipeline.');
    const blockReason = this.promotionBlockReason(pipeline, winner);
    if (blockReason) throw Error(blockReason);

    pipeline.promotedTaskId = winner.id;
    pipeline.promotedWorktreePath = winner.worktreePath;
    pipeline.promotedBranchName = winner.branchName || pipeline.baseBranch;
    pipeline.status = 'completed';
    pipeline.updatedAt = new Date().toISOString();

    this.saveResult(pipeline);
    if (opts?.cleanupUnselectedWorktrees !== false)
      this.cleanPipelineWorktrees(pipeline, winner.worktreePath);
    this.broadcast({ type: 'state.updated' });
    return this.db.getPipeline(pipelineId)!;
  }

  private cleanPipelineWorktrees(pipeline: Pipeline, keep?: string) {
    for (const tree of this.cleanup.candidates(pipeline.projectId)) {
      if (tree.pipelineId !== pipeline.id || tree.worktreePath === keep) continue;
      const reason = this.cleanup.remove(tree);
      if (reason) this.broadcast({ type: 'toast', level: 'warn', message: 'Kept ' + tree.branchName + ' · ' + reason });
    }
  }

  public async appendSynthesisStage(
    pipelineId: string,
    params: {
      provider: RunProvider;
      agentOptions?: AgentOptions;
      sourceTaskIds?: string[];
      instruction?: string;
      autoExecute?: boolean;
    }
  ): Promise<Pipeline> {
    const pipeline = this.db.getPipeline(pipelineId);
    if (!pipeline) throw new Error('Pipeline not found.');

    const latestJudgment = pipeline.stages
      .filter((s) => s.kind === 'judge')
      .flatMap((s) => s.tasks)
      .map((t) => t.judgment)
      .findLast(Boolean);

    const defaultSources =
      params.sourceTaskIds && params.sourceTaskIds.length > 0
        ? params.sourceTaskIds
        : latestJudgment?.recommendation.action === 'synthesize'
          ? latestJudgment.recommendation.sourceTaskIds
          : pipeline.stages[0]?.tasks.filter((t) => t.status === 'completed').map((t) => t.id) || [];

    const synthPlan =
      params.instruction?.trim() ||
      (latestJudgment?.recommendation.action === 'synthesize'
        ? latestJudgment.recommendation.plan
        : 'Combine the strongest mechanisms, tests, and edge-case handling from the selected upstream solutions into one clean, verified implementation.');

    const isReadonlyPipeline =
      pipeline.stages.length > 0 && pipeline.stages.every((s) => s.workspacePolicy === 'readonly');
    const stageId = `${pipelineId}-synth-${pipeline.stages.length + 1}`;
    const newStage: PipelineStage = {
      id: stageId,
      title: `${pipeline.stages.length + 1}. Synthesize Hybrid Solution`,
      kind: 'synthesize',
      workspacePolicy: isReadonlyPipeline ? 'readonly' : 'integration_worktree',
      visibility: 'upstream',
      gate: 'auto',
      continueRule: 'all_succeeded',
      autoRepairOnCheckFail: !isReadonlyPipeline,
      status: 'pending',
      tasks: [
        {
          id: `${stageId}-t1`,
          label: `${agentName(params.provider)} Synthesizer`,
          provider: params.provider,
          agentOptions: params.agentOptions,
          instruction: synthPlan,
          inputTaskIds: defaultSources,
          status: 'draft',
        },
      ],
    };

    const updated = this.updatePlan(pipelineId, {
      stages: [...pipeline.stages, newStage],
      note: `Added synthesis stage (${agentName(params.provider)})`,
    });

    if (params.autoExecute !== false) {
      return this.execute(updated.id, { approveGateForStageId: stageId });
    }
    return updated;
  }

  public async runJudgeWithProvider(
    pipelineId: string,
    params: {
      provider: RunProvider;
      agentOptions?: AgentOptions;
      instruction?: string;
      addAsSecondOpinion?: boolean;
    }
  ): Promise<Pipeline> {
    const pipeline = this.db.getPipeline(pipelineId);
    if (!pipeline) throw new Error('Pipeline not found.');

    const pendingJudgeStage = !params.addAsSecondOpinion
      ? pipeline.stages.find((s) => s.kind === 'judge' && s.status !== 'completed')
      : undefined;

    if (pendingJudgeStage) {
      return this.execute(pipelineId, {
        approveGateForStageId: pendingJudgeStage.id,
        judgeProvider: params.provider,
        judgeAgentOptions: params.agentOptions,
        judgeInstruction: params.instruction,
      });
    }

    const stageId = `${pipelineId}-judge-${pipeline.stages.length + 1}`;
    const newJudgeStage: PipelineStage = {
      id: stageId,
      title: `${pipeline.stages.length + 1}. ${agentName(params.provider)} Judge Review`,
      kind: 'judge',
      workspacePolicy: 'readonly',
      visibility: 'blinded_anonymized',
      gate: 'auto',
      continueRule: 'all_succeeded',
      status: 'pending',
      tasks: [
        {
          id: `${stageId}-t1`,
          label: `${agentName(params.provider)} Judge`,
          provider: params.provider,
          agentOptions: params.agentOptions,
          instruction:
            params.instruction?.trim() ||
            'Compare the anonymized candidate solutions against the acceptance criteria and verification evidence, explain how each approach differs, and recommend a winner or synthesis plan.',
          status: 'draft',
        },
      ],
    };

    this.updatePlan(pipelineId, {
      stages: [...pipeline.stages, newJudgeStage],
      note: `Added ${agentName(params.provider)} Judge stage`,
    });
    return this.execute(pipelineId, {
      approveGateForStageId: stageId,
      judgeProvider: params.provider,
      judgeAgentOptions: params.agentOptions,
      judgeInstruction: params.instruction,
    });
  }

  public delete(pipelineId: string): boolean {
    const existing = this.db.getPipeline(pipelineId);
    if (!existing) return false;
    this.stop(pipelineId);
    this.resolveApprovalInboxGate(existing, 'dismissed');
    this.cleanPipelineWorktrees(existing);
    this.db.deletePipeline(pipelineId);
    this.broadcast({ type: 'state.updated' });
    return true;
  }

  public stop(pipelineId: string): { killed: number; pipeline?: Pipeline } {
    this.onPipelineRunning?.(pipelineId, null);
    if (this.activePipelines.has(pipelineId)) this.cancelledPipelines.add(pipelineId);
    let killed =
      cancelProcessesForTarget(pipelineId) +
      cancelProcessesForTarget(`${pipelineId}:dynamic-adapt`) +
      cancelProcessesForTarget(`${pipelineId}:planner`);
    const pipeline = this.db.getPipeline(pipelineId);
    if (pipeline) {
      for (const stage of pipeline.stages) {
        if (stage.status === 'running') stage.status = 'paused';
        for (const task of stage.tasks) {
          if (task.status === 'running') {
            task.status = 'queued';
            if (task.sessionId) {
              killed += cancelProcessesForTarget(task.sessionId);
            }
          }
        }
      }
      if (pipeline.status === 'running') {
        pipeline.status = 'paused_at_gate';
      }
      pipeline.updatedAt = new Date().toISOString();
      this.db.upsertPipeline(pipeline);
      this.syncRunRecord(pipeline, 'Stopped by user');
      this.broadcast({ type: 'state.updated' });
    }
    return { killed, pipeline };
  }
}
