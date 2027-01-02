import { claudeMessageText } from './claudeTranscript.js';
import { antigravityLogs, agyTurns } from './antigravity.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { SoloSession, SwarmMessage } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

const HOME = os.homedir();

function safeReadTailLines(filePath: string, maxBytes = 128 * 1024): string[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return [];
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    const lines = text.split('\n').filter(Boolean);
    return start > 0 ? lines.slice(1) : lines;
  } catch {
    return [];
  }
}

function safeReadHeadLines(filePath: string, maxBytes = 64 * 1024, maxLines = 40): string[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return [];
    const len = Math.min(stat.size, maxBytes);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n').filter(Boolean).slice(0, maxLines);
  } catch {
    return [];
  }
}

function truncate(s: string, max = 140): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function clipMultiline(s: string, max = 20000): string {
  const trimmed = s.trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max) + '\n…';
}

export class LocalSessionDiscovery {
  private watcher?: FSWatcher;
  private codexRolloutMap = new Map<string, string>();

  constructor(
    private db: RodeoDb,
    private onUpdate: () => void,
    private isManagedTranscript?: (filePath: string) => boolean
  ) {}

  public scanAll() {
    this.indexCodexRolloutFiles();
    this.scanCodex();
    this.scanClaude();
    this.scanAntigravity();
  }

  public startWatching() {
    const targets = [
      path.join(HOME, '.codex/session_index.jsonl'),
      path.join(HOME, '.claude/history.jsonl'),
      path.join(HOME, '.claude/projects'),
      path.join(HOME, '.claude/sessions'),
      path.join(HOME, '.gemini/antigravity-cli/brain'),
    ].filter((p) => fs.existsSync(p));

    if (targets.length === 0) return;

    let timer: NodeJS.Timeout | undefined;
    const trigger = (changedPath?: string) => {
      if (changedPath && this.isManagedTranscript?.(changedPath)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const before = this.db.totalChanges();
        this.scanAll();
        if (this.db.totalChanges() !== before) {
          this.onUpdate();
        }
      }, 900);
    };

