import type { DatabaseSync } from 'node:sqlite';
import type { ClaimRunSummary, GoalPartsDiff, GoalPartsView } from '@rodeo/protocol';
import type { PartEvent } from './record.js';

// Where a goal is built and what it started from.
export interface Site {
  goal: string;
  dir: string;
  // The project the result goes back to. Without one the result is a folder.
  repo?: string;
  start: string;
}

export interface ArchivedClaimRun {
  summary: ClaimRunSummary;
  view: GoalPartsView;
  diff?: GoalPartsDiff;
}

// Three tables: active site, append-only active events, and immutable archived cycles.
export function partsStore(sql: DatabaseSync) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS goal_parts (
      goal TEXT PRIMARY KEY, dir TEXT NOT NULL, repo TEXT, start TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS goal_part_events (
      goal TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (goal, seq)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS goal_part_runs (
      id TEXT PRIMARY KEY,
      goal TEXT NOT NULL,
      flow_key TEXT,
      flow_name TEXT,
      status TEXT NOT NULL,
      promise TEXT NOT NULL,
      summary TEXT NOT NULL,
      branch TEXT,
      folder TEXT,
      commit_sha TEXT,
      turns_used INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      view_json TEXT NOT NULL,
      diff_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_goal_part_runs_goal ON goal_part_runs(goal, finished_at DESC);
  `);
  const add = sql.prepare(`
    INSERT INTO goal_part_events
    SELECT ?, COALESCE(MAX(seq), 0) + 1, ? FROM goal_part_events WHERE goal = ?
  `);
  const append = (goal: string, event: PartEvent) => {
    add.run(goal, JSON.stringify(event), goal);
  };

  function atomically(work: () => void) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      work();
      sql.exec('COMMIT');
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }

  const parseRunStatus = (raw: unknown): ClaimRunSummary['status'] => {
    const s = String(raw);
    return s === 'refuted' || s === 'stopped' || s === 'failed' ? s : 'accepted';
  };

  return {
    append,
    appendBatch: (goal: string, events: PartEvent[]) =>
      atomically(() => {
        for (const event of events) append(goal, event);
      }),
    sites: () =>
      sql
        .prepare('SELECT goal, dir, repo, start FROM goal_parts ORDER BY rowid')
        .all()
        .map(
          (row): Site => ({
            goal: String(row.goal),
            dir: String(row.dir),
            repo: row.repo === null ? undefined : String(row.repo),
            start: String(row.start),
          })
        ),
    events: (goal: string) =>
      sql
        .prepare('SELECT body FROM goal_part_events WHERE goal = ? ORDER BY seq')
        .all(goal)
        .map((row) => JSON.parse(String(row.body)) as PartEvent),
    create: ({ goal, dir, repo, start }: Site, first: PartEvent) =>
      atomically(() => {
        sql.prepare('INSERT INTO goal_parts VALUES (?, ?, ?, ?)').run(goal, dir, repo ?? null, start);
        append(goal, first);
      }),
    remove: (goal: string) =>
      atomically(() => {
        sql.prepare('DELETE FROM goal_part_events WHERE goal = ?').run(goal);
        sql.prepare('DELETE FROM goal_parts WHERE goal = ?').run(goal);
      }),
    archiveRun: (goal: string, summary: ClaimRunSummary, view: GoalPartsView, diff?: GoalPartsDiff) =>
      atomically(() => {
        sql
          .prepare(
            `INSERT OR REPLACE INTO goal_part_runs (
              id, goal, flow_key, flow_name, status, promise, summary,
              branch, folder, commit_sha, turns_used, started_at, finished_at, view_json, diff_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            summary.id,
            goal,
            summary.flowKey ?? null,
            summary.flowName ?? null,
            summary.status,
            summary.promise,
            summary.summary,
            summary.branch ?? null,
            summary.folder ?? null,
            summary.commit ?? null,
            summary.turnsUsed,
            summary.startedAt,
            summary.finishedAt,
            JSON.stringify({ ...view, runId: summary.id, archived: true }),
            diff ? JSON.stringify(diff) : null
          );
      }),
    listRuns: (goal: string): ClaimRunSummary[] =>
      sql
        .prepare(
          `SELECT id, flow_key, flow_name, status, promise, summary, branch, folder, commit_sha, turns_used, started_at, finished_at
           FROM goal_part_runs WHERE goal = ? ORDER BY finished_at DESC`
        )
        .all(goal)
        .map((row) => ({
          id: String(row.id),
          ...(row.flow_key !== null ? { flowKey: String(row.flow_key) } : {}),
          ...(row.flow_name !== null ? { flowName: String(row.flow_name) } : {}),
          status: parseRunStatus(row.status),
          promise: String(row.promise),
          summary: String(row.summary),
          ...(row.branch !== null ? { branch: String(row.branch) } : {}),
          ...(row.folder !== null ? { folder: String(row.folder) } : {}),
          ...(row.commit_sha !== null ? { commit: String(row.commit_sha) } : {}),
          turnsUsed: Number(row.turns_used),
          startedAt: String(row.started_at),
          finishedAt: String(row.finished_at),
        })),
    getRun: (goal: string, runId: string): ArchivedClaimRun | undefined => {
      const row = sql
        .prepare('SELECT * FROM goal_part_runs WHERE goal = ? AND id = ?')
        .get(goal, runId);
      if (!row) return undefined;
      const parseRunStatus = (raw: unknown): ClaimRunSummary['status'] => {
    const s = String(raw);
    return s === 'refuted' || s === 'stopped' || s === 'failed' ? s : 'accepted';
  };

  return {
        summary: {
          id: String(row.id),
          ...(row.flow_key !== null ? { flowKey: String(row.flow_key) } : {}),
          ...(row.flow_name !== null ? { flowName: String(row.flow_name) } : {}),
          status: parseRunStatus(row.status),
          promise: String(row.promise),
          summary: String(row.summary),
          ...(row.branch !== null ? { branch: String(row.branch) } : {}),
          ...(row.folder !== null ? { folder: String(row.folder) } : {}),
          ...(row.commit_sha !== null ? { commit: String(row.commit_sha) } : {}),
          turnsUsed: Number(row.turns_used),
          startedAt: String(row.started_at),
          finishedAt: String(row.finished_at),
        },
        view: JSON.parse(String(row.view_json)) as GoalPartsView,
        diff: row.diff_json !== null ? (JSON.parse(String(row.diff_json)) as GoalPartsDiff) : undefined,
      };
    },
    clearRuns: (goal: string) => {
      sql.prepare('DELETE FROM goal_part_runs WHERE goal = ?').run(goal);
    },
  };
}

export type PartsStore = ReturnType<typeof partsStore>;
