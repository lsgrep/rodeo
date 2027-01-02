import { claudeMessageText } from './claudeTranscript.js';
import { antigravityLogs, agyTurns } from './antigravity.js';
import { StringDecoder } from 'node:string_decoder';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ProviderId,
  SearchHit,
  SearchMatchedTurn,
  SearchStats,
  SessionSortMode,
  SoloSession,
  SwarmMessage,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';

const HOME = os.homedir();
const INDEXER_VERSION = 'v4';
const CLAUDE_SOURCE = 'claude-v4';
const CODEX_SQLITE_SOURCE = 'codex-sqlite-v2';
const CODEX_THREAD_SOURCE = 'codex-thread-v2';
const CODEX_LIVE_SOURCE = 'codex-live-v2';
const AGY_SOURCE = 'agy-full-v2';

interface TurnRecord {
  role: 'user' | 'assistant' | 'tool';
  turnIndex: number;
  createdAt: string;
  content: string;
}

function truncate(s: string, max = 140): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

function isMeaningfulTopicPrompt(text: string): boolean {
  const clean = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[Pasted text[^\]]*\]/gi, '')
    .trim();
  if (clean.length < 12) return false;
  if (/^(yes|no|ok|okay|continue|go ahead|do it|build it|thanks|lgtm|proceed)\b/i.test(clean) && clean.length < 28) {
    return false;
  }
  return true;
}

/**
 * Stream-reads a potentially huge JSONL file in 128KB chunks without loading
 * multi-hundred-MB files into memory at once, skipping giant base64 lines.
 */
