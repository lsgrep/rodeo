import { ProjectMcp } from './projectMcp.js';
import { Memories } from './memories.js';
import { githubTicket, ticketKeys } from '../services/tickets.js';
import { Worktrees } from './worktrees.js';
import { SoloQueue } from './soloQueue.js';
import { AcpAgents } from './acpAgents.js';
import { metricSummary } from '../services/goalMetrics.js';
import { SystemLog } from './systemLog.js';
import { SystemVersions } from './systemVersions.js';
import { LiveStore } from './live.js';
import { reapOrphanedAgentProcessGroups } from '../adapters/cliRunner.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  goalMetrics,
  initialLaunchPreferences,
  metricKey,
  metricNumber,
  savesReadings,
  type Measurement,
  type Goal,
  type GoalLedgerItem,
  type Briefing,
  type InboxItem,
  type LaunchPreferences,
  type LearnedRule,
  type PendingApproval,
  type Pipeline,
  type Project,
  type ProviderId,
  type Routine,
  type RoutineGateMode,
  type RoutineReading,
  type RoutineView,
  type RunRecord,
  type SoloSession,
  type SwarmMessage,
  type TicketLink,
} from '@rodeo/protocol';
import {
  buildDefaultLearnedRules,
  buildDefaultProjects,
  buildDefaultRoutines,
} from './defaultSeeds.js';

export const RODEO_HOME = process.env.RODEO_DATA_DIR || path.join(os.homedir(), '.rodeo');
export const WORKTREES_ROOT = path.join(RODEO_HOME, 'worktrees');

// Older issue rows have only a GitHub node ID or owner/repo#number. A review
// key (github-pr:… or group/repo!…) must remain independent of the ticket.
const ticketRow = `(ticket_json IS NOT NULL OR item_key GLOB 'github:*'
  OR (item_key GLOB 'github-*' AND item_key NOT GLOB '*[:!]*'))`;
const ticketForRun = '(SELECT ticket_json FROM work_item_runs WHERE run_id = runs.id AND ticket_json IS NOT NULL) AS ticket_json';
function ticketForSession(table: 'pipelines' | 'solo_sessions') {
  return `(SELECT ticket_json FROM runs JOIN work_item_runs ON run_id = runs.id
    WHERE runs.session_id = ${table}.id AND ticket_json IS NOT NULL) AS ticket_json`;
}
function legacyIssueReference(instruction: string) {
  const match = /^Work on ([\w.-]+\/[\w.-]+)#(\d+): [^\n]+\nhttps:\/\/github\.com\/\1\/issues\/\2$/.exec(instruction);
  return match && match[1] + '#' + match[2];
}
function readTicket(json: unknown): TicketLink | undefined {
  return typeof json === 'string' ? JSON.parse(json) : undefined;
}
function readPipeline(row: { body_json: string; ticket_json: unknown }): Pipeline {
  const pipeline: Pipeline = JSON.parse(row.body_json);
  const ticket = readTicket(row.ticket_json);
  if (ticket) pipeline.ticket = ticket;
  return pipeline;
}

function compactPipeline(row: { body_json: string; ticket_json: unknown }): Pipeline {
  const p = readPipeline(row);
  return {
    ...p,
    objective: p.objective.length > 400 ? p.objective.slice(0, 400) : p.objective,
    planHistory: undefined,
    stages: p.stages.map((s) => ({
      ...s,
      tasks: s.tasks.map((t) => ({
        ...t,
        instruction: '',
        resultExcerpt: undefined,
        approachCard: undefined,
        checks: t.checks?.map((c) => ({ ...c, output: '' })),
        judgment: t.judgment
          ? {
              ...t.judgment,
              comparisonSummary: '',
              scores: [],
              rationale: '',
            }
          : undefined,
      })),
    })),
    compact: true,
  } as Pipeline;
}

// A command that runs every two minutes keeps the most recent day.
const readingLimit = 720;

export function goalProgress(goal: Goal) {
  return goalMetrics(goal)[0]?.progress ?? 0;
}

export class RodeoDb {
  public db: DatabaseSync;
  public readonly dbPath: string;
  readonly acp: AcpAgents;
  readonly projectMcp: ProjectMcp;
  readonly worktrees: Worktrees;
  readonly memories: Memories;
  readonly soloQueue: SoloQueue;
  readonly versions: SystemVersions;
  readonly activity: SystemLog;
  readonly live: LiveStore;
  public defaultRepoPath: string;

