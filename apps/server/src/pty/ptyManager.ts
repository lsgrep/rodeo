import { modelArgs } from '../services/agentDefaults.js';
import type { AgentDefaults } from '@rodeo/protocol';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import type { AutonomyMode, ProviderId, ServerWsMessage } from '@rodeo/protocol';
import {
  CODEX_DISABLE_GUI_PLUGINS_ARGS,
  getHeadlessSlotStream,
  resolveCliBinary,
  stopHeadlessSlot,
} from '../adapters/cliRunner.js';
import { buildUnattendedAgentEnv, ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.join(__dirname, 'pty_bridge.py');
const MAX_RING_BYTES = 256 * 1024;
const DETACHED_IDLE_TTL_MS = 30 * 60_000;

interface ManagedPty {
  key: string;
  proc: ChildProcessWithoutNullStreams;
  ringBuffer: string;
  cwd: string;
  provider: ProviderId | 'zsh';
  autonomyMode: AutonomyMode;
  nativeSessionId?: string;
  detachedSince?: number;
}

export class PtyManager {
  private ptys = new Map<string, ManagedPty>();
  private mirrorSubscribers = new Map<string, Set<string>>();
  private reaperTimer?: NodeJS.Timeout;

  constructor(
    private broadcast: (msg: ServerWsMessage) => void,
    private agents?: () => AgentDefaults,
    private isAttached?: (ptyKey: string) => boolean,
    detachedIdleTtlMs = DETACHED_IDLE_TTL_MS
  ) {
    if (isAttached && detachedIdleTtlMs > 0) {
      this.reaperTimer = setInterval(() => this.reapIdleDetached(detachedIdleTtlMs), Math.min(60_000, Math.max(50, Math.floor(detachedIdleTtlMs / 2))));
      this.reaperTimer.unref?.();
    }
  }

  public activeCount(): number {
    return this.ptys.size;
  }

  public reapIdleDetached(ttlMs = DETACHED_IDLE_TTL_MS, now = Date.now()) {
    if (!this.isAttached) return;
    for (const [key, pty] of this.ptys.entries()) {
      if (this.isAttached(key)) {
        pty.detachedSince = undefined;
        continue;
      }
      if (pty.detachedSince === undefined) {
        pty.detachedSince = now;
      } else if (now - pty.detachedSince >= ttlMs) {
        this.kill(key);
      }
    }
  }

  /**
   * Fans out headless ANSI chunks both to the canonical `slotKey` AND to any
   * Solo `ptyKey` (`${soloId}:${provider}:${nativeId}...`) currently watching Live TUI!
   */
  public emitHeadlessMirrorChunk(slotKey: string, data: string) {
    this.broadcast({ type: 'pty.output', ptyKey: slotKey, data });
    const subs = this.mirrorSubscribers.get(slotKey);
    if (subs) {
      for (const clientKey of subs) {
        if (clientKey !== slotKey) {
          this.broadcast({ type: 'pty.output', ptyKey: clientKey, data });
        }
      }
      if (!getHeadlessSlotStream(slotKey)?.running) {
        this.mirrorSubscribers.delete(slotKey);
      }
    }
  }

  // Reconnecting a browser must never start a replacement shell or take a
  // native-session lock from an agent. Only re-read an existing buffer.
  public replay(key: string): string | undefined {
    const terminal = this.ptys.get(key);
    if (terminal) return terminal.ringBuffer;
    for (const [slot, subscribers] of this.mirrorSubscribers) {
      if (subscribers.has(key)) return getHeadlessSlotStream(slot)?.buffer;
    }
  }

  public attachOrSpawn(params: {
    ptyKey: string;
    provider: ProviderId | 'zsh';
    cwd: string;
    workspace?: import('../services/worktreeSetup.js').WorktreeEnvironment;
    nativeSessionId?: string;
    autonomyMode?: AutonomyMode;
    forceInteractive?: boolean;
    mirrorOnly?: boolean;
    cols?: number;
    rows?: number;
  }): { ringBuffer: string; mode: 'headless_mirror' | 'interactive_pty' } {
    // If this session/slot is currently running a headless turn, mirror its live ANSI stream
    // instead of spawning a second writer process that locks the thread ("open in another app")!
    const headlessStream =
      params.provider !== 'zsh'
        ? getHeadlessSlotStream(params.ptyKey, params.nativeSessionId)
        : undefined;
    if (headlessStream?.running && (params.mirrorOnly || !params.forceInteractive)) {
      // Prune stale mirror subscriptions for finished streams (DEF-22).
      if (this.mirrorSubscribers.size > 64) {
        for (const key of this.mirrorSubscribers.keys()) {
          if (!getHeadlessSlotStream(key)?.running) this.mirrorSubscribers.delete(key);
        }
      }
      const subs = this.mirrorSubscribers.get(headlessStream.slotKey) || new Set<string>();
      subs.add(params.ptyKey);
      this.mirrorSubscribers.set(headlessStream.slotKey, subs);
      return {
        ringBuffer:
          params.mirrorOnly ? headlessStream.buffer : headlessStream.buffer +
          '\r\n\x1b[35m[Live Stream Mirror — watching active Web turn without locking the session. Click "Respawn PTY" after turn finishes for interactive TUI]\x1b[0m\r\n',
        mode: 'headless_mirror',
      };
    }

    if (params.mirrorOnly) {
      return { mode: 'headless_mirror', ringBuffer: (headlessStream?.buffer || '') +
        '\r\nIsolated container · Use the transcript for follow-ups. Interactive host shells are disabled for this run.\r\n' };
    }

    if (params.forceInteractive && headlessStream?.running) {
      stopHeadlessSlot(params.ptyKey, params.nativeSessionId);
    }

    const effectiveNativeId = params.nativeSessionId || headlessStream?.nativeSessionId;
    if (!fs.existsSync(params.cwd)) throw Error('Workspace directory is unavailable.');
    const safeCwd = path.resolve(params.cwd);
    const autonomyMode = params.autonomyMode || 'autonomous';
    const existing = this.ptys.get(params.ptyKey);
    if (existing) {
      // Verify identity & root CWD match 100%; if stale/mismatched, kill and respawn!
      if (
        existing.cwd === safeCwd &&
        existing.autonomyMode === autonomyMode &&
        (existing.nativeSessionId || '') === (effectiveNativeId || '') &&
        existing.provider === params.provider
      ) {
        existing.detachedSince = undefined;
        if (params.cols && params.rows) {
          this.resize(params.ptyKey, params.cols, params.rows);
        }
        return { ringBuffer: existing.ringBuffer, mode: 'interactive_pty' };
      }
      this.kill(params.ptyKey);
    }

    // Pre-trust directory across Claude, Codex, and Antigravity BEFORE spawning interactive TUI!
    ensureWorkspacesTrusted([safeCwd]);

    const cmdArgs = this.buildCommand(
      params.provider,
      effectiveNativeId,
      autonomyMode
    );

    const env = buildUnattendedAgentEnv({
      RODEO_COLS: String(params.cols || 110),
      RODEO_ROWS: String(params.rows || 32),
    }, params.workspace?.env);

    const proc = spawn('python3', [BRIDGE_PATH, ...cmdArgs], {
      cwd: safeCwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const managed: ManagedPty = {
      key: params.ptyKey,
      proc,
      ringBuffer: headlessStream?.buffer ? headlessStream.buffer + '\r\n' : '',
      cwd: safeCwd,
      provider: params.provider,
      autonomyMode,
      nativeSessionId: effectiveNativeId,
    };

    const appendOutput = (text: string) => {
      if (params.workspace) text = params.workspace.redact(text);
      managed.ringBuffer += text;
      if (managed.ringBuffer.length > MAX_RING_BYTES) {
        managed.ringBuffer = managed.ringBuffer.slice(managed.ringBuffer.length - MAX_RING_BYTES);
      }
      this.broadcast({ type: 'pty.output', ptyKey: params.ptyKey, data: text });
    };

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    proc.stdout.on('data', (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (text) appendOutput(text);
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      if (text) appendOutput(text);
    });
    proc.on('error', (error) => appendOutput('Unable to open terminal: ' + error.message + '\r\n'));
    proc.stdin.on('error', () => {}); // The bridge may exit during a write.
    proc.on('close', (code) => {
      const outTail = stdoutDecoder.end();
      if (outTail) appendOutput(outTail);
      const errTail = stderrDecoder.end();
      if (errTail) appendOutput(errTail);
      const current = this.ptys.get(params.ptyKey);
      if (current && current !== managed) return;
      this.ptys.delete(params.ptyKey);
      this.broadcast({ type: 'pty.exit', ptyKey: params.ptyKey, exitCode: code ?? 0 });
    });

    this.ptys.set(params.ptyKey, managed);
    return { ringBuffer: managed.ringBuffer, mode: 'interactive_pty' };
  }

  public activeSignature(): string {
    if (this.ptys.size === 0) return '';
    const parts: string[] = [];
    for (const [key, pty] of this.ptys) {
      parts.push(`${key}:${pty.proc.pid ?? 0}`);
    }
    return parts.join('|');
  }

  private buildCommand(
    provider: ProviderId | 'zsh',
    nativeSessionId?: string,
    autonomy: AutonomyMode = 'autonomous'
  ): string[] {
    if (provider === 'zsh') {
      return [process.env.SHELL || '/bin/zsh', '-l'];
    }
    const bin = resolveCliBinary(provider);
    if (!bin) {
      return [
        '/bin/zsh',
        '-lc',
        `echo "[Rodeo] ${provider} CLI not found in PATH. Dropping into worktree shell."; exec zsh -l`,
      ];
    }

    const flags = nativeSessionId ? [] : modelArgs(provider, this.agents?.()[provider]);
    const skipPerms = autonomy === 'autonomous';

    if (provider === 'claude') {
      const args = [bin, '--no-chrome', ...flags];
      if (skipPerms) args.push('--dangerously-skip-permissions');
      if (nativeSessionId) args.push('--resume', nativeSessionId);
      return args;
    }

    if (provider === 'codex') {
      if (nativeSessionId) {
        const args = [bin, ...CODEX_DISABLE_GUI_PLUGINS_ARGS, 'resume'];
        if (skipPerms) args.push('--dangerously-bypass-approvals-and-sandbox');
        args.push(nativeSessionId);
        return args;
      }
      return skipPerms
        ? [bin, ...CODEX_DISABLE_GUI_PLUGINS_ARGS, ...flags, '--dangerously-bypass-approvals-and-sandbox']
        : [bin, ...CODEX_DISABLE_GUI_PLUGINS_ARGS, ...flags];
    }

    // agy
    const args = [bin, ...flags];
    if (skipPerms) args.push('--dangerously-skip-permissions');
    else args.push('--mode', 'accept-edits');
    if (nativeSessionId) args.push('--resume', nativeSessionId);
    return args;
  }

  public writeInput(ptyKey: string, data: string) {
    const p = this.ptys.get(ptyKey);
    if (!p) return;
    try {
      p.proc.stdin.write(JSON.stringify({ type: 'input', data }) + '\n');
    } catch {
      // ignore closed pipe
    }
  }

  public resize(ptyKey: string, cols: number, rows: number) {
    const p = this.ptys.get(ptyKey);
    if (!p) return;
    try {
      p.proc.stdin.write(JSON.stringify({ type: 'resize', cols, rows }) + '\n');
    } catch {
      // ignore
    }
  }

  public kill(ptyKey: string) {
    for (const [slot, subs] of this.mirrorSubscribers.entries()) {
      subs.delete(ptyKey);
      if (subs.size === 0 || slot === ptyKey) this.mirrorSubscribers.delete(slot);
    }
    const p = this.ptys.get(ptyKey);
    if (!p) return;
    this.ptys.delete(ptyKey);
    try {
      p.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }

  public usesWorktree(dir: string) {
    return [...this.ptys.values()].some(pty => pty.cwd === dir || pty.cwd.startsWith(dir + path.sep));
  }

  public hasSessions() {
    return this.ptys.size > 0;
  }

  public activeCountFor(provider: ProviderId): number {
    let c = 0;
    for (const p of this.ptys.values()) {
      if (p.provider === provider) c++;
    }
    return c;
  }

  public getAgentPtyForTarget(
    targetId: string,
    nativeSessionId?: string
  ): { key: string; pid?: number; provider: ProviderId } | null {
    for (const p of this.ptys.values()) {
      if (p.provider === 'zsh') continue;
      if (
        p.key === targetId ||
        p.key.startsWith(`${targetId}:`) ||
        (nativeSessionId && p.nativeSessionId === nativeSessionId)
      ) {
        return { key: p.key, pid: p.proc.pid, provider: p.provider };
      }
    }
    return null;
  }

  /**
   * Releases any attached agent TUI PTY for `targetId` (or matching `nativeSessionId`),
   * awaiting process close (up to 1200ms, matching pty_bridge's 1000ms SIGTERM->SIGKILL grace)
   * so single-writer thread locks are cleanly unlinked first.
   */
  public async releaseAgentPtysForTarget(targetId: string, nativeSessionId?: string): Promise<void> {
    const waiters: Promise<void>[] = [];
    for (const [key, p] of this.ptys.entries()) {
      if (p.provider === 'zsh') continue;
      if (
        key === targetId ||
        key.startsWith(`${targetId}:`) ||
        (nativeSessionId && p.nativeSessionId === nativeSessionId)
      ) {
        waiters.push(
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1200);
            p.proc.once('close', () => {
              clearTimeout(t);
              resolve();
            });
          })
        );
        this.kill(key);
      }
    }
    if (waiters.length > 0) {
      await Promise.all(waiters);
    }
  }

  public closeAll() {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = undefined;
    }
    this.mirrorSubscribers.clear();
    for (const key of [...this.ptys.keys()]) {
      this.kill(key);
    }
  }
}