function forEachJsonlLine(filePath: string, onObj: (obj: Record<string, any>, lineIndex: number) => void) {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const chunkSize = 128 * 1024;
    const buf = Buffer.alloc(chunkSize);
    const decoder = new StringDecoder('utf8');
    let leftover = '';
    let lineIdx = 0;
    let bytesRead = 0;

    while ((bytesRead = fs.readSync(fd, buf, 0, chunkSize, null)) > 0) {
      leftover += decoder.write(buf.subarray(0, bytesRead));
      let nl: number;
      while ((nl = leftover.indexOf('\n')) >= 0) {
        const line = leftover.slice(0, nl).trim();
        leftover = leftover.slice(nl + 1);
        if (!line) continue;
        lineIdx++;
        let raw = line;
        if (
          raw.length > 350_000 &&
          !filePath.endsWith('transcript_full.jsonl') &&
          (raw.includes('"base64"') || raw.includes('data:image'))
        ) {
          raw = raw
            .replace(/"data"\s*:\s*"[A-Za-z0-9+/=]{1024,}"/g, '"data":"[base64 omitted]"')
            .replace(/data:image\/[^";\s]+;base64,[A-Za-z0-9+/=]{1024,}/g, '[image base64 omitted]');
          if (raw.length > 2_000_000) continue;
        }
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            onObj(parsed, lineIdx);
          }
        } catch {
          // ignore malformed line
        }
      }
    }
    leftover += decoder.end();
    if (leftover.trim()) {
      let raw = leftover.trim();
      if (
        raw.length > 350_000 &&
        !filePath.endsWith('transcript_full.jsonl') &&
        (raw.includes('"base64"') || raw.includes('data:image'))
      ) {
        raw = raw
          .replace(/"data"\s*:\s*"[A-Za-z0-9+/=]{1024,}"/g, '"data":"[base64 omitted]"')
          .replace(/data:image\/[^";\s]+;base64,[A-Za-z0-9+/=]{1024,}/g, '[image base64 omitted]');
      }
      if (raw.length <= 2_000_000 || filePath.endsWith('transcript_full.jsonl')) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') onObj(parsed, ++lineIdx);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore unreadable files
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

export function buildFtsQuery(rawQuery: string, mode: 'and' | 'or' = 'and'): string {
  const q = rawQuery.trim();
  if (!q) return '';

  const clauses: string[] = [];
  const tokenRegex = /"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(q)) !== null) {
    if (match[1]) {
      const phraseWords = match[1]
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (phraseWords.length > 0) {
        clauses.push(`"${phraseWords.join(' ')}"`);
      }
    } else if (match[2]) {
      const rawTok = match[2];
      const subWords = rawTok
        .replace(/[^\p{L}\p{N}]/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (subWords.length === 0) continue;
      if (subWords.length === 1) {
        clauses.push(`"${subWords[0]}"*`);
      } else {
        clauses.push(`"${subWords.join(' ')}"`);
      }
    }
  }

  if (clauses.length === 0) return '';
  return clauses.join(mode === 'and' ? ' AND ' : ' OR ');
}

function codexItems(histDb: DatabaseSync) {
  return histDb.prepare(
    `SELECT item_type, item_json, created_at_ms
     FROM thread_items
     WHERE thread_id = ?
       AND item_type IN (
         'userMessage', 'agentMessage', 'commandExecution', 'fileChange',
         'reasoning', 'webSearch', 'imageView', 'subAgentActivity',
         'contextCompaction', 'sleep', 'mcpToolCall', 'imageGeneration',
         'plan', 'collabAgentToolCall'
       )
     ORDER BY rollout_ordinal ASC`
  );
}

function formatCodexFileChange(changes: unknown): string {
  const list = Array.isArray(changes) ? changes : [];
  const compact = list.map((c: any) => ({
    path: c?.path,
    kind: typeof c?.kind === 'string' ? c.kind : c?.kind?.type,
    diff: typeof c?.diff === 'string' ? c.diff.slice(0, 6000) : undefined,
  }));
  return `fileChange ${JSON.stringify({ changes: compact }).slice(0, 16_000)}`;
}

function readCodexTurns(itemsStmt: ReturnType<typeof codexItems>, nativeId: string, updatedMs: number) {
  const rows = itemsStmt.all(nativeId) as {
    item_type: string;
    item_json: string;
    created_at_ms: number;
  }[];

  const turns: TurnRecord[] = [];
  let lastAgentText = '';
  let finalAnswer = '';
  let idx = 0;

  for (const r of rows) {
    try {
      const item = JSON.parse(r.item_json);
      const tsIso = new Date(Number(r.created_at_ms || updatedMs)).toISOString();
      if (r.item_type === 'userMessage') {
        finalAnswer = '';
        const parts = Array.isArray(item.content) ? item.content : [];
        const textParts = parts.map((p: any) => p?.text || '').filter(Boolean);
        let txt = textParts.join('\n').trim();
        const images = parts
          .filter((p: any) => p?.type === 'localImage' || p?.type === 'image')
          .map((p: any) => String(p?.path || p?.url || '').trim())
          .filter((img: string) => img && !txt.includes(img) && !txt.includes(path.basename(img)));
        if (images.length > 0) {
          const markers = images.map((img: string) => `[Image: ${path.basename(img)}]`).join('\n');
          txt = txt ? `${txt}\n${markers}` : markers;
        }
        if (txt) {
          turns.push({ role: 'user', turnIndex: ++idx, createdAt: tsIso, content: txt });
        }
      } else if (r.item_type === 'agentMessage' && item.text) {
        const txt = String(item.text).trim();
        if (txt) {
          lastAgentText = txt;
          finalAnswer = item.phase === 'final_answer' ? txt : '';
          turns.push({
            role: 'assistant',
            turnIndex: ++idx,
            createdAt: tsIso,
            content: txt,
          });
        }
      } else if (r.item_type === 'commandExecution' && item.command) {
        const out = String(item.aggregatedOutput || '').slice(0, 16_000).trim();
        const exitLine =
          typeof item.exitCode === 'number' &&
          item.exitCode !== 0 &&
          !/^Exit code \d+/i.test(out)
            ? `Exit code ${item.exitCode}`
            : '';
        const cmdStr = [`$ ${item.command}`, exitLine, out].filter(Boolean).join('\n');
        turns.push({ role: 'tool', turnIndex: ++idx, createdAt: tsIso, content: cmdStr });
      } else if (r.item_type === 'fileChange' && item.changes) {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: formatCodexFileChange(item.changes),
        });
      } else if (r.item_type === 'reasoning') {
        const summary = Array.isArray(item.summary) ? item.summary.filter(Boolean).join('\n') : '';
        const content = Array.isArray(item.content)
          ? item.content
              .map((c: any) => (typeof c === 'string' ? c : c?.text || ''))
              .filter(Boolean)
              .join('\n')
          : '';
        const thought = (summary || content).trim();
        if (thought) {
          turns.push({
            role: 'tool',
            turnIndex: ++idx,
            createdAt: tsIso,
            content: `✻ Thinking: ${thought.slice(0, 8000)}`,
          });
        }
      } else if (r.item_type === 'webSearch') {
        const query = String(item.query || item.action?.query || '').trim();
        if (query) {
          turns.push({
            role: 'tool',
            turnIndex: ++idx,
            createdAt: tsIso,
            content: `web_search ${JSON.stringify({ query })}`,
          });
        }
      } else if (r.item_type === 'imageView' && item.path) {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `image_view ${JSON.stringify({ path: String(item.path) })}`,
        });
      } else if (r.item_type === 'mcpToolCall' && item.tool) {
        const name = item.server ? `mcp__${item.server}__${item.tool}` : String(item.tool);
        const args = item.arguments != null ? JSON.stringify(item.arguments).slice(0, 8000) : '{}';
        turns.push({ role: 'tool', turnIndex: ++idx, createdAt: tsIso, content: `${name} ${args}` });
        if (item.error) {
          const errMsg = typeof item.error === 'string' ? item.error : JSON.stringify(item.error);
          turns.push({
            role: 'tool',
            turnIndex: ++idx,
            createdAt: tsIso,
            content: `error: ${errMsg.replace(/^error:\s*/i, '').slice(0, 8000)}`,
          });
        } else if (item.result != null) {
          const resStr = typeof item.result === 'string' ? item.result : JSON.stringify(item.result);
          if (resStr.trim()) {
            turns.push({
              role: 'tool',
              turnIndex: ++idx,
              createdAt: tsIso,
              content: resStr.slice(0, 12_000),
            });
          }
        }
      } else if (r.item_type === 'subAgentActivity') {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `sub_agent ${JSON.stringify({
            kind: item.kind,
            path: item.agentPath || item.agentThreadId || '',
          })}`,
        });
      } else if (r.item_type === 'collabAgentToolCall') {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `collab_agent ${JSON.stringify({
            tool: item.tool,
            description: typeof item.prompt === 'string' ? item.prompt.slice(0, 300) : undefined,
          })}`,
        });
      } else if (r.item_type === 'contextCompaction') {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: 'System: Context compacted',
        });
      } else if (r.item_type === 'plan' && item.text) {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `System: Plan\n${String(item.text).slice(0, 8000)}`,
        });
      } else if (r.item_type === 'sleep' && item.durationMs != null) {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `sleep ${JSON.stringify({ durationMs: item.durationMs })}`,
        });
      } else if (r.item_type === 'imageGeneration') {
        turns.push({
          role: 'tool',
          turnIndex: ++idx,
          createdAt: tsIso,
          content: `image_generation ${JSON.stringify({
            status: item.status,
            path: item.savedPath,
            description: item.revisedPrompt,
          })}`,
        });
      }
    } catch {
      // skip
    }
  }

  return { turns, lastAgentText, finalAnswer };
}

export class HistoricalSearchIndexer {
  public indexingInProgress = false;
  public lastIndexedAt?: string;
  private liveThrottle = false;
  private deferredDirty = false;
  private deferredTimer?: NodeJS.Timeout;
  private recentIndexedMs = new Map<string, number>();

  constructor(private rodeoDb: RodeoDb) {}

  private get db() {
    return this.rodeoDb.db;
  }

  public stop() {
    if (this.deferredTimer) {
      clearTimeout(this.deferredTimer);
      this.deferredTimer = undefined;
    }
  }

