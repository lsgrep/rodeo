import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RodeoDb } from '../db/database.js';

export const agyWorkspacePrefix = 'rodeo-agy-';
export const agyPromptMarker = '[Rodeo internal planning session]';

function summaries(root: string) {
  const result = new Map<string, { title: string; workspace: string }>();
  const file = path.join(root, 'conversation_summaries.db');
  if (!fs.existsSync(file)) return result;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const rows = db
        .prepare('SELECT conversation_id, title, workspace_uris FROM conversation_summaries')
        .all();
      for (const row of rows) {
        let workspace = String(row.workspace_uris || '');
        try {
          const uris = JSON.parse(workspace);
          if (Array.isArray(uris)) workspace = String(uris[0] ?? '');
        } catch {
          /* Older CLIs stored a single URI. */
        }
        if (workspace.startsWith('file://')) {
          try {
            workspace = fileURLToPath(workspace);
          } catch {
            workspace = '';
          }
        }
        result.set(String(row.conversation_id), { title: String(row.title || ''), workspace });
      }
    } finally {
      db.close();
    }
  } catch {
    /* The CLI may be updating the summary database. */
  }
  return result;
}

// The watcher can see a new transcript before the CLI publishes its workspace.
function markedInternal(file: string) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4096);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).includes(agyPromptMarker);
  } finally {
    fs.closeSync(fd);
  }
}

export function antigravityLogs(db: RodeoDb) {
  const root = path.join(os.homedir(), '.gemini/antigravity-cli');
  const brain = path.join(root, 'brain');
  const logs: {
    id: string;
    title: string;
    workspace: string;
    transcript: string;
    mtime: number;
    size: number;
  }[] = [];
  const meta = summaries(root);
  for (const [id, { workspace }] of meta) {
    if (isPlanner(workspace)) db.markInternalAgy(id);
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(brain, { withFileTypes: true });
  } catch {
    return logs;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const { workspace, title } = meta.get(id) ?? { workspace: '', title: '' };
    if (isPlanner(workspace)) continue;
    const dir = path.join(brain, id, '.system_generated/logs');
    for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const transcript = path.join(dir, name);
      try {
        const stat = fs.statSync(transcript);
        if (!stat.size) continue;
        if (!workspace && markedInternal(transcript)) {
          db.markInternalAgy(id);
          break;
        }
        // A transferred transcript can precede the local CLI's summaries database.
        const known = !workspace ? db.getSolo('disc-agy-' + id, false) : undefined;
        logs.push({
          id, title: title || known?.title || '', workspace: workspace || known?.cwd || '',
          transcript, mtime: stat.mtimeMs, size: stat.size,
        });
        break;
      } catch {
        /* Try the legacy journal if the full one is unavailable. */
      }
    }
  }
  return logs;
}
function isPlanner(workspace: string) {
  return (
    path.basename(workspace).startsWith(agyWorkspacePrefix) &&
    /^[a-zA-Z0-9]{6}$/.test(path.basename(workspace).slice(agyWorkspacePrefix.length)) &&
    path.resolve(path.dirname(workspace)).replace(/^\/private\/var\//, '/var/') ===
      path.resolve(os.tmpdir()).replace(/^\/private\/var\//, '/var/')
  );
}

export function agyTurns(obj: Record<string, any>) {
  const turns: { role: 'user' | 'assistant' | 'tool'; content: string }[] = [];
  const text =
    typeof obj.content === 'string' ? obj.content : obj.content == null ? '' : JSON.stringify(obj.content);
  if (obj.type === 'USER_INPUT') {
    const content = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
      .replace(/<\/?USER_REQUEST>/g, '')
      .trim();
    if (content) turns.push({ role: 'user', content });
  } else if (obj.type === 'PLANNER_RESPONSE') {
    if (typeof obj.thinking === 'string' && obj.thinking.trim()) {
      turns.push({ role: 'tool', content: '✻ Thinking: ' + obj.thinking.trim() });
    }
    if (text.trim()) turns.push({ role: 'assistant', content: text.trim() });
    if (Array.isArray(obj.tool_calls))
      for (const call of obj.tool_calls) {
        if (!call?.name) continue;
        turns.push({
          role: 'tool',
          content:
            call.name + ' ' + (typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {})),
        });
      }
  } else if (obj.type === 'ERROR_MESSAGE') {
    const rawErr =
      typeof obj.error === 'string'
        ? obj.error.trim()
        : obj.error
          ? JSON.stringify(obj.error)
          : text.trim();
    if (rawErr) {
      const prefix = obj.error_code && !rawErr.includes(String(obj.error_code))
        ? `[${obj.error_code}] `
        : '';
      const clean = rawErr.replace(/^error:\s*/i, '');
      turns.push({ role: 'tool', content: `error: ${prefix}${clean}` });
    }
  } else if (obj.type === 'SYSTEM_MESSAGE') {
    const cleaned = text
      .replace(
        /^The following is a <SYSTEM_MESSAGE> not actually sent by the user\.[^\n]*\n*/i,
        ''
      )
      .replace(/<\/?SYSTEM_MESSAGE>/g, '')
      .trim();
    if (cleaned) turns.push({ role: 'tool', content: 'System: ' + cleaned });
  } else if (obj.type === 'GENERIC' || String(obj.type).includes('TOOL')) {
    let content = text.trim() || (obj.error ? JSON.stringify(obj.error) : '');
    if (
      obj.exit_code != null &&
      Number(obj.exit_code) !== 0 &&
      !/Command exited with code \d+\./.test(content)
    ) {
      content = `Command exited with code ${obj.exit_code}.${content ? '\n' + content : ''}`;
    }
    if (Array.isArray(obj.media) && obj.media.length > 0) {
      const label = `[Media: ${obj.media.length} attachment${obj.media.length === 1 ? '' : 's'}]`;
      content = content ? `${content}\n${label}` : label;
    }
    if (content) turns.push({ role: 'tool', content });
  }
  return turns;
}
