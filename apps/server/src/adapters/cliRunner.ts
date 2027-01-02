import { projectMcpArgs } from '../db/projectMcp.js';
import { ContextTracker } from '../discovery/contextWindow.js';
import { waitForAgyLaunch } from '../services/agyLaunch.js';
import { startIsolatedRun } from '../apple/environment.js';
import { inputFilePath } from '../apple/launch.js';
import { modelArgs } from '../services/agentDefaults.js';
import { agyAutoDenied, agyFailure, agyLogDenied, agyPermissionFailure } from '../services/agyFailure.js';
import { codexLimit, codexLimited } from '../services/codexFailure.js';
import { runAcpTurn, type AcpTurn } from './acp.js';
import { runLimitMs, silenceLimitMs } from './runLimits.js';
import { isAcp, type RunProvider, type AgentOptions } from '@rodeo/protocol';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { AutonomyMode, LiveRunProgress, LiveStepItem, ProviderId } from '@rodeo/protocol';
import { buildUnattendedAgentEnv, ensureWorkspacesTrusted } from './agentBootstrap.js';

// Goal work uses the same native CLI permissions as an autonomous run.
// The launch environment owns filesystem/network isolation.
export function autonomousArgs(provider: ProviderId): string[] {
  return provider === 'codex'
    ? ['--dangerously-bypass-approvals-and-sandbox', '-c', 'web_search="live"']
    : ['--dangerously-skip-permissions'];
}

const binaryCache = new Map<ProviderId, string>();
const missingUntil = new Map<ProviderId, number>();
function executable(file: string) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
const startingTurns = new Map<string, Set<AbortController>>();
const activeTargetProcesses = new Map<string, Set<ChildProcess>>();
const cancelTurn = new WeakMap<ChildProcess, () => void>();

function activePgidDir(dataDir = process.env.RODEO_DATA_DIR || path.join(os.homedir(), '.rodeo')) {
  return path.join(dataDir, 'active-pgids');
}

// A PID can be reused between host restarts. Require the original group leader
// and its OS start time before each signal, including delayed escalation.
function groupLeaderStart(pid: number): string | undefined {
  try {
    const info = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pgid=,lstart='], {
      encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = /^(\d+)\s+(.+)$/.exec(info);
    if (match && Number(match[1]) === pid) return match[2];
  } catch {
    // An unverifiable process must be left alone.
  }
}