  public indexAllIncremental(options?: { liveThrottle?: boolean }): SearchStats {
    if (this.indexingInProgress) return this.getStats();
    this.indexingInProgress = true;
    const prevThrottle = this.liveThrottle;
    this.liveThrottle = Boolean(options?.liveThrottle);
    if (!this.liveThrottle) {
      this.deferredDirty = false;
      if (this.deferredTimer) {
        clearTimeout(this.deferredTimer);
        this.deferredTimer = undefined;
      }
    }
    try {
      this.indexClaudeProjects();
      this.indexClaudeHistoryFallback();
      this.indexCodexSqliteAndRollouts();
      this.indexAntigravity();
      this.indexRodeoEntities();
      this.lastIndexedAt = new Date().toISOString();
    } finally {
      this.liveThrottle = prevThrottle;
      this.indexingInProgress = false;
    }
    if (this.deferredDirty && !this.deferredTimer) {
      this.deferredTimer = setTimeout(() => {
        this.deferredTimer = undefined;
        try {
          this.indexAllIncremental({ liveThrottle: false });
        } catch {
          // DB may already be closed during test teardown.
        }
      }, 15_000);
      this.deferredTimer.unref?.();
    }
    return this.getStats();
  }

  private isSourceUnchanged(rawKey: string, mtimeMs: number, sizeBytes: number): boolean {
    const sourceKey = `${INDEXER_VERSION}:${rawKey}`;
    const row = this.db
      .prepare('SELECT mtime_ms, size_bytes FROM indexed_sources WHERE source_key = ?')
      .get(sourceKey) as { mtime_ms: number; size_bytes: number } | undefined;
    if (!row) return false;
    if (Math.abs(row.mtime_ms - mtimeMs) < 1 && row.size_bytes === sizeBytes) return true;
    // Avoid blocking the event loop every ~1.3s re-parsing multi-MB transcripts from byte 0 while streaming.
    if (this.liveThrottle && sizeBytes > 128 * 1024) {
      const lastMs = this.recentIndexedMs.get(sourceKey) ?? 0;
      if (Date.now() - lastMs < 15_000) {
        this.deferredDirty = true;
        return true;
      }
    }
    return false;
  }

  private markSourceIndexed(rawKey: string, mtimeMs: number, sizeBytes: number, sessionId: string) {
    const sourceKey = `${INDEXER_VERSION}:${rawKey}`;
    this.recentIndexedMs.set(sourceKey, Date.now());
    this.db
      .prepare(
        `INSERT INTO indexed_sources (source_key, mtime_ms, size_bytes, session_id)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(source_key) DO UPDATE SET
           mtime_ms = excluded.mtime_ms,
           size_bytes = excluded.size_bytes,
           session_id = excluded.session_id`
      )
      .run(sourceKey, mtimeMs, sizeBytes, sessionId);
  }

