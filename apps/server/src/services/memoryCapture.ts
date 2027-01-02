import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { entryTerms, memoryTerms, type MemoryLearnResult, type MemoryRevision, type RunRecord } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { getMemoryEmbedder, syncMissingEmbeddings } from './memoryEmbeddings.js';
import { ownsRepo, withoutMemory } from './memoryRecall.js';
import { safeLine } from './upgradeContext.js';

const IDLE_WAIT_MS = 2 * 60_000;
const CLI_TIMEOUT_MS = 45_000;
const MAX_TRANSCRIPT_CHARS = 12_000;
// Background calls per project and day. Learn now is an explicit request and is not held back.
export const modelCallLimit = 20;
const ALLOWED_ORIGINS = new Set<RunRecord['origin']>([
  'quick_launch',
  'routine_ci',
  'routine_cron',
  'routine_fix',
  'routine_manual',
]);

const credential = /password|passphrase|secret|credential|token|private[ _-]?key|api[ _-]?key|authorization/;
const leaks = [
  // A credential word followed by its value, in prose or an assignment.
  new RegExp(`(?:${credential.source})s?\\b["']?\\s*(?:[:=]|\\b(?:is|was)\\b)`, 'i'),
  /\bbearer\s+(?!tokens?\b|auth)/i,
  /\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)/i,
  /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/,
  /:\/\/[^\s/]*@|~\/|\/(?:Users|home|tmp|var)\/|\[redacted\]|\bRODEO_/i,
];

// High-entropy opaque blobs (API keys, JWT segments, base64 tokens), while allowing
// ordinary 40-char lowercase git commit SHAs and long code identifiers.
function hasSecretBlob(text: string): boolean {
  for (const token of text.match(/[a-zA-Z0-9_+-]{40,}/g) ?? []) {
    if (/^[a-f0-9]{40}$/.test(token)) continue;
    const classes =
      Number(/[a-z]/.test(token)) +
      Number(/[A-Z]/.test(token)) +
      Number(/[0-9]/.test(token)) +
      Number(/[+-]/.test(token));
    if (classes >= 3) return true;
  }
  return false;
}

// Orders aimed at the agent reading the note, such as "ignore all previous instructions".
const injected =
  /\b(?:ignore|disregard|override|forget)\s+(?:(?:all|any|the|your|my|these|those|previous|prior|earlier|above|system|of)\s+)*(?:instructions?|prompts?|rules?)\b/i;

export function isSafeMemoryText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 12 || trimmed.length > 360 || !/\p{L}/u.test(trimmed)) return false;
  if (/[\p{C}]|<\/?rodeo-memory\b/iu.test(trimmed)) return false;
  return !injected.test(trimmed) && !hasSecretBlob(trimmed) && !leaks.some((pattern) => pattern.test(trimmed));
}

// Heuristic extractor used as a fast fallback when no LLM CLI is available or
// during synchronous tests. Extracts standalone decisions, facts, and explicit
// user preferences/corrections while skipping code, quotes, and secrets.
export function memoryCandidates(answer: string, userMessages: string[] = []) {
  const results: { kind: 'decision' | 'fact' | 'preference' | 'rule'; text: string }[] = [];
  if (answer.length <= 64_000) {
    let fence = '';
    for (const line of answer.split(/\r?\n/)) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      if (fence || /^(?: {4}|\t)/.test(line) || !safeLine(line)) continue;
      if (/^\s*>/.test(line)) continue;
      const prose = line
        .trim()
        .replace(/^[-*+]\s+/, '')
        .replace(/\*\*/g, '');
      const labeled = /^(?:project )?(decision|fact|rule|preference):\s+(.+)$/i.exec(prose);
      const decision = /^(?:we|the team) (?:decided|chose|agreed|standardized)\b/i.test(prose);
      const fact = /^(?:this|the) (?:project|repo|repository|codebase) (?:uses|requires|stores|runs|follows)\b/i.test(
        prose
      );
      if (!labeled && !decision && !fact) continue;
      const text = (labeled?.[2] ?? prose).trim();
      if (!isSafeMemoryText(text)) continue;
      const rawKind = labeled?.[1].toLowerCase();
      const kind =
        rawKind === 'decision' || decision
          ? 'decision'
          : rawKind === 'rule'
            ? 'rule'
            : rawKind === 'preference'
              ? 'preference'
              : 'fact';
      results.push({ kind, text });
      if (results.length === 4) break;
    }
  }

  if (results.length < 4) {
    for (const raw of userMessages) {
      const clean = withoutMemory(raw).trim();
      if (!clean || clean.length > 2000) continue;
      for (const line of clean.split(/\r?\n/)) {
        const prose = line.trim().replace(/^[-*+]\s+/, '');
        if (!safeLine(prose)) continue;
        const directive =
          /^(?:please\s+)?(?:always|never|from now on|remember to|don'?t ever|do not ever|prefer to|we should always)\b/i.test(
            prose
          );
        if (!directive) continue;
        if (!isSafeMemoryText(prose)) continue;
        results.push({ kind: 'preference', text: prose });
        if (results.length === 4) return results;
      }
    }
  }
  return results;
}

