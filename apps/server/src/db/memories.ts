import {
  cosineSimilarity,
  entryTerms,
  memoryTerms,
  memoryLimit,
  memoryBudget,
  memoryCost,
  rrfScore,
  type MemoryCaptureMode,
  type MemoryFields,
  type MemoryRevision,
  type MemorySource,
} from '@rodeo/protocol';
import { createHash, randomUUID } from 'node:crypto';
import type { RodeoDb } from './database.js';

export interface MemoryContext {
  role: 'owner' | 'guest';
  projectId: string;
  worktreePath?: string;
  scope?: 'project' | 'personal';
}

export interface RecallOptions {
  queryEmbedding?: Float32Array;
  embeddingModel?: string;
}

interface LearnedFields {
  text: string;
  kind: string;
  scope?: MemoryRevision['scope'];
  collection?: string;
  cues?: string;
}

interface CachedEmbedding {
  id: string;
  version: number;
  vec: Float32Array;
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

function decode(row: Record<string, unknown>): MemoryRevision {
  return JSON.parse(String(row.body));
}

function fingerprint(text: string) {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。!]+$/, '');
  return createHash('sha256').update(normalized).digest('hex');
}

function ftsQuery(terms: Set<string>): string {
  const parts: string[] = [];
  for (const term of terms) {
    const clean = term.replaceAll('"', '').trim();
    if (clean) parts.push(`"${clean}"`);
  }
  return parts.join(' OR ');
}

