import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  LiveCard,
  LiveItem,
  LiveProposal,
  LiveProposalState,
  LiveThread,
} from '@rodeo/protocol';

const nowIso = () => new Date().toISOString();
const SUMMARY_WINDOW_THRESHOLD = 24;
const MAX_ROLLING_SUMMARY_CHARS = 1200;

export interface LiveWatch {
  recordKind: 'run' | 'pipeline';
  recordId: string;
  threadId: string;
  lastNotifiedState?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class LiveStore {
  constructor(private readonly db: DatabaseSync) {
    this.migrate();
    this.reconcileInterruptedProposals();
  }

  /** Any proposal left in 'running' when the host stopped becomes 'unknown' and is never retried. */
  reconcileInterruptedProposals(): number {
    const now = nowIso();
    const res = this.db
      .prepare(
        `UPDATE live_proposals
         SET state = 'unknown',
             result_json = COALESCE(result_json, '{"message":"Unknown, check before retrying. The host stopped during execution."}'),
             updated_at = ?
         WHERE state = 'running'`
      )
      .run(now);
    return Number(res.changes);
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS live_threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        project_id TEXT,
        summary TEXT NOT NULL DEFAULT '',
        active_record_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_message_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_live_threads_updated ON live_threads(updated_at DESC);

      CREATE TABLE IF NOT EXISTS live_items (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES live_threads(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        cards_json TEXT,
        tool_summary TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_live_items_thread_seq ON live_items(thread_id, seq ASC);

      CREATE TABLE IF NOT EXISTS live_proposals (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        command TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        target_kind TEXT,
        target_id TEXT,
        target_revision TEXT,
        state TEXT NOT NULL,
        result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_live_proposals_thread ON live_proposals(thread_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS live_watches (
        record_kind TEXT NOT NULL,
        record_id TEXT NOT NULL,
        thread_id TEXT NOT NULL REFERENCES live_threads(id) ON DELETE CASCADE,
        last_notified_state TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (record_kind, record_id)
      );
      CREATE INDEX IF NOT EXISTS idx_live_watches_active ON live_watches(active);
    `);
  }

  createThread(input?: { title?: string; projectId?: string }): LiveThread {
    const id = `live_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const title = input?.title?.trim() || 'New conversation';
    this.db
      .prepare(
        `INSERT INTO live_threads (id, title, project_id, summary, active_record_ids, created_at, updated_at)
         VALUES (?, ?, ?, '', '[]', ?, ?)`
      )
      .run(id, title, input?.projectId ?? null, now, now);
    return {
      id,
      title,
      projectId: input?.projectId,
      summary: '',
      activeRecordIds: [],
      createdAt: now,
      updatedAt: now,
      itemCount: 0,
    };
  }

  listThreads(limit = 50): LiveThread[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.project_id, t.summary, t.active_record_ids,
                t.created_at, t.updated_at, t.last_message_at,
                (SELECT COUNT(*) FROM live_items i WHERE i.thread_id = t.id) AS item_count
         FROM live_threads t
         ORDER BY COALESCE(t.last_message_at, t.updated_at) DESC
         LIMIT ?`
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.mapThread(row));
  }

  getThread(id: string): LiveThread | undefined {
    const row = this.db
      .prepare(
        `SELECT t.id, t.title, t.project_id, t.summary, t.active_record_ids,
                t.created_at, t.updated_at, t.last_message_at,
                (SELECT COUNT(*) FROM live_items i WHERE i.thread_id = t.id) AS item_count
         FROM live_threads t
         WHERE t.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapThread(row) : undefined;
  }

  getOrCreateLatestThread(): LiveThread {
    const existing = this.listThreads(1)[0];
    if (existing) return existing;
    return this.createThread();
  }

  updateThread(
    id: string,
    patch: { title?: string; summary?: string; activeRecordIds?: string[]; lastMessageAt?: string }
  ): LiveThread | undefined {
    const current = this.getThread(id);
    if (!current) return undefined;
    const now = nowIso();
    const title = patch.title ?? current.title;
    const summary = patch.summary ?? current.summary;
    const activeRecordIds = patch.activeRecordIds ?? current.activeRecordIds;
    const lastMessageAt = patch.lastMessageAt ?? current.lastMessageAt ?? null;
    this.db
      .prepare(
        `UPDATE live_threads
         SET title = ?, summary = ?, active_record_ids = ?, updated_at = ?, last_message_at = ?
         WHERE id = ?`
      )
      .run(title, summary, JSON.stringify(activeRecordIds.slice(-30)), now, lastMessageAt, id);
    return this.getThread(id);
  }

  /** Delete conversation text/items while keeping proposal receipts for real changes. */
  deleteThread(id: string): boolean {
    const res = this.db.prepare('DELETE FROM live_threads WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  listItems(threadId: string, limit = 200): LiveItem[] {
    const rows = this.db
      .prepare(
        `SELECT id, thread_id, seq, role, text, cards_json, tool_summary, created_at
         FROM (
           SELECT id, thread_id, seq, role, text, cards_json, tool_summary, created_at
           FROM live_items
           WHERE thread_id = ?
           ORDER BY seq DESC
           LIMIT ?
         )
         ORDER BY seq ASC`
      )
      .all(threadId, limit) as Record<string, unknown>[];
    return rows.map((row) => this.mapItem(row));
  }

  appendItem(input: {
    threadId: string;
    role: LiveItem['role'];
    text: string;
    cards?: LiveCard[];
    toolSummary?: string;
  }): LiveItem {
    const id = `litem_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    const nextRow = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM live_items WHERE thread_id = ?')
      .get(input.threadId) as { next_seq: number };
    const seq = Number(nextRow?.next_seq ?? 1);
    const cardsJson = input.cards && input.cards.length > 0 ? JSON.stringify(input.cards) : null;
    this.db
      .prepare(
        `INSERT INTO live_items (id, thread_id, seq, role, text, cards_json, tool_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.threadId,
        seq,
        input.role,
        input.text,
        cardsJson,
        input.toolSummary ?? null,
        now
      );

    // Track referenced record IDs, auto-title on the first user turn, and compact older history into summary.
    const thread = this.getThread(input.threadId);
    if (thread) {
      const nextIds = new Set(thread.activeRecordIds);
      for (const card of input.cards ?? []) {
        if ('recordId' in card && typeof card.recordId === 'string' && card.recordId) {
          nextIds.add(`${card.kind}:${card.recordId}`);
        }
      }
      const shouldRetitle =
        input.role === 'user' &&
        (thread.title === 'New conversation' || !thread.lastMessageAt) &&
        input.text.trim().length > 0;
      const autoTitle = shouldRetitle
        ? input.text.trim().replace(/\s+/g, ' ').slice(0, 64)
        : thread.title;

      let summary = thread.summary;
      if (seq > SUMMARY_WINDOW_THRESHOLD) {
        summary = this.computeRollingSummary(input.threadId, seq - SUMMARY_WINDOW_THRESHOLD);
      }

      this.updateThread(input.threadId, {
        title: autoTitle,
        summary,
        activeRecordIds: Array.from(nextIds),
        lastMessageAt: now,
      });
    }

    return {
      id,
      threadId: input.threadId,
      seq,
      role: input.role,
      text: input.text,
      cards: input.cards && input.cards.length > 0 ? input.cards : undefined,
      toolSummary: input.toolSummary,
      createdAt: now,
    };
  }

  private computeRollingSummary(threadId: string, maxOlderSeq: number): string {
    const olderRows = this.db
      .prepare(
        `SELECT role, text, cards_json
         FROM live_items
         WHERE thread_id = ? AND seq <= ?
         ORDER BY seq DESC
         LIMIT 24`
      )
      .all(threadId, maxOlderSeq) as { role: string; text: string; cards_json: string | null }[];

    const bullets: string[] = [];
    for (const row of olderRows.reverse()) {
      const cleanText = String(row.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 96);
      const cards = safeJsonParse<LiveCard[]>(row.cards_json, []);
      const cardRefs = cards
        .map((c) => ('recordId' in c && c.recordId ? `${c.kind}:${c.recordId}` : c.kind))
        .slice(0, 3);
      if (row.role === 'user' && cleanText) {
        bullets.push(`Asked: "${cleanText}"`);
      } else if (row.role === 'system' && cleanText) {
        bullets.push(`Action: ${cleanText}`);
      } else if (cardRefs.length > 0) {
        bullets.push(`Discussed ${cardRefs.join(', ')}`);
      }
    }

    const joined = bullets.join(' · ');
    return joined.length > MAX_ROLLING_SUMMARY_CHARS
      ? `…${joined.slice(-(MAX_ROLLING_SUMMARY_CHARS - 1))}`
      : joined;
  }

  createProposal(input: {
    threadId: string;
    command: string;
    payload: Record<string, unknown>;
    targetKind?: string;
    targetId?: string;
    targetRevision?: string;
  }): LiveProposal {
    const id = `lprop_${crypto.randomBytes(6).toString('hex')}`;
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO live_proposals (
           id, thread_id, command, payload_json, target_kind, target_id, target_revision,
           state, result_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`
      )
      .run(
        id,
        input.threadId,
        input.command,
        JSON.stringify(input.payload),
        input.targetKind ?? null,
        input.targetId ?? null,
        input.targetRevision ?? null,
        now,
        now
      );
    return this.getProposal(id)!;
  }

  getProposal(id: string): LiveProposal | undefined {
    const row = this.db
      .prepare('SELECT * FROM live_proposals WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProposal(row) : undefined;
  }

  /** Atomically claim a pending proposal for execution. Returns false if already claimed or settled. */
  claimProposal(id: string): boolean {
    const now = nowIso();
    const res = this.db
      .prepare(
        `UPDATE live_proposals SET state = 'running', updated_at = ? WHERE id = ? AND state = 'pending'`
      )
      .run(now, id);
    return Number(res.changes) === 1;
  }

  /** Atomically cancel a pending proposal. */
  cancelProposal(id: string, reason = 'Cancelled by user.'): boolean {
    const now = nowIso();
    const res = this.db
      .prepare(
        `UPDATE live_proposals
         SET state = 'cancelled', result_json = ?, updated_at = ?
         WHERE id = ? AND state = 'pending'`
      )
      .run(JSON.stringify({ message: reason }), now, id);
    return Number(res.changes) === 1;
  }

  /** Sync a proposal card's displayed state inside saved live_items for that thread. */
  updateProposalCardState(
    threadId: string,
    proposalId: string,
    nextState: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed' | 'unknown'
  ): void {
    const rows = this.db
      .prepare('SELECT id, cards_json FROM live_items WHERE thread_id = ? AND cards_json IS NOT NULL')
      .all(threadId) as { id: string; cards_json: string }[];
    for (const row of rows) {
      const cards = safeJsonParse<LiveCard[]>(row.cards_json, []);
      let changed = false;
      const updated = cards.map((card) => {
        if (card.kind === 'proposal' && card.proposalId === proposalId) {
          changed = true;
          return { ...card, state: nextState };
        }
        return card;
      });
      if (changed) {
        this.db
          .prepare('UPDATE live_items SET cards_json = ? WHERE id = ?')
          .run(JSON.stringify(updated), row.id);
      }
    }
  }

  updateProposalState(
    id: string,
    state: LiveProposalState,
    result?: Record<string, unknown>
  ): LiveProposal | undefined {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE live_proposals SET state = ?, result_json = ?, updated_at = ? WHERE id = ?`
      )
      .run(state, result ? JSON.stringify(result) : null, now, id);
    return this.getProposal(id);
  }

  watchRecord(
    threadId: string,
    recordKind: 'run' | 'pipeline',
    recordId: string,
    initialState?: string
  ): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO live_watches (record_kind, record_id, thread_id, last_notified_state, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(record_kind, record_id) DO UPDATE SET
           thread_id = excluded.thread_id,
           last_notified_state = excluded.last_notified_state,
           active = 1,
           updated_at = excluded.updated_at`
      )
      .run(recordKind, recordId, threadId, initialState ?? null, now, now);
  }

  listActiveWatches(): LiveWatch[] {
    const rows = this.db
      .prepare('SELECT * FROM live_watches WHERE active = 1 ORDER BY updated_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((row) => ({
      recordKind: String(row.record_kind) as 'run' | 'pipeline',
      recordId: String(row.record_id),
      threadId: String(row.thread_id),
      lastNotifiedState: row.last_notified_state ? String(row.last_notified_state) : undefined,
      active: Number(row.active) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  updateWatchState(
    recordKind: 'run' | 'pipeline',
    recordId: string,
    notifiedState: string,
    keepActive: boolean
  ): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE live_watches
         SET last_notified_state = ?, active = ?, updated_at = ?
         WHERE record_kind = ? AND record_id = ?`
      )
      .run(notifiedState, keepActive ? 1 : 0, now, recordKind, recordId);
  }

  private mapThread(row: Record<string, unknown>): LiveThread {
    return {
      id: String(row.id),
      title: String(row.title),
      projectId: row.project_id ? String(row.project_id) : undefined,
      summary: String(row.summary ?? ''),
      activeRecordIds: safeJsonParse<string[]>(row.active_record_ids as string | null, []),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastMessageAt: row.last_message_at ? String(row.last_message_at) : undefined,
      itemCount: row.item_count !== undefined ? Number(row.item_count) : undefined,
    };
  }

  private mapItem(row: Record<string, unknown>): LiveItem {
    const cards = safeJsonParse<LiveCard[] | undefined>(row.cards_json as string | null, undefined);
    return {
      id: String(row.id),
      threadId: String(row.thread_id),
      seq: Number(row.seq),
      role: String(row.role) as LiveItem['role'],
      text: String(row.text ?? ''),
      cards: cards && cards.length > 0 ? cards : undefined,
      toolSummary: row.tool_summary ? String(row.tool_summary) : undefined,
      createdAt: String(row.created_at),
    };
  }

  private mapProposal(row: Record<string, unknown>): LiveProposal {
    return {
      id: String(row.id),
      threadId: String(row.thread_id),
      command: String(row.command),
      payload: safeJsonParse<Record<string, unknown>>(row.payload_json as string | null, {}),
      targetKind: row.target_kind ? String(row.target_kind) : undefined,
      targetId: row.target_id ? String(row.target_id) : undefined,
      targetRevision: row.target_revision ? String(row.target_revision) : undefined,
      state: String(row.state) as LiveProposalState,
      result: safeJsonParse<Record<string, unknown> | undefined>(row.result_json as string | null, undefined),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
