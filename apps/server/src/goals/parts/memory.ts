import { createHash } from 'node:crypto';
import { claimFlowHash, type FlowTrackRecord, type PartCheck } from '@rodeo/protocol/pro';
import type { RodeoDb } from '../../db/database.js';
import { isSafeMemoryText } from '../../services/memoryCapture.js';
import type { Build, PartEvent } from './record.js';
import { partOf, total } from './rules.js';

// Zero-click Decision Memory & Flow Track-Record Telemetry (RIP-0021).
// Only verified events (positive-control refutations, double-loop pivots,
// blamed joint misfits, and owner Gate corrections) distil into project Memory.
// Unverified chat takeaways are excluded from Claim recall, and recalled lessons
// retire once two turns that used them report them false.

export interface ClaimMemory {
  recallForClaim(projectId: string, query: string): string | undefined;
  recallWithIds?(projectId: string, query: string): { text?: string; ids: string[] };
  captureFromEvent(projectId: string, build: Build, event: PartEvent): string[];
  recordContradiction(projectId: string, memoryId: string): boolean;
  recordFlowOutcome(projectId: string, build: Build, interventions?: number): void;
  listFlowTrackRecords(projectId: string): FlowTrackRecord[];
  saveProjectCheck?(projectId: string, check: PartCheck): void;
  listProjectChecks?(projectId: string): PartCheck[];
}

