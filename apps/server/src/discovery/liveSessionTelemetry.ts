import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { liveContext, type ContextWindow, type SessionTelemetry, type SoloSession } from '@rodeo/protocol';
import { ContextTracker, contextWindow } from './contextWindow.js';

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

let cachedClaudeScan: { at: number; dir: string; map: Map<string, LiveClaudePidInfo> } | null = null;

/**
 * Scans ~/.claude/sessions/*.json and verifies active macOS PIDs via `kill(pid, 0)`.
 * Maps sessionId -> live running Claude Code CLI process info!
 * Cached for 1,500ms so concurrent `/api/snapshot` + `/api/sessions/:id` bursts don't hammer disk synchronously.
 */
export function scanLiveClaudeProcesses(): Map<string, LiveClaudePidInfo> {
  const dir = path.join(HOME, '.claude/sessions');
  const now = Date.now();
  if (cachedClaudeScan && cachedClaudeScan.dir === dir && now - cachedClaudeScan.at < 1500) {
    return cachedClaudeScan.map;
  }
  const result = new Map<string, LiveClaudePidInfo>();
  if (!fs.existsSync(dir)) {
    cachedClaudeScan = { at: now, dir, map: result };
    return result;
  }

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
  cachedClaudeScan = { at: now, dir, map: result };
  return result;
}

export function liveClaudeSignature(map: Map<string, LiveClaudePidInfo>): string {
  if (map.size === 0) return '';
  const parts: string[] = [];
  for (const [id, info] of map) {
    parts.push(`${id}:${info.pid}:${info.status}:${info.name ?? ''}`);
  }
  return parts.join('|');
}

type TelemetryResult = {
  projectRootCwd?: string;
  lastSubdirCwd?: string;
  model?: string;
  effort?: string;
  cliVersion?: string;
  gitBranch?: string;
  contextTokens?: number;
  contextWindow?: ContextWindow;
  outputTokens?: number;
  totalCostUsd?: number;
  totalDurationSec?: number;
};

const telemetryCache = new Map<string, { mtimeMs: number; size: number; value: TelemetryResult }>();

/**
 * Reads the head and tail of a transcript JSONL to extract exact projectRootCwd,
 * latest model, context window token usage, gitBranch, and CLI version.
 */