  private replaceSessionTurns(params: {
    entityKind: 'solo' | 'playbook' | 'rule';
    sessionId: string;
    nativeId: string;
    provider: string;
    cwd: string;
    gitBranch: string;
    title: string;
    turns: TurnRecord[];
  }) {
    const delStmt = this.db.prepare(
      'DELETE FROM historical_turns_fts WHERE entity_kind = ? AND session_id = ?'
    );
    const insStmt = this.db.prepare(
      `INSERT INTO historical_turns_fts (
        entity_kind, session_id, native_id, provider, role, turn_index, created_at,
        cwd, git_branch, title, content
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    this.db.exec('BEGIN IMMEDIATE');
    try {
      delStmt.run(params.entityKind, params.sessionId);
      if (params.turns.length === 0) {
        insStmt.run(
          params.entityKind,
          params.sessionId,
          params.nativeId,
          params.provider,
          'user',
          0,
          new Date().toISOString(),
          params.cwd,
          params.gitBranch,
          params.title,
          params.title
        );
      } else {
        for (const t of params.turns) {
          if (!t.content.trim()) continue;
          insStmt.run(
            params.entityKind,
            params.sessionId,
            params.nativeId,
            params.provider,
            t.role,
            t.turnIndex,
            t.createdAt,
            params.cwd,
            params.gitBranch,
            params.title,
            params.provider === 'agy' ? t.content : t.content.slice(0, 24_000)
          );
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private expandHistoryEntryText(obj: Record<string, any>): string {
    let text = String(obj.display || '').trim();
    if (obj.pastedContents && typeof obj.pastedContents === 'object') {
      const pastedParts: string[] = [];
      for (const val of Object.values(obj.pastedContents) as any[]) {
        if (val && typeof val.content === 'string' && val.content.trim()) {
          pastedParts.push(val.content.trim());
        }
      }
      if (pastedParts.length > 0) {
        const cleanedDisplay = text.replace(/\[Pasted text[^\]]*\]/gi, '').trim();
        text = [cleanedDisplay, ...pastedParts].filter(Boolean).join('\n');
      }
    }
    return text.trim();
  }

  // ---- 1. CLAUDE CODE PROJECTS (~/.claude/projects/**.jsonl) ----
  private indexClaudeProjects() {
    const projectsRoot = path.join(HOME, '.claude/projects');
    if (!fs.existsSync(projectsRoot)) return;

    const historyMeta = new Map<
      string,
      { firstTopic: string; latestTopic: string; project: string; ts: number }
    >();
    const histFile = path.join(HOME, '.claude/history.jsonl');
    if (fs.existsSync(histFile)) {
      forEachJsonlLine(histFile, (obj) => {
        if (!obj.sessionId) return;
        const ts = typeof obj.timestamp === 'number' ? obj.timestamp : 0;
        const expanded = this.expandHistoryEntryText(obj);
        const prev = historyMeta.get(obj.sessionId);
        if (!prev) {
          historyMeta.set(obj.sessionId, {
            firstTopic: expanded,
            latestTopic: expanded,
            project: String(obj.project || ''),
            ts,
          });
        } else {
          if (ts >= prev.ts) {
            prev.ts = ts;
            if (isMeaningfulTopicPrompt(expanded)) {
              prev.latestTopic = expanded;
            }
          }
          if (!prev.firstTopic && expanded) prev.firstTopic = expanded;
          if (!prev.project && obj.project) prev.project = String(obj.project);
        }
      });
    }

    // Collect top-level and nested subagent .jsonl files
    const jsonlFiles: { fullPath: string; isSubagent: boolean; parentSessionId?: string }[] = [];
    const walk = (dir: string, depth: number, parentSession?: string) => {
      if (depth > 3) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          const maybeUuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(e.name) ? e.name : parentSession;
          walk(full, depth + 1, maybeUuid);
        } else if (e.isFile() && e.name.endsWith('.jsonl')) {
          jsonlFiles.push({
            fullPath: full,
            isSubagent: depth > 1,
            parentSessionId: parentSession,
          });
        }
      }
    };
    walk(projectsRoot, 0);

    for (const item of jsonlFiles) {
      this.indexSingleClaudeJsonl(item, historyMeta);
    }
  }

  private indexSingleClaudeJsonl(
    item: { fullPath: string; isSubagent: boolean; parentSessionId?: string },
    historyMeta?: Map<string, { project?: string; latestTopic?: string }>
  ) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(item.fullPath);
    } catch {
      return;
    }
    const sourceKey = `${CLAUDE_SOURCE}:${item.fullPath}`;
    if (this.isSourceUnchanged(sourceKey, stat.mtimeMs, stat.size)) return;

    const baseName = path.basename(item.fullPath, '.jsonl');
    const nativeId =
      item.isSubagent && item.parentSessionId ? `${item.parentSessionId}:${baseName}` : baseName;
    const resumeId = item.isSubagent && item.parentSessionId ? item.parentSessionId : baseName;
    const hist = historyMeta?.get(resumeId);

    let rootCwd = '';
    let lastSeenCwd = hist?.project || HOME;
    let gitBranch = '';
    let customTitle = '';
    let lastPromptRecord = '';
    let firstUserText = '';
    let latestMeaningfulUserText = '';
    let lastAssistantText = '';
    let lastTimestamp = new Date(stat.mtimeMs).toISOString();
    const turns: TurnRecord[] = [];
    let turnCounter = 0;

    forEachJsonlLine(item.fullPath, (obj) => {
      if (obj.cwd && typeof obj.cwd === 'string') {
        if (!rootCwd) rootCwd = obj.cwd;
        lastSeenCwd = obj.cwd;
      }
      if (obj.gitBranch && typeof obj.gitBranch === 'string') gitBranch = obj.gitBranch;
      if (obj.timestamp && typeof obj.timestamp === 'string') lastTimestamp = obj.timestamp;

      if (obj.type === 'custom-title' && obj.customTitle) {
        customTitle = String(obj.customTitle).trim();
        return;
      }
      if (obj.type === 'last-prompt' && obj.lastPrompt) {
        const lp = String(obj.lastPrompt).trim();
        if (isMeaningfulTopicPrompt(lp)) {
          lastPromptRecord = lp;
        }
        return;
      }
      if (obj.type === 'system' && obj.content && typeof obj.content === 'string') {
        turns.push({
          role: 'tool',
          turnIndex: ++turnCounter,
          createdAt: obj.timestamp || lastTimestamp,
          content: `System: ${obj.content}`,
        });
        return;
      }

      if ((obj.type === 'user' || obj.type === 'assistant') && obj.message) {
        const content = obj.message.content;
        const textParts: string[] = [];
        const toolParts: string[] = [];

        if (typeof content === 'string') {
          textParts.push(content);
        } else if (Array.isArray(content)) {
          for (const block of content) {
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'text' && block.text) {
              textParts.push(String(block.text));
            } else if (block.type === 'image') {
              textParts.push('[Image attachment]');
            } else if (block.type === 'thinking' && block.thinking) {
              toolParts.push(`✻ Thinking: ${String(block.thinking).slice(0, 8000)}`);
            } else if (block.type === 'tool_use' && block.name) {
              const inp = block.input ? JSON.stringify(block.input).slice(0, 16_000) : '';
              toolParts.push(`${block.name} ${inp}`);
            } else if (block.type === 'tool_result') {
              let resStr = '';
              if (typeof block.content === 'string') {
                resStr = block.content;
              } else if (Array.isArray(block.content)) {
                resStr = block.content
                  .map((c: any) =>
                    typeof c?.text === 'string'
                      ? c.text
                      : c?.type === 'image'
                        ? '[Image output]'
                        : ''
                  )
                  .filter(Boolean)
                  .join('\n');
              }
              if (block.is_error === true) {
                const trimmed = resStr.trim();
                const alreadyMarked = /^(?:Exit code [1-9]\d*|error:|\[error\]|\{\s*"error")/i.test(
                  trimmed
                );
                resStr = trimmed
                  ? alreadyMarked
                    ? trimmed
                    : `error: ${trimmed}`
                  : 'error: Tool failed';
              }
              if (resStr) {
                toolParts.push(resStr.slice(0, 16_000));
              }
            }
          }
        }

        const combinedText = claudeMessageText(obj.type, textParts.join('\n'), obj.isMeta)
          .replace(/<\/?pasted_content[^>]*>/g, '')
          .trim();

        if (obj.type === 'user' && combinedText) {
          const cleanUser = combinedText.replace(/^\/\w+\s*/, '').trim();
          if (!firstUserText) firstUserText = cleanUser;
          if (isMeaningfulTopicPrompt(cleanUser)) {
            latestMeaningfulUserText = cleanUser;
          }
        }
        if (obj.type === 'assistant' && combinedText) {
          lastAssistantText = combinedText;
        }

        if (combinedText) {
          turns.push({
            role: obj.type === 'user' ? 'user' : 'assistant',
            turnIndex: ++turnCounter,
            createdAt: obj.timestamp || lastTimestamp,
            content: combinedText,
          });
        }
        if (toolParts.length > 0) {
          turns.push({
            role: 'tool',
            turnIndex: ++turnCounter,
            createdAt: obj.timestamp || lastTimestamp,
            content: toolParts.join('\n'),
          });
        }
      }
    });

    // Always preserve project root CWD (first cwd in JSONL or history project) so `claude --resume <id>` locates the right project hash!
    const cwd = rootCwd || hist?.project || lastSeenCwd || HOME;

    // Prefer customTitle -> lastPrompt / latest meaningful topic (so multi-topic sessions show current topic!)
    const bestTopic =
      customTitle ||
      lastPromptRecord ||
      (hist?.latestTopic && isMeaningfulTopicPrompt(hist.latestTopic) ? hist.latestTopic : '') ||
      latestMeaningfulUserText ||
      firstUserText ||
      `Claude Session ${baseName.slice(0, 8)}`;

    const prefix = item.isSubagent ? '[Subagent] ' : '';
    const title = truncate(`${prefix}${bestTopic}`, 80);
    const summary = truncate(
      lastAssistantText ||
        (firstUserText && firstUserText !== bestTopic ? `Started with: ${firstUserText}` : bestTopic),
      145
    );

    const soloId = this.rodeoDb.upsertSolo({
      id: `disc-claude-${nativeId}`,
      provider: 'claude',
      nativeId: resumeId,
      title,
      summary,
      origin: 'discovered',
      cwd,
      branchName: gitBranch || undefined,
      leaseMode: 'idle',
      status: 'idle',
      diffStat: `${turns.length} turns`,
      transcriptPath: item.fullPath,
      updatedAt: lastTimestamp,
    });

    this.replaceSessionTurns({
      entityKind: 'solo',
      sessionId: soloId,
      nativeId: resumeId,
      provider: 'claude',
      cwd,
      gitBranch,
      title,
      turns,
    });

    this.markSourceIndexed(sourceKey, stat.mtimeMs, stat.size, soloId);
  }

  // ---- 1b. CLAUDE HISTORY.JSONL FALLBACK ----
  private indexClaudeHistoryFallback() {
    const histFile = path.join(HOME, '.claude/history.jsonl');
    if (!fs.existsSync(histFile)) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(histFile);
    } catch {
      return;
    }
    const sourceKey = `claude-hist:${histFile}`;
    if (this.isSourceUnchanged(sourceKey, stat.mtimeMs, stat.size)) return;

    const grouped = new Map<
      string,
      { project: string; prompts: { text: string; ts: number }[]; lastTs: number }
    >();

    forEachJsonlLine(histFile, (obj) => {
      if (!obj.sessionId) return;
      const expanded = this.expandHistoryEntryText(obj);
      if (!expanded) return;
      const sid = String(obj.sessionId);
      const ts = typeof obj.timestamp === 'number' ? obj.timestamp : Date.now();
      const entry = grouped.get(sid) || {
        project: String(obj.project || HOME),
        prompts: [],
        lastTs: ts,
      };
      entry.prompts.push({ text: expanded, ts });
      if (ts > entry.lastTs) entry.lastTs = ts;
      if (obj.project) entry.project = String(obj.project);
      grouped.set(sid, entry);
    });

    for (const [nativeId, data] of grouped.entries()) {
      const existing = this.db
        .prepare('SELECT id, transcript_path FROM solo_sessions WHERE provider = ? AND native_id = ?')
        .get('claude', nativeId) as { id: string; transcript_path?: string } | undefined;
      if (existing?.transcript_path) continue;

      const latestPrompt =
        [...data.prompts].reverse().find((p) => isMeaningfulTopicPrompt(p.text))?.text ||
        data.prompts[data.prompts.length - 1]?.text ||
        `Claude ${nativeId.slice(0, 8)}`;
      const title = truncate(latestPrompt, 80);
      const soloId = this.rodeoDb.upsertSolo({
        id: `disc-claude-${nativeId}`,
        provider: 'claude',
        nativeId,
        title,
        summary: truncate(`Claude prompt history (${data.prompts.length} prompts) in ${data.project}`, 140),
        origin: 'discovered',
        cwd: data.project,
        leaseMode: 'idle',
        status: 'idle',
        diffStat: `${data.prompts.length} prompts`,
        updatedAt: new Date(data.lastTs).toISOString(),
      });

      this.replaceSessionTurns({
        entityKind: 'solo',
        sessionId: soloId,
        nativeId,
        provider: 'claude',
        cwd: data.project,
        gitBranch: '',
        title,
        turns: data.prompts.map((p, idx) => ({
          role: 'user',
          turnIndex: idx + 1,
          createdAt: new Date(p.ts).toISOString(),
          content: p.text,
        })),
      });
    }

    this.markSourceIndexed(sourceKey, stat.mtimeMs, stat.size, 'claude-history');
  }

  // ---- 2. OPENAI CODEX (state_5.sqlite + thread_history_1.sqlite) ----
  private indexCodexSqliteAndRollouts() {
    const stateDbPath = path.join(HOME, '.codex/state_5.sqlite');
    const histDbPath = path.join(HOME, '.codex/thread_history_1.sqlite');

    if (fs.existsSync(stateDbPath) && fs.existsSync(histDbPath)) {
      try {
        const sStat = fs.statSync(stateDbPath);
        const hStat = fs.statSync(histDbPath);
        const stats = [sStat, hStat, fs.statSync(stateDbPath + '-wal', {throwIfNoEntry:false}),
          fs.statSync(histDbPath + '-wal', {throwIfNoEntry:false})];
        const combinedMtime = Math.max(...stats.map(stat => stat?.mtimeMs ?? 0));
        const combinedSize = stats.reduce((n, stat) => n + (stat?.size ?? 0), 0);
        const sourceKey = `${CODEX_SQLITE_SOURCE}:${stateDbPath}`;

        if (!this.isSourceUnchanged(sourceKey, combinedMtime, combinedSize)) {
          const stateDb = new DatabaseSync(stateDbPath, { readOnly: true });
          const histDb = new DatabaseSync(histDbPath, { readOnly: true });

          try {
            const threads = stateDb
              .prepare(
                `SELECT id, rollout_path, cwd, title, name, first_user_message, preview,
                        git_branch, updated_at_ms, created_at_ms
                 FROM threads
                 ORDER BY updated_at_ms DESC`
              )
              .all() as Record<string, any>[];

            const itemsStmt = codexItems(histDb);

            for (const th of threads) {
              const nativeId = String(th.id);
              const threadSourceKey = `${CODEX_THREAD_SOURCE}:${nativeId}`;
              const updatedMs = Number(th.updated_at_ms || th.created_at_ms || Date.now());
              if (this.isSourceUnchanged(threadSourceKey, updatedMs, 1)) continue;

              const cwd = String(th.cwd || HOME);
              const gitBranch = String(th.git_branch || '');
              const rawTitle =
                th.title || th.name || th.first_user_message || `Codex Thread ${nativeId.slice(0, 8)}`;
              const title = truncate(String(rawTitle), 80);
              const rolloutPath =
                th.rollout_path && fs.existsSync(String(th.rollout_path))
                  ? String(th.rollout_path)
                  : undefined;

              const { turns, lastAgentText } = readCodexTurns(itemsStmt, nativeId, updatedMs);
              if (!turns.length) continue;

              const summary = truncate(
                lastAgentText || String(th.preview || th.first_user_message || `Codex session in ${cwd}`),
                140
              );

              const soloId = this.rodeoDb.upsertSolo({
                id: `disc-codex-${nativeId}`,
                provider: 'codex',
                nativeId,
                title,
                summary,
                origin: 'discovered',
                cwd,
                branchName: gitBranch || undefined,
                leaseMode: 'idle',
                status: 'idle',
                diffStat: `${turns.length} turns`,
                transcriptPath: rolloutPath,
                updatedAt: new Date(updatedMs).toISOString(),
              });

              this.replaceSessionTurns({
                entityKind: 'solo',
                sessionId: soloId,
                nativeId,
                provider: 'codex',
                cwd,
                gitBranch,
                title,
                turns,
              });

              this.markSourceIndexed(threadSourceKey, updatedMs, 1, soloId);
            }
          } finally {
            stateDb.close();
            histDb.close();
          }
          this.markSourceIndexed(sourceKey, combinedMtime, combinedSize, 'codex-sqlite');
        }
      } catch {
        // ignore if locked
      }
    }
  }

  // ---- 3. GOOGLE ANTIGRAVITY ----
  private indexAntigravity() {
    for (const item of antigravityLogs(this.rodeoDb)) {
      const { id: nativeId, transcript: tf, mtime: mtimeMs, size } = item;
      const sourceKey = `${AGY_SOURCE}:${tf}`;
      if (this.isSourceUnchanged(sourceKey, mtimeMs, size)) continue;
      const turns: TurnRecord[] = [];
      let firstUser = '',
        lastAgent = '';
      forEachJsonlLine(tf, (obj) => {
        const createdAt = String(obj.created_at || new Date(mtimeMs).toISOString());
        for (const turn of agyTurns(obj)) {
          if (turn.role === 'user' && !firstUser) firstUser = turn.content;
          if (turn.role === 'assistant') lastAgent = turn.content;
          turns.push({ ...turn, createdAt, turnIndex: turns.length + 1 });
        }
      });
      if (!turns.length) continue;
      const cwd = item.workspace || this.rodeoDb.defaultRepoPath;
      const title = truncate(item.title || firstUser || 'Antigravity ' + nativeId.slice(0, 8), 80);
      const isRecent = Date.now() - mtimeMs < 90_000;

      const soloId = this.rodeoDb.upsertSolo({
        id: `disc-agy-${nativeId}`,
        provider: 'agy',
        nativeId,
        title,
        summary: truncate(lastAgent || firstUser || title, 140),
        origin: 'discovered',
        cwd,
        leaseMode: isRecent ? 'external' : 'idle',
        status: isRecent ? 'running' : 'idle',
        diffStat: `${turns.length} turns`,
        transcriptPath: tf,
        updatedAt: new Date(mtimeMs).toISOString(),
      });

      this.replaceSessionTurns({
        entityKind: 'solo',
        sessionId: soloId,
        nativeId,
        provider: 'agy',
        cwd,
        gitBranch: '',
        title,
        turns,
      });

      this.markSourceIndexed(sourceKey, mtimeMs, size, soloId);
    }
  }

  // ---- 4. RODEO LEARNED RULES ----
  public indexRodeoEntities() {
    for (const r of this.rodeoDb.listRules()) {
      this.replaceSessionTurns({
        entityKind: 'rule',
        sessionId: r.id,
        nativeId: r.id,
        provider: 'rule',
        cwd: r.targetRepo,
        gitBranch: '',
        title: r.title,
        turns: [
          {
            role: 'assistant',
            turnIndex: 1,
            createdAt: r.createdAt,
            content: `${r.source}\n${r.ruleContent}\n${r.impact}`,
          },
        ],
      });
    }
  }

  // The history database can advance in its WAL without changing either main file
  // or the thread metadata timestamp. Check the open thread itself, including tool updates.
  private refreshCodexThread(solo: SoloSession, nativeId: string) {
    const file = path.join(HOME, '.codex/thread_history_1.sqlite');
    if (!fs.existsSync(file)) return false;
    const history = new DatabaseSync(file, { readOnly: true });
    try {
      const key = `${CODEX_LIVE_SOURCE}:${solo.id}:${nativeId}`;
      const stamp = history.prepare(`SELECT MAX(updated_at_ordinal) AS revision,
        MAX(rollout_ordinal) AS ordinal FROM thread_items WHERE thread_id = ?`).get(nativeId);
      if (stamp?.ordinal == null) return false;
      const revision = Number(stamp.revision);
      const ordinal = Number(stamp.ordinal);
      if (this.isSourceUnchanged(key, revision, ordinal)) return true;
      const { turns, finalAnswer } = readCodexTurns(codexItems(history), nativeId, Date.parse(solo.updatedAt));
      if (!turns.length) return false;
      this.replaceSessionTurns({
        entityKind: 'solo', sessionId: solo.id, nativeId, provider: 'codex',
        cwd: solo.cwd, gitBranch: solo.branchName || '', title: solo.title, turns,
      });
      if (finalAnswer && solo.origin === 'rodeo' && solo.status === 'idle') {
        this.rodeoDb.confirmFinalAnswer(solo.id, finalAnswer, turns.at(-1)!.createdAt);
      }
      this.markSourceIndexed(key, revision, ordinal, solo.id);
      return true;
    } finally {
      history.close();
    }
  }

  public refreshSingleSoloFromDisk(solo: SoloSession): void {
    if (solo.provider === 'codex' && solo.nativeId) {
      try {
        if (this.refreshCodexThread(solo, solo.nativeId)) return;
      } catch {
        // Older Codex schemas and temporarily unavailable databases use the batch reader.
      }
    }
    if (solo.provider === 'agy' && !solo.transcriptPath?.endsWith('/transcript_full.jsonl')) {
      this.indexAntigravity();
      return;
    }
    if (!solo.transcriptPath || !fs.existsSync(solo.transcriptPath)) {
      if (solo.provider === 'codex') {
        this.indexCodexSqliteAndRollouts();
      }
      return;
    }
    try {
      const stat = fs.statSync(solo.transcriptPath);
      const prefix =
        solo.provider === 'claude' ? CLAUDE_SOURCE : solo.provider === 'agy' ? AGY_SOURCE : 'codex';
      const sourceKey = `${prefix}:${solo.transcriptPath}`;
      if (this.isSourceUnchanged(sourceKey, stat.mtimeMs, stat.size)) return;

      if (solo.provider === 'claude') {
        const parts = solo.transcriptPath.split(path.sep);
        const parentDir = parts.length >= 2 ? parts[parts.length - 2] : '';
        const isSubagent =
          /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(parentDir) &&
          path.basename(solo.transcriptPath, '.jsonl') !== parentDir;
        this.indexSingleClaudeJsonl({
          fullPath: solo.transcriptPath,
          isSubagent,
          parentSessionId: isSubagent ? parentDir : undefined,
        });
      } else if (solo.provider === 'agy') {
        this.indexAntigravity();
      } else {
        this.indexCodexSqliteAndRollouts();
      }
    } catch {
      // ignore
    }
  }

  public getSessionTurnCount(soloId: string, includeTools = true): number {
    const sql = includeTools
      ? "SELECT COUNT(*) as c FROM historical_turns_fts WHERE entity_kind = 'solo' AND session_id = ?"
      : "SELECT COUNT(*) as c FROM historical_turns_fts WHERE entity_kind = 'solo' AND session_id = ? AND role IN ('user', 'assistant')";
    const row = this.db.prepare(sql).get(soloId) as { c: number } | undefined;
    return Number(row?.c || 0);
  }

  /**
   * Loads clean, pre-indexed conversation messages directly from SQLite `historical_turns_fts`!
   * Guarantees large multi-megabyte Claude/Codex sessions load instantaneously,
   * and preserves inline tool/thinking steps so Web Transcript matches TUI step-for-step!
   */
  public loadIndexedSessionMessages(
    soloId: string,
    provider: ProviderId,
    highlightQuery?: string,
    limit = 1000,
    includeTools = true
  ): SwarmMessage[] {
    const needle = highlightQuery?.trim().toLowerCase() || '';
    const agentLabel = provider === 'claude' ? 'Claude Code' : provider === 'codex' ? 'Codex' : 'Antigravity';

    const toMessage = (r: {
      role: string;
      turn_index: number | string;
      created_at: string;
      content: string;
    }): SwarmMessage => ({
      id: `${soloId}-t-${r.turn_index}`,
      targetId: soloId,
      author: r.role === 'user' ? 'You' : r.role === 'tool' ? `${agentLabel} • Tool / Thinking` : agentLabel,
      provider: r.role === 'user' ? 'user' : provider,
      roleKind: (['user', 'assistant', 'tool'].includes(r.role)
        ? r.role
        : 'assistant') as SwarmMessage['roleKind'],
      turnNumber: Number(r.turn_index),
      text: provider !== 'agy' && r.content.length > 24000 ? r.content.slice(0, 24000) + '\n…' : r.content,
      toolSummary: `Step #${r.turn_index}`,
      createdAt: r.created_at || new Date().toISOString(),
    });