  constructor(defaultRepoPath: string, customDbPath?: string) {
    this.defaultRepoPath = defaultRepoPath;
    // Tests drop tables. One that loads this file before choosing a folder must not reach the owner's data.
    if (process.env.NODE_TEST_CONTEXT && !customDbPath && RODEO_HOME === path.join(os.userInfo().homedir, '.rodeo'))
      throw new Error('Set RODEO_DATA_DIR before a test imports the database.');
    fs.mkdirSync(RODEO_HOME, { recursive: true, mode: 0o700 });
    fs.mkdirSync(WORKTREES_ROOT, { recursive: true, mode: 0o700 });
    const dbPath = customDbPath ?? path.join(RODEO_HOME, 'rodeo.db');
    this.dbPath = dbPath;
    for (const file of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected a private database file');
      if (stat.mode & 0o077) fs.chmodSync(file, 0o600);
    }
    fs.closeSync(fs.openSync(dbPath, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600));
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.soloQueue = new SoloQueue(this.db);
    this.worktrees = new Worktrees(this.db);
    this.projectMcp = new ProjectMcp(this);
    this.memories = new Memories(this);
    this.acp = new AcpAgents(this);
    this.activity = new SystemLog(this.db);
    this.live = new LiveStore(this.db);
    this.reconcileStaleRunningStates(customDbPath ? path.dirname(customDbPath) : RODEO_HOME);
    this.deduplicateOrphanRodeoSolos();
    this.seedDefaultsIfEmpty();
    // A restored or intentionally removed definition must not be re-seeded on restart.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'system_versions'").get()) {
      this.seedDefinitions();
    }
    this.syncSessionsToRuns();
    this.versions = new SystemVersions(this);
  }

  private migrateInbox() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS inbox_entries (
          type TEXT NOT NULL,
          id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          goal_id TEXT,
          routine_id TEXT,
          run_id TEXT,
          session_id TEXT,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          kind TEXT,
          category_label TEXT,
          primary_action TEXT,
          primary_label TEXT,
          measured_value TEXT,
          repo_path TEXT,
          meta_json TEXT,
          body TEXT,
          PRIMARY KEY (type, id),
          CHECK (
            (type = 'action' AND status IN ('open', 'resolved', 'dismissed')
              AND kind IS NOT NULL AND category_label IS NOT NULL
              AND primary_action IS NOT NULL AND primary_label IS NOT NULL AND body IS NULL)
            OR (type = 'briefing' AND status IN ('unread', 'read', 'archived')
              AND routine_id IS NOT NULL AND session_id IS NOT NULL AND body IS NOT NULL)
          )
        );
        CREATE INDEX IF NOT EXISTS inbox_by_date ON inbox_entries(type, created_at DESC, id DESC);
      `);
      const table = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
      if (table.get('inbox_items')) {
        const meta = this.db.prepare("SELECT 1 FROM pragma_table_info('inbox_items') WHERE name='meta_json'").get();
        const columns = `id, project_id, goal_id, routine_id, run_id, session_id, kind, category_label,
          title, summary, primary_action, primary_label, measured_value, repo_path, status, created_at, resolved_at`;
        this.db.exec(`
          INSERT INTO inbox_entries (type, ${columns}, meta_json)
          SELECT 'action', ${columns}, ${meta ? 'meta_json' : 'NULL'} FROM inbox_items;
          DROP TABLE inbox_items;
        `);
      }
      if (table.get('routine_briefings')) {
        this.db.exec(`
          INSERT INTO inbox_entries (type, id, run_id, project_id, routine_id, session_id, title, summary, body, created_at, status)
          SELECT 'briefing', id, id, projectId, routineId, sessionId, title, preview, body, createdAt, status
          FROM routine_briefings;
          DROP TABLE routine_briefings;
        `);
      }
      this.db.exec(`
        -- Recover the first reply from earlier scheduled sessions, never a later follow-up.
        INSERT INTO inbox_entries (type, id, run_id, project_id, routine_id, session_id, title, summary, body, created_at, status)
        SELECT 'briefing', r.id, r.id, r.project_id, r.routine_id, r.session_id, r.title,
          substr(trim(m.text), 1, 190), m.text, m.created_at, 'unread'
        FROM runs r JOIN messages m ON m.id = (
          SELECT id FROM messages WHERE target_id = r.session_id
          ORDER BY created_at, rowid LIMIT 1 OFFSET 1
        )
        WHERE r.origin = 'routine_cron' AND r.session_kind = 'solo'
          AND r.status IN ('completed', 'ready') AND r.routine_id IS NOT NULL
          AND m.author <> 'You' AND trim(m.text) <> ''
          AND NOT EXISTS (SELECT 1 FROM inbox_entries WHERE type = 'briefing' AND id = r.id);
      `);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pipelines (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        pattern TEXT NOT NULL,
        status TEXT NOT NULL,
        body_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS solo_sessions (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        native_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        origin TEXT NOT NULL,
        cwd TEXT NOT NULL,
        worktree_path TEXT,
        branch_name TEXT,
        lease_mode TEXT NOT NULL DEFAULT 'idle',
        status TEXT NOT NULL DEFAULT 'idle',
        diff_stat TEXT NOT NULL DEFAULT '',
        transcript_path TEXT,
        internal_subrun INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        last_used_at TEXT,
        project_id TEXT,
        goal_id TEXT,
        autonomy_mode TEXT,
        agent_model TEXT,
        agent_effort TEXT,
        pending_gate_mode TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_solo_provider_native
        ON solo_sessions(provider, native_id)
        WHERE native_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        target_id TEXT NOT NULL,
        author TEXT NOT NULL,
        provider TEXT NOT NULL,
        text TEXT NOT NULL,
        tool_summary TEXT,
        steps_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_target ON messages(target_id, created_at);

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        agent_label TEXT NOT NULL,
        title TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS learned_rules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        source TEXT NOT NULL,
        targets_json TEXT NOT NULL,
        rule_content TEXT NOT NULL,
        impact TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'proposed',
        target_repo TEXT NOT NULL,
        created_at TEXT NOT NULL,
        synced_at TEXT
      );

      DROP TABLE IF EXISTS search_fts;
      -- Preserve existing V3 evidence in place. Claim planning still reads goal_runs.

      CREATE TABLE IF NOT EXISTS indexed_sources (
        source_key TEXT PRIMARY KEY,
        mtime_ms REAL NOT NULL,
        size_bytes INTEGER NOT NULL,
        session_id TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS historical_turns_fts USING fts5(
        entity_kind UNINDEXED,
        session_id UNINDEXED,
        native_id UNINDEXED,
        provider UNINDEXED,
        role UNINDEXED,
        turn_index UNINDEXED,
        created_at UNINDEXED,
        cwd,
        git_branch,
        title,
        content,
        tokenize = 'unicode61'
      );
      CREATE TABLE IF NOT EXISTS work_item_runs (
        item_key TEXT NOT NULL,
        ticket_json TEXT,
        run_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS integration_settings (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_preferences (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_reflected_runs (run_id TEXT PRIMARY KEY);

      CREATE TABLE IF NOT EXISTS project_suggestion_dismissals (
        repo_path TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emblem TEXT NOT NULL DEFAULT 'generic',
        icon_json TEXT,
        repos_json TEXT NOT NULL,
        primary_repo TEXT NOT NULL,
        github_remote TEXT,
        ci_status TEXT NOT NULL DEFAULT 'Armed',
        data_sources_json TEXT NOT NULL DEFAULT '[]',
        ship_commands_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        brief TEXT NOT NULL,
        metric_label TEXT NOT NULL,
        baseline_value TEXT NOT NULL DEFAULT '0',
        current_value TEXT NOT NULL DEFAULT '0',
        target_value TEXT NOT NULL DEFAULT '100',
        direction TEXT NOT NULL DEFAULT 'higher',
        progress_pct REAL NOT NULL DEFAULT 0,
        trend_points_json TEXT NOT NULL DEFAULT '[]',
        metric_probe_command TEXT,
        checklist_json TEXT NOT NULL DEFAULT '[]',
        links_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        routine_id TEXT,
        metrics_json TEXT,
        ledger_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        goal_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        event_type TEXT,
        cron_expr TEXT,
        catch_up_on_wake INTEGER NOT NULL DEFAULT 1,
        check_command TEXT,
        report_sources TEXT,
        report_period TEXT,
        report_view TEXT,
        on_fail TEXT,
        dedupe_cursor TEXT,
        last_scheduled_slot TEXT,
        shape TEXT NOT NULL DEFAULT 'prompt',
        provider TEXT NOT NULL DEFAULT 'claude',
        workspace_mode TEXT NOT NULL DEFAULT 'worktree',
        gate_mode TEXT NOT NULL DEFAULT 'worktree_inbox',
        prompt_template TEXT NOT NULL,
        steps_json TEXT,
        blueprint_json TEXT,
        target_repo TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        run_count INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'Armed',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routine_readings (
        id TEXT PRIMARY KEY,
        routine_id TEXT NOT NULL,
        run_id TEXT,
        summary TEXT NOT NULL,
        measured_value TEXT,
        status TEXT NOT NULL,
        raw_output TEXT,
        report_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_routine_readings ON routine_readings(routine_id, created_at);

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        goal_id TEXT,
        routine_id TEXT,
        session_id TEXT,
        session_kind TEXT NOT NULL DEFAULT 'solo',
        provider TEXT NOT NULL DEFAULT 'claude',
        origin TEXT NOT NULL,
        origin_label TEXT NOT NULL,
        title TEXT NOT NULL,
        instruction TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        repo_path TEXT NOT NULL,
        worktree_path TEXT,
        branch_name TEXT,
        diff_stat TEXT NOT NULL DEFAULT '',
        outcome_summary TEXT NOT NULL DEFAULT '',
        measured_value TEXT,
        pr_url TEXT,
        external_event_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_session_id
        ON runs(session_id)
        WHERE session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_runs_routine ON runs(routine_id, created_at);

      CREATE TRIGGER IF NOT EXISTS remove_work_item_run AFTER DELETE ON runs
        BEGIN DELETE FROM work_item_runs WHERE run_id = OLD.id; END;

      CREATE TABLE IF NOT EXISTS preview_files (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        task_id TEXT NOT NULL,
        lookup TEXT NOT NULL,
        target TEXT NOT NULL,
        UNIQUE(owner, task_id, lookup)
      );
      CREATE TABLE IF NOT EXISTS file_snapshots (
        id TEXT PRIMARY KEY,
        file_id TEXT NOT NULL REFERENCES preview_files(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        content TEXT NOT NULL,
        version TEXT NOT NULL,
        saved_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_file_snapshots ON file_snapshots(file_id, saved_at);
      CREATE TABLE IF NOT EXISTS snapshot_grants (
        id TEXT PRIMARY KEY,
        snapshot_id TEXT NOT NULL REFERENCES file_snapshots(id) ON DELETE CASCADE,
        device TEXT NOT NULL,
        recipient TEXT NOT NULL,
        expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_snapshot_grants ON snapshot_grants(snapshot_id);
      CREATE TRIGGER IF NOT EXISTS remove_solo_previews AFTER DELETE ON solo_sessions
        BEGIN DELETE FROM preview_files WHERE owner = OLD.id AND task_id = ''; END;
      CREATE TRIGGER IF NOT EXISTS remove_pipeline_previews AFTER DELETE ON pipelines
        BEGIN DELETE FROM preview_files WHERE owner = OLD.id AND task_id != ''; END;
      CREATE TRIGGER IF NOT EXISTS remove_run_previews AFTER DELETE ON runs
        WHEN OLD.session_id IS NULL
        BEGIN DELETE FROM preview_files WHERE owner = OLD.id AND task_id = ''; END;

    `);
    // rdo.run 2.1 shipped the Inbox without goal associations.
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'inbox_items'").get() &&
        !this.db.prepare("SELECT 1 FROM pragma_table_info('inbox_items') WHERE name = 'goal_id'").get()) {
      this.db.exec('ALTER TABLE inbox_items ADD COLUMN goal_id TEXT');
    }
    this.upgradeColumns();
    this.migrateInbox();
    const upgradeLinks = !this.db.prepare("SELECT 1 FROM pragma_table_info('work_item_runs') WHERE name='ticket_json'").get();
    if (upgradeLinks) {
      this.db.exec('ALTER TABLE work_item_runs ADD COLUMN ticket_json TEXT');
    }
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_run_ticket ON work_item_runs(run_id) WHERE ${ticketRow}`);
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_work_item_runs_run_id'").get()) {
      // Import the old two-line "Work on it" template once. Future links come only from
      // explicit issue selections, including when an unlinked prompt has exactly this text.
      const legacy = this.db.prepare(`
        SELECT id, instruction, created_at FROM runs
        WHERE origin = 'quick_launch' AND session_kind IN ('solo', 'pipeline')
          AND instruction GLOB 'Work on *#*: *' AND instruction LIKE '%https://github.com/%/issues/%'
      `).all() as { id: string; instruction: string; created_at: string }[];
      for (const run of legacy) {
        const reference = legacyIssueReference(run.instruction);
        if (reference && !this.workItemForRun(run.id)) {
          this.linkWorkItemRun('github:' + reference.toLowerCase(), run.id, run.created_at);
        }
      }
      this.db.exec('CREATE INDEX idx_work_item_runs_run_id ON work_item_runs(run_id)');
    }
    if (upgradeLinks) {
      // Only backfill existing associations. Unknown node IDs get their URL on the next queue refresh.
      const links = this.db.prepare(`SELECT w.run_id, w.item_key, r.instruction,
          json_extract(p.body_json, '$.githubIssue.reference') AS issue_ref
        FROM work_item_runs w JOIN runs r ON r.id = w.run_id
        LEFT JOIN pipelines p ON p.id = r.session_id WHERE ${ticketRow}`).all();
      for (const row of links) {
        const id = String(row.item_key);
        const reference = id.startsWith('github:') ? id.slice(7) : row.issue_ref || legacyIssueReference(String(row.instruction));
        const ticket = reference && githubTicket({ id, reference: String(reference) });
        if (ticket) this.setRunTicket(String(row.run_id), ticket);
      }
    }
  }

  private upgradeColumns() {
    // Only schema literals below supply SQL identifiers. A failed upgrade must roll back.
    const upgrade = (table: string, additions: string[], removals: string[] = []) => {
      const columns = new Set(this.db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
      for (const definition of additions) {
        if (!columns.has(definition.split(' ')[0])) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      }
      for (const column of removals) {
        if (columns.has(column)) this.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      }
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      upgrade('solo_sessions', [
        'internal_subrun INTEGER NOT NULL DEFAULT 0', 'created_at TEXT', 'last_used_at TEXT',
        'project_id TEXT', 'goal_id TEXT', 'autonomy_mode TEXT', 'agent_model TEXT', 'agent_effort TEXT',
        'pending_gate_mode TEXT',
      ]);
      upgrade('messages', ['steps_json TEXT']);
      upgrade('runs', ["status TEXT NOT NULL DEFAULT 'idle'", 'goal_id TEXT'], ['cost_usd']);
      upgrade('pipelines', [], ['goal_id', 'problem_id', 'repo_path']);
      upgrade('projects', ['icon_json TEXT'], ['ci_branches_json']);
      upgrade('goals', ['metrics_json TEXT']);
      upgrade('routines', ['goal_id TEXT', 'report_sources TEXT', 'report_period TEXT', 'report_view TEXT', 'on_fail TEXT'], ['check_interval_min']);
      // Saved checks became command routines in 2.8.
      this.db.exec("UPDATE routines SET shape = 'command', on_fail = COALESCE(on_fail, 'inbox') WHERE shape = 'saved_check'");
      upgrade('project_suggestion_dismissals', [], ['dismissed_at']);
      upgrade('memory_reflected_runs', [], ['reflected_at']);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private seedDefaultsIfEmpty() {
    for (const rule of buildDefaultLearnedRules(this.defaultRepoPath)) {
      const existingRow = this.db.prepare('SELECT id FROM learned_rules WHERE id = ?').get(rule.id);
      if (!existingRow) {
        this.upsertRule(rule);
      }
    }
  }

  /**
   * Resets any solo or pipeline left in 'running' state from a previous server instance
   * so restarted servers never show phantom stuck 'running' badges.
   */
  private reconcileStaleRunningStates(dataDir = RODEO_HOME) {
    reapOrphanedAgentProcessGroups(dataDir);
    this.db
      .prepare("UPDATE solo_sessions SET status = 'idle', lease_mode = 'idle' WHERE status = 'running'")
      .run();
    for (const pl of this.listPipelines()) {
      let changed = false;
      if (pl.status === 'running') {
        pl.status = 'paused_at_gate';
        changed = true;
      }
      for (const stage of pl.stages) {
        if (stage.status === 'running') {
          stage.status = 'paused';
          changed = true;
        }
        for (const task of stage.tasks) {
          if (task.status === 'running') {
            task.status = 'queued';
            changed = true;
          }
        }
      }
      if (changed) {
        this.upsertPipeline(pl);
      }
    }
  }

  // ---- PIPELINES ----
  listPipelineLabels() {
    return this.db.prepare(`SELECT id, project_id AS projectId, title, status, created_at AS createdAt
      FROM pipelines ORDER BY updated_at DESC`).all() as Pick<
      Pipeline, 'id' | 'projectId' | 'title' | 'status' | 'createdAt'
    >[];
  }

  listPipelines(limit = 120): Pipeline[] {
    const rows = this.db
      .prepare(`SELECT body_json, ${ticketForSession('pipelines')} FROM pipelines ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as { body_json: string; ticket_json: unknown }[];
    return rows.map(readPipeline);
  }

  listSnapshotPipelines(limit = 120): Pipeline[] {
    const rows = this.db
      .prepare(`SELECT body_json, ${ticketForSession('pipelines')} FROM pipelines ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as { body_json: string; ticket_json: unknown }[];
    return rows.map(compactPipeline);
  }

  getPipeline(id: string): Pipeline | undefined {
    const row = this.db
      .prepare(`SELECT body_json, ${ticketForSession('pipelines')} FROM pipelines WHERE id = ?`)
      .get(id) as { body_json: string; ticket_json: unknown } | undefined;
    return row ? readPipeline(row) : undefined;
  }

  upsertPipeline(pipeline: Pipeline): Pipeline {
    const now = new Date().toISOString();
    const updated: Pipeline = { ...pipeline, updatedAt: pipeline.updatedAt || now };
    this.db
      .prepare(
        `INSERT INTO pipelines (
          id, project_id, title, pattern, status, body_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          title = excluded.title,
          pattern = excluded.pattern,
          status = excluded.status,
          body_json = excluded.body_json,
          updated_at = excluded.updated_at`
      )
      .run(
        updated.id,
        updated.projectId,
        updated.title,
        updated.pattern,
        updated.status,
        JSON.stringify({ ...updated, ticket: undefined }),
        updated.createdAt,
        updated.updatedAt
      );
    return updated;
  }

  deletePipeline(id: string) {
    this.db.prepare('DELETE FROM pipelines WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM runs WHERE session_id = ?').run(id);
  }

  // ---- SOLO SESSIONS ----
  // Keep previously discovered helper sessions addressable without giving
  // them a slot in the workspace, search results or project totals.
  markInternalAgy(nativeId: string) {
    this.db
      .prepare(
        "UPDATE solo_sessions SET internal_subrun=1 WHERE internal_subrun=0 AND provider='agy' AND origin='discovered' AND native_id=?"
      )
      .run(nativeId);
  }

  listSolos(limit = 160): SoloSession[] {
    const rows = this.db
      .prepare(
        `SELECT *, ${ticketForSession('solo_sessions')} FROM solo_sessions WHERE internal_subrun=0 ORDER BY COALESCE(last_used_at, updated_at) DESC, updated_at DESC LIMIT ?`
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateSolo(r, false));
  }

  getSolo(id: string, includeMessages = true): SoloSession | undefined {
    let row = this.db.prepare(`SELECT *, ${ticketForSession('solo_sessions')} FROM solo_sessions WHERE id = ?`).get(id) as
      Record<string, unknown> | undefined;
    if (!row) {
      const discMatch = id.match(/^disc-(claude|codex|agy)-(.+)$/);
      if (discMatch) {
        row = this.db
          .prepare(`SELECT *, ${ticketForSession('solo_sessions')} FROM solo_sessions WHERE provider = ? AND native_id = ?`)
          .get(discMatch[1], discMatch[2]) as Record<string, unknown> | undefined;
      } else {
        row = this.db.prepare(`SELECT *, ${ticketForSession('solo_sessions')} FROM solo_sessions WHERE native_id = ?`).get(id) as
          Record<string, unknown> | undefined;
      }
    }
    if (!row) return;
    const solo = this.hydrateSolo(row, includeMessages);
    if (solo.worktreePath) solo.worktreeSetup = this.worktrees.get(solo.worktreePath)?.setup;
    return solo;
  }

  private hydrateSolo(r: Record<string, unknown>, includeMessages: boolean): SoloSession {
    const id = String(r.id);
    const title = String(r.title);
    const cwd = String(r.cwd);
    const origin = r.origin as SoloSession['origin'];
    const isPipelineWorktreeDiscovered =
      origin === 'discovered' && /[\\/]\.rodeo[\\/]worktrees[\\/]/.test(cwd);
    const isInternalSubrun =
      Boolean(r.internal_subrun) ||
      isPipelineWorktreeDiscovered ||
      /^You are (?:Claude Code|Codex|Antigravity|Rodeo, (?:coordinating the agents|inspecting the health)|Rodeo's (?:Execution Architect|Dynamic Pipeline Architect|Dynamic Stage Adapter)|acting as "[^"]+" inside a Rodeo Pipeline|an impartial, blinded Principal Engineering Judge|the Master Supervisor Agent|the 🧠 Task Master|the 👑 Swarm Master)\b/.test(
        title
      ) ||
      /^Distill ONE concise, high-leverage engineering rule\b/.test(title) ||
      /^reply with (?:the single word READY|\{)/i.test(title);
    return {
      id,
      ticket: readTicket(r.ticket_json),
      provider: r.provider as SoloSession['provider'],
      settings: r.agent_model == null ? undefined : { model: String(r.agent_model), effort: String(r.agent_effort ?? '') },
      autonomyMode: (r.autonomy_mode ?? undefined) as SoloSession['autonomyMode'],
      nativeId: r.native_id ? String(r.native_id) : undefined,
      title,
      summary: String(r.summary),
      origin,
      isInternalSubrun,
      cwd,
      worktreePath: r.worktree_path ? String(r.worktree_path) : undefined,
      branchName: r.branch_name ? String(r.branch_name) : undefined,
      leaseMode: r.lease_mode as SoloSession['leaseMode'],
      status: r.status as SoloSession['status'],
      diffStat: String(r.diff_stat),
      transcriptPath: r.transcript_path ? String(r.transcript_path) : undefined,
      messages: includeMessages ? this.listMessages(id) : undefined,
      createdAt: r.created_at ? String(r.created_at) : undefined,
      updatedAt: String(r.updated_at),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : undefined,
    };
  }

  /**
   * Absorbs any duplicate discovered row sharing `(provider, nativeId)` into `canonicalId`
   * BEFORE setting `native_id` on `canonicalId` (respecting `idx_solo_provider_native`).
   */
  public absorbDuplicateNativeSolo(
    canonicalId: string,
    provider: SoloSession['provider'],
    nativeId: string
  ): { transcriptPath?: string; branchName?: string; diffStat?: string; summary?: string } {
    const dups = this.db
      .prepare(
        'SELECT id, transcript_path, branch_name, diff_stat, summary FROM solo_sessions WHERE provider = ? AND native_id = ? AND id != ?'
      )
      .all(provider, nativeId, canonicalId) as Record<string, unknown>[];

    let transcriptPath: string | undefined;
    let branchName: string | undefined;
    let diffStat: string | undefined;
    let summary: string | undefined;

    for (const dup of dups) {
      const dupId = String(dup.id);
      if (!transcriptPath && dup.transcript_path) transcriptPath = String(dup.transcript_path);
      if (!branchName && dup.branch_name) branchName = String(dup.branch_name);
      if (!diffStat && dup.diff_stat) diffStat = String(dup.diff_stat);
      if (!summary && dup.summary) summary = String(dup.summary);

      this.db
        .prepare('UPDATE historical_turns_fts SET session_id = ? WHERE session_id = ?')
        .run(canonicalId, dupId);
      this.db
        .prepare('UPDATE indexed_sources SET session_id = ? WHERE session_id = ?')
        .run(canonicalId, dupId);
      this.db.prepare('UPDATE solo_queue SET session_id = ? WHERE session_id = ?').run(canonicalId, dupId);
      this.db.prepare("DELETE FROM runs WHERE session_id = ? AND origin = 'discovered_cli'").run(dupId);
      this.db.prepare('DELETE FROM solo_sessions WHERE id = ?').run(dupId);
    }

    return { transcriptPath, branchName, diffStat, summary };
  }

  /**
   * Immediately binds a CLI's real `nativeId` to an active Rodeo `soloId` and absorbs
   * any racing `disc-*` entry that file-watchers may have inserted milliseconds earlier.
   */
  public linkSoloNativeId(soloId: string, provider: SoloSession['provider'], nativeId: string) {
    if (!nativeId) return;
    const harvested = this.absorbDuplicateNativeSolo(soloId, provider, nativeId);
    this.db
      .prepare(
        `UPDATE solo_sessions
         SET native_id = ?,
             transcript_path = COALESCE(transcript_path, ?),
             branch_name = COALESCE(branch_name, ?),
             diff_stat = CASE
               WHEN (diff_stat = '' OR diff_stat = 'In-place repo' OR diff_stat = 'Clean worktree') AND ? IS NOT NULL
               THEN ?
               ELSE diff_stat
             END
         WHERE id = ?`
      )
      .run(
        nativeId,
        harvested.transcriptPath ?? null,
        harvested.branchName ?? null,
        harvested.diffStat ?? null,
        harvested.diffStat ?? null,
        soloId
      );
  }

  /**
   * Repairs any historical Rodeo solo sessions that finished with `native_id IS NULL`
   * while a matching `disc-*` row was created on disk for the same run.
   */
  public deduplicateOrphanRodeoSolos() {
    const orphans = this.db
      .prepare(
        "SELECT id, provider, cwd, title, created_at, updated_at FROM solo_sessions WHERE origin = 'rodeo' AND native_id IS NULL"
      )
      .all() as Record<string, unknown>[];
    if (orphans.length === 0) return;

    const norm = (s: string) =>
      s
        .replace(/…/g, '')
        .replace(/\.\.\.$/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    for (const r of orphans) {
      const rId = String(r.id);
      const prov = String(r.provider) as ProviderId;
      const rTitleNorm = norm(String(r.title || ''));
      const rTime = Date.parse(String(r.created_at || r.updated_at || '')) || 0;
      const firstMsgRow = this.db
        .prepare('SELECT text FROM messages WHERE target_id = ? ORDER BY created_at ASC LIMIT 1')
        .get(rId) as { text?: string } | undefined;
      const promptNorm = norm(String(firstMsgRow?.text || ''));

      const candidates = this.db
        .prepare(
          "SELECT id, native_id, cwd, title, created_at, updated_at FROM solo_sessions WHERE origin = 'discovered' AND provider = ? AND native_id IS NOT NULL"
        )
        .all(prov) as Record<string, unknown>[];

      for (const d of candidates) {
        const dNative = String(d.native_id);
        const dTitleNorm = norm(String(d.title || ''));
        const dTime = Date.parse(String(d.created_at || d.updated_at || '')) || 0;
        const withinWindow = rTime > 0 && dTime > 0 && Math.abs(dTime - rTime) < 30 * 60 * 1000;
        if (!withinWindow || dTitleNorm.length < 10) continue;

        const prefix = dTitleNorm.slice(0, Math.min(28, dTitleNorm.length));
        const titleMatch =
          rTitleNorm.includes(prefix) ||
          dTitleNorm.includes(rTitleNorm.slice(0, Math.min(28, rTitleNorm.length)));
        const promptMatch = promptNorm.length >= 12 && promptNorm.startsWith(prefix);

        if (titleMatch || promptMatch) {
          this.linkSoloNativeId(rId, prov, dNative);
          break;
        }
      }
    }
  }

  upsertSolo(solo: Omit<SoloSession, 'messages'>): string {
    if (solo.origin !== 'discovered') {
      // Canonical Rodeo session updating itself: absorb any racing `disc-*` duplicate INTO `solo.id`!
      if (solo.nativeId) {
        const harvested = this.absorbDuplicateNativeSolo(solo.id, solo.provider, solo.nativeId);
        solo = {
          ...solo,
          transcriptPath: solo.transcriptPath || harvested.transcriptPath,
          branchName: solo.branchName || harvested.branchName,
        };
      }
    } else if (solo.nativeId) {
      // Discovered session from disk: check if a canonical row ALREADY owns `(provider, nativeId)`
        const existing = this.db
          .prepare(
            'SELECT id, origin, internal_subrun, title, summary, status, lease_mode, worktree_path, branch_name, updated_at, diff_stat FROM solo_sessions WHERE provider = ? AND native_id = ?'
          )
          .get(solo.provider, solo.nativeId) as Record<string, unknown> | undefined;

        if (existing) {
          const isRodeoOwned = String(existing.origin) === 'rodeo';
          const isRunning = String(existing.status) === 'running';
          solo = {
            ...solo,
            id: String(existing.id),
            origin: isRodeoOwned ? 'rodeo' : solo.origin,
            isInternalSubrun: Boolean(existing.internal_subrun) || solo.isInternalSubrun,
            title: isRodeoOwned ? String(existing.title) : solo.title,
            // Discovery attaches a transcript. It cannot infer the outcome of a managed turn.
            status: isRodeoOwned || isRunning ? existing.status as SoloSession['status'] : solo.status,
            summary: isRodeoOwned ? String(existing.summary) : solo.summary,
            diffStat: isRodeoOwned ? String(existing.diff_stat) : solo.diffStat,
            updatedAt: isRodeoOwned && String(existing.updated_at) > solo.updatedAt
              ? String(existing.updated_at) : solo.updatedAt,
            leaseMode: isRunning ? (String(existing.lease_mode) as SoloSession['leaseMode']) : solo.leaseMode,
            worktreePath: existing.worktree_path ? String(existing.worktree_path) : solo.worktreePath,
            branchName: solo.branchName || (existing.branch_name ? String(existing.branch_name) : undefined),
          };
        } else {
          // Pre-onSessionId race guard: check if an actively running Rodeo solo session just started in this CWD/worktree
          const pendingRodeo = this.db
            .prepare(
              "SELECT id, title, internal_subrun, lease_mode, cwd, worktree_path, created_at, updated_at FROM solo_sessions WHERE origin = 'rodeo' AND provider = ? AND native_id IS NULL AND status = 'running' ORDER BY updated_at DESC LIMIT 12"
            )
            .all(solo.provider) as Record<string, unknown>[];

          for (const p of pendingRodeo) {
            const pId = String(p.id);
            const pTime = Date.parse(String(p.created_at || p.updated_at || '')) || 0;
            if (Date.now() - pTime > 300_000) continue;
            const pWorktree = p.worktree_path ? String(p.worktree_path) : '';
            const sameWorktree = Boolean(pWorktree && solo.cwd && path.resolve(pWorktree) === path.resolve(solo.cwd));
            const firstMsg = this.db
              .prepare('SELECT text FROM messages WHERE target_id = ? ORDER BY created_at ASC LIMIT 1')
              .get(pId) as { text?: string } | undefined;
            const cleanDiscTitle = solo.title.replace(/…$/, '').trim().toLowerCase();
            const cleanPrompt = String(firstMsg?.text || '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            const promptPrefixMatch =
              cleanDiscTitle.length >= 12 &&
              cleanPrompt.startsWith(cleanDiscTitle.slice(0, Math.min(26, cleanDiscTitle.length)));
            if (sameWorktree || promptPrefixMatch) {
              solo = {
                ...solo,
                id: pId,
                origin: 'rodeo',
                isInternalSubrun: Boolean(p.internal_subrun) || solo.isInternalSubrun,
                title: String(p.title),
                status: 'running',
                leaseMode: String(p.lease_mode) as SoloSession['leaseMode'],
                worktreePath: pWorktree || solo.worktreePath,
              };
              break;
            }
          }
        }
    }
    this.db
      .prepare(
        `INSERT INTO solo_sessions (
          id, provider, native_id, title, summary, origin, internal_subrun, cwd,
          worktree_path, branch_name, lease_mode, status, diff_stat, transcript_path,
          created_at, updated_at, last_used_at, autonomy_mode, agent_model, agent_effort
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          native_id = COALESCE(excluded.native_id, solo_sessions.native_id),
          title = excluded.title,
          summary = excluded.summary,
          internal_subrun = MAX(solo_sessions.internal_subrun, excluded.internal_subrun),
          cwd = excluded.cwd,
          lease_mode = excluded.lease_mode,
          status = excluded.status,
          diff_stat = excluded.diff_stat,
          transcript_path = COALESCE(excluded.transcript_path, solo_sessions.transcript_path),
          created_at = COALESCE(solo_sessions.created_at, excluded.created_at),
          updated_at = excluded.updated_at,
          last_used_at = COALESCE(excluded.last_used_at, solo_sessions.last_used_at)
        WHERE solo_sessions.title IS NOT excluded.title
           OR solo_sessions.summary IS NOT excluded.summary
           OR solo_sessions.status IS NOT excluded.status
           OR solo_sessions.lease_mode IS NOT excluded.lease_mode
           OR solo_sessions.diff_stat IS NOT excluded.diff_stat
           OR solo_sessions.cwd IS NOT excluded.cwd
           OR solo_sessions.updated_at IS NOT excluded.updated_at
           OR (excluded.native_id IS NOT NULL AND solo_sessions.native_id IS NOT excluded.native_id)
           OR (excluded.transcript_path IS NOT NULL AND solo_sessions.transcript_path IS NOT excluded.transcript_path)
           OR (excluded.last_used_at IS NOT NULL AND solo_sessions.last_used_at IS NOT excluded.last_used_at)`
      )
      .run(
        solo.id,
        solo.provider,
        solo.nativeId ?? null,
        solo.title,
        solo.summary,
        solo.origin,
        solo.isInternalSubrun ? 1 : 0,
        solo.cwd,
        solo.worktreePath ?? null,
        solo.branchName ?? null,
        solo.leaseMode,
        solo.status,
        solo.diffStat,
        solo.transcriptPath ?? null,
        solo.createdAt ?? solo.updatedAt,
        solo.updatedAt,
        solo.lastUsedAt ?? null,
        solo.autonomyMode ?? null,
        solo.settings?.model ?? null,
        solo.settings?.effort ?? null
      );
    return solo.id;
  }

  // Older successful clean-worktree turns were saved as idle. Only recover a
  // completion when the native final answer also closes the latest Rodeo turn.
  confirmFinalAnswer(id: string, text: string, at: string) {
    const last = this.db.prepare('SELECT provider, text FROM messages WHERE target_id=? ORDER BY rowid DESC LIMIT 1').get(id);
    if (last?.provider !== 'codex' || !String(last.text).trim().endsWith(text)) return;
    const summary = text.replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 190);
    const changed = this.db.prepare(`UPDATE solo_sessions SET status='completed', summary=?, updated_at=MAX(updated_at,?)
      WHERE id=? AND origin='rodeo' AND status='idle'`).run(summary, at, id);
    if (changed.changes) {
      this.db.prepare(`UPDATE runs SET status='completed', outcome_summary=?, updated_at=MAX(updated_at,?)
        WHERE session_id=? AND status='idle'`).run(summary, at, id);
    }
  }

  touchTargetUsed(id: string) {
    const existing = this.db
      .prepare('SELECT last_used_at FROM solo_sessions WHERE id = ?')
      .get(id) as { last_used_at?: string | null } | undefined;
    const prevMs = existing?.last_used_at ? Date.parse(existing.last_used_at) : 0;
    const nowMs = Date.now();
    if (prevMs > 0 && nowMs - prevMs < 60_000) return;
    this.db.prepare('UPDATE solo_sessions SET last_used_at = ? WHERE id = ?').run(new Date(nowMs).toISOString(), id);
  }

  setSoloPendingGate(id: string, gateMode: RoutineGateMode | null) {
    this.db
      .prepare('UPDATE solo_sessions SET pending_gate_mode = ? WHERE id = ?')
      .run(gateMode && gateMode !== 'auto' ? gateMode : null, id);
  }

  getSoloPendingGate(id: string): RoutineGateMode | undefined {
    const row = this.db
      .prepare('SELECT pending_gate_mode FROM solo_sessions WHERE id = ?')
      .get(id) as { pending_gate_mode?: string | null } | undefined;
    const mode = row?.pending_gate_mode;
    return mode === 'plan_inbox' || mode === 'worktree_inbox' ? mode : undefined;
  }

  // ---- MESSAGES ----
  listMessages(targetId: string, limit = 200): SwarmMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE target_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(targetId, limit) as Record<string, unknown>[];
    return rows.reverse().map((r) => ({
      id: String(r.id),
      targetId: String(r.target_id),
      author: String(r.author),
      provider: r.provider as SwarmMessage['provider'],
      text: String(r.text),
      toolSummary: r.tool_summary ? String(r.tool_summary) : undefined,
      steps: r.steps_json ? JSON.parse(String(r.steps_json)) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  addMessage(
    msg: Omit<SwarmMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
  ): SwarmMessage {
    const full: SwarmMessage = {
      id: msg.id || crypto.randomUUID(),
      targetId: msg.targetId,
      author: msg.author,
      provider: msg.provider,
      text: msg.text,
      toolSummary: msg.toolSummary,
      createdAt: msg.createdAt || new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT OR REPLACE INTO messages (id, target_id, author, provider, text, tool_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        full.id,
        full.targetId,
        full.author,
        full.provider,
        full.text,
        full.toolSummary ?? null,
        full.createdAt
      );
    return full;
  }

  updateMessageText(id: string, text: string, toolSummary?: string, steps?: SwarmMessage['steps']) {
    if (steps?.length) {
      this.db.prepare('UPDATE messages SET steps_json = ? WHERE id = ?').run(JSON.stringify(steps), id);
    }
    this.db
      .prepare('UPDATE messages SET text = ?, tool_summary = COALESCE(?, tool_summary) WHERE id = ?')
      .run(text, toolSummary ?? null, id);
  }

  // ---- APPROVALS ----
  listPendingApprovals(): PendingApproval[] {
    const rows = this.db
      .prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      targetType: r.target_type as PendingApproval['targetType'],
      targetId: String(r.target_id),
      provider: r.provider as PendingApproval['provider'],
      agentLabel: String(r.agent_label),
      title: String(r.title),
      command: String(r.command),
      cwd: String(r.cwd),
      status: r.status as PendingApproval['status'],
      createdAt: String(r.created_at),
    }));
  }

  getApproval(id: string): PendingApproval | undefined {
    const r = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      id: String(r.id),
      targetType: r.target_type as PendingApproval['targetType'],
      targetId: String(r.target_id),
      provider: r.provider as PendingApproval['provider'],
      agentLabel: String(r.agent_label),
      title: String(r.title),
      command: String(r.command),
      cwd: String(r.cwd),
      status: r.status as PendingApproval['status'],
      createdAt: String(r.created_at),
    };
  }

  onApprovalRequested?: (targetId: string, provider: PendingApproval['provider']) => void;
  onApprovalResolved?: (targetId: string) => void;

  createApproval(a: Omit<PendingApproval, 'id' | 'createdAt' | 'status'>): PendingApproval {
    const full: PendingApproval = {
      ...a,
      id: crypto.randomUUID(),
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO approvals (id, target_type, target_id, provider, agent_label, title, command, cwd, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        full.id,
        full.targetType,
        full.targetId,
        full.provider,
        full.agentLabel,
        full.title,
        full.command,
        full.cwd,
        full.status,
        full.createdAt
      );
    this.onApprovalRequested?.(full.targetId, full.provider);
    return full;
  }

  // Only a pending request can be answered. The caller acts on the first answer alone.
  resolveApproval(id: string, status: 'approved' | 'denied'): boolean {
    const row = this.db.prepare("UPDATE approvals SET status = ? WHERE id = ? AND status = 'pending' RETURNING target_id")
      .get(status, id) as { target_id: string } | undefined;
    if (!row) return false;
    if (this.onApprovalResolved && !this.db.prepare(
      "SELECT 1 FROM approvals WHERE target_id = ? AND status = 'pending' LIMIT 1"
    ).get(row.target_id)) this.onApprovalResolved(row.target_id);
    return true;
  }

  // ---- LEARNED RULES ----
  private mapRuleRow(r: Record<string, unknown>): LearnedRule {
    return {
      id: String(r.id),
      title: String(r.title),
      source: String(r.source),
      targets: JSON.parse(String(r.targets_json)),
      ruleContent: String(r.rule_content),
      impact: String(r.impact),
      status: r.status as LearnedRule['status'],
      targetRepo: String(r.target_repo),
      createdAt: String(r.created_at),
      syncedAt: r.synced_at ? String(r.synced_at) : undefined,
    };
  }

  listRules(): LearnedRule[] {
    const rows = this.db
      .prepare("SELECT * FROM learned_rules WHERE status != 'dismissed' ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRuleRow(r));
  }

  getRule(id: string): LearnedRule | undefined {
    const row = this.db
      .prepare("SELECT * FROM learned_rules WHERE id = ? AND status != 'dismissed'")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRuleRow(row) : undefined;
  }

  upsertRule(r: LearnedRule) {
    this.db
      .prepare(
        `INSERT INTO learned_rules (
          id, title, source, targets_json, rule_content, impact, status, target_repo, created_at, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          source = excluded.source,
          targets_json = excluded.targets_json,
          rule_content = excluded.rule_content,
          impact = excluded.impact,
          status = excluded.status,
          target_repo = excluded.target_repo,
          synced_at = excluded.synced_at`
      )
      .run(
        r.id,
        r.title,
        r.source,
        JSON.stringify(r.targets),
        r.ruleContent,
        r.impact,
        r.status,
        r.targetRepo,
        r.createdAt,
        r.syncedAt ?? null
      );
  }

  private seedDefinitions() {
    if (!this.db.prepare('SELECT 1 FROM projects LIMIT 1').get()) {
      for (const project of buildDefaultProjects(this.defaultRepoPath)) this.upsertProject(project);
    }
    if (this.db.prepare('SELECT 1 FROM routines LIMIT 1').get()) return;

    for (const routine of buildDefaultRoutines(this.listProjects(false))) this.upsertRoutine(routine);
  }

  public matchProjectForCwd(cwd: string, cachedProjects?: Project[]): string {
    const clean = path.resolve(cwd || this.defaultRepoPath);
    const tracked = this.worktrees.get(clean);
    if (tracked?.projectId) return tracked.projectId;
    const projects = cachedProjects || this.listProjects(false);

    // Exact or subdirectory prefix match (longest repo path wins)
    let bestId: string | undefined;
    let bestLen = 0;
    for (const p of projects) {
      for (const repo of p.repos) {
        const resRepo = path.resolve(repo);
        if (clean === resRepo || clean.startsWith(resRepo + path.sep)) {
          if (resRepo.length > bestLen) {
            bestLen = resRepo.length;
            bestId = p.id;
          }
        }
      }
    }
    if (bestId) return bestId;

    // Fallback by basename substring (e.g., worktrees under ~/.rodeo/worktrees/<repoName>/...)
    const lowerCwd = clean.toLowerCase();
    for (const p of projects) {
      if (lowerCwd.includes(`/${p.id}`) || lowerCwd.includes(path.basename(p.primaryRepo).toLowerCase())) {
        return p.id;
      }
    }

    return projects[0]?.id || 'rodeo';
  }

  public syncSessionsToRuns(imported?: SoloSession[]) {
    const projects = this.listProjects(false);
    const solos = imported ?? this.listSolos(700);
    // Project registration can already be inside a versioned configuration write.
    if (this.db.isTransaction) return this.syncSessionsToRunsTx(projects, solos);

    this.db.exec('SAVEPOINT sync_sessions_to_runs');
    try {
      this.syncSessionsToRunsTx(projects, solos);
      this.db.exec('RELEASE SAVEPOINT sync_sessions_to_runs');
    } catch (err) {
      this.db.exec('ROLLBACK TO SAVEPOINT sync_sessions_to_runs');
      this.db.exec('RELEASE SAVEPOINT sync_sessions_to_runs');
      throw err;
    }
  }

  private syncSessionsToRunsTx(projects: Project[], solos: SoloSession[]) {

    const updateSoloProjStmt = this.db.prepare(
      'UPDATE solo_sessions SET project_id = ? WHERE id = ? AND project_id IS NULL'
    );
    const existingBySession = new Map<string, { id: string; goal_id: string | null }>();
    const existingRows = this.db
      .prepare('SELECT id, session_id, goal_id FROM runs WHERE session_id IS NOT NULL')
      .all() as Record<string, unknown>[];
    for (const r of existingRows) {
      existingBySession.set(String(r.session_id), {
        id: String(r.id),
        goal_id: r.goal_id ? String(r.goal_id) : null,
      });
    }

    // Prune orphan or internal-subrun discovered_cli rows so internal architect/pipeline turns never leak into Runs.
    const soloByIdMap = new Map(solos.map((s) => [s.id, s]));
    for (const [sessId, runMeta] of existingBySession) {
      const solo = soloByIdMap.get(sessId);
      if (solo?.isInternalSubrun) {
        this.db.prepare("DELETE FROM runs WHERE id = ? AND origin = 'discovered_cli'").run(runMeta.id);
        existingBySession.delete(sessId);
      } else if (!solo && sessId.startsWith('disc-')) {
        const stillExists = this.db.prepare('SELECT 1 FROM solo_sessions WHERE id = ?').get(sessId);
        if (!stillExists) {
          this.db.prepare("DELETE FROM runs WHERE id = ? AND origin = 'discovered_cli'").run(runMeta.id);
          existingBySession.delete(sessId);
        }
      }
    }

    for (const s of solos) {
      if (s.isInternalSubrun) continue;
      const projId = this.matchProjectForCwd(s.worktreePath || s.cwd, projects);
      updateSoloProjStmt.run(projId, s.id);

      const existing = existingBySession.get(s.id);
      // Early Antigravity imports used the default project for every session.
      // Repair automatic links only, leaving assigned goals and worktrees alone.
      if (
        existing &&
        s.provider === 'agy' &&
        s.origin === 'discovered' &&
        !existing.goal_id &&
        !s.worktreePath &&
        s.cwd !== this.defaultRepoPath
      ) {
        this.db
          .prepare(
            `UPDATE runs SET repo_path=?, project_id=? WHERE id=? AND origin='discovered_cli'
          AND repo_path=? AND goal_id IS NULL AND worktree_path IS NULL`
          )
          .run(s.cwd, projId, existing.id, this.defaultRepoPath);
        this.db
          .prepare(`UPDATE solo_sessions SET project_id=? WHERE id=? AND project_id=? AND goal_id IS NULL`)
          .run(projId, s.id, this.matchProjectForCwd(this.defaultRepoPath, projects));
      }
      if (!existing) {
        const origin: RunRecord['origin'] =
          s.origin === 'discovered'
            ? 'discovered_cli'
            : s.origin === 'playbook'
              ? 'routine_manual'
              : 'quick_launch';
        const originLabel = s.origin === 'discovered' ? 'CLI Discovered · Auto-linked' : 'Rodeo Launch';
        this.upsertRun({
          id: s.origin === 'discovered' ? `run-${s.id}` : `run-${s.id}`,
          projectId: projId,
          sessionId: s.id,
          sessionKind: 'solo',
          provider: s.provider,
          origin,
          originLabel,
          title: s.title,
          instruction: s.summary || s.title,
          status: s.status,
          repoPath: s.cwd,
          worktreePath: s.worktreePath,
          branchName: s.branchName,
          diffStat: s.diffStat,
          outcomeSummary: s.summary || s.title,
          nativeId: s.nativeId,
          createdAt: s.createdAt || s.updatedAt,
          updatedAt: s.updatedAt,
        });
      } else {
        // Keep status/diffStat/branch fresh from live SoloSession without overwriting Rodeo-specific title/goal/metric
        this.db
          .prepare(
            `UPDATE runs
             SET status = ?,
                 branch_name = COALESCE(?, branch_name),
                 diff_stat = CASE WHEN ? != '' THEN ? ELSE diff_stat END,
                 updated_at = MAX(updated_at, ?)
             WHERE id = ?`
          )
          .run(
            s.status,
            s.branchName ?? null,
            s.diffStat,
            s.diffStat,
            s.updatedAt,
            existing.id
          );
      }
    }
  }

  // ---- PROJECTS ----
  private mapProjectRow(r: Record<string, unknown>, sessionCount = 0): Project {
    const id = String(r.id);
    let icon: Project['icon'];
    if (r.icon_json) {
      try {
        icon = JSON.parse(String(r.icon_json));
      } catch {
        icon = undefined;
      }
    }
    return {
      id,
      name: String(r.name),
      emblem: (r.emblem as Project['emblem']) || 'generic',
      ...(icon ? { icon } : {}),
      repos: JSON.parse(String(r.repos_json || '[]')),
      primaryRepo: String(r.primary_repo),
      githubRemote: r.github_remote ? String(r.github_remote) : undefined,
      ciStatus: String(r.ci_status || 'Armed'),
      dataSources: JSON.parse(String(r.data_sources_json || '[]')),
      shipCommands: JSON.parse(String(r.ship_commands_json || '[]')),
      sessionCount,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listProjects(includeCounts = true): Project[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    const counts = new Map<string, number>();
    if (includeCounts) {
      const cRows = this.db
        .prepare(
          'SELECT project_id, COUNT(*) as c FROM runs WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1) GROUP BY project_id'
        )
        .all() as Record<string, unknown>[];
      for (const cr of cRows) {
        counts.set(String(cr.project_id), Number(cr.c));
      }
    }
    return rows.map((r) => this.mapProjectRow(r, counts.get(String(r.id)) || 0));
  }

  getProject(id: string): Project | undefined {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    const countRow = this.db
      .prepare(
        'SELECT COUNT(*) as c FROM runs WHERE project_id = ? AND (session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1))'
      )
      .get(id) as { c?: number } | undefined;
    return this.mapProjectRow(row, Number(countRow?.c || 0));
  }

  // One ticket per session/run. Changing it never bumps the run or a review's timestamp.
  setRunTicket(runId: string, ticket: TicketLink | null) {
    if (!ticket) {
      this.db.prepare(`DELETE FROM work_item_runs WHERE run_id = ? AND ${ticketRow}`).run(runId);
      return;
    }
    this.db.prepare(`INSERT INTO work_item_runs (item_key, run_id, created_at, ticket_json)
      SELECT ?, id, created_at, ? FROM runs WHERE id = ?
      ON CONFLICT(run_id) WHERE ${ticketRow} DO UPDATE SET
        item_key = excluded.item_key, ticket_json = excluded.ticket_json`)
      .run(ticket.id, JSON.stringify(ticket), runId);
  }

  // Cache the last known URL and label even after an issue leaves the queue.
  refreshTickets(tickets: TicketLink[]) {
    if (!tickets.length) return;
    const byKey = new Map<string, TicketLink>();
    for (const ticket of tickets) {
      for (const key of ticketKeys(ticket)) byKey.set(key, ticket);
    }
    const rows = this.db.prepare(`SELECT item_key, run_id, ticket_json FROM work_item_runs WHERE ${ticketRow}`).all();
    const update = this.db.prepare('UPDATE work_item_runs SET ticket_json = ? WHERE run_id = ? AND item_key = ?');
    for (const row of rows) {
      const id = String(row.item_key);
      const ticket = byKey.get(id);
      if (!ticket) continue;
      const json = JSON.stringify({ ...ticket, id });
      if (json !== row.ticket_json) update.run(json, row.run_id, id);
    }
  }

  // Mark a new review pass in an existing session, so the queue shows when it started.
  touchWorkItemRun(runId: string) {
    this.db.prepare(`UPDATE work_item_runs SET created_at = ? WHERE run_id = ? AND NOT ${ticketRow}`).run(new Date().toISOString(), runId);
  }

  workItemForRun(runId: string) {
    const row = this.db.prepare(`SELECT item_key FROM work_item_runs WHERE run_id = ? ORDER BY ${ticketRow} LIMIT 1`).get(runId) as { item_key: string } | undefined;
    return row?.item_key;
  }

  linkWorkItemRun(itemKey: string, runId: string, startedAt = new Date().toISOString()) {
    this.db
      .prepare(`INSERT INTO work_item_runs (item_key, run_id, created_at)
        SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM work_item_runs WHERE run_id = ? AND item_key = ?)`)
      .run(itemKey, runId, startedAt, runId, itemKey);
  }

  // All runs for each work item, newest first.
  workItemRuns() {
    const rows = this.db
      .prepare('SELECT item_key, run_id, created_at FROM work_item_runs ORDER BY created_at DESC, rowid DESC')
      .all() as { item_key: string; run_id: string; created_at: string }[];
    const runs = new Map<string, { runId: string; startedAt: string }[]>();
    for (const r of rows) {
      const group = runs.get(r.item_key) ?? [];
      group.push({ runId: r.run_id, startedAt: r.created_at });
      runs.set(r.item_key, group);
    }
    return runs;
  }

  setRunPrUrl(runId: string, url: string) {
    this.db.prepare('UPDATE runs SET pr_url = ? WHERE id = ? OR session_id = ?').run(url, runId, runId);
  }

  integrationSettings<T>(): T | undefined {
    const row = this.db.prepare("SELECT json FROM integration_settings WHERE id = 'all'").get() as { json: string } | undefined;
    return row ? JSON.parse(row.json) : undefined;
  }

  saveIntegrationSettings(settings: unknown) {
    this.db
      .prepare("INSERT OR REPLACE INTO integration_settings (id, json, updated_at) VALUES ('all', ?, ?)")
      .run(JSON.stringify(settings), new Date().toISOString());
  }

  launchPreferences(): LaunchPreferences {
    const row = this.db.prepare("SELECT json FROM user_preferences WHERE id = 'launch'").get() as { json: string } | undefined;
    return { ...initialLaunchPreferences, ...(row ? JSON.parse(row.json) : {}) };
  }

  saveLaunchPreferences(preferences: LaunchPreferences) {
    this.db
      .prepare("INSERT OR REPLACE INTO user_preferences (id, json, updated_at) VALUES ('launch', ?, ?)")
      .run(JSON.stringify(preferences), new Date().toISOString());
  }

  dismissedProjectSuggestions() {
    const rows = this.db.prepare('SELECT repo_path FROM project_suggestion_dismissals').all() as { repo_path: string }[];
    return new Set(rows.map(r => r.repo_path));
  }

  dismissProjectSuggestion(repoPath: string) {
    this.db
      .prepare('INSERT OR IGNORE INTO project_suggestion_dismissals (repo_path) VALUES (?)')
      .run(repoPath);
  }

  // Move past sessions and their runs into a new project. Runs that belong to a goal keep their project.
  moveSessionsToProject(projectId: string, inRepo: (dir: string) => boolean) {
    const sessions = this.db
      .prepare('SELECT id, cwd, worktree_path FROM solo_sessions WHERE goal_id IS NULL')
      .all() as { id: string; cwd: string; worktree_path: string | null }[];
    const updateSession = this.db.prepare('UPDATE solo_sessions SET project_id = ? WHERE id = ?');
    for (const s of sessions)
      if (inRepo(s.worktree_path || s.cwd)) updateSession.run(projectId, s.id);
    const runs = this.db
      .prepare('SELECT id, repo_path, worktree_path FROM runs WHERE goal_id IS NULL')
      .all() as { id: string; repo_path: string; worktree_path: string | null }[];
    const updateRun = this.db.prepare('UPDATE runs SET project_id = ? WHERE id = ?');
    let moved = 0;
    for (const r of runs)
      if (inRepo(r.worktree_path || r.repo_path)) {
        updateRun.run(projectId, r.id);
        moved += 1;
      }
    return moved;
  }

  // History and memory are keyed by project ID. Only a version restore may reclaim it.
  availableProjectId(base: string) {
    const archived = this.db.prepare('SELECT 1 FROM definition_archive WHERE key = ?');
    const live = this.db.prepare('SELECT 1 FROM projects WHERE id = ?');
    let id = base;
    for (let n = 2; live.get(id) || archived.get('project:' + id); n++) id = base + '-' + n;
    return id;
  }

  projectBusy(id: string) {
    return !!this.db.prepare(`
      SELECT 1 FROM solo_sessions s WHERE project_id = ? AND
        (status IN ('running','collaborating','awaiting_approval')
          OR EXISTS (SELECT 1 FROM solo_queue q WHERE q.session_id = s.id))
      UNION ALL SELECT 1 FROM pipelines WHERE project_id = ? AND status = 'running'
      UNION ALL SELECT 1 FROM runs r LEFT JOIN solo_sessions s ON s.id = r.session_id
        WHERE r.project_id = ? AND COALESCE(s.status, r.status) IN ('running','collaborating','awaiting_approval')
      LIMIT 1
    `).get(id, id, id) || this.worktrees.list(id).some(tree => tree.setup?.status === 'running');
  }

  deleteProject(project: Project) {
    this.versions.archive({ kind: 'project', id: project.id }, project);
    for (const repo of project.repos) this.dismissProjectSuggestion(repo);
    this.worktrees.setRetention(project.id, null);
    this.db.prepare('DELETE FROM worktree_recipes WHERE project = ?').run(project.id);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
  }

  setProjectIcon(id: string, icon: Project['icon'] | null) {
    this.db
      .prepare('UPDATE projects SET icon_json = ? WHERE id = ?')
      .run(icon ? JSON.stringify(icon) : null, id);
  }

  upsertProject(p: Project) {
    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, emblem, icon_json, repos_json, primary_repo, github_remote,
          ci_status, data_sources_json, ship_commands_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          emblem = excluded.emblem,
          icon_json = COALESCE(excluded.icon_json, projects.icon_json),
          repos_json = excluded.repos_json,
          primary_repo = excluded.primary_repo,
          github_remote = excluded.github_remote,
          ci_status = excluded.ci_status,
          data_sources_json = excluded.data_sources_json,
          ship_commands_json = excluded.ship_commands_json,
          updated_at = excluded.updated_at`
      )
      .run(
        p.id,
        p.name,
        p.emblem,
        p.icon ? JSON.stringify(p.icon) : null,
        JSON.stringify(p.repos),
        p.primaryRepo,
        p.githubRemote ?? null,
        p.ciStatus,
        JSON.stringify(p.dataSources),
        JSON.stringify(p.shipCommands),
        p.createdAt,
        p.updatedAt
      );
  }

  // ---- GOALS ----
  private rowToGoal(r: Record<string, unknown>): Goal {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      brief: String(r.brief),
      ...JSON.parse(String(r.metrics_json || '{}')),
      metricLabel: String(r.metric_label),
      baselineValue: String(r.baseline_value),
      currentValue: String(r.current_value),
      targetValue: String(r.target_value),
      direction: (r.direction as Goal['direction']) || 'higher',
      progressPct: Number(r.progress_pct || 0),
      trendPoints: JSON.parse(String(r.trend_points_json || '[]')),
      metricProbeCommand: r.metric_probe_command ? String(r.metric_probe_command) : undefined,
      checklist: JSON.parse(String(r.checklist_json || '[]')),
      links: JSON.parse(String(r.links_json || '[]')),
      status: (r.status as Goal['status']) || 'active',
      routineId: r.routine_id ? String(r.routine_id) : undefined,
      ledger: JSON.parse(String(r.ledger_json || '[]')),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listGoals(): Goal[] {
    const rows = this.db.prepare('SELECT * FROM goals ORDER BY updated_at DESC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => this.rowToGoal(r));
  }

  getGoal(id: string): Goal | undefined {
    const row = this.db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToGoal(row) : undefined;
  }

  upsertGoal(g: Goal) {
    this.db
      .prepare(
        `INSERT INTO goals (
          id, project_id, title, brief, metric_label, baseline_value, current_value,
          target_value, direction, progress_pct, trend_points_json, metric_probe_command,
          checklist_json, links_json, status, routine_id, ledger_json, created_at, updated_at, metrics_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          title = excluded.title,
          brief = excluded.brief,
          metric_label = excluded.metric_label,
          baseline_value = excluded.baseline_value,
          current_value = excluded.current_value,
          target_value = excluded.target_value,
          direction = excluded.direction,
          progress_pct = excluded.progress_pct,
          trend_points_json = excluded.trend_points_json,
          metric_probe_command = excluded.metric_probe_command,
          checklist_json = excluded.checklist_json,
          links_json = excluded.links_json,
          status = excluded.status,
          routine_id = excluded.routine_id,
          ledger_json = excluded.ledger_json,
          metrics_json = excluded.metrics_json,
          updated_at = excluded.updated_at`
      )
      .run(
        g.id,
        g.projectId,
        g.title,
        g.brief,
        g.metricLabel,
        g.baselineValue,
        g.currentValue,
        g.targetValue,
        g.direction,
        g.progressPct,
        JSON.stringify(g.trendPoints),
        g.metricProbeCommand ?? null,
        JSON.stringify(g.checklist),
        JSON.stringify(g.links),
        g.status,
        g.routineId ?? null,
        JSON.stringify(g.ledger),
        g.createdAt,
        g.updatedAt,
        JSON.stringify({ additionalMetrics: g.additionalMetrics, metricReadings: g.metricReadings })
      );
  }

  deleteGoal(id: string) {
    const goal = this.getGoal(id);
    if (goal) this.versions.archive({ kind: 'goal', id }, goal);
    this.db.prepare('UPDATE routines SET goal_id = NULL WHERE goal_id = ?').run(id);
    this.db.prepare('DELETE FROM inbox_entries WHERE goal_id = ?').run(id);
    this.db.prepare('DELETE FROM goals WHERE id = ?').run(id);
    try {
      this.db.prepare('DELETE FROM goal_checks WHERE goal = ?').run(id);
    } catch {
      // goal_checks table may not be initialized in minimal DB tests
    }
  }

  recordGoalMetric(
    goalId: string,
    entry: GoalLedgerItem,
    source?: 'manual' | 'agent' | 'probe' | 'report'
  ) {
    return this.updateGoalReadings(goalId, entry.measurements, entry, source);
  }

  onGoalMeasurementsLogged?: (goalId: string, values: Measurement[], source: string) => void;

  logGoalMeasurements(
    goalId: string,
    values: Measurement[],
    source: 'manual' | 'agent' | 'probe' | 'report' = 'manual'
  ) {
    this.updateGoalReadings(goalId, values, undefined, source);
  }

  private updateGoalReadings(
    goalId: string,
    values?: Measurement[],
    entry?: GoalLedgerItem,
    source?: 'manual' | 'agent' | 'probe' | 'report'
  ) {
    const goal = this.getGoal(goalId);
    if (!goal) return;
    const targets = goalMetrics(goal);
    const multi = targets.length > 1;
    const updates =
      values ??
      (!multi && entry?.measuredValue ? [{ metricLabel: goal.metricLabel, value: entry.measuredValue }] : []);
    const readings = [...(goal.metricReadings ?? [])];
    const prevVal = goal.currentValue;
    for (const update of updates) {
      const key = metricKey(update.metricLabel);
      const target = targets.find((m) => metricKey(m.metricLabel) === key);
      if (!target) continue;
      const index = readings.findIndex((m) => metricKey(m.metricLabel) === key);
      const existingReading = index >= 0 ? readings[index] : undefined;
      // Never let an unverified agent reading overwrite a verified manual/probe/report reading (DEF-07).
      if (source === 'agent' && existingReading?.source && existingReading.source !== 'agent') {
        continue;
      }
      const points = [...target.trendPoints];
      const value = metricNumber(update.value);
      if (Number.isFinite(value)) points.push(value);
      const reading = {
        ...update,
        firstValue: readings[index]?.firstValue ?? update.value,
        at: entry?.createdAt ?? new Date().toISOString(),
        trendPoints: points.slice(-16),
        ...(source ? { source } : {}),
      };
      if (index < 0) readings.push(reading);
      else readings[index] = reading;
      if (target === targets[0]) {
        goal.currentValue = update.value;
        goal.trendPoints = reading.trendPoints;
      }
    }
    goal.metricReadings = readings;
    if (entry) {
      const prior = goal.ledger.find((l) => l.runId === entry.runId);
      const combined = [
        ...(prior?.measurements ?? []).filter(
          (old) => !updates.some((m) => metricKey(m.metricLabel) === metricKey(old.metricLabel))
        ),
        ...updates,
      ];
      const next = {
        ...entry,
        previousValue: multi ? undefined : (prior?.previousValue ?? entry.previousValue ?? prevVal),
        measurements: combined.length ? combined : undefined,
        measuredValue:
          multi && combined.length ? metricSummary(combined) : entry.measuredValue || prior?.measuredValue,
      };
      goal.ledger = [next, ...goal.ledger.filter((l) => l.runId !== entry.runId)].slice(0, 25);
    }
    this.upsertGoal({ ...goal, progressPct: goalProgress(goal), updatedAt: new Date().toISOString() });
    if (updates.length > 0) {
      this.onGoalMeasurementsLogged?.(goalId, updates, source ?? 'manual');
    }
    return entry && goal.ledger[0];
  }

  buildGoalLedgerPromptContext(goalId?: string): string {
    if (!goalId) return '';
    const goal = this.getGoal(goalId);
    if (!goal) return '';
    const lines = [
      `Goal: **${goal.title}**`,
      ...goalMetrics(goal).map(
        (m) =>
          `Target Metric: **${m.metricLabel}** — Baseline ${m.baseline || 'unknown'} → Current ${m.currentValue || 'unknown'} → Target ${m.targetValue} (${m.direction} is better)`
      ),
      `Brief: ${goal.brief}`,
    ];
    if (goal.ledger.length > 0) {
      lines.push(`Prior Runs Ledger (newest first — build on these results, do not repeat dead ends):`);
      for (const item of goal.ledger.slice(0, 5)) {
        const metricPart = item.measuredValue
          ? ` [Metric: ${item.previousValue ? `${item.previousValue} → ` : ''}${item.measuredValue}]`
          : '';
        const prPart = item.prUrl ? ` (${item.prUrl})` : '';
        lines.push(`- ${item.title}${metricPart}${prPart}: ${item.summary}`);
      }
    }
    return lines.join('\n');
  }

  // ---- ROUTINES ----
  private mapRoutineRow(r: Record<string, unknown>): Routine {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      goalId: r.goal_id ? String(r.goal_id) : undefined,
      title: String(r.title),
      description: String(r.description),
      triggerKind: r.trigger_kind as Routine['triggerKind'],
      eventType: r.event_type ? (String(r.event_type) as Routine['eventType']) : undefined,
      cronExpr: r.cron_expr ? String(r.cron_expr) : undefined,
      catchUpOnWake: Boolean(r.catch_up_on_wake),
      checkCommand: r.check_command ? String(r.check_command) : undefined,
      reportSources: r.report_sources ? JSON.parse(String(r.report_sources)) : undefined,
      reportPeriod: (r.report_period as Routine['reportPeriod']) ?? undefined,
      reportView: (r.report_view as Routine['reportView']) ?? undefined,
      onFail: (r.on_fail as Routine['onFail']) ?? undefined,
      dedupeCursor: r.dedupe_cursor ? String(r.dedupe_cursor) : undefined,
      lastScheduledSlot: r.last_scheduled_slot ? String(r.last_scheduled_slot) : undefined,
      shape: (r.shape as Routine['shape']) || 'prompt',
      provider: (r.provider as ProviderId) || 'claude',
      workspaceMode: (r.workspace_mode as Routine['workspaceMode']) || 'worktree',
      gateMode: (r.gate_mode as Routine['gateMode']) || 'worktree_inbox',
      promptTemplate: String(r.prompt_template),
      steps: r.steps_json ? JSON.parse(String(r.steps_json)) : undefined,
      blueprint: r.blueprint_json ? JSON.parse(String(r.blueprint_json)) : undefined,
      targetRepo: r.target_repo ? String(r.target_repo) : undefined,
      enabled: Boolean(r.enabled),
      runCount: Number(r.run_count || 0),
      lastRunAt: r.last_run_at ? String(r.last_run_at) : undefined,
      lastStatus: String(r.last_status || 'Armed'),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listRoutines(): Routine[] {
    const rows = this.db.prepare('SELECT * FROM routines ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => this.mapRoutineRow(r));
  }

  getRoutine(id: string): Routine | undefined {
    const row = this.db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRoutineRow(row) : undefined;
  }

  upsertRoutine(rt: Routine) {
    this.db
      .prepare(
        `INSERT INTO routines (
          id, project_id, goal_id, title, description, trigger_kind, event_type,
          cron_expr, catch_up_on_wake, check_command, report_sources, report_period, report_view, on_fail,
          dedupe_cursor, last_scheduled_slot, shape, provider, workspace_mode,
          gate_mode, prompt_template, steps_json, blueprint_json, target_repo,
          enabled, run_count, last_run_at, last_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          goal_id = excluded.goal_id,
          title = excluded.title,
          description = excluded.description,
          trigger_kind = excluded.trigger_kind,
          event_type = excluded.event_type,
          cron_expr = excluded.cron_expr,
          catch_up_on_wake = excluded.catch_up_on_wake,
          check_command = excluded.check_command,
          report_sources = excluded.report_sources,
          report_period = excluded.report_period,
          report_view = excluded.report_view,
          on_fail = excluded.on_fail,
          dedupe_cursor = excluded.dedupe_cursor,
          last_scheduled_slot = excluded.last_scheduled_slot,
          shape = excluded.shape,
          provider = excluded.provider,
          workspace_mode = excluded.workspace_mode,
          gate_mode = excluded.gate_mode,
          prompt_template = excluded.prompt_template,
          steps_json = excluded.steps_json,
          blueprint_json = excluded.blueprint_json,
          target_repo = excluded.target_repo,
          enabled = excluded.enabled,
          run_count = excluded.run_count,
          last_run_at = excluded.last_run_at,
          last_status = excluded.last_status,
          updated_at = excluded.updated_at`
      )
      .run(
        rt.id,
        rt.projectId,
        rt.goalId ?? null,
        rt.title,
        rt.description,
        rt.triggerKind,
        rt.eventType ?? null,
        rt.cronExpr ?? null,
        rt.catchUpOnWake ? 1 : 0,
        rt.checkCommand ?? null,
        rt.reportSources ? JSON.stringify(rt.reportSources) : null,
        rt.reportPeriod ?? null,
        rt.reportView ?? null,
        rt.onFail ?? null,
        rt.dedupeCursor ?? null,
        rt.lastScheduledSlot ?? null,
        rt.shape,
        rt.provider,
        rt.workspaceMode,
        rt.gateMode,
        rt.promptTemplate,
        rt.steps ? JSON.stringify(rt.steps) : null,
        rt.blueprint ? JSON.stringify(rt.blueprint) : null,
        rt.targetRepo ?? null,
        rt.enabled ? 1 : 0,
        rt.runCount,
        rt.lastRunAt ?? null,
        rt.lastStatus,
        rt.createdAt,
        rt.updatedAt
      );
  }

  deleteRoutine(id: string) {
    const routine = this.getRoutine(id);
    if (routine) this.versions.archive({ kind: 'routine', id }, routine);
    this.db.prepare('UPDATE goals SET routine_id = NULL WHERE routine_id = ?').run(id);
    this.db.prepare('DELETE FROM routines WHERE id = ?').run(id);
  }

  // Readings outlive a deleted routine, so restoring it brings its history back.
  listReadings(routineId: string, limit = 15): RoutineReading[] {
    const rows = this.db
      .prepare('SELECT * FROM routine_readings WHERE routine_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(routineId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      routineId,
      runId: r.run_id ? String(r.run_id) : undefined,
      summary: String(r.summary),
      measuredValue: r.measured_value ? String(r.measured_value) : undefined,
      status: r.status as RoutineReading['status'],
      rawOutput: r.raw_output ? String(r.raw_output) : undefined,
      report: r.report_json ? JSON.parse(String(r.report_json)) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  saveReading(reading: RoutineReading) {
    this.db
      .prepare(
        `INSERT INTO routine_readings
          (id, routine_id, run_id, summary, measured_value, status, raw_output, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET run_id = excluded.run_id`
      )
      .run(
        reading.id,
        reading.routineId,
        reading.runId ?? null,
        reading.summary,
        reading.measuredValue ?? null,
        reading.status,
        reading.rawOutput ?? null,
        reading.report ? JSON.stringify(reading.report) : null,
        reading.createdAt
      );
    this.db
      .prepare(
        `DELETE FROM routine_readings WHERE routine_id = ? AND report_json IS NULL AND id NOT IN (
          SELECT id FROM routine_readings WHERE routine_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`
      )
      .run(reading.routineId, reading.routineId, readingLimit);
  }

  /** An agent is working on a failure of this routine, or its result waits in the Inbox. */
  isBeingFixed(routineId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runs LEFT JOIN solo_sessions s ON s.id = session_id
          WHERE routine_id = ? AND runs.origin = 'routine_fix'
            AND COALESCE(s.status, runs.status) IN ('running', 'collaborating', 'awaiting_approval')
        UNION ALL
        SELECT 1 FROM inbox_entries WHERE routine_id = ? AND status = 'open' AND kind != 'routine_failed'`
      )
      .get(routineId, routineId);
  }

  listRecentReadingsByRoutine(perRoutine = 15, includeRawOutput = false): Map<string, RoutineReading[]> {
    const rawCol = includeRawOutput ? 'raw_output' : 'NULL AS raw_output';
    const rows = this.db
      .prepare(
        `SELECT id, routine_id, run_id, summary, measured_value, status, ${rawCol}, report_json, created_at
         FROM (
           SELECT id, routine_id, run_id, summary, measured_value, status, raw_output, report_json, created_at,
                  ROW_NUMBER() OVER (PARTITION BY routine_id ORDER BY created_at DESC, rowid DESC) AS rn
           FROM routine_readings
         )
         WHERE rn <= ?
         ORDER BY routine_id, rn ASC`
      )
      .all(perRoutine) as Record<string, unknown>[];
    const byRoutine = new Map<string, RoutineReading[]>();
    for (const r of rows) {
      const routineId = String(r.routine_id);
      let list = byRoutine.get(routineId);
      if (!list) {
        list = [];
        byRoutine.set(routineId, list);
      }
      list.push({
        id: String(r.id),
        routineId,
        runId: r.run_id ? String(r.run_id) : undefined,
        summary: String(r.summary),
        measuredValue: r.measured_value ? String(r.measured_value) : undefined,
        status: r.status as RoutineReading['status'],
        rawOutput: r.raw_output ? String(r.raw_output) : undefined,
        report: r.report_json ? JSON.parse(String(r.report_json)) : undefined,
        createdAt: String(r.created_at),
      });
    }
    return byRoutine;
  }

  listRecentRoutineRunsByRoutine(perRoutine = 15) {
    const rows = this.db
      .prepare(
        `SELECT id, routineId, status, summary, measuredValue, createdAt
         FROM (
           SELECT runs.id, runs.routine_id AS routineId, COALESCE(s.status, runs.status) AS status,
                  outcome_summary AS summary, measured_value AS measuredValue, runs.created_at AS createdAt,
                  ROW_NUMBER() OVER (PARTITION BY runs.routine_id ORDER BY runs.created_at DESC) AS rn
           FROM runs LEFT JOIN solo_sessions s ON s.id = session_id
           WHERE runs.routine_id IS NOT NULL
         )
         WHERE rn <= ?
         ORDER BY routineId, rn ASC`
      )
      .all(perRoutine) as unknown as (Pick<RunRecord, 'id' | 'status' | 'createdAt'> & {
      routineId: string;
      summary: string | null;
      measuredValue: string | null;
    })[];
    const byRoutine = new Map<string, typeof rows>();
    for (const r of rows) {
      let list = byRoutine.get(r.routineId);
      if (!list) {
        list = [];
        byRoutine.set(r.routineId, list);
      }
      list.push(r);
    }
    return byRoutine;
  }

  /** Results of an agent routine, latest first. A session can move on after its run was recorded. */
  listRoutineRuns(routineId: string, limit: number) {
    return this.db
      .prepare(
        `SELECT runs.id, COALESCE(s.status, runs.status) AS status, outcome_summary AS summary,
            measured_value AS measuredValue, runs.created_at AS createdAt
          FROM runs LEFT JOIN solo_sessions s ON s.id = session_id
          WHERE routine_id = ? ORDER BY runs.created_at DESC LIMIT ?`
      )
      .all(routineId, limit) as unknown as (Pick<RunRecord, 'id' | 'status' | 'createdAt'> & {
      summary: string | null;
      measuredValue: string | null;
    })[];
  }

  /** Commands and metrics with their latest results. */
  measuredRoutines(): RoutineView[] {
    return this.listRoutines()
      .filter(savesReadings)
      .map((r) => ({ ...r, readings: this.listReadings(r.id) }));
  }

  // ---- RUNS ----
  private hydrateRun(r: Record<string, unknown>): RunRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      goalId: r.goal_id ? String(r.goal_id) : undefined,
      routineId: r.routine_id ? String(r.routine_id) : undefined,
      sessionId: r.session_id ? String(r.session_id) : undefined,
      sessionKind: (r.session_kind as RunRecord['sessionKind']) || 'solo',
      provider: (r.provider as RunRecord['provider']) || 'claude',
      origin: r.origin as RunRecord['origin'],
      originLabel: String(r.origin_label),
      title: String(r.title),
      instruction: String(r.instruction),
      status: (r.status as RunRecord['status']) || 'idle',
      repoPath: String(r.repo_path),
      worktreePath: r.worktree_path ? String(r.worktree_path) : undefined,
      branchName: r.branch_name ? String(r.branch_name) : undefined,
      diffStat: String(r.diff_stat || ''),
      outcomeSummary: String(r.outcome_summary || ''),
      measuredValue: r.measured_value ? String(r.measured_value) : undefined,
      ticket: readTicket(r.ticket_json),
      prUrl: r.pr_url ? String(r.pr_url) : undefined,
      externalEventId: r.external_event_id ? String(r.external_event_id) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listRuns(limit = 160): RunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT *, ${ticketForRun} FROM runs WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1) ORDER BY updated_at DESC LIMIT ?`
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateRun(r));
  }

  listSnapshotRuns(limit = 180): RunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, goal_id, routine_id, session_id, session_kind, provider,
                origin, origin_label, title,
                CASE WHEN LENGTH(instruction) > 600 THEN SUBSTR(instruction, 1, 600) ELSE instruction END AS instruction,
                status, repo_path, worktree_path, branch_name, diff_stat, outcome_summary,
                measured_value, pr_url, external_event_id, created_at, updated_at,
                ${ticketForRun}
         FROM runs
         WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)
         ORDER BY updated_at DESC LIMIT ?`
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateRun(r));
  }

  listRunLabels() {
    return this.db
      .prepare(
        `SELECT id, project_id AS projectId, session_id AS sessionId, session_kind AS sessionKind,
                provider, title, created_at AS createdAt
         FROM runs
         WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)
         ORDER BY updated_at DESC`
      )
      .all() as Pick<RunRecord, 'id' | 'projectId' | 'sessionId' | 'sessionKind' | 'provider' | 'title' | 'createdAt'>[];
  }

  totalChanges(): number {
    const row = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    return Number(row.n);
  }

  changeStamp(): string {
    const total = this.totalChanges();
    const dv = this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
    return `${total}:${dv?.data_version ?? 0}`;
  }

  /** All runs the Runs view would show, ignoring the listRuns window. */
  countRuns(): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM runs WHERE session_kind != 'pipeline' AND (session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1))"
      )
      .get() as { n: number };
    return Number(row.n);
  }

  getRun(id: string): RunRecord | undefined {
    const r = this.db.prepare(`SELECT *, ${ticketForRun} FROM runs WHERE id = ? OR session_id = ?`).get(id, id) as
      Record<string, unknown> | undefined;
    return r ? this.hydrateRun(r) : undefined;
  }

  upsertRun(run: RunRecord) {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, project_id, goal_id, routine_id, session_id, session_kind, provider,
          origin, origin_label, title, instruction, status, repo_path, worktree_path,
          branch_name, diff_stat, outcome_summary, measured_value, pr_url,
          external_event_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          goal_id = COALESCE(excluded.goal_id, runs.goal_id),
          routine_id = COALESCE(excluded.routine_id, runs.routine_id),
          session_id = COALESCE(excluded.session_id, runs.session_id),
          status = excluded.status,
          worktree_path = COALESCE(excluded.worktree_path, runs.worktree_path),
          branch_name = COALESCE(excluded.branch_name, runs.branch_name),
          diff_stat = excluded.diff_stat,
          outcome_summary = excluded.outcome_summary,
          measured_value = COALESCE(excluded.measured_value, runs.measured_value),
          pr_url = COALESCE(excluded.pr_url, runs.pr_url),
          updated_at = excluded.updated_at`
      )
      .run(
        run.id,
        run.projectId,
        run.goalId ?? null,
        run.routineId ?? null,
        run.sessionId ?? null,
        run.sessionKind,
        run.provider,
        run.origin,
        run.originLabel,
        run.title,
        run.instruction,
        run.status,
        run.repoPath,
        run.worktreePath ?? null,
        run.branchName ?? null,
        run.diffStat,
        run.outcomeSummary,
        run.measuredValue ?? null,
        run.prUrl ?? null,
        run.externalEventId ?? null,
        run.createdAt,
        run.updatedAt
      );
  }

  assignRunGoal(runId: string, goalId: string | null) {
    const run = this.getRun(runId);
    if (!run) return;
    this.db
      .prepare('UPDATE runs SET goal_id = ?, updated_at = ? WHERE id = ?')
      .run(goalId, new Date().toISOString(), run.id);
    if (run.sessionId) {
      this.db.prepare('UPDATE solo_sessions SET goal_id = ? WHERE id = ?').run(goalId, run.sessionId);
    }
    if (goalId) {
      this.recordGoalMetric(
        goalId,
        {
          runId: run.id,
          sessionId: run.sessionId,
          title: run.title,
          measuredValue: run.measuredValue,
          prUrl: run.prUrl,
          summary: run.outcomeSummary || run.title,
          createdAt: run.updatedAt,
        },
        'agent'
      );
    }
  }

  // ---- INBOX ----
  private hydrateInbox(r: Record<string, unknown>): InboxItem {
    let meta: Partial<Pick<InboxItem, 'choices' | 'gatePartId' | 'gateKind' | 'gateRevision'>> = {};
    if (r.meta_json) {
      try {
        meta = JSON.parse(String(r.meta_json));
      } catch {
        // Ignore malformed legacy metadata
      }
    }
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      goalId: r.goal_id ? String(r.goal_id) : undefined,
      routineId: r.routine_id ? String(r.routine_id) : undefined,
      runId: r.run_id ? String(r.run_id) : undefined,
      sessionId: r.session_id ? String(r.session_id) : undefined,
      kind: r.kind as InboxItem['kind'],
      categoryLabel: String(r.category_label),
      title: String(r.title),
      summary: String(r.summary),
      primaryAction: r.primary_action as InboxItem['primaryAction'],
      primaryLabel: String(r.primary_label),
      measuredValue: r.measured_value ? String(r.measured_value) : undefined,
      ...(meta.choices?.length ? { choices: meta.choices } : {}),
      ...(meta.gatePartId ? { gatePartId: meta.gatePartId } : {}),
      ...(meta.gateKind ? { gateKind: meta.gateKind } : {}),
      ...(meta.gateRevision !== undefined ? { gateRevision: meta.gateRevision } : {}),
      repoPath: r.repo_path ? String(r.repo_path) : undefined,
      status: r.status as InboxItem['status'],
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
    };
  }

  // Preserve the original delivery even if the owner follows up in the same session.
  deliverBriefing(run: RunRecord, body: string) {
    if (run.origin !== 'routine_cron' || !run.routineId || !run.sessionId ||
        !['ready', 'completed'].includes(run.status) || !body.trim()) return;
    this.db.prepare(`INSERT INTO inbox_entries
      (type, id, run_id, project_id, routine_id, session_id, title, summary, body, created_at, status)
      VALUES ('briefing', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread') ON CONFLICT(type, id) DO NOTHING`)
      .run(run.id, run.id, run.projectId, run.routineId, run.sessionId, run.title,
        run.outcomeSummary || '', body.trim(), run.updatedAt);
  }

  listBriefings(limit = 150): Briefing[] {
    return this.db.prepare(`SELECT id, project_id AS projectId, routine_id AS routineId, session_id AS sessionId,
      title, summary AS preview, created_at AS createdAt, status
      FROM inbox_entries WHERE type = 'briefing' ORDER BY created_at DESC, id DESC LIMIT ?`).all(limit) as unknown as Briefing[];
  }

  briefingBody(id: string) {
    return this.db.prepare("SELECT body FROM inbox_entries WHERE type = 'briefing' AND id = ?").get(id) as
      { body: string } | undefined;
  }

  setBriefingStatus(id: string, status: Briefing['status'] | 'restore') {
    // An open reader on another device must never undo an archive.
    if (status === 'read') {
      return this.db.prepare(`UPDATE inbox_entries
        SET status = CASE WHEN status = 'unread' THEN 'read' ELSE status END
        WHERE type = 'briefing' AND id = ?`).run(id).changes;
    }
    return this.db.prepare("UPDATE inbox_entries SET status = ? WHERE type = 'briefing' AND id = ?")
      .run(status === 'restore' ? 'read' : status, id).changes;
  }

  listOpenInbox(): InboxItem[] {
    const rows = this.db
      .prepare("SELECT * FROM inbox_entries WHERE type = 'action' AND status = 'open' ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateInbox(r));
  }

  getInboxItem(id: string): InboxItem | undefined {
    const r = this.db.prepare("SELECT * FROM inbox_entries WHERE type = 'action' AND id = ?").get(id) as
      Record<string, unknown> | undefined;
    return r ? this.hydrateInbox(r) : undefined;
  }

  onInboxItem?: () => void;

  createInboxItem(item: Omit<InboxItem, 'id' | 'status' | 'createdAt'> & { id?: string }): InboxItem {
    if (item.runId) {
      this.db
        .prepare("UPDATE inbox_entries SET status = 'dismissed' WHERE run_id = ? AND status = 'open'")
        .run(item.runId);
    }
    const full: InboxItem = {
      ...item,
      id: item.id || `inb-${crypto.randomUUID().slice(0, 8)}`,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    const hasMeta =
      !!full.choices?.length || !!full.gatePartId || !!full.gateKind || full.gateRevision !== undefined;
    const metaJson = hasMeta
      ? JSON.stringify({
          ...(full.choices?.length ? { choices: full.choices } : {}),
          ...(full.gatePartId ? { gatePartId: full.gatePartId } : {}),
          ...(full.gateKind ? { gateKind: full.gateKind } : {}),
          ...(full.gateRevision !== undefined ? { gateRevision: full.gateRevision } : {}),
        })
      : null;
    this.db
      .prepare(
        `INSERT INTO inbox_entries (
          type, id, project_id, goal_id, routine_id, run_id, session_id, kind,
          category_label, title, summary, primary_action, primary_label,
          measured_value, repo_path, status, created_at, meta_json
        ) VALUES ('action', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        full.id,
        full.projectId,
        full.goalId ?? null,
        full.routineId ?? null,
        full.runId ?? null,
        full.sessionId ?? null,
        full.kind,
        full.categoryLabel,
        full.title,
        full.summary,
        full.primaryAction,
        full.primaryLabel,
        full.measuredValue ?? null,
        full.repoPath ?? null,
        full.status,
        full.createdAt,
        metaJson
      );
    this.onInboxItem?.();
    return full;
  }

  resolveInboxItem(id: string, status: 'resolved' | 'dismissed' = 'resolved'): boolean {
    const res = this.db
      .prepare(
        "UPDATE inbox_entries SET status = ?, resolved_at = ? WHERE type = 'action' AND id = ? AND status = 'open'"
      )
      .run(status, new Date().toISOString(), id);
    return Number(res.changes) > 0;
  }
}