export function inspectJsonlTelemetry(transcriptPath?: string): TelemetryResult {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return {};

  let fd: number | undefined;
  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size === 0) return {};
    const hit = telemetryCache.get(transcriptPath);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
      return hit.value;
    }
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

    // Keep the read bounded even for multi-GB rollouts. Anything before
    // this slice has unknown attribution, including pre-compaction text.
    const tailStart = Math.max(0, stat.size - 2 * 1024 * 1024);
    const tailLen = stat.size - tailStart;
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailStart);
    const tailLines = tailBuf.toString('utf8').split('\n');
    if (tailStart > 0) tailLines.shift();

    let lastSubdirCwd: string | undefined;
    let model: string | undefined;
    let effort: string | undefined;
    let cliVersion: string | undefined;
    let gitBranch: string | undefined;
    const tracker = new ContextTracker();
    let outputTokens: number | undefined;
    let totalCostUsd: number | undefined;
    let totalDurationSec: number | undefined;

    for (const line of tailLines) {
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.cwd === 'string') lastSubdirCwd = o.cwd;
        if (typeof o.gitBranch === 'string' && o.gitBranch) gitBranch = o.gitBranch;
        if (typeof o.version === 'string') cliVersion = o.version;
        if (typeof o.model === 'string') model = o.model;
        if (o.type === 'turn_context' && !o.isSidechain) {
          effort = typeof o.payload?.effort === 'string' ? o.payload.effort : undefined;
        }

        tracker.read(o);
        if (o.type === 'assistant' && o.message?.usage?.output_tokens)
          outputTokens = Number(o.message.usage.output_tokens);
        if (o.type === 'PLANNER_RESPONSE' && o.output_tokens) outputTokens = Number(o.output_tokens);
        // Claude cost-state telemetry
        if (o.type === 'cost-state') {
          if (typeof o.totalCostUSD === 'number') totalCostUsd = o.totalCostUSD;
          if (typeof o.totalDuration === 'number') {
            totalDurationSec = Math.round(o.totalDuration / 1000);
          }
        }
        // Codex session_meta / token_count
        if (o.type === 'session_meta' && o.payload?.cwd && !projectRootCwd) {
          projectRootCwd = String(o.payload.cwd);
        }
      } catch {
        // skip
      }
    }

    const snapshot = tracker.snapshot;
    const value: TelemetryResult = {
      projectRootCwd,
      lastSubdirCwd,
      model: tracker.model ?? model,
      effort,
      cliVersion,
      gitBranch,
      contextTokens: snapshot?.usedTokens,
      contextWindow: snapshot,
      outputTokens,
      totalCostUsd,
      totalDurationSec,
    };
    if (telemetryCache.size >= 64) {
      const oldest = telemetryCache.keys().next().value;
      if (oldest) telemetryCache.delete(oldest);
    }
    telemetryCache.set(transcriptPath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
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

const codexRolloutCache = new Map<string, { at: number; path?: string }>();

// A running Codex thread can be in thread_history before session_index
// or the batch scanner attaches the rollout to the Rodeo session.
function codexRollout(nativeId: string) {
  const now = Date.now();
  const cached = codexRolloutCache.get(nativeId);
  if (cached && (cached.path || now - cached.at < 5_000)) return cached.path;
  const file = path.join(HOME, '.codex/state_5.sqlite');
  if (!fs.existsSync(file)) return;
  try {
    const state = new DatabaseSync(file, { readOnly: true });
    try {
      const row = state.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(nativeId);
      const found = typeof row?.rollout_path === 'string' && row.rollout_path.endsWith('.jsonl')
        ? row.rollout_path
        : undefined;
      if (codexRolloutCache.size >= 128) codexRolloutCache.clear();
      codexRolloutCache.set(nativeId, { at: now, path: found });
      return found;
    } finally {
      state.close();
    }
  } catch {
    // Older or busy state databases may not have a usable path yet.
  }
}

export function sessionTranscriptPath(solo: SoloSession) {
  return solo.transcriptPath ||
    (solo.provider === 'codex' && solo.nativeId ? codexRollout(solo.nativeId) : undefined);
}

export function buildSoloTelemetry(params: {
  solo: SoloSession;
  streamContext?: ContextWindow;
  totalTurns: number;
  loadedTurns: number;
  hasRodeoPty: boolean;
  rodeoPtyPid?: number;
  isRunningHeadless: boolean;
  liveClaudeMap: Map<string, LiveClaudePidInfo>;
}): SessionTelemetry {
  const { solo, totalTurns, loadedTurns, hasRodeoPty, rodeoPtyPid, isRunningHeadless, liveClaudeMap } =
    params;
  const transcriptPath = sessionTranscriptPath(solo);
  const jsonlMeta = inspectJsonlTelemetry(transcriptPath);
  // The stream may be the only source (ACP) or include a Claude model
  // limit omitted from the transcript. Never carry old usage over a reset.
  const stream = params.streamContext;
  const disk = jsonlMeta.contextWindow;
  let current = disk;
  if (stream && isRunningHeadless) {
    // The latest progress frame may precede the corresponding disk write.
    current = liveContext(disk, stream);
  } else if (disk && stream?.maxTokens && !stream.maxSource && stream.model === disk.model &&
      (!disk.maxTokens || disk.maxSource === 'model')) {
    current = contextWindow({ ...disk, maxTokens: stream.maxTokens });
  } else if (!transcriptPath) {
    current = stream;
  }
  const liveClaude = solo.nativeId ? liveClaudeMap.get(solo.nativeId) : undefined;

  // Never let a native transcript header redirect an isolated worktree session back to the main checkout.
  const projectRootCwd = solo.worktreePath || jsonlMeta.projectRootCwd || solo.cwd;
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
    model: current?.model ?? jsonlMeta.model,
    effort: jsonlMeta.effort,
    cliVersion: jsonlMeta.cliVersion || liveClaude?.version,
    gitBranch: jsonlMeta.gitBranch || solo.branchName,
    projectRootCwd,
    lastSubdirCwd:
      jsonlMeta.lastSubdirCwd && jsonlMeta.lastSubdirCwd !== projectRootCwd
        ? jsonlMeta.lastSubdirCwd
        : undefined,
    contextTokens: current?.usedTokens,
    contextWindow: current,
    outputTokens: jsonlMeta.outputTokens,
    totalCostUsd: jsonlMeta.totalCostUsd,
    totalDurationSec: jsonlMeta.totalDurationSec,
    totalTurns,
    loadedTurns,
    liveState,
    livePid,
    liveStatusText,
    transcriptPath,
  };
}