    // Fast path: when there is no search highlight query and a finite limit, filter and slice directly in SQLite
    // instead of materializing all historical 16 KB tool rows in V8 memory on every session fetch.
    if (!needle && Number.isFinite(limit) && limit > 0) {
      const fastRows = (
        includeTools
          ? this.db
              .prepare(
                `SELECT role, turn_index, created_at, content
                 FROM historical_turns_fts
                 WHERE entity_kind = 'solo' AND session_id = ?
                 ORDER BY CAST(turn_index AS INTEGER) DESC
                 LIMIT ?`
              )
              .all(soloId, limit)
          : this.db
              .prepare(
                `SELECT role, turn_index, created_at, content
                 FROM historical_turns_fts
                 WHERE entity_kind = 'solo' AND session_id = ? AND role IN ('user', 'assistant')
                 ORDER BY CAST(turn_index AS INTEGER) DESC
                 LIMIT ?`
              )
              .all(soloId, limit)
      ) as {
        role: string;
        turn_index: number | string;
        created_at: string;
        content: string;
      }[];
      if (fastRows.length === 0) return [];
      fastRows.reverse();
      return fastRows.map(toMessage);
    }

    const rows = this.db
      .prepare(
        `SELECT role, turn_index, created_at, content
         FROM historical_turns_fts
         WHERE entity_kind = 'solo' AND session_id = ?
         ORDER BY CAST(turn_index AS INTEGER) ASC`
      )
      .all(soloId) as {
      role: string;
      turn_index: number | string;
      created_at: string;
      content: string;
    }[];