function trackDetachedPgid(child: ChildProcess, targetId?: string): () => void {
  const pid = child.pid;
  if (!pid || pid <= 1) return () => {};
  const leaderStart = groupLeaderStart(pid);
  if (!leaderStart) return () => {};
  const dir = activePgidDir();
  const marker = path.join(dir, `${pid}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      marker,
      JSON.stringify({ pgid: pid, leaderStart, hostPid: process.pid, targetId, startedAt: Date.now() }),
      { mode: 0o600 }
    );
  } catch {
    return () => {};
  }
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(marker, { force: true });
    } catch {
      // Best-effort cleanup
    }
  };
}

/**
 * Reaps detached agent process groups left behind by a crashed/SIGKILLed session host
 * before a cold-booted database marks their worktrees idle/queued again.
 */
export function reapOrphanedAgentProcessGroups(
  dataDir = process.env.RODEO_DATA_DIR || path.join(os.homedir(), '.rodeo')
): number {
  const dir = activePgidDir(dataDir);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let reaped = 0;
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const marker = path.join(dir, name);
    try {
      const parsed = JSON.parse(fs.readFileSync(marker, 'utf8')) as {
        pgid?: unknown;
        hostPid?: unknown;
        leaderStart?: unknown;
      };
      const { pgid, hostPid, leaderStart } = parsed;
      if (typeof hostPid !== 'number' || !Number.isSafeInteger(hostPid) || hostPid <= 1 ||
          typeof pgid !== 'number' || !Number.isSafeInteger(pgid) || pgid <= 1 ||
          name !== pgid + '.json' || typeof leaderStart !== 'string' || !leaderStart) {
        fs.rmSync(marker, { force: true });
        continue;
      }
      try {
        process.kill(hostPid, 0);
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue;
      }
      if (pgid !== process.pid && pgid !== process.ppid && groupLeaderStart(pgid) === leaderStart) {
        try {
          process.kill(-pgid, 'SIGTERM');
          reaped++;
          const killTimer = setTimeout(() => {
            try {
              if (groupLeaderStart(pgid) === leaderStart) process.kill(-pgid, 'SIGKILL');
            } catch {
              // Already exited
            }
          }, 500);
          killTimer.unref();
        } catch {
          // Process group already exited
        }
      }
      fs.rmSync(marker, { force: true });
    } catch {
      try {
        fs.rmSync(marker, { force: true });
      } catch {
        // Ignore
      }
    }
  }
  return reaped;
}

function terminateTurn(child: ChildProcess) {
  // Mark VM turns cancelled before signaling the CLI. A graceful guest exit
  // must never turn an interrupted run into a successful patch import.
  const cancel = cancelTurn.get(child);
  if (cancel) return cancel();
  const send = (sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try { child.kill(sig); } catch { /* already exited */ }
    }
  };
  send('SIGTERM');
  // Escalate to SIGKILL after 5s if the child ignores SIGTERM (DEF-10).
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      send('SIGKILL');
    }
  }, 5000);
  killTimer.unref();
  child.once('exit', () => clearTimeout(killTimer));
}

export const CODEX_DISABLE_GUI_PLUGINS_ARGS = [
  '-c',
  'plugins."computer-use@openai-bundled".enabled=false',
  '-c',
  'plugins."unified-computer-use@openai-bundled".enabled=false',
  '-c',
  'plugins."chrome@openai-bundled".enabled=false',
  '-c',
  'plugins."browser@openai-bundled".enabled=false',
];

export interface HeadlessSlotStream {
  slotKey: string;
  running: boolean;
  buffer: string;
  child?: ChildProcess;
  nativeSessionId?: string;
  updatedAt?: number;
}

const headlessSlotStreams = new Map<string, HeadlessSlotStream>();
const MAX_SLOT_BUFFER = 256 * 1024;
const MAX_IDLE_SLOT_STREAMS = 64;
const IDLE_SLOT_TTL_MS = 30 * 60_000;

function evictStaleSlotStreams() {
  const now = Date.now();
  const idle: [string, number][] = [];
  for (const [key, s] of headlessSlotStreams.entries()) {
    if (s.running) continue;
    const ts = s.updatedAt ?? 0;
    if (now - ts > IDLE_SLOT_TTL_MS) {
      headlessSlotStreams.delete(key);
    } else {
      idle.push([key, ts]);
    }
  }
  if (idle.length > MAX_IDLE_SLOT_STREAMS) {
    idle.sort((a, b) => a[1] - b[1]);
    for (const [key] of idle.slice(0, idle.length - MAX_IDLE_SLOT_STREAMS)) {
      headlessSlotStreams.delete(key);
    }
  }
}

export function getHeadlessSlotStream(
  keyOrPtyKey: string,
  nativeSessionId?: string
): HeadlessSlotStream | undefined {
  const exact = headlessSlotStreams.get(keyOrPtyKey);
  if (exact) return exact;

  // Match Solo `ptyKey` format `${soloId}:${provider}:${nativeId}:${autonomy}:${epoch}` (excluding `:zsh:`)
  if (!keyOrPtyKey.includes(':zsh:')) {
    const baseId = keyOrPtyKey.split(':')[0];
    if (baseId && headlessSlotStreams.has(baseId)) {
      return headlessSlotStreams.get(baseId);
    }
  }

  if (nativeSessionId) {
    for (const s of headlessSlotStreams.values()) {
      if (s.nativeSessionId === nativeSessionId) return s;
    }
  }
  return undefined;
}

export function stopHeadlessSlot(keyOrPtyKey: string, nativeSessionId?: string): boolean {
  const s = getHeadlessSlotStream(keyOrPtyKey, nativeSessionId);
  if (!s || !s.child) return false;
  terminateTurn(s.child);
  s.running = false;
  return true;
}

function summarizeToolList(tools: string[]): string | undefined {
  if (tools.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const t of tools) {
    const key = t.startsWith('bash(') ? 'Bash' : t;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const parts = Array.from(counts.entries())
    .slice(0, 5)
    .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name));
  const extra = counts.size > 5 ? ` +${counts.size - 5} more` : '';
  return `Tools: ${parts.join(', ')}${extra}`;
}

export function resolveCliBinary(provider: ProviderId): string | null {
  const cached = binaryCache.get(provider);
  if (cached && executable(cached)) return cached;
  if ((missingUntil.get(provider) ?? 0) > Date.now()) return null;
  const cmdName = provider === 'agy' ? 'agy' : provider;
  const candidates = [
    path.join(os.homedir(), '.local/bin', cmdName),
    `/opt/homebrew/bin/${cmdName}`,
    `/usr/local/bin/${cmdName}`,
  ];
  for (const c of candidates) {
    if (executable(c)) {
      binaryCache.set(provider, c);
      return c;
    }
  }
  try {
    const found = execFileSync('which', [cmdName], { encoding: 'utf8' }).trim();
    if (found && executable(found)) {
      binaryCache.set(provider, found);
      return found;
    }
  } catch {
    // not installed
  }
  binaryCache.delete(provider);
  missingUntil.set(provider, Date.now() + 5000);
  return null;
}

export function hasActiveAgents(): boolean {
  return startingTurns.size > 0 || activeTargetProcesses.size > 0;
}

export function isTargetProcessActive(targetId: string): boolean {
  const set = activeTargetProcesses.get(targetId);
  return startingTurns.has(targetId) || Boolean(set && set.size > 0);
}

export function registerTargetProcess(targetId: string, child: ChildProcess): () => void {
  let set = activeTargetProcesses.get(targetId);
  if (!set) {
    set = new Set();
    activeTargetProcesses.set(targetId, set);
  }
  set.add(child);
  return () => {
    const cur = activeTargetProcesses.get(targetId);
    cur?.delete(child);
    if (cur?.size === 0) activeTargetProcesses.delete(targetId);
  };
}

export function cancelProcessesForTarget(targetId: string): number {
  const starting = startingTurns.get(targetId);
  starting?.forEach(controller => controller.abort());
  const set = activeTargetProcesses.get(targetId);
  if (!set) return starting?.size ?? 0;
  for (const child of set) terminateTurn(child);
  activeTargetProcesses.delete(targetId);
  return set.size + (starting?.size ?? 0);
}

export interface HeadlessTurnOptions {
  projectMcp?: import('@rodeo/protocol').ProjectMcpServer[];
  workspace?: import('../services/worktreeSetup.js').WorktreeEnvironment;
  targetId?: string;
  messageId?: string;
  slotKey?: string;
  roleLabel?: string;
  provider: RunProvider;
  acp?: AcpTurn;
  cwd: string;
  prompt: string;
  imagePaths?: string[];
  filePaths?: string[];
  nativeSessionId?: string;
  autonomyMode?: AutonomyMode;
  isolatedPrototype?: boolean;
  settings?: AgentOptions;
  effort?: 'none' | 'low' | 'medium' | 'high';
  inactivityTimeoutMs?: number;
  onSessionId?: (nativeSessionId: string) => void;
  onAnsiStream?: (slotKey: string, ansiChunk: string) => void;
  onDelta?: (delta: string) => void;
  onTool?: (toolSummary: string) => void;
  onProgress?: (progress: LiveRunProgress) => void;
}

export interface HeadlessTurnResult {
  finalAnswer?: string;
  failure?: string;
  text: string;
  toolSummary?: string;
  steps?: LiveStepItem[];
  nativeSessionId?: string;
  exitCode: number;
  interrupted?: boolean;
}

export async function runHeadlessAgentTurn(opts: HeadlessTurnOptions): Promise<HeadlessTurnResult> {
    const provider = opts.provider;
    if (isAcp(provider)) {
      return runAcpTurn(opts, (child, stop) => {
        cancelTurn.set(child, stop);
        return opts.targetId ? registerTargetProcess(opts.targetId, child) : () => {};
      });
    }
    const bin = opts.isolatedPrototype ? provider : resolveCliBinary(provider);
    if (!bin) {
      const fallback = `[${opts.provider} CLI not found on PATH — switch to another agent or install '${opts.provider}']`;
      opts.onDelta?.(fallback);
      return { text: fallback, exitCode: 127, interrupted: true };
    }

    const exists = fs.existsSync(opts.cwd);
    if (opts.isolatedPrototype && (opts.nativeSessionId || !exists)) {
      return { text: 'An isolated prototype requires a new session in an existing worktree.', exitCode: 1, interrupted: true };
    }
    if (!exists) throw Error('Workspace directory is unavailable.');
    const safeCwd = path.resolve(opts.cwd);
    const autonomy: AutonomyMode = opts.autonomyMode || 'autonomous';

    // Pre-trust directory across Claude, Codex, and Antigravity BEFORE spawning!
    if (!opts.isolatedPrototype) ensureWorkspacesTrusted([safeCwd]);

    let args: string[] = [];
    if (opts.nativeSessionId?.startsWith('-')) throw Error('Invalid session ID');
    const flags = modelArgs(provider, opts.settings, opts.effort);
    // Claude's variadic --mcp-config must be followed by another option, never the prompt.
    const mcp = opts.isolatedPrototype ? [] : projectMcpArgs(provider, opts.projectMcp ?? []);
    if (provider === 'codex') flags.push(...mcp);

    let images = opts.imagePaths;
    let files = opts.filePaths;
    if (opts.isolatedPrototype) {
      let prompt = opts.prompt;
      images = images?.map((file, index) => {
        const staged = '/input/images/' + index + path.extname(file);
        prompt = prompt.replaceAll(file, staged);
        return staged;
      });
      files = files?.map((file, index) => {
        const staged = inputFilePath(file, index);
        prompt = prompt.replaceAll(file, staged);
        return staged;
      });
      opts = { ...opts, prompt };
    }
    // Only server-generated paths from this turn. Never derive CLI arguments from prompt text.
    if (provider === 'codex') {
      if (images?.length) flags.push(...images.map(file => `--image=${file}`));
    } else {
      const dirs = new Set([...(images ?? []), ...(files ?? [])].map(file => path.dirname(file)));
      for (const dir of dirs) flags.push('--add-dir', dir);
    }

    if (opts.provider === 'claude') {
      args = ['-p', ...mcp, '--output-format', 'stream-json', '--verbose', ...(autonomy === 'autonomous' ? [] : ['--no-chrome']), ...flags];
      if (autonomy === 'autonomous') {
        args.push(...autonomousArgs(provider));
      } else {
        args.push('--permission-mode', 'acceptEdits', '--permission-prompts', 'none');
      }
      if (opts.nativeSessionId) args.push('--resume', opts.nativeSessionId);
      args.push('--', opts.prompt);
    } else if (opts.provider === 'codex') {
      const permArgs = autonomy === 'autonomous'
        ? autonomousArgs(provider)
        : ['--approve-for-me', '-s', 'workspace-write'];
      if (opts.nativeSessionId) {
        args = [
          ...(autonomy === 'autonomous' ? [] : CODEX_DISABLE_GUI_PLUGINS_ARGS),
          'exec',
          'resume',
          '--json',
          '--trust',
          '--skip-git-repo-check',
          ...permArgs,
          ...flags,
          '--',
          opts.nativeSessionId,
          opts.prompt,
        ];
      } else {
        args = [
          ...(autonomy === 'autonomous' ? [] : CODEX_DISABLE_GUI_PLUGINS_ARGS),
          'exec',
          '--json',
          ...(opts.isolatedPrototype ? [] : ['--trust']),
          '--skip-git-repo-check',
          ...permArgs,
          ...flags,
          '--',
          opts.prompt,
        ];
      }
    } else {
      // Antigravity (`agy`): `-p <prompt>` MUST put prompt immediately after `-p`!
      args = ['--output-format', 'stream-json', ...flags];
      if (opts.effort && autonomy !== 'autonomous') {
        args.push('--disable-slash-commands');
      }
      if (autonomy === 'autonomous') {
        args.push(...autonomousArgs(provider));
      } else {
        args.push('--mode', 'accept-edits');
      }
      if (opts.nativeSessionId) args.push('--resume', opts.nativeSessionId);
      args.push('-p', opts.prompt);
    }

    let vm: Awaited<ReturnType<typeof startIsolatedRun>> | undefined;
    if (opts.isolatedPrototype || provider === 'agy') {
      const starting = new AbortController();
      const pending = startingTurns.get(opts.targetId ?? '') ?? new Set<AbortController>();
      pending.add(starting);
      if (opts.targetId) startingTurns.set(opts.targetId, pending);
      try {
        if (provider === 'agy') await waitForAgyLaunch(starting.signal);
        if (starting.signal.aborted) return { text: '', exitCode: 130, interrupted: true };
        if (opts.isolatedPrototype) {
          vm = await startIsolatedRun({
            signal: starting.signal,
            kind: 'agent', repo: safeCwd, provider, args, patch: true, images: opts.imagePaths, files: opts.filePaths,
          });
          cancelTurn.set(vm.child, vm.cancel);
          vm.child.stdin.end();
        }
      } catch (error) {
        if (starting.signal.aborted) return { text: '', exitCode: 130, interrupted: true };
        const text = error instanceof Error ? error.message : 'Isolated runner could not start.';
        opts.onDelta?.(text);
        return { text, exitCode: 1 };
      } finally {
        pending.delete(starting);
        if (opts.targetId && !pending.size) startingTurns.delete(opts.targetId);
      }
    }
    // Spawn in its own detached Unix process group (`setsid`) so restarting Rodeo Server
    // NEVER sends SIGKILL (Exit code 137) to an in-flight Claude/Codex/Antigravity turn!
    const child = vm?.child ?? spawn(bin, args, {
      cwd: safeCwd,
      env: buildUnattendedAgentEnv({}, opts.workspace?.env),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!vm) {
      const untrackPgid = trackDetachedPgid(child, opts.targetId);
      child.once('exit', untrackPgid);
      child.once('close', untrackPgid);
      child.once('error', untrackPgid);
    }

    return readAgentTurn(opts, child, safeCwd, vm);
}

// Keep guest prompts out of process arguments and staged task files. Antigravity
// accepts one JSON message per line. A multiline prompt must stay a single turn.
export function guestCliRequest(provider: ProviderId, prompt: string) {
  const args = provider === 'codex' ? [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check',
    '--ignore-user-config', '--sandbox', 'read-only', '--model', 'gpt-5.4',
    '--disable', 'memories', '-c', 'memories.use_memories=false',
    '-c', 'memories.generate_memories=false', '-c', 'history.persistence="none"',
    '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks',
    '--disable', 'shell_tool', '--disable', 'multi_agent',
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"',
    '-c', 'mcp_servers.rodeo_workspace.command="/usr/local/bin/node"',
    '-c', 'mcp_servers.rodeo_workspace.args=["/input/relay.cjs"]',
    '-c', 'mcp_servers.rodeo_workspace.required=true',
    '-c', 'mcp_servers.rodeo_workspace.default_tools_approval_mode="approve"',
    '-',
  ] : [
    '--output-format', 'stream-json',
    ...(provider === 'agy' ? ['--input-format', 'stream-json'] : ['--verbose', '--model', 'sonnet']),
  ];
  const input = provider === 'agy'
    ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
    : prompt;
  return { args, input };
}

function readAgentTurn(
  opts: HeadlessTurnOptions,
  child: ChildProcess & { stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream },
  safeCwd: string,
  vm?: Awaited<ReturnType<typeof startIsolatedRun>>,
  onAgentMessage?: (message: string) => void
): Promise<HeadlessTurnResult> {
  const provider = opts.provider;
  const autonomy = opts.autonomyMode || 'autonomous';
  const redact = opts.workspace?.redact ?? (text => text);
  const startedAtMs = Date.now();
  return new Promise((resolve) => {
    if (opts.targetId) {
      const set = activeTargetProcesses.get(opts.targetId) || new Set<ChildProcess>();
      set.add(child);
      activeTargetProcesses.set(opts.targetId, set);
    }

    const pushAnsi = (raw: string) => {
      if (!opts.slotKey || !raw) return;
      const crlf = raw.replace(/\r?\n/g, '\r\n');
      const cur = headlessSlotStreams.get(opts.slotKey) || {
        slotKey: opts.slotKey,
        running: true,
        buffer: '',
        child,
      };
      cur.buffer += crlf;
      if (cur.buffer.length > MAX_SLOT_BUFFER) {
        cur.buffer = cur.buffer.slice(cur.buffer.length - MAX_SLOT_BUFFER);
      }
      headlessSlotStreams.set(opts.slotKey, cur);
      opts.onAnsiStream?.(opts.slotKey, crlf);
    };

    if (opts.slotKey) {
      evictStaleSlotStreams();
      headlessSlotStreams.set(opts.slotKey, {
        slotKey: opts.slotKey,
        running: true,
        buffer: headlessSlotStreams.get(opts.slotKey)?.buffer || '',
        child,
        nativeSessionId: opts.nativeSessionId,
        updatedAt: Date.now(),
      });
      pushAnsi(
        `\r\n\x1b[1;36m━━━ [${opts.provider.toUpperCase()}${
          opts.roleLabel ? ` • ${opts.roleLabel}` : ''
        }] Running Turn in ${safeCwd} ━━━\x1b[0m\r\n`
      );
    }

    let fullText = '';
    let claudeAuthFailed = false;
    let finalAnswer: string | undefined;
    let guestResponse = '';
    let failure: string | undefined;
    const toolsUsed: string[] = [];
    let detectedSessionId = opts.nativeSessionId;
    let notifiedSessionId = false;
    let lineBuf = '';
    let stderrBuf = '';
    let stepCount = 0;
    let lastEventAtMs = startedAtMs;
    let currentPhase: LiveRunProgress['phase'] = 'starting';
    let currentHeadline = `Starting ${opts.provider.toUpperCase()} CLI in ${path.basename(safeCwd)}…`;
    let currentDetail = '';
    let liveModel = opts.nativeSessionId ? undefined : opts.settings?.model || undefined;
    // Claude stream-json normally omits the user prompt passed via -p.
    const tracker = new ContextTracker(provider === 'claude' ? opts.prompt : undefined);
    let liveOutputTokens: number | undefined;
    let liveCostUsd: number | undefined;
    const recentSteps: LiveStepItem[] = [];
    let sawCleanEndResult = false;
    let timeoutReason = '';

    const pushLiveStep = (item: Omit<LiveStepItem, 'timestamp'>) => {
      recentSteps.push({ ...item, timestamp: new Date().toISOString() });
      if (recentSteps.length > 30) {
        recentSteps.shift();
      }
    };

    const emitProgress = (
      phase: LiveRunProgress['phase'],
      headline?: string,
      detail?: string
    ) => {
      currentPhase = phase;
      if (headline) currentHeadline = headline;
      if (detail !== undefined) currentDetail = detail;
      if (opts.targetId && opts.onProgress) {
        const contextWindow = tracker.snapshot;
        opts.onProgress({
          targetId: opts.targetId,
          messageId: opts.messageId,
          provider: opts.provider,
          pid: child.pid,
          model: tracker.model ?? liveModel,
          contextWindow,
          contextTokens: contextWindow?.usedTokens,
          outputTokens: liveOutputTokens,
          costUsd: liveCostUsd,
          phase: currentPhase,
          stepCount,
          headline: currentHeadline,
          detail: currentDetail || undefined,
          toolSummary: summarizeToolList(toolsUsed),
          recentSteps: recentSteps.slice(-20),
          startedAtMs,
          lastEventAtMs,
        });
      }
    };

    let lastRespondingProgressMs = 0;
    emitProgress('starting', currentHeadline);

    const notifySessionIdIfNew = (candId?: unknown) => {
      if (typeof candId === 'string' && candId.length > 4) {
        const changed = detectedSessionId !== candId;
        detectedSessionId = candId;
        if ((changed || !notifiedSessionId) && detectedSessionId) {
          notifiedSessionId = true;
          if (opts.slotKey) {
            const cur = headlessSlotStreams.get(opts.slotKey);
            if (cur) cur.nativeSessionId = detectedSessionId;
          }
          pushAnsi(`\x1b[90m● Session ID locked: ${detectedSessionId}\x1b[0m\r\n\r\n`);
          opts.onSessionId?.(detectedSessionId);
        }
      }
    };

    const handleJsonLine = (rawLine: string) => {
      const trimmed = redact(rawLine.trim());
      if (!trimmed) return;
      if (!trimmed.startsWith('{')) {
        if (provider === 'agy' && agyAutoDenied(trimmed)) {
          failure = agyPermissionFailure;
          return;
        }
        fullText += (fullText ? '\n' : '') + trimmed;
        opts.onDelta?.(trimmed + '\n');
        pushAnsi(trimmed + '\n');
        return;
      }

      try {
        // Redact payload strings after decoding JSON escapes. Leave event
        // discriminators and native resume IDs intact even for short values.
        const ev = JSON.parse(rawLine, opts.workspace
          ? (key, value) => typeof value === 'string' && !/^(type|subtype|event|state|step_type|session_?id|thread_id|conversation_?id)$/i.test(key)
            ? redact(value) : value
          : undefined);

        // Native session / thread / conversation ID extraction (emitted within ~300ms on init!)
        const candId =
          ev.session_id ||
          ev.sessionId ||
          ev.thread_id ||
          ev.conversation_id ||
          ev.conversationId ||
          ev.init?.conversation_id ||
          ev.step_update?.conversation_id ||
          ev.result?.conversation_id;
        if (!vm) notifySessionIdIfNew(candId);

        tracker.read(ev);
        if (ev.subtype === 'compact_boundary' || ev.type === 'compacted') {
          emitProgress('thinking', 'Context compacted');
          return;
        }

        // 1. Antigravity (`agy --output-format stream-json`) events
        if (provider === 'agy' && (ev.event === 'error' ||
          (ev.event === 'result' && ev.result?.status && ev.result.status !== 'SUCCESS'))) {
          const error = ev.result?.error ?? ev.error ?? ev.message ?? ev.result?.response;
          const message = String(error?.message ?? error ?? '');
          failure = agyAutoDenied(message) || /^permission check failed for /i.test(message)
            ? agyPermissionFailure
            : agyFailure(error?.code === 429 ? 'HTTP 429 ' + message : message) ?? 'Antigravity reported a failed turn.';
          return;
        }
        if (ev.event === 'step_update' && ev.step_update) {
          const su = ev.step_update;
          if (provider === 'agy' && /^permission check failed for /i.test(su.error?.message ?? su.error)) {
            failure = agyPermissionFailure;
          }
          if (typeof su.text_delta === 'string' && su.text_delta.length > 0) {
            if (onAgentMessage && su.step_type === 'agent_response') {
              guestResponse = (guestResponse + su.text_delta).slice(0, 16000);
              onAgentMessage(guestResponse);
            }
            fullText += su.text_delta;
            opts.onDelta?.(su.text_delta);
            pushAnsi(su.text_delta);
            const nowMs = Date.now();
            if (currentPhase !== 'responding' || nowMs - lastRespondingProgressMs >= 1000) {
              lastRespondingProgressMs = nowMs;
              emitProgress('responding', 'Streaming response…', fullText.slice(-180));
            }
          }
          if (su.tool_name || (su.step_type && su.step_type !== 'user_input' && su.step_type !== 'agent_response')) {
            const tName = String(su.tool_name || su.step_type);
            stepCount++;
            toolsUsed.push(tName);
            opts.onTool?.(summarizeToolList(toolsUsed) || 'Tools: active');
            const isErr = su.state === 'ERROR' || Boolean(su.error);
            const isDone = su.state === 'COMPLETED' || su.state === 'DONE' || isErr;
            const errText = su.error ? String(su.error?.message ?? su.error).slice(0, 2000) : undefined;
            pushLiveStep({
              index: stepCount,
              kind: isDone ? 'tool_output' : 'tool_call',
              toolName: su.tool_name ? String(su.tool_name) : undefined,
              title: isErr && errText ? errText.slice(0, 180) : tName,
              body: errText,
              isError: isErr,
            });
            emitProgress(
              isDone ? 'tool_result' : 'tool_running',
              `Step #${stepCount} • ${isDone ? 'Finished' : 'Running'} ${tName}`
            );
            if (su.state === 'ACTIVE') {
              pushAnsi(`\r\n\x1b[33m⚙ Executing ${tName}…\x1b[0m\r\n`);
            }
          }
          return;
        }
        if (ev.event === 'result' && ev.result) {
          if (provider === 'agy' && typeof ev.result.response === 'string' && agyAutoDenied(ev.result.response)) {
            failure = agyPermissionFailure;
            return;
          }
          sawCleanEndResult = true;
          if (typeof ev.result.response === 'string') finalAnswer = ev.result.response;
          if (!fullText.trim() && typeof ev.result.response === 'string') {
            fullText = ev.result.response;
            opts.onDelta?.(ev.result.response);
            pushAnsi(ev.result.response + '\n');
          }
          return;
        }
        if (ev.event === 'init') {
          emitProgress('thinking', 'Session initialized — planning first step…');
          return;
        }

        // 2. Claude Code (`claude -p --output-format stream-json`) events
        if (provider === 'claude' && ev.error === 'authentication_failed') claudeAuthFailed = true;
        if (ev.type === 'system' && ev.subtype === 'init') {
          if (ev.model) liveModel = String(ev.model);
          emitProgress('thinking', `Claude initialized (${liveModel || 'CLI default'}) — reasoning…`);
          return;
        }
        if (ev.type === 'assistant' && ev.message?.content) {
          if (ev.message.model) liveModel = String(ev.message.model);
          if (ev.message.usage) {
            const u = ev.message.usage;
            if (u.output_tokens) {
              liveOutputTokens = (liveOutputTokens || 0) + Number(u.output_tokens);
            }
          }
          for (const part of ev.message.content) {
            if (part.type === 'text' && part.text) {
              stepCount++;
              const delta = String(part.text);
              if (!ev.error) onAgentMessage?.(delta);
              fullText += (fullText ? '\n' : '') + delta;
              opts.onDelta?.(delta);
              pushAnsi(delta + '\n');
              pushLiveStep({
                index: stepCount,
                kind: 'text',
                title: delta.replace(/\s+/g, ' ').slice(0, 140),
                body: delta.slice(0, 1200),
              });
              emitProgress(
                'responding',
                `Step #${stepCount} • Agent status update`,
                delta.replace(/\s+/g, ' ').slice(0, 220)
              );
            } else if (part.type === 'thinking' && part.thinking) {
              const rawThink = String(part.thinking).trim();
              const thinkClean = rawThink.replace(/\s+/g, ' ').trim();
              pushAnsi(`\x1b[2;37m✻ Thinking: ${thinkClean.slice(0, 300)}…\x1b[0m\n`);
              pushLiveStep({
                index: stepCount + 1,
                kind: 'thinking',
                title: thinkClean.slice(0, 140),
                body: rawThink.slice(0, 2000),
              });
              emitProgress(
                'thinking',
                `Step #${stepCount + 1} • Thinking…`,
                thinkClean.slice(0, 240)
              );
            } else if (part.type === 'tool_use' && part.name) {
              stepCount++;
              const tName = String(part.name);
              toolsUsed.push(tName);
              opts.onTool?.(summarizeToolList(toolsUsed) || 'Tools: active');
              const inp = (part.input || {}) as Record<string, unknown>;
              const richArg =
                tName === 'Bash'
                  ? String(inp.description || inp.command || '').replace(/\s+/g, ' ').slice(0, 140)
                  : String(inp.file_path || inp.path || inp.pattern || JSON.stringify(inp)).slice(
                      0,
                      140
                    );
              const formattedBody =
                tName === 'Bash' && inp.command
                  ? `$ ${String(inp.command)}`
                  : JSON.stringify(inp, null, 2).slice(0, 3000);
              pushAnsi(`\x1b[33m● [Step #${stepCount}] ${tName}: ${richArg}\x1b[0m\n`);
              pushLiveStep({
                index: stepCount,
                kind: 'tool_call',
                toolName: tName,
                title: `${tName}: ${richArg || 'executing…'}`,
                body: formattedBody,
              });
              emitProgress(
                'tool_running',
                `Step #${stepCount} • ${tName}: ${richArg || 'executing…'}`,
                tName === 'Bash' && inp.command
                  ? `$ ${String(inp.command).replace(/\s+/g, ' ').slice(0, 220)}`
                  : undefined
              );
            }
          }
          return;
        }
        if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
          // Tool result finished -> Claude is now sending next API turn!
          for (const part of ev.message.content) {
            if (part?.type === 'tool_result') {
              const rawOut =
                typeof part.content === 'string'
                  ? part.content
                  : Array.isArray(part.content)
                    ? part.content.map((c: any) => c?.text || '').join('\n')
                    : '';
              const outClean = rawOut.replace(/\s+/g, ' ').trim().slice(0, 220);
              const isErr =
                Boolean(part.is_error) ||
                /\b(Exit code [1-9]\d*|Traceback \(most recent|TimeoutError:|\[error\])/i.test(
                  rawOut
                );
              if (outClean) {
                pushAnsi(`\x1b[90m  ↳ ${outClean}\x1b[0m\n`);
              }
              pushLiveStep({
                index: stepCount,
                kind: 'tool_output',
                title: outClean || '(empty output)',
                body: rawOut.slice(0, 4000),
                isError: isErr,
              });
              emitProgress(
                'waiting_api',
                `Step #${stepCount} finished • Waiting on Claude reasoning for next step…`,
                outClean ? `Last output: ${outClean}` : undefined
              );
            }
          }
          return;
        }
        if (ev.type === 'result') {
          sawCleanEndResult = !ev.is_error;
          if (typeof ev.result === 'string') finalAnswer = ev.result;
          if (typeof ev.total_cost_usd === 'number') liveCostUsd = ev.total_cost_usd;
          if (typeof ev.result === 'string' && !fullText.trim()) {
            fullText = ev.result;
            opts.onDelta?.(ev.result);
            pushAnsi(ev.result + '\n');
          }
          return;
        }

        // 3. OpenAI Codex (`codex exec --json`) events
        if (ev.item?.type === 'mcp_tool_call' && ev.item.server === 'rodeo_workspace') {
          if (ev.type === 'item.started') {
            stepCount++;
            pushLiveStep({ index: stepCount, kind: 'tool_call', toolName: 'workspace', title: 'Working in /workspace' });
            emitProgress('tool_running', 'Working in /workspace');
          } else if (ev.type === 'item.completed') {
            toolsUsed.push('workspace');
            pushLiveStep({
              index: stepCount,
              kind: 'tool_output',
              title: ev.item.error ? String(ev.item.error).slice(0, 180) : 'Workspace step finished',
              isError: Boolean(ev.item.error),
            });
            emitProgress('tool_result', 'Workspace step finished');
          }
          return;
        }
        if (ev.type === 'item.started' && ev.item?.type === 'command_execution' && ev.item.command) {
          stepCount++;
          const cmdShort = String(ev.item.command).replace(/\s+/g, ' ').slice(0, 140);
          pushLiveStep({
            index: stepCount,
            kind: 'tool_call',
            toolName: 'Shell',
            title: cmdShort,
            body: `$ ${String(ev.item.command)}`,
          });
          emitProgress('tool_running', `Step #${stepCount} • Bash: ${cmdShort}`);
          return;
        }
        if (ev.type === 'item.completed' && ev.item) {
          if (ev.item.type === 'agent_message' && ev.item.text) {
            stepCount++;
            const delta = String(ev.item.text);
            finalAnswer = delta;
            onAgentMessage?.(delta);
            fullText += (fullText ? '\n' : '') + delta;
            opts.onDelta?.(delta);
            pushAnsi(delta + '\n');
            pushLiveStep({
              index: stepCount,
              kind: 'text',
              title: delta.replace(/\s+/g, ' ').slice(0, 140),
              body: delta.slice(0, 1200),
            });
            emitProgress(
              'responding',
              `Step #${stepCount} • Agent update`,
              delta.replace(/\s+/g, ' ').slice(0, 200)
            );
          } else if (ev.item.type === 'command_execution' && ev.item.command) {
            const cmdShort = String(ev.item.command).slice(0, 140);
            toolsUsed.push(`bash(${cmdShort.slice(0, 28)})`);
            opts.onTool?.(summarizeToolList(toolsUsed) || 'Executed bash');
            pushAnsi(`\x1b[33m$ ${cmdShort}\x1b[0m\n`);
            const aggOut = String(ev.item.aggregated_output ?? ev.item.aggregatedOutput ?? '');
            const exitCode = ev.item.exit_code ?? ev.item.exitCode;
            const isErr = typeof exitCode === 'number' && exitCode !== 0;
            const outClean = aggOut.replace(/\s+/g, ' ').trim().slice(0, 200);
            if (aggOut) {
              pushAnsi(`\x1b[90m${aggOut.slice(0, 400)}\x1b[0m\n`);
            }
            pushLiveStep({
              index: stepCount,
              kind: 'tool_output',
              title: isErr
                ? `Exit code ${exitCode}${outClean ? ' · ' + outClean : ''}`
                : outClean || '(empty output)',
              body: aggOut ? aggOut.slice(0, 4000) : undefined,
              isError: isErr,
            });
            emitProgress(
              'waiting_api',
              `Step #${stepCount} command done • Reasoning next step…`,
              outClean
            );
          } else if (ev.item.type === 'file_change') {
            stepCount++;
            toolsUsed.push('file_edit');
            opts.onTool?.(summarizeToolList(toolsUsed) || 'Tools: active');
            pushAnsi(`\x1b[32m✎ Applied file edit\x1b[0m\n`);
            pushLiveStep({
              index: stepCount,
              kind: 'tool_call',
              toolName: 'fileChange',
              title: 'Applied file edit',
            });
            emitProgress('tool_result', `Step #${stepCount} • Applied file edit`);
          }
          return;
        }
        if (ev.type === 'turn.completed') {
          sawCleanEndResult = true;
          return;
        }
        if (ev.type === 'turn.failed' && codexLimited(ev.error?.message)) {
          failure = codexLimit;
          return;
        }

        // Generic fallbacks
        if (typeof ev.delta === 'string') {
          fullText += ev.delta;
          opts.onDelta?.(ev.delta);
          return;
        }
        if (typeof ev.text === 'string' && ev.type !== 'user') {
          fullText += ev.text;
          opts.onDelta?.(ev.text);
          return;
        }
      } catch {
        fullText += (fullText ? '\n' : '') + trimmed;
        opts.onDelta?.(trimmed);
      }
    };

    // Every line of output starts this over.
    const INACTIVITY_MS = opts.inactivityTimeoutMs ?? silenceLimitMs;

    let inactivityTimer: NodeJS.Timeout | undefined;
    const armInactivityWatchdog = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        timeoutReason = `no output for ${Math.round(INACTIVITY_MS / 60_000)} minutes`;
        terminateTurn(child);
      }, INACTIVITY_MS);
    };
    armInactivityWatchdog();

    const maxWallTimer = setTimeout(() => {
      timeoutReason = `ran for ${runLimitMs / 3_600_000} hours`;
      terminateTurn(child);
    }, runLimitMs);

    // Live 3-second heartbeat so UI always displays live PID health, elapsed clock, and silence duration
    const heartbeatTimer = setInterval(() => {
      emitProgress(currentPhase);
    }, 3000);

    const stdoutDecoder = new StringDecoder('utf8');
    child.stdout.on('data', (chunk: Buffer) => {
      lastEventAtMs = Date.now();
      armInactivityWatchdog();
      lineBuf += stdoutDecoder.write(chunk);
      let idx: number;
      while ((idx = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 1);
        handleJsonLine(line);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      lastEventAtMs = Date.now();
      armInactivityWatchdog();
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', () => { stderrBuf += 'Agent process could not start.'; });
    child.on('close', async (code, signal) => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      clearTimeout(maxWallTimer);
      clearInterval(heartbeatTimer);
      if (lineBuf.trim()) handleJsonLine(lineBuf);
      if (vm && (child.killed || signal || code !== 0)) {
        code = code || 1;
        sawCleanEndResult = false;
      }
      cancelTurn.delete(child);
      try {
        await vm?.finished;
      } catch (error) {
        code = 1;
        sawCleanEndResult = false;
        const notice = '\n' + (error instanceof Error ? error.message : 'VM changes could not be saved.');
        fullText += notice;
        opts.onDelta?.(notice);
      }
      if (opts.targetId) {
        const set = activeTargetProcesses.get(opts.targetId);
        set?.delete(child);
        if (set?.size === 0) activeTargetProcesses.delete(opts.targetId);
      }
      if (provider === 'agy' && !vm && !signal && !timeoutReason) {
        if (agyAutoDenied(stderrBuf) || (
          autonomy === 'supervised' && detectedSessionId && !failure &&
          await agyLogDenied(startedAtMs, Date.now(), detectedSessionId)
        )) {
          failure = agyPermissionFailure;
        } else if (code !== 0 && !failure) {
          failure = agyFailure(stderrBuf);
        }
      }
      // Claude can assign a session ID before sign-in fails. An ID alone is not a checkpoint.
      if (!vm && !failure && provider === 'claude' && code !== 0 &&
          (claudeAuthFailed || /^Not logged in\b.*\/login/i.test(fullText.trim()))) {
        failure = 'Claude needs to sign in. Check `claude auth status` in the account running Rodeo. If you are already signed in, start Rodeo with your usual `HOME`. Use `RODEO_DATA_DIR` for separate Rodeo data. Then retry your message.';
      }
      if (failure) {
        code = code || 1;
        sawCleanEndResult = false;
        const notice = (fullText.trim() ? '\n\n' : '') + failure;
        fullText += notice;
        opts.onDelta?.(notice);
        pushAnsi('\r\n' + failure + '\r\n');
      } else if (!fullText.trim() && stderrBuf.trim()) {
        stderrBuf = redact(stderrBuf);
        const cleanErr = stderrBuf
          .split('\n')
          .filter((l) => !l.includes('WARN ') && l.trim())
          .join('\n')
          .trim();
        fullText = (cleanErr || stderrBuf.trim()).slice(0, 1500);
      }

      const wasInterrupted = Boolean(
        timeoutReason || (!sawCleanEndResult && (signal || (!failure && code !== null && code !== 0)))
      );
      if (wasInterrupted) {
        const why =
          timeoutReason ||
          (signal ? `terminated by signal ${signal}` : `exited with non-zero code ${code}`);
        const notice = vm ? '\nIsolated run stopped (' + why + '). No changes were imported.' : `\n\n---\n> ⚠️ **Run Interrupted (${why})** after ${stepCount} step(s). Session checkpoint is saved${
          detectedSessionId ? ` (\`${detectedSessionId.slice(0, 8)}\`)` : ''
        } — click **▶ Continue Run** (or send \`continue remaining phases\`) to resume right where it stopped.`;
        fullText = (fullText.trim() ? fullText.trim() : '(Interrupted before final summary)') + notice;
        opts.onDelta?.(notice);
        pushAnsi(`\r\n\x1b[1;33m⚠ Run interrupted: ${why}\x1b[0m\r\n`);
      }

      emitProgress('done', failure || 'Turn finished');

      if (opts.slotKey) {
        const cur = headlessSlotStreams.get(opts.slotKey);
        if (cur) {
          cur.running = false;
          cur.child = undefined;
          cur.updatedAt = Date.now();
        }
        pushAnsi(failure || wasInterrupted || code !== 0
          ? '\r\n\x1b[1;31mTurn failed\x1b[0m\r\n'
          : `\r\n\x1b[1;32m✓ Turn completed (exit ${code ?? 0})${
            detectedSessionId ? ` • Ready for interactive TUI (--resume ${detectedSessionId.slice(0, 8)})` : ''
          }\x1b[0m\r\n`
        );
        evictStaleSlotStreams();
      }
      resolve({
        failure,
        finalAnswer: sawCleanEndResult && finalAnswer ? redact(finalAnswer.trim()) : undefined,
        text: redact(fullText.trim()) || '(Turn completed with no text output)',
        toolSummary: summarizeToolList(toolsUsed),
        nativeSessionId: detectedSessionId,
        exitCode: timeoutReason || signal ? 1 : (code ?? 1),
        interrupted: wasInterrupted,
      });
    });
  });
}
