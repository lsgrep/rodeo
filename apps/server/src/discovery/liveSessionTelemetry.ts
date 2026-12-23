import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionTelemetry, SoloSession } from '@rodeo/protocol';

const HOME = os.homedir();

export interface LiveClaudePidInfo {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status: string;
  version?: string;
  updatedAt?: number;
}

function isPidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

/**
 * Scans ~/.claude/sessions/*.json and verifies active macOS PIDs via `kill(pid, 0)`.
 * Maps sessionId -> live running Claude Code CLI process info!
 */
export function scanLiveClaudeProcesses(): Map<string, LiveClaudePidInfo> {
  const result = new Map<string, LiveClaudePidInfo>();
  const dir = path.join(HOME, '.claude/sessions');
  if (!fs.existsSync(dir)) return result;

  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return result;
  }

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const obj = JSON.parse(raw);
      const pid = Number(obj.pid);
      const sessionId = String(obj.sessionId || '');
      if (!sessionId || !isPidAlive(pid)) continue;

      const prev = result.get(sessionId);
      const updatedAt = Number(obj.updatedAt || obj.startedAt || 0);
      if (!prev || updatedAt >= (prev.updatedAt || 0)) {
        result.set(sessionId, {
          pid,
          sessionId,
          cwd: String(obj.cwd || ''),
          name: obj.name ? String(obj.name) : undefined,
          status: String(obj.status || 'idle'),
          version: obj.version ? String(obj.version) : undefined,
          updatedAt,
        });
      }
    } catch {
      // ignore malformed or disappearing pid file
    }
  }
  return result;
}

/**
 * Reads the head and tail of a transcript JSONL to extract exact projectRootCwd,
 * latest model, context window token usage, gitBranch, and CLI version.
 */
