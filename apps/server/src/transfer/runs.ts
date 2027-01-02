import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { isAcp, type ProviderId, type SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { absolute } from './projects.js';

export const provider = z.enum(['claude', 'codex', 'agy']);
const id = z.string().regex(/^[\w][\w.:-]{0,255}$/);
const date = z.string().max(64).refine(s => Number.isFinite(Date.parse(s)));
const run = z.object({
  id, provider, nativeId: z.string().regex(/^[\w][\w.-]{0,255}$/).optional(),
  origin: z.enum(['rodeo', 'discovered']),
  cwd: absolute, title: z.string().max(8192), summary: z.string().max(100_000),
  branchName: z.string().max(1024).optional(),
  createdAt: date.optional(), updatedAt: date,
  status: z.enum(['completed', 'error', 'closed', 'merged', 'idle']),
});
export const runList = z.array(run).max(100_000);
type Run = z.infer<typeof run>;

export function exportRuns(db: RodeoDb, providers: ProviderId[]) {
  return runList.parse(db.listSolos(-1)
    .filter(s => !s.isInternalSubrun && !isAcp(s.provider) && providers.includes(s.provider))
    .map(s => ({
      ...s,
      origin: s.origin === 'rodeo' ? 'rodeo' : 'discovered',
      status: ['completed', 'error', 'closed', 'merged'].includes(s.status) ? s.status : 'idle',
    })));
}

// Codex and Antigravity can store history outside the transcript files. Export
// readable turns as well, without copying global SQLite databases or tool output.
export function* turns(db: RodeoDb, runs: Run[]) {
  const keys = new Set(runs.map(r => r.id));
  const indexed = new Set<string>();
  // Release the SQLite statement between chunks while the ZIP writer drains.
  const rows = db.db.prepare(`SELECT rowid, session_id AS id, role, created_at AS at, content AS text
    FROM historical_turns_fts WHERE rowid > ? AND entity_kind = 'solo'
      AND role IN ('user', 'assistant') ORDER BY rowid LIMIT 256`);
  let cursor = 0;
  while (true) {
    const batch = rows.all(cursor);
    if (!batch.length) break;
    for (const { rowid, ...row } of batch) {
      cursor = Number(rowid);
      if (!keys.has(String(row.id))) continue;
      indexed.add(String(row.id));
      yield JSON.stringify(row) + '\n';
    }
  }
  for (const r of runs) {
    if (indexed.has(r.id)) continue;
    for (const msg of db.listMessages(r.id, -1)) {
      if (msg.provider !== 'user' && msg.provider !== r.provider) continue;
      yield JSON.stringify({
        id: r.id, role: msg.provider === 'user' ? 'user' : 'assistant', at: msg.createdAt, text: msg.text,
      }) + '\n';
    }
  }
}

const turn = z.object({
  id, role: z.enum(['user', 'assistant']), at: date, text: z.string().max(8 * 1024 * 1024),
});

// Stage validated records separately. The live database transaction never waits
// for the archive, git or user input.
export class RunImport {
  private staging = new DatabaseSync('');
  private insert;

  constructor() {
    this.staging.exec('CREATE TABLE turns(id, role, at, text); BEGIN');
    this.insert = this.staging.prepare('INSERT INTO turns VALUES(?,?,?,?)');
  }

  add(line: string) {
    const t = turn.parse(JSON.parse(line));
    this.insert.run(t.id, t.role, t.at, t.text);
  }

  restore(db: RodeoDb, runs: Run[], move: (path: string) => string, skipped: string[]) {
    const added = new Map<string, SoloSession>();
    const existing = db.db.prepare(`SELECT 1 FROM solo_sessions WHERE id=? OR (provider=? AND native_id=?)
      UNION ALL SELECT 1 FROM runs WHERE session_id=? OR id=? LIMIT 1`);
    for (const r of runs) {
      if (existing.get(r.id, r.provider, r.nativeId ?? null, r.id, 'run-' + r.id)) {
        skipped.push('Run ' + r.id);
        continue;
      }
      const solo: SoloSession = {
        ...r, leaseMode: 'idle', diffStat: 'Imported', cwd: move(r.cwd),
      };
      const actual = db.upsertSolo(solo);
      if (actual !== r.id) throw Error('A matching session is active. Wait for it to finish before importing.');
      added.set(actual, solo);
    }
    const insert = db.db.prepare(`INSERT INTO historical_turns_fts
      (entity_kind, session_id, native_id, provider, role, turn_index, created_at, cwd, git_branch, title, content)
      VALUES ('solo',?,?,?,?,?,?,?,?,?,?)`);
    const counts = new Map<string, number>();
    for (const t of this.staging.prepare('SELECT * FROM turns ORDER BY rowid').iterate()) {
      const s = added.get(String(t.id));
      if (!s) continue;
      const n = (counts.get(s.id) ?? 0) + 1;
      counts.set(s.id, n);
      insert.run(s.id, s.nativeId ?? '', s.provider, t.role, n, t.at, s.cwd, s.branchName ?? '', s.title, t.text);
    }
    if (added.size) db.syncSessionsToRuns([...added.values()]);
    return added.size;
  }

  close() {
    this.staging.close();
  }
}