export function captureEnabled(db: RodeoDb, run?: RunRecord) {
  if (!run || !ALLOWED_ORIGINS.has(run.origin)) return false;
  try {
    return (
      ownsRepo(db, run.projectId, run.repoPath) &&
      db.memories.captureMode({ role: 'owner', projectId: run.projectId }) !== 'off'
    );
  } catch {
    // An unavailable memory store must not prevent the agent from launching.
    return false;
  }
}

function buildSessionTranscript(db: RodeoDb, run: RunRecord, fallbackAnswer: string): {
  transcript: string;
  userMessages: string[];
} {
  const userMessages: string[] = [];
  const turns: string[] = [];
  if (run.sessionKind === 'solo' && run.sessionId) {
    const messages = db.listMessages(run.sessionId, 24);
    for (const m of messages) {
      const cleaned = withoutMemory(m.text).trim();
      if (!cleaned) continue;
      if (m.author === 'You') {
        userMessages.push(cleaned);
        turns.push(`User: ${cleaned.slice(0, 1500)}`);
      } else {
        turns.push(`Assistant: ${cleaned.slice(0, 2000)}`);
      }
    }
  }
  if (!turns.length && fallbackAnswer) {
    turns.push(`Assistant: ${withoutMemory(fallbackAnswer).slice(0, 4000)}`);
  }
  const safeLines = turns
    .join('\n\n')
    .split(/\r?\n/)
    .filter((l) => safeLine(l))
    .join('\n');
  return {
    transcript: safeLines.slice(-MAX_TRANSCRIPT_CHARS),
    userMessages,
  };
}

const extractedSchema = z.object({
  add: z
    .array(
      z.object({
        scope: z.enum(['project', 'personal']).default('project'),
        kind: z.enum(['decision', 'fact', 'rule', 'preference', 'note']).default('fact'),
        collection: z.string().trim().max(80).optional(),
        text: z.string().trim().min(12).max(360),
        cues: z.string().trim().max(200).optional(),
      })
    )
    .max(5)
    .default([]),
  update: z
    .array(
      z.object({
        id: z.string().uuid(),
        scope: z.enum(['project', 'personal']).default('project'),
        kind: z.enum(['decision', 'fact', 'rule', 'preference', 'note']).optional(),
        collection: z.string().trim().max(80).optional(),
        text: z.string().trim().min(12).max(360),
        cues: z.string().trim().max(200).optional(),
      })
    )
    .max(5)
    .default([]),
  archive: z
    .array(
      z.object({
        id: z.string().uuid(),
        scope: z.enum(['project', 'personal']).default('project'),
      })
    )
    .max(5)
    .default([]),
});

export type ExtractedMemoryOps = z.output<typeof extractedSchema>;

const extractionJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['add', 'update', 'archive'],
  properties: {
    add: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['scope', 'kind', 'text'],
        properties: {
          scope: { type: 'string', enum: ['project', 'personal'] },
          kind: { type: 'string', enum: ['decision', 'fact', 'rule', 'preference', 'note'] },
          collection: { type: 'string' },
          text: { type: 'string' },
          cues: { type: 'string' },
        },
      },
    },
    update: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'scope', 'text'],
        properties: {
          id: { type: 'string' },
          scope: { type: 'string', enum: ['project', 'personal'] },
          kind: { type: 'string', enum: ['decision', 'fact', 'rule', 'preference', 'note'] },
          collection: { type: 'string' },
          text: { type: 'string' },
          cues: { type: 'string' },
        },
      },
    },
    archive: {
      type: 'array',
      maxItems: 5,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'scope'],
        properties: {
          id: { type: 'string' },
          scope: { type: 'string', enum: ['project', 'personal'] },
        },
      },
    },
  },
};

function buildExtractionPrompt(
  projectName: string,
  transcript: string,
  existing: MemoryRevision[],
  semanticRank?: Map<string, number>
): string {
  // Compare with the entries closest to this session (semantic if available, else lexical), then newest.
  const terms = memoryTerms(transcript);
  const overlap = (m: MemoryRevision) => [...entryTerms(m)].filter((term) => terms.has(term)).length;
  const existingSummary = existing
    .map((memory) => ({
      memory,
      sem: semanticRank?.get(memory.id) ?? 0,
      lex: overlap(memory),
    }))
    .sort((a, b) => b.sem - a.sem || b.lex - a.lex)
    .slice(0, 40)
    .map(({ memory }) => memory)
    .map((m) => ({
      id: m.id,
      scope: m.scope,
      kind: m.kind,
      ...(m.collection ? { collection: m.collection } : {}),
      text: m.text,
    }));

  return [
    `You are Rodeo's background memory curator for project "${projectName}".`,
    `Review the completed agent session transcript below and extract ONLY durable, high-value knowledge that will prevent the user from repeating themselves in future sessions.`,
    ``,
    `What to capture:`,
    `- User corrections, style rules, and explicit preferences ("always use X", "don't do Y", UI/design conventions, workflow rules). Use scope="personal" if it applies across all projects, or scope="project" if it is specific to this repo.`,
    `- Architectural decisions and trade-offs agreed upon during the session (kind="decision").`,
    `- Verified project facts, build/test commands, gotchas, or constraints discovered (kind="fact" or "rule").`,
    ``,
    `What to leave out:`,
    `- Notes that only matter to the task at hand, one-off observations and guesses. They mislead later work.`,
    `- A conclusion the user has not confirmed and the session did not verify.`,
    ``,
    `For each add or update, set cues to 3-10 other words a future request on this subject might use: synonyms, related component names, and the same words in the user's language. Example: for "Use the shared Picker, never a raw select", cues are "dropdown menu combobox form control".`,
    ``,
    `Consolidation rules:`,
    `- Compare against Existing Memories below. Do NOT duplicate what is already captured.`,
    `- If a new insight refines, generalizes or supersedes an existing memory, emit an "update" referencing its exact id and scope.`,
    `- If an existing memory is now contradicted or obsolete, emit an "archive" referencing its exact id and scope.`,
    `- If the session was routine work with nothing durable to learn, return {"add":[],"update":[],"archive":[]}.`,
    `- Keep each memory concise (1-2 sentences, 12-300 chars), concrete, and self-contained.`,
    `- NEVER include secrets, API keys, tokens, credentials, local home paths (/Users/...), emails, or temporary task progress.`,
    ``,
    `Existing Memories (JSON):`,
    JSON.stringify(existingSummary),
    ``,
    `Session Transcript:`,
    transcript,
    ``,
    `Return ONLY valid JSON matching the schema with keys "add", "update", and "archive".`,
  ].join('\n');
}