export function inspectJsonlTelemetry(transcriptPath?: string): {
  projectRootCwd?: string;
  lastSubdirCwd?: string;
  model?: string;
  effort?: string;
  cliVersion?: string;
  gitBranch?: string;
  contextTokens?: number;
  outputTokens?: number;
  totalCostUsd?: number;
  totalDurationSec?: number;
} {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return {};

  let fd: number | undefined;
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size === 0) return {};
    fd = fs.openSync(transcriptPath, 'r');

    // 1. Read first 48KB for the initial project root CWD (critical for `claude --resume`)
    const headLen = Math.min(stat.size, 48 * 1024);
    const headBuf = Buffer.alloc(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);
    let projectRootCwd: string | undefined;
    for (const line of headBuf.toString('utf8').split('\n')) {
      if (!line.includes('"cwd"')) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.cwd === 'string' && o.cwd.startsWith('/')) {
          projectRootCwd = o.cwd;
          break;
        }
      } catch {
        // ignore
      }
    }

    // 2. Read last 220KB for latest model, token usage, gitBranch, version, and lastSubdirCwd
    const tailStart = Math.max(0, stat.size - 220 * 1024);
    const tailLen = stat.size - tailStart;
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailStart);
    const tailLines = tailBuf.toString('utf8').split('\n').filter(Boolean);
    if (tailStart > 0) tailLines.shift();

    let lastSubdirCwd: string | undefined;
    let model: string | undefined;
    let effort: string | undefined;
    let cliVersion: string | undefined;
    let gitBranch: string | undefined;
    let contextTokens: number | undefined;
    let outputTokens: number | undefined;
    let totalCostUsd: number | undefined;
    let totalDurationSec: number | undefined;

    for (const line of tailLines) {
      if (line.length > 300_000) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.cwd === 'string') lastSubdirCwd = o.cwd;
        if (typeof o.gitBranch === 'string' && o.gitBranch) gitBranch = o.gitBranch;
        if (typeof o.version === 'string') cliVersion = o.version;
        if (typeof o.model === 'string') model = o.model;

        // Claude assistant turn
        if (o.type === 'assistant' && o.message) {
          if (o.message.model) model = String(o.message.model);
          const u = o.message.usage;
          if (u) {
            const ctx =
              (Number(u.input_tokens) || 0) +
              (Number(u.cache_creation_input_tokens) || 0) +
              (Number(u.cache_read_input_tokens) || 0);
            if (ctx > 0) contextTokens = ctx;
            if (u.output_tokens) outputTokens = Number(u.output_tokens);
          }
        }
        // Antigravity PLANNER_RESPONSE
        if (o.type === 'PLANNER_RESPONSE') {
          if (o.model) model = String(o.model);
          const ctx = (Number(o.input_tokens) || 0) + (Number(o.cache_read_tokens) || 0);
          if (ctx > 0) contextTokens = ctx;
          if (o.output_tokens) outputTokens = Number(o.output_tokens);
        }
        // Claude cost-state telemetry
        if (o.type === 'cost-state') {
          if (typeof o.totalCostUSD === 'number') totalCostUsd = o.totalCostUSD;
          if (typeof o.totalDuration === 'number') {
            totalDurationSec = Math.round(o.totalDuration / 1000);
          }
        }
        // Codex records the active model and effort in the turn context.
        if (o.type === 'turn_context' && !o.isSidechain) {
          if (typeof o.payload?.model === 'string') model = o.payload.model;
          effort = typeof o.payload?.effort === 'string' ? o.payload.effort : undefined;
        }
        if (o.type === 'session_meta' && o.payload?.cwd && !projectRootCwd) {
          projectRootCwd = String(o.payload.cwd);
        }
      } catch {
        // skip
      }
    }

    return {
      projectRootCwd,
      lastSubdirCwd,
      model,
      effort,
      cliVersion,
      gitBranch,
      contextTokens,
      outputTokens,
      totalCostUsd,
      totalDurationSec,
    };
  } catch {
    return {};
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export function buildSoloTelemetry(params: {
  solo: SoloSession;
  totalTurns: number;
  loadedTurns: number;
  hasRodeoPty: boolean;
  rodeoPtyPid?: number;
  isRunningHeadless: boolean;
  liveClaudeMap: Map<string, LiveClaudePidInfo>;
}): SessionTelemetry {
  const { solo, totalTurns, loadedTurns, hasRodeoPty, rodeoPtyPid, isRunningHeadless, liveClaudeMap } =
    params;
  const jsonlMeta = inspectJsonlTelemetry(solo.transcriptPath);
  const liveClaude = solo.nativeId ? liveClaudeMap.get(solo.nativeId) : undefined;

  const projectRootCwd = jsonlMeta.projectRootCwd || solo.worktreePath || solo.cwd;
  let liveState: SessionTelemetry['liveState'] = 'offline';
  let livePid: number | undefined;
  let liveStatusText = 'Saved on disk (Ready to resume)';

  if (isRunningHeadless) {
    liveState = 'rodeo_headless';
    liveStatusText = 'Running structured Web turn…';
  } else if (hasRodeoPty) {
    liveState = 'rodeo_pty';
    livePid = rodeoPtyPid || liveClaude?.pid;
    liveStatusText = `Attached in Rodeo Live TUI${livePid ? ` (PID ${livePid})` : ''}`;
  } else if (liveClaude) {
    liveState = 'external_cli';
    livePid = liveClaude.pid;
    liveStatusText = `Active in External Terminal • PID ${liveClaude.pid} (${liveClaude.status})`;
  }

  return {
    nativeId: solo.nativeId,
    shortId: solo.nativeId ? solo.nativeId.slice(0, 8) : solo.id.slice(0, 8),
    sessionName: liveClaude?.name,
    model: jsonlMeta.model,
    effort: jsonlMeta.effort,
    cliVersion: jsonlMeta.cliVersion || liveClaude?.version,
    gitBranch: jsonlMeta.gitBranch || solo.branchName,
    projectRootCwd,
    lastSubdirCwd:
      jsonlMeta.lastSubdirCwd && jsonlMeta.lastSubdirCwd !== projectRootCwd
        ? jsonlMeta.lastSubdirCwd
        : undefined,
    contextTokens: jsonlMeta.contextTokens,
    outputTokens: jsonlMeta.outputTokens,
    totalCostUsd: jsonlMeta.totalCostUsd,
    totalDurationSec: jsonlMeta.totalDurationSec,
    totalTurns,
    loadedTurns,
    liveState,
    livePid,
    liveStatusText,
    transcriptPath: solo.transcriptPath,
  };
}