    this.watcher = chokidar.watch(targets, {
      ignoreInitial: true,
      depth: 3,
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 150 },
    });
    this.watcher.on('add', trigger).on('change', trigger);
  }

  public async stop() {
    if (this.watcher) await this.watcher.close();
  }

  private indexCodexRolloutFiles() {
    const sessionsDir = path.join(HOME, '.codex/sessions');
    if (!fs.existsSync(sessionsDir)) return;

    const walk = (dir: string, depth: number) => {
      if (depth > 4) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else if (e.name.endsWith('.jsonl')) {
          const match = e.name.match(/([0-9a-f]{8}-[0-9a-f-]{27})/i);
          if (match) {
            this.codexRolloutMap.set(match[1], full);
          }
        }
      }
    };
    walk(sessionsDir, 0);
  }

  private scanCodex() {
    const idxFile = path.join(HOME, '.codex/session_index.jsonl');
    const lines = safeReadTailLines(idxFile, 96 * 1024).slice(-25);
    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as { id?: string; thread_name?: string; updated_at?: string };
        if (!obj.id) continue;
        const transcriptPath = this.codexRolloutMap.get(obj.id);
        const known = this.db.getSolo('disc-codex-' + obj.id, false);
        // A session_meta record can exceed the head read, and portable runs
        // may have no rollout. Preserve the indexed workspace in both cases.
        let cwd = known?.cwd || HOME;
        if (transcriptPath) {
          const head = safeReadHeadLines(transcriptPath, 16 * 1024, 3);
          for (const hl of head) {
            try {
              const meta = JSON.parse(hl);
              if (meta?.type === 'session_meta' && meta?.payload?.cwd) {
                cwd = String(meta.payload.cwd);
                break;
              }
            } catch {
              // ignore
            }
          }
        }
        this.db.upsertSolo({
          id: `disc-codex-${obj.id}`,
          provider: 'codex',
          nativeId: obj.id,
          title: truncate(obj.thread_name || known?.title || `Codex Session ${obj.id.slice(0, 8)}`, 68),
          summary: known?.summary || `Discovered Codex thread (${obj.id.slice(0, 8)}) in ${path.basename(cwd) || cwd}`,
          origin: 'discovered',
          cwd,
          leaseMode: 'idle',
          status: 'idle',
          diffStat: '~/.codex',
          transcriptPath,
          updatedAt: obj.updated_at || known?.updatedAt || new Date().toISOString(),
        });
      } catch {
        // skip malformed lines
      }
    }
  }

  private scanClaude() {
    const histFile = path.join(HOME, '.claude/history.jsonl');
    const lines = safeReadTailLines(histFile, 128 * 1024);
    const bySession = new Map<
      string,
      { sessionId: string; display: string; project: string; timestamp: number }
    >();

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as {
          sessionId?: string;
          display?: string;
          project?: string;
          timestamp?: number;
        };
        if (!obj.sessionId) continue;
        const prev = bySession.get(obj.sessionId);
        const ts = typeof obj.timestamp === 'number' ? obj.timestamp : Date.now();
        if (!prev || ts >= prev.timestamp) {
          bySession.set(obj.sessionId, {
            sessionId: obj.sessionId,
            display: prev?.display || obj.display || `Claude Session ${obj.sessionId.slice(0, 8)}`,
            project: obj.project || prev?.project || HOME,
            timestamp: ts,
          });
        }
      } catch {
        // skip
      }
    }

    const recent = Array.from(bySession.values())
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 20);

    for (const item of recent) {
      // Skip overwriting rich transcript-indexed Claude sessions
      const existing = this.db.db
        .prepare('SELECT id, diff_stat FROM solo_sessions WHERE provider = ? AND native_id = ?')
        .get('claude', item.sessionId) as { id: string; diff_stat: string } | undefined;
      if (existing && existing.diff_stat.includes('turns')) continue;

      const encodedDir = item.project.replace(/[^a-zA-Z0-9]/g, '-');
      const candidatePath = path.join(HOME, '.claude/projects', encodedDir, `${item.sessionId}.jsonl`);
      const transcriptPath = fs.existsSync(candidatePath) ? candidatePath : undefined;

      this.db.upsertSolo({
        id: `disc-claude-${item.sessionId}`,
        provider: 'claude',
        nativeId: item.sessionId,
        title: truncate(item.display.replace(/^\/\w+\s*/, '') || `Claude ${item.sessionId.slice(0, 8)}`, 68),
        summary: truncate(`Discovered Claude Code session in ${item.project}`, 130),
        origin: 'discovered',
        cwd: item.project,
        leaseMode: 'idle',
        status: 'idle',
        diffStat: '~/.claude',
        transcriptPath,
        updatedAt: new Date(item.timestamp).toISOString(),
      });
    }
  }

  private scanAntigravity() {
    const dirs = antigravityLogs(this.db)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 20);
    for (const item of dirs) {
      let firstPrompt = '';
      let lastSummary = '';
      for (const line of safeReadHeadLines(item.transcript, 128 * 1024, 12)) {
        try {
          for (const turn of agyTurns(JSON.parse(line))) {
            if (turn.role === 'user' && !firstPrompt) firstPrompt = turn.content;
            if (turn.role === 'assistant') lastSummary = turn.content;
          }
        } catch {
          /* Incomplete tail. */
        }
      }
      this.db.upsertSolo({
        id: `disc-agy-${item.id}`,
        provider: 'agy',
        nativeId: item.id,
        title: truncate(item.title || firstPrompt || `Antigravity Session ${item.id.slice(0, 8)}`, 68),
        summary: truncate(lastSummary || firstPrompt || `Antigravity conversation ${item.id}`, 135),
        origin: 'discovered',
        cwd: item.workspace || this.db.defaultRepoPath,
        leaseMode: 'idle',
        status: 'idle',
        diffStat: '~/.gemini',
        transcriptPath: item.transcript,
        updatedAt: new Date(item.mtime).toISOString(),
      });
    }
  }

  public loadTranscriptPreview(solo: SoloSession): SwarmMessage[] {
    if (!solo.transcriptPath || !fs.existsSync(solo.transcriptPath)) return [];
    const lines = safeReadTailLines(solo.transcriptPath, 180 * 1024);
    const msgs: SwarmMessage[] = [];

    for (let i = 0; i < lines.length; i++) {
      try {
        const obj = JSON.parse(lines[i]);
        const parsed = this.extractMessage(solo.id, solo.provider, obj, i);
        if (parsed) msgs.push(parsed);
      } catch {
        // skip
      }
    }
    return msgs.slice(-30);
  }

  private extractMessage(
    targetId: string,
    provider: SoloSession['provider'],
    obj: Record<string, any>,
    idx: number
  ): SwarmMessage | null {
    if (provider === 'agy') {
      const turn = agyTurns(obj).find((t) => t.role !== 'tool');
      if (!turn) return null;
      return {
        id: targetId + '-n-' + idx,
        targetId,
        author: turn.role === 'user' ? 'You' : 'Antigravity',
        provider: turn.role === 'user' ? 'user' : 'agy',
        text: turn.content,
        createdAt: obj.created_at || new Date().toISOString(),
      };
    } else if (provider === 'codex') {
      if (obj.type === 'response_item' && obj.payload?.type === 'message') {
        const role = obj.payload.role;
        const parts = Array.isArray(obj.payload.content) ? obj.payload.content : [];
        const text = parts
          .map((p: any) => p?.text || '')
          .filter(Boolean)
          .join('\n')
          .trim();
        if (!text || role === 'developer' || role === 'system') return null;
        return {
          id: `${targetId}-n-${idx}`,
          targetId,
          author: role === 'user' ? 'You' : 'Codex',
          provider: role === 'user' ? 'user' : 'codex',
          text: clipMultiline(text, 20000),
          createdAt: obj.timestamp || new Date().toISOString(),
        };
      }
    } else if (provider === 'claude') {
      if ((obj.type === 'user' || obj.type === 'assistant') && obj.message) {
        const content = obj.message.content;
        let text = '';
        let toolSummary: string | undefined;
        if (typeof content === 'string') {
          text = content;
        } else if (Array.isArray(content)) {
          text = content
            .filter((c: any) => c?.type === 'text')
            .map((c: any) => c.text)
            .join('\n');
          const tools = content.filter((c: any) => c?.type === 'tool_use').map((c: any) => c.name);
          if (tools.length > 0) toolSummary = `Tools: ${tools.join(', ')}`;
        }
        text = claudeMessageText(obj.type, text, obj.isMeta);
        if (!text.trim() && !toolSummary) return null;
        return {
          id: `${targetId}-n-${idx}`,
          targetId,
          author: obj.type === 'user' ? 'You' : 'Claude Code',
          provider: obj.type === 'user' ? 'user' : 'claude',
          text: clipMultiline(text || `(Executed ${toolSummary})`, 20000),
          toolSummary,
          createdAt: obj.timestamp || new Date().toISOString(),
        };
      }
    }
    return null;
  }
}