function cleanSentence(raw: string, max = 280): string {
  const oneLine = raw
    .replace(/\s+/g, ' ')
    .replace(/[`<>]/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\/(?:Users|home|tmp|var)\/\S+/g, '')
    .trim();
  if (oneLine.length <= max) return oneLine;
  return oneLine.slice(0, max - 1).trimEnd() + '…';
}

export function claimMemory(db?: Partial<RodeoDb>): ClaimMemory {
  const sql = db?.db;
  if (sql) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS goal_flow_stats (
        project_id TEXT NOT NULL,
        flow_key TEXT NOT NULL,
        flow_hash TEXT NOT NULL,
        runs INTEGER NOT NULL DEFAULT 0,
        verified INTEGER NOT NULL DEFAULT 0,
        refuted INTEGER NOT NULL DEFAULT 0,
        pivots INTEGER NOT NULL DEFAULT 0,
        total_turns INTEGER NOT NULL DEFAULT 0,
        total_interventions INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, flow_key, flow_hash)
      );
      CREATE TABLE IF NOT EXISTS goal_lesson_counters (
        project_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        contradictions INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, memory_id)
      );
      CREATE TABLE IF NOT EXISTS goal_project_checks (
        project_id TEXT NOT NULL,
        check_id TEXT NOT NULL,
        text TEXT NOT NULL,
        command TEXT NOT NULL,
        fault_command TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, command)
      );
    `);
    const cols = sql.prepare("PRAGMA table_info('goal_flow_stats')").all() as { name?: string }[];
    if (!cols.some((c) => c.name === 'total_interventions')) {
      sql.exec('ALTER TABLE goal_flow_stats ADD COLUMN total_interventions INTEGER NOT NULL DEFAULT 0');
    }
    // Remove orphaned contradiction counters whose underlying memory was forgotten.
    if (sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_revisions'").get()) {
      sql.exec(
        'DELETE FROM goal_lesson_counters WHERE NOT EXISTS (SELECT 1 FROM memory_revisions r WHERE r.id = goal_lesson_counters.memory_id)'
      );
    }
  }

  function saveProjectCheck(projectId: string, check: PartCheck) {
    if (!sql || check.source !== 'owner' || !check.command?.trim()) return;
    const command = check.command.trim();
    const digest = createHash('sha256').update(command).digest('hex').slice(0, 8);
    const checkId = check.id.startsWith('proj-check-') ? check.id : `proj-check-${digest}`;
    const now = new Date().toISOString();
    sql
      .prepare(
        `INSERT INTO goal_project_checks (project_id, check_id, text, command, fault_command, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, command) DO UPDATE SET
           text = excluded.text,
           fault_command = COALESCE(excluded.fault_command, goal_project_checks.fault_command)`
      )
      .run(projectId, checkId, check.text, command, check.positiveControl?.faultCommand ?? null, now);
  }

  function listProjectChecks(projectId: string): PartCheck[] {
    if (!sql) return [];
    return sql
      .prepare(
        `SELECT check_id, text, command, fault_command
         FROM goal_project_checks WHERE project_id = ? ORDER BY created_at ASC LIMIT 8`
      )
      .all(projectId)
      .map((row) => ({
        id: String(row.check_id),
        text: String(row.text),
        command: String(row.command),
        source: 'owner' as const,
        ...(row.fault_command ? { positiveControl: { faultCommand: String(row.fault_command) } } : {}),
      }));
  }

  function saveCandidates(projectId: string, items: { kind: string; text: string }[]): string[] {
    if (!db?.memories) return [];
    const safe = items
      .map((item) => ({ kind: item.kind, text: cleanSentence(item.text) }))
      .filter((item) => isSafeMemoryText(item.text));
    if (!safe.length) return [];
    try {
      const res = db.memories.applyLearned(
        { role: 'owner', projectId },
        '',
        {
          trusted: true,
          add: safe.map((item) => ({
            text: item.text,
            kind: item.kind,
            scope: 'project' as const,
            collection: 'claim-lessons',
          })),
        }
      );
      return res.added > 0 ? safe.map((s) => s.text) : [];
    } catch {
      return [];
    }
  }

  function recallWithIds(projectId: string, query: string): { text?: string; ids: string[] } {
    if (!db?.memories) return { ids: [] };
    try {
      // Exclude unverified automatic chat extractions (`author === 'agent'` without `collection === 'claim-lessons'`).
      const entries = db.memories.recall(
        { role: 'owner', projectId },
        query,
        (m) => m.author === 'owner' || m.pinned || m.collection === 'claim-lessons'
      );
      if (!entries.length) return { ids: [] };
      const text = entries
        .map((m) => {
          const hasReopen = /\breopen[ _-]?if\b/i.test(m.text);
          return `- [${m.id.slice(0, 8)}] ${m.text}${hasReopen ? ' (Verify whether reopen condition now applies before relying on this.)' : ''}`;
        })
        .join('\n');
      return { text, ids: entries.map((m) => m.id) };
    } catch {
      return { ids: [] };
    }
  }

  return {
    recallForClaim(projectId: string, query: string): string | undefined {
      return recallWithIds(projectId, query).text;
    },

    recallWithIds,
    saveProjectCheck,
    listProjectChecks,

    captureFromEvent(projectId: string, build: Build, event: PartEvent): string[] {
      const candidates: { kind: string; text: string }[] = [];

      if (event.t === 'goal' && event.checks?.length) {
        for (const chk of event.checks) {
          if (chk.source === 'owner' && chk.command?.trim()) saveProjectCheck(projectId, chk);
        }
      } else if (event.t === 'probed' && event.verdict === 'refuted' && event.positiveControl === 'caught' && !event.selfAuthoredControl) {
        const part = build.parts.get(event.part);
        const reopen = event.reopenIf ? ` Reopen if ${event.reopenIf}.` : '';
        candidates.push({
          kind: 'decision',
          text: `Verified non-issue on ${part?.title ?? event.part}: ${event.report.split('\n')[0]}.${reopen}`,
        });
      } else if (event.t === 'judged' && event.pass && event.resolution === 'refuted' && event.positiveControl === 'caught') {
        const part = build.parts.get(event.part);
        const reportLine = part?.output?.report?.split('\n')[0];
        const reopen = event.reopenIf ? ` Reopen if ${event.reopenIf}.` : '';
        candidates.push({
          kind: 'decision',
          text: `Verified non-issue on ${part?.title ?? event.part}${reportLine ? `: ${reportLine}` : ''}.${reopen}`,
        });
      } else if (event.t === 'pivoted') {
        const part = build.parts.get(event.part);
        candidates.push({
          kind: 'decision',
          text: `Reframed ${part?.title ?? event.part}: ${event.reason}`,
        });
      } else if (event.t === 'judged' && !event.pass && event.blame?.length) {
        for (const b of event.blame.slice(0, 2)) {
          const blamed = build.parts.get(b.part);
          candidates.push({
            kind: 'rule',
            text: `Boundary contract for ${blamed?.title ?? b.part}: ${b.text}`,
          });
        }
      } else if (event.t === 'change' && event.check?.source === 'owner') {
        if (event.check.command?.trim()) saveProjectCheck(projectId, event.check);
        const part = build.parts.get(event.part);
        candidates.push({
          kind: 'preference',
          text: `Required check on ${part?.title ?? event.part}: ${event.check.text}`,
        });
      }

      return saveCandidates(projectId, candidates);
    },

    recordContradiction(projectId: string, memoryId: string): boolean {
      if (!sql || !db?.memories) return false;
      const lesson = db.memories.current({ role: 'owner', projectId }, memoryId);
      if (!lesson || lesson.archived || lesson.pinned || lesson.author !== 'agent') return false;
      const now = new Date().toISOString();
      sql
        .prepare(
          `INSERT INTO goal_lesson_counters (project_id, memory_id, contradictions, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(project_id, memory_id) DO UPDATE SET
             contradictions = contradictions + 1,
             updated_at = excluded.updated_at`
        )
        .run(projectId, memoryId, now);
      const count = Number(
        sql
          .prepare('SELECT contradictions FROM goal_lesson_counters WHERE project_id = ? AND memory_id = ?')
          .get(projectId, memoryId)?.contradictions ?? 0
      );
      if (count >= 2) {
        try {
          return !!db.memories.archiveTrusted({ role: 'owner', projectId }, memoryId);
        } catch {
          return false;
        }
      }
      return false;
    },

    recordFlowOutcome(projectId: string, build: Build, interventions = 0) {
      if (!sql || !build.root) return;
      const whole = partOf(build, build.root);
      const flowKey = build.flow?.key ?? (build.gate === 'autonomous' ? 'autonomous-solve' : 'supervised-parts');
      const flowHash = build.flow ? claimFlowHash(build.flow) : flowKey;
      const isVerified = whole.state === 'done' ? 1 : 0;
      const isRefuted = whole.state === 'refuted' ? 1 : 0;
      const pivots = build.pivots.length;
      const turnsUsed = total(build, whole);
      const now = new Date().toISOString();

      sql
        .prepare(
          `INSERT INTO goal_flow_stats (project_id, flow_key, flow_hash, runs, verified, refuted, pivots, total_turns, total_interventions, updated_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, flow_key, flow_hash) DO UPDATE SET
             runs = runs + 1,
             verified = verified + excluded.verified,
             refuted = refuted + excluded.refuted,
             pivots = pivots + excluded.pivots,
             total_turns = total_turns + excluded.total_turns,
             total_interventions = total_interventions + excluded.total_interventions,
             updated_at = excluded.updated_at`
        )
        .run(projectId, flowKey, flowHash, isVerified, isRefuted, pivots, turnsUsed, interventions, now);
    },

    listFlowTrackRecords(projectId: string): FlowTrackRecord[] {
      if (!sql) return [];
      return sql
        .prepare(
          `SELECT project_id, flow_key, flow_hash, runs, verified, refuted, pivots, total_turns, total_interventions, updated_at
           FROM goal_flow_stats WHERE project_id = ? ORDER BY updated_at DESC`
        )
        .all(projectId)
        .map((row) => {
          const runs = Number(row.runs);
          const totalInterventions = Number(row.total_interventions ?? 0);
          return {
            projectId: String(row.project_id),
            flowKey: String(row.flow_key),
            flowHash: String(row.flow_hash),
            runs,
            verified: Number(row.verified),
            refuted: Number(row.refuted),
            pivots: Number(row.pivots),
            meanTurns: runs > 0 ? Number((Number(row.total_turns) / runs).toFixed(1)) : 0,
            interventions: totalInterventions,
            meanInterventions: runs > 0 ? Number((totalInterventions / runs).toFixed(1)) : 0,
            updatedAt: String(row.updated_at),
          };
        });
    },
  };
}