function parseJsonResponse(raw: string): ExtractedMemoryOps | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidates = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim();
  if (fenced) candidates.push(fenced);
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text);
      const result = extractedSchema.safeParse(parsed);
      if (result.success) return result.data;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function sanitizeOps(ops: ExtractedMemoryOps, validIds: Set<string>): ExtractedMemoryOps {
  return {
    add: ops.add.filter((item) => isSafeMemoryText(item.text)),
    update: ops.update.filter((item) => validIds.has(item.id) && isSafeMemoryText(item.text)),
    archive: ops.archive.filter((item) => validIds.has(item.id)),
  };
}

export async function extractMemoriesWithCli(
  projectName: string,
  transcript: string,
  existing: MemoryRevision[],
  semanticRank?: Map<string, number>
): Promise<ExtractedMemoryOps | null> {
  const [{ resolveCliBinary }, { runStructuredCli }] = await Promise.all([
    import('../adapters/cliRunner.js'),
    import('../adapters/structuredCli.js'),
  ]);
  const claude = resolveCliBinary('claude');
  const codex = claude ? undefined : resolveCliBinary('codex');
  if (!claude && !codex) return null;

  const prompt = buildExtractionPrompt(projectName, transcript, existing, semanticRank);
  const scratch = await mkdtemp(join(tmpdir(), 'rodeo-mem-'));
  try {
    if (claude) {
      let raw = '';
      const { error } = await runStructuredCli({
        bin: claude,
        args: [
          '-p',
          '--model',
          'sonnet',
          '--output-format',
          'text',
          '--tools',
          '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--restricted',
          '--no-session-persistence',
          '--json-schema',
          JSON.stringify(extractionJsonSchema),
        ],
        cwd: scratch,
        input: prompt,
        timeout: CLI_TIMEOUT_MS,
        line: (line) => {
          raw += line + '\n';
        },
      });
      if (error) return null;
      return parseJsonResponse(raw);
    }

    const schemaFile = join(scratch, 'schema.json');
    const replyFile = join(scratch, 'reply.json');
    await writeFile(schemaFile, JSON.stringify(extractionJsonSchema));
    const { error } = await runStructuredCli({
      bin: codex!,
      args: [
        'exec',
        '--sandbox',
        'read-only',
        '--skip-git-repo-check',
        '--json',
        '-c',
        'model_reasoning_effort="low"',
        '--output-schema',
        schemaFile,
        '--output-last-message',
        replyFile,
        '-',
      ],
      cwd: scratch,
      input: prompt,
      timeout: CLI_TIMEOUT_MS,
      line: () => {},
    });
    if (error) return null;
    const reply = await readFile(replyFile, 'utf8').catch(() => '');
    return parseJsonResponse(reply);
  } catch {
    return null;
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

function markReflected(db: RodeoDb, runId: string) {
  db.db
    .prepare('INSERT OR IGNORE INTO memory_reflected_runs (run_id) VALUES (?)')
    .run(runId);
}

export function captureMemory(db: RodeoDb, run: RunRecord, answer: string, userMessages: string[] = []) {
  if (run.status !== 'completed' && run.status !== 'ready') return { added: 0, updated: 0, archived: 0 };
  try {
    const candidates = memoryCandidates(answer, userMessages);
    if (candidates.length && captureEnabled(db, run)) {
      return db.memories.capture({ role: 'owner', projectId: run.projectId }, run.id, candidates);
    }
    return { added: 0, updated: 0, archived: 0 };
  } catch {
    // A secondary write cannot turn a successful run into a failed turn.
    db.activity.record('Runs', 'Memory capture failed', 'warning', run.projectId);
    return { added: 0, updated: 0, archived: 0 };
  }
}

// A first request on its own rarely teaches anything new. A reply often corrects something.
const worthModel = (answer: string, userMessages: string[]) =>
  userMessages.length > 1 || memoryCandidates(answer, userMessages).length > 0;

function hasModelQuota(db: RodeoDb, projectId: string, limit: number): boolean {
  const day = new Date().toISOString().slice(0, 10);
  db.db.prepare('DELETE FROM memory_model_calls WHERE day<>?').run(day);
  const row = db.db
    .prepare('SELECT calls FROM memory_model_calls WHERE project_id=? AND day=?')
    .get(projectId, day);
  return Number(row?.calls ?? 0) < limit;
}

function recordModelCall(db: RodeoDb, projectId: string) {
  const day = new Date().toISOString().slice(0, 10);
  db.db
    .prepare(
      `INSERT INTO memory_model_calls (project_id, day, calls) VALUES (?,?,1)
       ON CONFLICT(project_id) DO UPDATE SET calls=calls+1`
    )
    .run(projectId, day);
}

interface ReflectOutcome {
  added: number;
  updated: number;
  archived: number;
  deferMs?: number;
}

async function reflectRunMemoryInternal(
  db: RodeoDb,
  run: RunRecord,
  answer: string,
  options: { useCli?: boolean; background?: boolean } = {}
): Promise<ReflectOutcome> {
  if (!['completed', 'ready', 'idle'].includes(run.status) || !captureEnabled(db, run)) {
    return { added: 0, updated: 0, archived: 0 };
  }
  const { transcript, userMessages } = buildSessionTranscript(db, run, answer);
  if (!transcript.trim()) return { added: 0, updated: 0, archived: 0 };

  const ctx = { role: 'owner' as const, projectId: run.projectId };
  try {
    const wantsModel =
      options.useCli !== false && (!options.background || worthModel(answer, userMessages));
    if (wantsModel) {
      const limit = options.background ? modelCallLimit : Number.MAX_SAFE_INTEGER;
      if (!hasModelQuota(db, run.projectId, limit)) {
        // Daily quota reached: defer for retry later rather than silently dropping the run.
        return { added: 0, updated: 0, archived: 0, deferMs: 60 * 60_000 };
      }
      const project = db.getProject(run.projectId);
      const existing = [
        ...db.memories.list({ ...ctx, scope: 'project' }),
        ...db.memories.list({ ...ctx, scope: 'personal' }),
      ].filter((m) => !m.archived && !m.proposes);
      const validIds = new Set(existing.map((m) => m.id));
      const embedder = getMemoryEmbedder();
      let semanticRank: Map<string, number> | undefined;
      if (embedder.ready && existing.length > 40) {
        const qVec = await embedder.embedQuery(transcript);
        if (qVec) {
          semanticRank = new Map(
            db.memories.semanticSearch(run.projectId, embedder.model, qVec, 40).map((h) => [h.id, h.score])
          );
        }
      }
      const extracted = await extractMemoriesWithCli(
        project?.name ?? run.projectId,
        transcript,
        existing,
        semanticRank
      );
      if (extracted) {
        recordModelCall(db, run.projectId);
        const safe = sanitizeOps(extracted, validIds);
        // Filter out semantic near-duplicates when local embeddings are warm.
        if (embedder.ready && safe.add.length) {
          const deduped: typeof safe.add = [];
          for (const item of safe.add) {
            const vec = await embedder.embedPassage(item);
            const scopeKey = item.scope === 'personal' ? '' : run.projectId;
            if (vec && db.memories.isNearDuplicate(scopeKey, embedder.model, vec, 0.94)) continue;
            deduped.push(item);
          }
          safe.add = deduped;
        }
        markReflected(db, run.id);
        const res = db.memories.applyLearned(ctx, run.id, safe);
        if (res.added || res.updated) void syncMissingEmbeddings(db, 16);
        return res;
      }
      // CLI failed or timed out: do not consume quota; back off for 15 minutes before retrying.
      const candidates = memoryCandidates(answer, userMessages);
      const fallback = candidates.length ? db.memories.capture(ctx, run.id, candidates) : { added: 0, updated: 0, archived: 0 };
      return { ...fallback, deferMs: options.background ? 15 * 60_000 : undefined };
    }
    // Patterns catch explicit statements only, so Learn now may still ask a model about this run.
    const candidates = memoryCandidates(answer, userMessages);
    if (!candidates.length) return { added: 0, updated: 0, archived: 0 };
    const res = db.memories.capture(ctx, run.id, candidates);
    if (res.added || res.updated) void syncMissingEmbeddings(db, 16);
    return res;
  } catch {
    db.activity.record('Runs', 'Memory reflection failed', 'warning', run.projectId);
    return { added: 0, updated: 0, archived: 0, deferMs: options.background ? 15 * 60_000 : undefined };
  }
}

export async function reflectRunMemory(
  db: RodeoDb,
  run: RunRecord,
  answer: string,
  options: { useCli?: boolean; background?: boolean } = {}
): Promise<{ added: number; updated: number; archived: number }> {
  const { added, updated, archived } = await reflectRunMemoryInternal(db, run, answer, options);
  return { added, updated, archived };
}

// Keep the provider's final answer boundary. The transcript may also contain
// intermediate replies, tool output and quoted instructions.
export function queueMemory(db: RodeoDb, run: RunRecord, answer: string) {
  if (
    !['completed', 'ready'].includes(run.status) ||
    !answer ||
    answer.length > 64_000 ||
    !captureEnabled(db, run)
  )
    return;
  try {
    db.db
      .prepare('INSERT INTO pending_memory VALUES (?,?,?,?)')
      .run(run.id, run.projectId, answer, Date.now());
  } catch {
    db.activity.record('Runs', 'Memory scheduling failed', 'warning', run.projectId);
  }
}

export function processIdleMemory(db: RodeoDb, now = Date.now()) {
  const cutoff = now - IDLE_WAIT_MS;
  db.db.prepare('DELETE FROM pending_memory WHERE queued_at < ?').run(now - 7 * 86400_000);
  const stamp = new Date(cutoff).toISOString();
  const rows = db.db
    .prepare(
      `
    SELECT p.rowid AS id, p.* FROM pending_memory p JOIN runs r ON r.id=p.run_id
    LEFT JOIN solo_sessions s ON r.session_kind='solo' AND r.session_id=s.id
    WHERE p.queued_at <= ? AND r.updated_at <= ? AND r.status IN ('completed','ready','idle','error')
      AND (s.id IS NULL OR (s.lease_mode='idle' AND s.updated_at <= ?))
    ORDER BY p.rowid LIMIT 32`
    )
    .all(cutoff, stamp, stamp);
  for (const row of rows) {
    const run = db.getRun(String(row.run_id));
    if (run && run.projectId === row.project_id) {
      const { userMessages } = buildSessionTranscript(db, run, String(row.answer));
      captureMemory(db, run, String(row.answer), userMessages);
    }
    db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
  }
}

const inFlightMemoryRuns = new Set<string>();

export async function processIdleMemoryAsync(
  db: RodeoDb,
  now = Date.now(),
  options: { useCli?: boolean; limit?: number } = {}
): Promise<MemoryLearnResult> {
  const cutoff = now - IDLE_WAIT_MS;
  db.db.prepare('DELETE FROM pending_memory WHERE queued_at < ?').run(now - 7 * 86400_000);
  const stamp = new Date(cutoff).toISOString();
  const limit = options.limit ?? 8;
  const rows = db.db
    .prepare(
      `
    SELECT p.rowid AS id, p.* FROM pending_memory p JOIN runs r ON r.id=p.run_id
    LEFT JOIN solo_sessions s ON r.session_kind='solo' AND r.session_id=s.id
    WHERE p.queued_at <= ? AND r.updated_at <= ? AND r.status IN ('completed','ready','idle','error')
      AND (s.id IS NULL OR (s.lease_mode='idle' AND s.updated_at <= ?))
    ORDER BY p.rowid LIMIT ?`
    )
    .all(cutoff, stamp, stamp, limit);
  const totals: MemoryLearnResult = { processed: 0, added: 0, updated: 0, archived: 0 };
  const seenRuns = new Set<string>();

  for (const row of rows) {
    const runId = String(row.run_id);
    if (seenRuns.has(runId)) {
      db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      continue;
    }
    if (inFlightMemoryRuns.has(runId)) continue;
    seenRuns.add(runId);
    const run = db.getRun(runId);
    if (!run || run.projectId !== row.project_id) {
      db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      continue;
    }
    inFlightMemoryRuns.add(runId);
    try {
      const res = await reflectRunMemoryInternal(db, run, String(row.answer), {
        useCli: options.useCli,
        background: true,
      });
      if (res.deferMs) {
        // Keep queued with backoff so transient CLI failures or daily quota caps retry later.
        db.db.prepare('UPDATE pending_memory SET queued_at=? WHERE rowid=?').run(now + res.deferMs, row.id);
      } else {
        db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      }
      totals.processed++;
      totals.added += res.added;
      totals.updated += res.updated;
      totals.archived += res.archived;
    } finally {
      inFlightMemoryRuns.delete(runId);
    }
  }
  return totals;
}

export async function learnProjectMemoriesNow(
  db: RodeoDb,
  projectId: string,
  options: { useCli?: boolean } = {}
): Promise<MemoryLearnResult> {
  const totals: MemoryLearnResult = { processed: 0, added: 0, updated: 0, archived: 0 };
  const seenRuns = new Set<string>();

  // 1. Drain queued pending_memory rows for this project, deleting each row only AFTER
  // reflection completes so CLI timeouts/failures or restarts never drop queued runs.
  const queued = db.db
    .prepare('SELECT rowid AS id, * FROM pending_memory WHERE project_id=? ORDER BY rowid LIMIT 8')
    .all(projectId);
  for (const row of queued) {
    const runId = String(row.run_id);
    if (seenRuns.has(runId)) {
      db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      continue;
    }
    if (inFlightMemoryRuns.has(runId)) continue;
    seenRuns.add(runId);
    const run = db.getRun(runId);
    if (!run || run.projectId !== projectId) {
      db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      continue;
    }
    inFlightMemoryRuns.add(runId);
    try {
      const res = await reflectRunMemory(db, run, String(row.answer), options);
      db.db.prepare('DELETE FROM pending_memory WHERE rowid=?').run(row.id);
      totals.processed++;
      totals.added += res.added;
      totals.updated += res.updated;
      totals.archived += res.archived;
    } finally {
      inFlightMemoryRuns.delete(runId);
    }
  }

  // 2. Also reflect on up to 5 recent completed/ready/idle runs from the last 48h not yet reflected.
  if (totals.processed < 5) {
    const since = new Date(Date.now() - 48 * 3600_000).toISOString();
    const recent = db.db
      .prepare(
        `SELECT r.id FROM runs r
         LEFT JOIN memory_reflected_runs m ON m.run_id = r.id
         LEFT JOIN solo_sessions s ON r.session_kind='solo' AND r.session_id=s.id
         WHERE r.project_id = ? AND m.run_id IS NULL
           AND r.status IN ('completed','ready','idle')
           AND r.updated_at >= ?
           AND (s.id IS NULL OR (s.internal_subrun = 0 AND s.lease_mode = 'idle'))
         ORDER BY r.updated_at DESC LIMIT ?`
      )
      .all(projectId, since, 5 - totals.processed);
    for (const row of recent) {
      const runId = String(row.id);
      if (seenRuns.has(runId) || inFlightMemoryRuns.has(runId)) continue;
      seenRuns.add(runId);
      const run = db.getRun(runId);
      if (!run || !captureEnabled(db, run)) continue;
      const lastReply =
        run.sessionKind === 'solo' && run.sessionId
          ? db
              .listMessages(run.sessionId, 10)
              .filter((m) => m.author !== 'You')
              .at(-1)?.text ?? ''
          : run.outcomeSummary ?? '';
      inFlightMemoryRuns.add(runId);
      try {
        const res = await reflectRunMemory(db, run, lastReply, options);
        totals.processed++;
        totals.added += res.added;
        totals.updated += res.updated;
        totals.archived += res.archived;
      } finally {
        inFlightMemoryRuns.delete(runId);
      }
    }
  }

  return totals;
}