    if (rows.length === 0) return [];

    // Include user/assistant turns, plus tool/thinking steps when includeTools is enabled or matches search!
    const filtered = rows.filter((r) => {
      if (includeTools) return true;
      if (r.role === 'user' || r.role === 'assistant') return true;
      if (needle && r.content.toLowerCase().includes(needle)) return true;
      return false;
    });

    // Window up to `limit` messages while ensuring any query-matching region is preserved
    let selected = filtered;
    if (filtered.length > limit) {
      if (needle) {
        const firstMatchIdx = filtered.findIndex((r) => r.content.toLowerCase().includes(needle));
        if (firstMatchIdx >= 0) {
          const start = Math.max(0, firstMatchIdx - 20);
          selected = filtered.slice(start, start + limit);
        } else {
          selected = filtered.slice(-limit);
        }
      } else {
        selected = filtered.slice(-limit);
      }
    }

    return selected.map(toMessage);
  }

  public getStats(): SearchStats {
    const turnCount = (
      this.db
        .prepare(
          'SELECT COUNT(*) as c FROM historical_turns_fts WHERE session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)'
        )
        .get() as { c: number }
    ).c;
    const byProvRows = this.db
      .prepare(
        `SELECT provider, COUNT(DISTINCT session_id) as c
         FROM historical_turns_fts
         WHERE session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)
         GROUP BY provider`
      )
      .all() as { provider: string; c: number }[];

    const counts: Record<string, number> = {};
    let totalSessions = 0;
    for (const r of byProvRows) {
      counts[r.provider] = Number(r.c);
      if (['claude', 'codex', 'agy'].includes(r.provider)) {
        totalSessions += Number(r.c);
      }
    }

    return {
      indexedSessions: totalSessions,
      indexedTurns: turnCount,
      byProvider: {
        claude: counts.claude || 0,
        codex: counts.codex || 0,
        agy: counts.agy || 0,
      },
      indexingInProgress: this.indexingInProgress,
      lastIndexedAt: this.lastIndexedAt,
    };
  }

  public search(params: {
    query: string;
    provider?: string;
    role?: string;
    repo?: string;
    sort?: SessionSortMode;
    hideInternal?: boolean;
    limit?: number;
  }): SearchHit[] {
    const maxSessions = params.limit || 50;
    const provFilter = params.provider && params.provider !== 'all' ? params.provider : null;
    const roleFilter = params.role && params.role !== 'all' ? params.role : null;
    const repoFilter = params.repo?.trim().toLowerCase() || null;
    const hideInternal = params.hideInternal !== false;
    const sortMode: SessionSortMode =
      params.sort || (params.query.trim() ? 'latest_activity' : 'recent_used');

    const sortHits = (items: SearchHit[]) => {
      if (sortMode === 'relevance' && params.query.trim()) {
        return items;
      }
      const ts = (iso?: string) => {
        if (!iso) return 0;
        const n = Date.parse(iso);
        return Number.isNaN(n) ? 0 : n;
      };
      return [...items].sort((a, b) => {
        if (sortMode === 'recent_used') {
          const ua = ts(a.lastUsedAt);
          const ub = ts(b.lastUsedAt);
          if (ua !== ub) return ub - ua;
          return ts(b.updatedAt) - ts(a.updatedAt);
        }
        if (sortMode === 'oldest') {
          return (ts(a.updatedAt) || Number.MAX_SAFE_INTEGER) - (ts(b.updatedAt) || Number.MAX_SAFE_INTEGER);
        }
        // 'latest_activity'
        return ts(b.updatedAt) - ts(a.updatedAt);
      });
    };

    if (!params.query.trim()) {
      const solos = this.rodeoDb.listSolos(240).filter((s) => {
        if (hideInternal && s.isInternalSubrun) return false;
        if (provFilter && s.provider !== provFilter) return false;
        if (repoFilter && !s.cwd.toLowerCase().includes(repoFilter)) return false;
        return true;
      });
      const mapped: SearchHit[] = solos.map((s) => ({
        kind: 'solo',
        id: s.id,
        nativeId: s.nativeId,
        title: s.title,
        subtitle: s.summary,
        provider: s.provider,
        cwd: s.cwd,
        gitBranch: s.branchName,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        lastUsedAt: s.lastUsedAt,
        isInternalSubrun: s.isInternalSubrun,
        matchCount: 0,
        matchedTurns: [],
      }));
      return sortHits(mapped).slice(0, maxSessions);
    }

    const executeFts = (mode: 'and' | 'or') => {
      if (this.deferredDirty) {
        this.indexAllIncremental({ liveThrottle: false });
      }
      const ftsExpr = buildFtsQuery(params.query, mode);
      if (!ftsExpr) return [];

      let sql = `
        SELECT
          entity_kind,
          session_id,
          native_id,
          provider,
          role,
          turn_index,
          created_at,
          cwd,
          git_branch,
          title,
          snippet(historical_turns_fts, 10, '[[MARK]]', '[[/MARK]]', ' … ', 32) AS snip,
          bm25(historical_turns_fts, 0, 0, 0, 0, 0, 0, 0, 1.5, 1.5, 4.0, 2.0) AS rank
        FROM historical_turns_fts
        WHERE historical_turns_fts MATCH ?
          AND entity_kind != 'swarm'
      `;
      const bindArgs: (string | number)[] = [ftsExpr];

      if (hideInternal)
        sql += ' AND session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)';
      if (provFilter) {
        sql += ' AND provider = ?';
        bindArgs.push(provFilter);
      }
      if (roleFilter) {
        sql += ' AND role = ?';
        bindArgs.push(roleFilter);
      }
      if (repoFilter) {
        sql += ' AND LOWER(cwd) LIKE ?';
        bindArgs.push(`%${repoFilter}%`);
      }

      sql += ' ORDER BY rank ASC LIMIT 400';
      try {
        return this.db.prepare(sql).all(...bindArgs) as Record<string, any>[];
      } catch {
        return [];
      }
    };

    let rows = executeFts('and');
    if (rows.length === 0 && params.query.trim().includes(' ')) {
      rows = executeFts('or');
    }

    const grouped = new Map<string, SearchHit>();
    for (const r of rows) {
      const key = `${r.entity_kind}:${r.session_id}`;
      let hit = grouped.get(key);
      if (!hit) {
        const soloMeta =
          r.entity_kind === 'solo' ? this.rodeoDb.getSolo(String(r.session_id), false) : undefined;
        if (hideInternal && soloMeta?.isInternalSubrun) continue;

        hit = {
          kind: r.entity_kind as SearchHit['kind'],
          id: String(r.session_id),
          nativeId: r.native_id ? String(r.native_id) : undefined,
          title: soloMeta?.title || String(r.title),
          subtitle: soloMeta?.summary || String(r.cwd || ''),
          provider: ['claude', 'codex', 'agy'].includes(String(r.provider))
            ? (String(r.provider) as ProviderId)
            : undefined,
          cwd: String(r.cwd || ''),
          gitBranch: r.git_branch ? String(r.git_branch) : soloMeta?.branchName,
          createdAt: soloMeta?.createdAt,
          updatedAt:
            soloMeta?.updatedAt || (r.created_at ? String(r.created_at) : undefined),
          lastUsedAt: soloMeta?.lastUsedAt,
          isInternalSubrun: soloMeta?.isInternalSubrun,
          matchCount: 0,
          matchedTurns: [],
        };
        grouped.set(key, hit);
      }
      hit.matchCount += 1;
      if (hit.matchedTurns.length < 4) {
        const turn: SearchMatchedTurn = {
          role: (['user', 'assistant', 'tool'].includes(String(r.role))
            ? r.role
            : 'assistant') as SearchMatchedTurn['role'],
          turnIndex: Number(r.turn_index || 0),
          snippet: String(r.snip || ''),
          createdAt: r.created_at ? String(r.created_at) : undefined,
        };
        hit.matchedTurns.push(turn);
      }
    }

    return sortHits(Array.from(grouped.values())).slice(0, maxSessions);
  }
}