function toBuffer(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

function toFloat32Array(raw: unknown): Float32Array {
  if (raw instanceof Float32Array) return raw;
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

// The local database belongs to one owner. Guest workspaces never inherit
// the host's authority. Personal entries have a NULL project key.
export class Memories {
  onChanged?: () => void;
  private embeddingCache = new Map<string, CachedEmbedding[]>();

  constructor(private host: RodeoDb) {
    host.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_revisions (
        id TEXT NOT NULL, version INTEGER NOT NULL, project_id TEXT,
        body TEXT NOT NULL, PRIMARY KEY (id, version)
      );
      CREATE INDEX IF NOT EXISTS memory_scope ON memory_revisions(project_id, id, version);
      CREATE TABLE IF NOT EXISTS memory_current (
        id TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        project_id TEXT,
        scope_key TEXT NOT NULL,
        review TEXT NOT NULL,
        archived INTEGER NOT NULL,
        pinned INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        body TEXT NOT NULL,
        FOREIGN KEY (id, version) REFERENCES memory_revisions(id, version) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS memory_current_scope
        ON memory_current(scope_key, archived, review, updated_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        id UNINDEXED,
        scope_key UNINDEXED,
        content,
        tokenize='unicode61 remove_diacritics 0'
      );
      CREATE TABLE IF NOT EXISTS memory_embeddings (
        id TEXT NOT NULL,
        version INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        model TEXT NOT NULL,
        dims INTEGER NOT NULL,
        vec BLOB NOT NULL,
        PRIMARY KEY (id, version, model),
        FOREIGN KEY (id, version) REFERENCES memory_revisions(id, version) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS memory_embeddings_scope ON memory_embeddings(scope_key, model);
      CREATE TABLE IF NOT EXISTS pending_memory (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL, answer TEXT NOT NULL, queued_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_capture (
        project_id TEXT PRIMARY KEY, mode TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memory_model_calls (
        project_id TEXT PRIMARY KEY, day TEXT NOT NULL, calls INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS clear_pending_memory AFTER INSERT ON memory_capture
        WHEN NEW.mode='off' BEGIN DELETE FROM pending_memory WHERE project_id=NEW.project_id; END;
    `);
    let needsReindex = false;
    if (!host.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_terms'").get()) {
      needsReindex = true;
      this.write(() => {
        host.db.exec(`
          CREATE TABLE memory_terms (
            scope_key TEXT NOT NULL, term TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY (id, term), FOREIGN KEY (id, version) REFERENCES memory_revisions ON DELETE CASCADE
          );
          CREATE INDEX memory_lookup ON memory_terms(scope_key, term);
          CREATE TABLE IF NOT EXISTS memory_seen (
            project_id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (project_id, digest)
          );
        `);
      });
    }
    host.db.exec('CREATE TABLE IF NOT EXISTS memory_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    // Reindex whenever the tokenization or index schema changes.
    if (
      needsReindex ||
      host.db.prepare("SELECT value FROM memory_meta WHERE key='terms_version'").get()?.value !== '4'
    ) {
      this.write(() => {
        host.db.exec('DELETE FROM memory_current; DELETE FROM memory_fts; DELETE FROM memory_terms;');
        for (const row of host.db
          .prepare(
            `SELECT body FROM memory_revisions AS r
             WHERE NOT EXISTS (SELECT 1 FROM memory_revisions newer WHERE newer.id=r.id AND newer.version>r.version)
             ORDER BY rowid ASC`
          )
          .iterate()) {
          this.index(decode(row));
        }
        host.db.prepare("INSERT OR REPLACE INTO memory_meta(key, value) VALUES ('terms_version', '4')").run();
      });
    }
  }

  private write<T>(fn: () => T) {
    this.host.db.exec('BEGIN IMMEDIATE');
    let result: T;
    try {
      result = fn();
      this.host.db.exec('COMMIT');
    } catch (error) {
      this.host.db.exec('ROLLBACK');
      throw error;
    }
    this.embeddingCache.clear();
    this.onChanged?.();
    return result;
  }

  private scope(ctx: MemoryContext) {
    if (ctx.role !== 'owner') fail(403, 'Owner access required');
    if (!this.host.db.prepare('SELECT 1 FROM projects WHERE id=?').get(ctx.projectId))
      fail(404, 'Unknown project');
    if (
      ctx.worktreePath !== undefined &&
      this.host.worktrees.get(ctx.worktreePath)?.projectId !== ctx.projectId
    )
      fail(403, 'Worktree outside project');
    return ctx.scope === 'personal' ? null : ctx.projectId;
  }

  captureMode(ctx: MemoryContext, mode?: MemoryCaptureMode): MemoryCaptureMode {
    const project = this.scope(ctx);
    if (!project) fail(400, 'Capture is only available for projects');
    if (mode)
      this.host.db
        .prepare('INSERT OR REPLACE INTO memory_capture(project_id, mode) VALUES (?,?)')
        .run(project, mode);
    const row = this.host.db.prepare('SELECT mode FROM memory_capture WHERE project_id=?').get(project);
    return row?.mode === 'review' || row?.mode === 'off' ? row.mode : 'automatic';
  }

  // Only the current revision is searchable. Pending entries have a count marker
  // and no searchable terms. Fingerprints include edited, archived and forgotten
  // text to avoid recapture.
  private index(entry: MemoryRevision) {
    const db = this.host.db;
    const scopeKey = entry.projectId ?? '';
    const updatedAt = Date.parse(entry.updatedAt) || 0;
    db.prepare('INSERT OR IGNORE INTO memory_seen VALUES (?,?)').run(scopeKey, fingerprint(entry.text));
    db.prepare(
      `INSERT OR REPLACE INTO memory_current
        (id, version, project_id, scope_key, review, archived, pinned, updated_at, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.id,
      entry.version,
      entry.projectId,
      scopeKey,
      entry.review,
      entry.archived ? 1 : 0,
      entry.pinned ? 1 : 0,
      updatedAt,
      JSON.stringify(entry)
    );
    db.prepare('DELETE FROM memory_terms WHERE id=?').run(entry.id);
    db.prepare('DELETE FROM memory_fts WHERE id=?').run(entry.id);
    if (entry.archived || (entry.review === 'approved' && memoryCost(entry.text) > memoryBudget)) return;
    const terms = entry.review === 'approved' ? entryTerms(entry) : new Set([':pending']);
    if (entry.pinned && entry.review === 'approved') terms.add('');
    if (terms.size) {
      db.prepare(
        `INSERT INTO memory_terms(scope_key, term, id, version, updated_at)
         SELECT ?, value, ?, ?, ? FROM json_each(?)`
      ).run(scopeKey, entry.id, entry.version, updatedAt, JSON.stringify([...terms]));
    }
    if (entry.review === 'approved') {
      const content = [...entryTerms(entry)].join(' ');
      if (content) {
        db.prepare('INSERT INTO memory_fts(id, scope_key, content) VALUES (?, ?, ?)').run(
          entry.id,
          scopeKey,
          content
        );
      }
    }
  }

  saveEmbedding(id: string, version: number, scopeKey: string, model: string, vec: Float32Array) {
    this.host.db
      .prepare(
        `INSERT OR REPLACE INTO memory_embeddings (id, version, scope_key, model, dims, vec)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, version, scopeKey, model, vec.length, toBuffer(vec));
    this.embeddingCache.delete(`${model}:${scopeKey}`);
  }

  missingEmbeddings(model: string, limit = 64): MemoryRevision[] {
    return this.host.db
      .prepare(
        `SELECT c.body FROM memory_current c
         LEFT JOIN memory_embeddings e
           ON e.id = c.id AND e.version = c.version AND e.model = ?
         WHERE c.archived = 0 AND c.review = 'approved' AND e.id IS NULL
         ORDER BY c.updated_at DESC
         LIMIT ?`
      )
      .all(model, limit)
      .map(decode);
  }

  private loadScopeEmbeddings(scopeKey: string, model: string): CachedEmbedding[] {
    const cacheKey = `${model}:${scopeKey}`;
    const cached = this.embeddingCache.get(cacheKey);
    if (cached) return cached;
    const rows = this.host.db
      .prepare(
        `SELECT e.id, e.version, e.vec FROM memory_embeddings e
         JOIN memory_current c ON c.id = e.id AND c.version = e.version
         WHERE e.scope_key = ? AND e.model = ? AND c.archived = 0 AND c.review = 'approved'`
      )
      .all(scopeKey, model);
    const list: CachedEmbedding[] = rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      vec: toFloat32Array(r.vec),
    }));
    this.embeddingCache.set(cacheKey, list);
    return list;
  }

  semanticSearch(
    projectId: string,
    model: string,
    queryVec: Float32Array,
    limit = 40
  ): { id: string; score: number; median: number }[] {
    const docs = [
      ...this.loadScopeEmbeddings(projectId, model),
      ...this.loadScopeEmbeddings('', model),
    ];
    if (!docs.length) return [];
    const scored = docs.map((d) => ({ id: d.id, score: cosineSimilarity(queryVec, d.vec) }));
    scored.sort((a, b) => b.score - a.score);
    const median = scored[Math.floor(scored.length / 2)].score;
    return scored.slice(0, limit).map((s) => ({ ...s, median }));
  }

  isNearDuplicate(scopeKey: string, model: string, vec: Float32Array, threshold = 0.94): boolean {
    const docs = this.loadScopeEmbeddings(scopeKey, model);
    for (const doc of docs) {
      if (cosineSimilarity(vec, doc.vec) >= threshold) return true;
    }
    return false;
  }

  pending(ctx: MemoryContext) {
    return Number(
      this.host.db
        .prepare(
          "SELECT count(*) AS n FROM memory_current WHERE scope_key=? AND archived=0 AND review='pending'"
        )
        .get(this.scope(ctx) ?? '')?.n
    );
  }

  recall(
    ctx: MemoryContext,
    task: string,
    accept: (memory: MemoryRevision) => boolean = () => true,
    options?: RecallOptions
  ) {
    const project = this.scope(ctx) ?? '';
    const terms = memoryTerms(task);
    const db = this.host.db;

    // 1. Always collect pinned entries in scope.
    const pinnedRows = db
      .prepare(
        `SELECT id, body FROM memory_current
         WHERE scope_key IN (?, '') AND archived = 0 AND review = 'approved' AND pinned = 1`
      )
      .all(project);
    const pinnedIds = new Set<string>(pinnedRows.map((r) => String(r.id)));

    // 2. Lexical leg: SQLite FTS5 BM25 over CJK-bigram + stemmed tokens.
    const totalActive = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM memory_current WHERE scope_key IN (?, '') AND archived = 0 AND review = 'approved'"
        )
        .get(project)?.n ?? 0
    );
    const minBm25 = totalActive >= 10 && terms.size >= 2 ? (terms.size >= 4 ? 3.0 : 1.5) : 0;
    const lexScores = new Map<string, number>();
    const lexRanks = new Map<string, number>();
    const query = ftsQuery(terms);
    if (query) {
      const ftsRows = db
        .prepare(
          `SELECT id, -bm25(memory_fts) AS score
           FROM memory_fts
           WHERE scope_key IN (?, '') AND content MATCH ?
           ORDER BY score DESC
           LIMIT 64`
        )
        .all(project, query);
      // Also check term coverage for homogeneous corpora where IDF is compressed.
      const minCoverage = Math.max(2, Math.ceil(terms.size * 0.6));
      const coverageStmt =
        minBm25 > 0
          ? db.prepare(
              `SELECT count(*) AS n FROM memory_terms
               WHERE id = ? AND term IN (SELECT value FROM json_each(?))`
            )
          : null;
      const termsJson = coverageStmt ? JSON.stringify([...terms]) : '';
      let rank = 1;
      for (const row of ftsRows) {
        const id = String(row.id);
        const score = Number(row.score);
        if (score > 0) {
          lexScores.set(id, score);
          const strongCoverage =
            score < minBm25 &&
            coverageStmt !== null &&
            Number(coverageStmt.get(id, termsJson)?.n ?? 0) >= minCoverage;
          if (score >= minBm25 || strongCoverage) lexRanks.set(id, rank++);
        }
      }
    }

    // 3. Semantic leg: local embedding cosine similarity (when queryEmbedding is provided).
    const semRanks = new Map<string, number>();
    if (options?.queryEmbedding && options.embeddingModel) {
      const hits = this.semanticSearch(project, options.embeddingModel, options.queryEmbedding, 64);
      if (hits.length) {
        const median = hits[0].median;
        const semById = new Map(hits.map((h) => [h.id, h.score]));
        // E5 embeddings have an anisotropic baseline (~0.74-0.80, lower for cross-lingual).
        // Use adaptive separation above the corpus median with a modest absolute floor.
        const standaloneFloor = hits.length >= 5 ? Math.max(0.79, median + 0.055) : 0.82;
        const corroboratedFloor = hits.length >= 5 ? Math.max(0.77, median + 0.03) : 0.79;
        let rank = 1;
        for (const hit of hits) {
          const hasLex = lexScores.has(hit.id);
          const floor = hasLex ? corroboratedFloor : standaloneFloor;
          if (hit.score >= floor) {
            semRanks.set(hit.id, rank++);
            if (hasLex && !lexRanks.has(hit.id)) lexRanks.set(hit.id, lexRanks.size + 1);
          }
        }
        // Semantic noise veto: when embeddings are active on a multi-term query, drop weak
        // lexical-only matches that have no semantic similarity above the corpus median.
        if (hits.length >= 5 && terms.size >= 3) {
          for (const [id] of [...lexRanks]) {
            if (semRanks.has(id)) continue;
            const sem = semById.get(id);
            const lex = lexScores.get(id) ?? 0;
            if (sem !== undefined && sem < median + 0.025 && lex < 5.5) {
              lexRanks.delete(id);
            }
          }
        }
      }
    }

    // 4. Union candidate IDs and load bodies in a single query.
    const candidateIds = new Set<string>([...pinnedIds, ...lexRanks.keys(), ...semRanks.keys()]);
    if (!candidateIds.size) return [];

    const rows = db
      .prepare(
        `SELECT body FROM memory_current
         WHERE id IN (SELECT value FROM json_each(?))
           AND scope_key IN (?, '') AND archived = 0 AND review = 'approved'`
      )
      .all(JSON.stringify([...candidateIds]), project);

    const hasSemantic = semRanks.size > 0;
    const ranked = rows
      .map(decode)
      .filter((memory) => !memory.archived && memory.review === 'approved' && accept(memory))
      .map((memory) => {
        const score = hasSemantic
          ? rrfScore(lexRanks.get(memory.id), semRanks.get(memory.id))
          : (lexScores.get(memory.id) ?? 0);
        return { memory, score };
      })
      .sort(
        (a, b) =>
          Number(b.memory.pinned) - Number(a.memory.pinned) ||
          b.score - a.score ||
          b.memory.updatedAt.localeCompare(a.memory.updatedAt) ||
          a.memory.id.localeCompare(b.memory.id, 'en')
      );

    const selected: MemoryRevision[] = [];
    let remaining = memoryBudget;
    for (const { memory } of ranked) {
      const cost = memoryCost(memory.text);
      if (cost > remaining) continue;
      selected.push(memory);
      remaining -= cost;
      if (selected.length === memoryLimit) break;
    }
    return selected;
  }

  // Everything a launch may draw on, sorted newest first across project and personal scopes.
  approved(ctx: MemoryContext) {
    const project = this.scope(ctx) ?? '';
    return this.host.db
      .prepare(
        `SELECT body FROM memory_current
         WHERE scope_key IN (?, '') AND archived = 0 AND review = 'approved'
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(project)
      .map(decode);
  }

  list(ctx: MemoryContext) {
    const scopeKey = this.scope(ctx) ?? '';
    return this.host.db
      .prepare(
        `SELECT body FROM memory_current
         WHERE scope_key = ?
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(scopeKey)
      .map(decode);
  }

  current(ctx: MemoryContext, id: string) {
    const scopeKey = this.scope(ctx) ?? '';
    const row = this.host.db
      .prepare('SELECT body FROM memory_current WHERE scope_key = ? AND id = ?')
      .get(scopeKey, id);
    return row ? decode(row) : undefined;
  }

  history(ctx: MemoryContext, id: string) {
    const rows = this.host.db
      .prepare('SELECT body FROM memory_revisions WHERE project_id IS ? AND id=? ORDER BY version DESC')
      .all(this.scope(ctx), id);
    if (!rows.length) fail(404, 'Memory not found');
    return rows.map(decode);
  }

  private append(entry: MemoryRevision) {
    this.host.db
      .prepare('INSERT INTO memory_revisions (id,version,project_id,body) VALUES (?,?,?,?)')
      .run(entry.id, entry.version, entry.projectId, JSON.stringify(entry));
    this.index(entry);
    return entry;
  }

  private insert(
    ctx: MemoryContext,
    fields: MemoryFields,
    author: MemoryRevision['author'],
    source?: MemorySource,
    proposes?: MemoryRevision['proposes']
  ) {
    const projectId = this.scope(ctx);
    const now = new Date().toISOString();
    const run = source?.runId ? this.host.getRun(source.runId) : undefined;
    if (source?.runId && run?.projectId !== ctx.projectId) fail(404, 'Source run not found');
    return this.append({
      ...fields,
      id: randomUUID(),
      version: 1,
      projectId,
      scope: projectId === null ? 'personal' : 'project',
      author,
      createdAt: now,
      updatedAt: now,
      ...(source && { source: { ...source, ...(run && { runId: run.id }), projectId: ctx.projectId } }),
      ...(proposes && { proposes }),
    });
  }

  create(ctx: MemoryContext, fields: MemoryFields, source?: MemorySource) {
    return this.write(() => this.insert(ctx, fields, 'owner', source));
  }

  // Archive an agent memory unconditionally (used by verified contradiction retirement even if capture is off).
  archiveTrusted(ctx: MemoryContext, id: string): MemoryRevision | null {
    return this.write(() => {
      const target = this.current(ctx, id);
      if (!target || target.archived || target.pinned || target.author !== 'agent') return null;
      const next = this.append({
        ...target,
        archived: true,
        version: target.version + 1,
        updatedAt: new Date().toISOString(),
      });
      this.release(target, '');
      return next;
    });
  }

  capture(ctx: MemoryContext, runId: string, candidates: Pick<MemoryFields, 'kind' | 'text'>[]) {
    return this.applyLearned(ctx, runId, {
      add: candidates.map((c) => ({ ...c, scope: 'project' as const })),
    });
  }

  applyLearned(
    ctx: MemoryContext,
    runId: string,
    ops: {
      trusted?: boolean;
      add?: LearnedFields[];
      update?: (Omit<LearnedFields, 'kind'> & { id: string; kind?: string })[];
      archive?: { id: string; scope?: 'project' | 'personal' }[];
    }
  ) {
    return this.write(() => {
      const mode = this.captureMode(ctx);
      if (mode === 'off') return { added: 0, updated: 0, archived: 0 };
      const review: MemoryFields['review'] = ops.trusted || mode === 'automatic' ? 'approved' : 'pending';
      let added = 0;
      let updated = 0;
      let archived = 0;

      for (const item of ops.add ?? []) {
        const scope = item.scope === 'personal' ? 'personal' : 'project';
        const scopeKey = scope === 'personal' ? '' : ctx.projectId;
        if (this.seen(scopeKey, item.text, runId)) continue;
        this.insert(
          { ...ctx, scope },
          {
            text: item.text,
            kind: item.kind,
            ...(item.collection ? { collection: item.collection } : {}),
            ...(item.cues ? { cues: item.cues } : {}),
            pinned: false,
            archived: false,
            review,
          },
          'agent',
          { runId }
        );
        added++;
      }

      for (const item of ops.update ?? []) {
        const target = this.learnable(ctx, item, !!ops.trusted || review === 'pending');
        if (!target || fingerprint(target.text) === fingerprint(item.text)) continue;
        const next = {
          ...target,
          text: item.text,
          kind: item.kind || target.kind,
          collection: item.collection !== undefined ? item.collection || undefined : target.collection,
          cues: item.cues || target.cues,
        };
        if (review === 'pending' && target.review === 'approved') {
          if (this.propose(ctx, runId, target, next)) updated++;
          continue;
        }
        this.append({ ...next, version: target.version + 1, updatedAt: new Date().toISOString() });
        this.release(target, runId);
        updated++;
      }

      for (const item of ops.archive ?? []) {
        const target = this.learnable(ctx, item, !!ops.trusted || review === 'pending');
        if (!target) continue;
        if (review === 'pending' && target.review === 'approved') {
          if (this.propose(ctx, runId, target, target, true)) archived++;
          continue;
        }
        this.append({ ...target, archived: true, version: target.version + 1, updatedAt: new Date().toISOString() });
        this.release(target, runId);
        archived++;
      }

      return { added, updated, archived };
    });
  }

  // Pinning is the owner's word that an entry stays as it is.
  private learnable(ctx: MemoryContext, item: { id: string; scope?: MemoryRevision['scope'] }, trusted: boolean) {
    const target = this.current({ ...ctx, scope: item.scope ?? 'project' }, item.id);
    return target && !target.archived && !target.proposes && (trusted || !target.pinned) ? target : undefined;
  }

  private seen(scopeKey: string, text: string, runId: string) {
    const digest = fingerprint(text);
    return !!this.host.db
      .prepare('SELECT 1 FROM memory_seen WHERE project_id=? AND digest IN (?,?)')
      .get(scopeKey, digest, fingerprint(digest + runId));
  }

  // The system retired this text, so a later run may learn it again. The runs
  // behind the old entry and its removal may not, or each would undo the other.
  private release(old: MemoryRevision, runId: string) {
    const db = this.host.db;
    const scopeKey = old.projectId ?? '';
    const digest = fingerprint(old.text);
    db.prepare('DELETE FROM memory_seen WHERE project_id=? AND digest=?').run(scopeKey, digest);
    for (const id of [old.source?.runId, runId])
      if (id) db.prepare('INSERT OR IGNORE INTO memory_seen VALUES (?,?)').run(scopeKey, fingerprint(digest + id));
  }

  // Suggest each change to a given version once, so a dismissal holds.
  private propose(ctx: MemoryContext, runId: string, target: MemoryRevision, next: MemoryFields, archive = false) {
    const key = [target.id, target.version, archive ? 'archive' : next.text].join(' ');
    const { changes } = this.host.db
      .prepare('INSERT OR IGNORE INTO memory_seen VALUES (?,?)')
      .run(target.projectId ?? '', fingerprint(key));
    if (!changes) return false;
    const { text, kind, collection, cues } = next;
    this.insert(
      { ...ctx, scope: target.scope },
      { text, kind, collection, cues, pinned: false, archived: false, review: 'pending' },
      'agent',
      { runId },
      { id: target.id, version: target.version, ...(archive && { archive }) }
    );
    return true;
  }

  // Approving applies the suggestion to its target. Either way it is used up.
  private settle(ctx: MemoryContext, proposal: MemoryRevision, next: MemoryRevision) {
    const { id, version, archive } = proposal.proposes!;
    const remove = () => {
      this.host.db.prepare('DELETE FROM memory_fts WHERE id=?').run(proposal.id);
      this.host.db.prepare('DELETE FROM memory_revisions WHERE id=?').run(proposal.id);
    };
    if (next.archived) {
      remove();
      return null;
    }
    const target = this.current(ctx, id);
    if (!target || target.archived || target.version !== version)
      fail(409, 'The original memory changed since this was suggested. Archive the suggestion instead.');
    remove();
    const { text, kind, collection, cues } = archive ? target : next;
    return this.append({
      ...target,
      ...{ text, kind, collection, cues },
      archived: !!archive,
      version: target.version + 1,
      updatedAt: new Date().toISOString(),
    });
  }

  queuedCount(projectId: string) {
    return Number(
      this.host.db
        .prepare('SELECT count(*) AS n FROM pending_memory WHERE project_id=?')
        .get(projectId)?.n ?? 0
    );
  }

  // Serialize the version check and mutation, including permanent deletion.
  change(
    ctx: MemoryContext,
    id: string,
    expected: number,
    action: { patch: Partial<MemoryFields> } | { restore: number } | { forget: true }
  ) {
    const db = this.host.db;
    return this.write(() => {
      const projectId = this.scope(ctx);
      const read = (version: number | null) => {
        const row = db
          .prepare(
            `SELECT body FROM memory_revisions WHERE project_id IS ? AND id=?
             AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1`
          )
          .get(projectId, id, version, version);
        if (!row) fail(404, 'Memory revision not found');
        return decode(row);
      };
      const current = read(null);
      if (expected !== current.version) fail(409, 'Memory changed. Reload before editing.');
      if ('forget' in action) {
        db.prepare('DELETE FROM memory_fts WHERE id=?').run(id);
        db.prepare('DELETE FROM memory_revisions WHERE project_id IS ? AND id=?').run(projectId, id);
        try {
          db.prepare('DELETE FROM goal_lesson_counters WHERE memory_id=?').run(id);
        } catch {
          // Table may not exist if goal memory has not initialized yet.
        }
        return null;
      }
      const next = 'restore' in action ? read(action.restore) : { ...current, ...action.patch };
      if (current.proposes && (next.archived || next.review === 'approved')) return this.settle(ctx, current, next);
      return this.append({ ...next, version: expected + 1, updatedAt: new Date().toISOString() });
    });
  }
}
