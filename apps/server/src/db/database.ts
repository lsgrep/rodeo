import { metricSummary } from '../services/goalMetrics.js';
import { SystemLog } from './systemLog.js';
import { SystemVersions } from './systemVersions.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  compileRsiBlueprint,
  goalMetrics,
  initialLaunchPreferences,
  metricKey,
  metricNumber,
  type Measurement,
  type ActiveMonitor,
  type Goal,
  type GoalLedgerItem,
  type InboxItem,
  type LaunchPreferences,
  type LearnedRule,
  type PendingApproval,
  type Pipeline,
  type Playbook,
  type Project,
  type ProviderId,
  type Routine,
  type RsiBlueprint,
  type RsiLoop,
  type RunRecord,
  type SavedCheckEntry,
  type SavedCheckSeries,
  type SearchHit,
  type SoloSession,
  type SwarmMessage,
} from '@rodeo/protocol';
import {
  buildDefaultLearnedRules,
  buildDefaultPlaybooks,
  workspaceProject,
  buildDefaultRsiLoops,
  convertRsiLoopToGoalAndRoutine,
} from './defaultSeeds.js';

export const RODEO_HOME = process.env.RODEO_DATA_DIR || path.join(os.homedir(), '.rodeo');
export const WORKTREES_ROOT = path.join(RODEO_HOME, 'worktrees');

export function goalProgress(goal: Goal) {
  return goalMetrics(goal)[0]?.progress ?? 0;
}

export class RodeoDb {
  public db: DatabaseSync;
  readonly versions: SystemVersions;
  readonly activity: SystemLog;
  public defaultRepoPath: string;

  constructor(defaultRepoPath: string) {
    this.defaultRepoPath = defaultRepoPath;
    fs.mkdirSync(RODEO_HOME, { recursive: true, mode: 0o700 });
    fs.mkdirSync(WORKTREES_ROOT, { recursive: true, mode: 0o700 });
    const dbPath = path.join(RODEO_HOME, 'rodeo.db');
    for (const file of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected a private database file');
      if (stat.mode & 0o077) fs.chmodSync(file, 0o600);
    }
    fs.closeSync(fs.openSync(dbPath, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600));
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.activity = new SystemLog(this.db);
    this.reconcileStaleRunningStates();
    this.deduplicateOrphanRodeoSolos();
    this.loadUserSeeds();
    // A restored or intentionally removed definition must not be re-seeded on restart.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'system_versions'").get()) {
      this.seedAndMigrateV2();
    } else {
      this.syncSessionsToRuns();
    }
    this.versions = new SystemVersions(this);
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS swarms (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        pattern TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        branch_name TEXT NOT NULL,
        base_branch TEXT NOT NULL,
        status TEXT NOT NULL,
        diff_stat TEXT NOT NULL DEFAULT '+0 -0',
        members_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pipelines (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        goal_id TEXT,
        problem_id TEXT,
        title TEXT NOT NULL,
        pattern TEXT NOT NULL,
        status TEXT NOT NULL,
        repo_path TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS escalations (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        swarm_title TEXT NOT NULL,
        blocked_member_index INTEGER,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'high',
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        auth_commands_json TEXT,
        options_json TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        resolution_note TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        tag TEXT NOT NULL,
        description TEXT NOT NULL,
        default_repo_path TEXT,
        steps_json TEXT NOT NULL,
        cron_schedule TEXT,
        last_run_at TEXT,
        last_run_summary TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS monitors (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        trigger_config TEXT NOT NULL,
        check_command TEXT,
        target_repo TEXT NOT NULL,
        dispatch_provider TEXT NOT NULL,
        dispatch_label TEXT NOT NULL,
        playbook_id TEXT,
        prompt_template TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_checked_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'Armed',
        trigger_count INTEGER NOT NULL DEFAULT 0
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

      CREATE TABLE IF NOT EXISTS rsi_loops (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        tag TEXT NOT NULL,
        description TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude',
        target_repo TEXT NOT NULL,
        workspace_mode TEXT NOT NULL DEFAULT 'worktree',
        prompt_template TEXT NOT NULL,
        run_count INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        last_session_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        entity_kind,
        entity_id,
        provider,
        title,
        body
      );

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
    `);
    try {
      this.db.exec('ALTER TABLE playbooks ADD COLUMN default_repo_path TEXT;');
    } catch {
      // column already exists
    }
    try {
      this.db.exec("ALTER TABLE playbooks ADD COLUMN workspace_mode TEXT DEFAULT 'in-place';");
    } catch {
      // column already exists
    }
    try {
      this.db.exec("ALTER TABLE playbooks ADD COLUMN autonomy_mode TEXT DEFAULT 'autonomous';");
    } catch {
      // column already exists
    }
    for (const colSql of [
      "ALTER TABLE swarms ADD COLUMN master_provider TEXT DEFAULT 'agy';",
      'ALTER TABLE swarms ADD COLUMN master_session_id TEXT;',
      "ALTER TABLE swarms ADD COLUMN master_status TEXT DEFAULT 'idle';",
      'ALTER TABLE swarms ADD COLUMN master_activity TEXT;',
      'ALTER TABLE swarms ADD COLUMN master_summary TEXT;',
      'ALTER TABLE swarms ADD COLUMN paused_member_index INTEGER;',
      'ALTER TABLE swarms ADD COLUMN last_used_at TEXT;',
      'ALTER TABLE swarms ADD COLUMN closed_at TEXT;',
      'ALTER TABLE swarms ADD COLUMN close_reason TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN internal_subrun INTEGER NOT NULL DEFAULT 0;',
      'ALTER TABLE solo_sessions ADD COLUMN created_at TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN last_used_at TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN project_id TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN goal_id TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN agent_model TEXT;',
      'ALTER TABLE solo_sessions ADD COLUMN agent_effort TEXT;',
      'ALTER TABLE rsi_loops ADD COLUMN blueprint_json TEXT;',
      'ALTER TABLE runs ADD COLUMN status TEXT DEFAULT "idle";',
    ]) {
      try {
        this.db.exec(colSql);
      } catch {
        // column already exists
      }
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS work_item_runs (
        item_key TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS project_suggestion_dismissals (
        repo_path TEXT PRIMARY KEY,
        dismissed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emblem TEXT NOT NULL DEFAULT 'generic',
        icon_json TEXT,
        repos_json TEXT NOT NULL,
        primary_repo TEXT NOT NULL,
        github_remote TEXT,
        ci_branches_json TEXT NOT NULL DEFAULT '["main","*"]',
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
        check_interval_min INTEGER,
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
        cost_usd REAL,
        pr_url TEXT,
        external_event_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_session_id
        ON runs(session_id)
        WHERE session_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS inbox_items (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        goal_id TEXT,
        routine_id TEXT,
        run_id TEXT,
        session_id TEXT,
        kind TEXT NOT NULL,
        category_label TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        primary_action TEXT NOT NULL,
        primary_label TEXT NOT NULL,
        measured_value TEXT,
        repo_path TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS saved_check_series (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        routine_id TEXT,
        title TEXT NOT NULL,
        command TEXT,
        trend_summary TEXT NOT NULL DEFAULT '',
        last_run_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS saved_check_entries (
        id TEXT PRIMARY KEY,
        series_id TEXT NOT NULL,
        run_id TEXT,
        summary TEXT NOT NULL,
        measured_value TEXT,
        status TEXT NOT NULL DEFAULT 'ok',
        raw_output TEXT,
        created_at TEXT NOT NULL
      );
    `);
    // rdo.run 2.1 shipped these tables without goal or problem associations.
    for (const table of ['pipelines', 'routines', 'runs', 'inbox_items']) {
      for (const column of table === 'pipelines' ? ['goal_id', 'problem_id'] : ['goal_id']) {
        if (!this.db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
        }
      }
    }
    if (
      !this.db
        .prepare("SELECT 1 FROM pragma_table_info('saved_check_entries') WHERE name = 'report_json'")
        .get()
    ) {
      this.db.exec('ALTER TABLE saved_check_entries ADD COLUMN report_json TEXT');
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('goals') WHERE name='metrics_json'").get()) {
      this.db.exec('ALTER TABLE goals ADD COLUMN metrics_json TEXT');
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name='icon_json'").get()) {
      this.db.exec('ALTER TABLE projects ADD COLUMN icon_json TEXT');
    }
    for (const column of ['report_sources', 'target_repo', 'report_period', 'report_view']) {
      if (
        !this.db.prepare("SELECT 1 FROM pragma_table_info('saved_check_series') WHERE name = ?").get(column)
      ) {
        this.db.exec('ALTER TABLE saved_check_series ADD COLUMN ' + column + ' TEXT');
      }
    }
  }

  private indexSearch(kind: string, id: string, provider: string, title: string, body: string) {
    this.db.prepare('DELETE FROM search_fts WHERE entity_kind = ? AND entity_id = ?').run(kind, id);
    this.db
      .prepare(
        'INSERT INTO search_fts (entity_kind, entity_id, provider, title, body) VALUES (?, ?, ?, ?, ?)'
      )
      .run(kind, id, provider, title, body);
  }

  private loadUserSeeds() {
    for (const pb of buildDefaultPlaybooks(this.defaultRepoPath)) {
      const existing = this.getPlaybook(pb.id);
      if (!existing) {
        this.upsertPlaybook(pb);
      } else {
        this.upsertPlaybook({
          ...existing,
          steps: pb.steps,
          defaultRepoPath: existing.defaultRepoPath || pb.defaultRepoPath,
          workspaceMode: existing.workspaceMode || pb.workspaceMode || 'in-place',
          autonomyMode: existing.autonomyMode || pb.autonomyMode || 'autonomous',
        });
      }
    }

    for (const rule of buildDefaultLearnedRules(this.defaultRepoPath)) {
      const existingRow = this.db.prepare('SELECT id FROM learned_rules WHERE id = ?').get(rule.id);
      if (!existingRow) {
        this.upsertRule(rule);
      }
    }

    for (const loop of buildDefaultRsiLoops(this.defaultRepoPath)) {
      const existingLoop = this.getRsiLoop(loop.id);
      if (!existingLoop) {
        this.upsertRsiLoop(loop);
      } else if (!existingLoop.blueprint?.groundTruthHarvest) {
        this.upsertRsiLoop({
          ...loop,
          runCount: existingLoop.runCount,
          lastRunAt: existingLoop.lastRunAt,
          lastSessionId: existingLoop.lastSessionId,
          createdAt: existingLoop.createdAt,
        });
      }
    }
  }

  /**
   * Resets any solo or pipeline left in 'running' state from a previous server instance
   * so restarted servers never show phantom stuck 'running' badges.
   */
  private reconcileStaleRunningStates() {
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
      .prepare('SELECT body_json FROM pipelines ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as { body_json: string }[];
    return rows.map((r) => JSON.parse(r.body_json) as Pipeline);
  }

  getPipeline(id: string): Pipeline | undefined {
    const row = this.db
      .prepare('SELECT body_json FROM pipelines WHERE id = ?')
      .get(id) as { body_json: string } | undefined;
    return row ? (JSON.parse(row.body_json) as Pipeline) : undefined;
  }

  upsertPipeline(pipeline: Pipeline): Pipeline {
    const now = new Date().toISOString();
    const updated: Pipeline = { ...pipeline, updatedAt: pipeline.updatedAt || now };
    this.db
      .prepare(
        `INSERT INTO pipelines (
          id, project_id, goal_id, problem_id, title, pattern, status, repo_path, body_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          goal_id = excluded.goal_id,
          problem_id = excluded.problem_id,
          title = excluded.title,
          pattern = excluded.pattern,
          status = excluded.status,
          repo_path = excluded.repo_path,
          body_json = excluded.body_json,
          updated_at = excluded.updated_at`
      )
      .run(
        updated.id,
        updated.projectId,
        updated.goalId ?? null,
        updated.problemId ?? null,
        updated.title,
        updated.pattern,
        updated.status,
        updated.repoPath,
        JSON.stringify(updated),
        updated.createdAt,
        updated.updatedAt
      );
    this.indexSearch(
      'swarm',
      updated.id,
      'rodeo',
      updated.title,
      `${updated.objective} ${updated.stages.map((s) => s.title).join(' ')}`
    );
    return updated;
  }

  deletePipeline(id: string) {
    this.db.prepare('DELETE FROM pipelines WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM runs WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM search_fts WHERE entity_id = ?').run(id);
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
        'SELECT * FROM solo_sessions WHERE internal_subrun=0 ORDER BY COALESCE(last_used_at, updated_at) DESC, updated_at DESC LIMIT ?'
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateSolo(r, false));
  }

  getSolo(id: string, includeMessages = true): SoloSession | undefined {
    let row = this.db.prepare('SELECT * FROM solo_sessions WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    if (!row) {
      const discMatch = id.match(/^disc-(claude|codex|agy)-(.+)$/);
      if (discMatch) {
        row = this.db
          .prepare('SELECT * FROM solo_sessions WHERE provider = ? AND native_id = ?')
          .get(discMatch[1], discMatch[2]) as Record<string, unknown> | undefined;
      } else {
        row = this.db.prepare('SELECT * FROM solo_sessions WHERE native_id = ?').get(id) as
          Record<string, unknown> | undefined;
      }
    }
    return row ? this.hydrateSolo(row, includeMessages) : undefined;
  }

  private hydrateSolo(r: Record<string, unknown>, includeMessages: boolean): SoloSession {
    const id = String(r.id);
    const title = String(r.title);
    const cwd = String(r.cwd);
    const origin = r.origin as SoloSession['origin'];
    const isPipelineWorktreeDiscovered =
      origin === 'discovered' &&
      (cwd.startsWith(WORKTREES_ROOT + path.sep) || /[\\/]\.rodeo(?:-core)?[\\/]worktrees[\\/]/.test(cwd));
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
      provider: r.provider as SoloSession['provider'],
      settings: r.agent_model == null ? undefined : { model: String(r.agent_model), effort: String(r.agent_effort ?? '') },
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
    provider: ProviderId,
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
      this.db.prepare("DELETE FROM search_fts WHERE entity_kind = 'solo' AND entity_id = ?").run(dupId);
      this.db.prepare("DELETE FROM runs WHERE session_id = ? AND origin = 'discovered_cli'").run(dupId);
      this.db.prepare('DELETE FROM solo_sessions WHERE id = ?').run(dupId);
    }

    return { transcriptPath, branchName, diffStat, summary };
  }

  /**
   * Immediately binds a CLI's real `nativeId` to an active Rodeo `soloId` and absorbs
   * any racing `disc-*` entry that file-watchers may have inserted milliseconds earlier.
   */
  public linkSoloNativeId(soloId: string, provider: ProviderId, nativeId: string) {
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
          created_at, updated_at, last_used_at, agent_model, agent_effort
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          last_used_at = COALESCE(excluded.last_used_at, solo_sessions.last_used_at)`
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
        solo.settings?.model ?? null,
        solo.settings?.effort ?? null
      );
    this.indexSearch('solo', solo.id, solo.provider, solo.title, `${solo.summary} ${solo.cwd}`);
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
    const now = new Date().toISOString();
    this.db.prepare('UPDATE solo_sessions SET last_used_at = ? WHERE id = ?').run(now, id);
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

  updateMessageText(id: string, text: string, toolSummary?: string) {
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
    return full;
  }

  resolveApproval(id: string, status: 'approved' | 'denied') {
    this.db.prepare('UPDATE approvals SET status = ? WHERE id = ?').run(status, id);
  }

  // ---- PLAYBOOKS ----
  listPlaybooks(): Playbook[] {
    const rows = this.db.prepare('SELECT * FROM playbooks ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      tag: String(r.tag),
      description: String(r.description),
      defaultRepoPath: r.default_repo_path ? String(r.default_repo_path) : undefined,
      workspaceMode: (r.workspace_mode as Playbook['workspaceMode']) || 'in-place',
      autonomyMode: (r.autonomy_mode as Playbook['autonomyMode']) || 'autonomous',
      steps: JSON.parse(String(r.steps_json)),
      cronSchedule: r.cron_schedule ? String(r.cron_schedule) : undefined,
      lastRunAt: r.last_run_at ? String(r.last_run_at) : undefined,
      lastRunSummary: r.last_run_summary ? String(r.last_run_summary) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  getPlaybook(id: string): Playbook | undefined {
    return this.listPlaybooks().find((p) => p.id === id);
  }

  upsertPlaybook(pb: Playbook) {
    this.db
      .prepare(
        `INSERT INTO playbooks (
           id, title, tag, description, default_repo_path, workspace_mode, autonomy_mode,
           steps_json, cron_schedule, last_run_at, last_run_summary, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           tag = excluded.tag,
           description = excluded.description,
           default_repo_path = excluded.default_repo_path,
           workspace_mode = excluded.workspace_mode,
           autonomy_mode = excluded.autonomy_mode,
           steps_json = excluded.steps_json,
           cron_schedule = excluded.cron_schedule,
           last_run_at = excluded.last_run_at,
           last_run_summary = excluded.last_run_summary`
      )
      .run(
        pb.id,
        pb.title,
        pb.tag,
        pb.description,
        pb.defaultRepoPath ?? null,
        pb.workspaceMode || 'in-place',
        pb.autonomyMode || 'autonomous',
        JSON.stringify(pb.steps),
        pb.cronSchedule ?? null,
        pb.lastRunAt ?? null,
        pb.lastRunSummary ?? null,
        pb.createdAt
      );
    this.indexSearch('playbook', pb.id, 'playbook', pb.title, `${pb.description} ${pb.tag}`);
  }

  deletePlaybook(id: string) {
    this.db.prepare('DELETE FROM playbooks WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM search_fts WHERE entity_kind = ? AND entity_id = ?').run('playbook', id);
  }

  // ---- MONITORS ----
  listMonitors(): ActiveMonitor[] {
    const rows = this.db.prepare('SELECT * FROM monitors ORDER BY id ASC').all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      triggerType: r.trigger_type as ActiveMonitor['triggerType'],
      triggerConfig: String(r.trigger_config),
      checkCommand: r.check_command ? String(r.check_command) : undefined,
      targetRepo: String(r.target_repo),
      dispatchProvider: r.dispatch_provider as ActiveMonitor['dispatchProvider'],
      dispatchLabel: String(r.dispatch_label),
      playbookId: r.playbook_id ? String(r.playbook_id) : undefined,
      promptTemplate: String(r.prompt_template),
      enabled: Boolean(r.enabled),
      lastCheckedAt: r.last_checked_at ? String(r.last_checked_at) : undefined,
      lastStatus: String(r.last_status),
      triggerCount: Number(r.trigger_count),
    }));
  }

  getMonitor(id: string): ActiveMonitor | undefined {
    return this.listMonitors().find((m) => m.id === id);
  }

  upsertMonitor(m: ActiveMonitor) {
    this.db
      .prepare(
        `INSERT INTO monitors (
          id, title, trigger_type, trigger_config, check_command, target_repo,
          dispatch_provider, dispatch_label, playbook_id, prompt_template,
          enabled, last_checked_at, last_status, trigger_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          trigger_type = excluded.trigger_type,
          trigger_config = excluded.trigger_config,
          check_command = excluded.check_command,
          target_repo = excluded.target_repo,
          dispatch_provider = excluded.dispatch_provider,
          dispatch_label = excluded.dispatch_label,
          playbook_id = excluded.playbook_id,
          prompt_template = excluded.prompt_template,
          enabled = excluded.enabled,
          last_checked_at = excluded.last_checked_at,
          last_status = excluded.last_status,
          trigger_count = excluded.trigger_count`
      )
      .run(
        m.id,
        m.title,
        m.triggerType,
        m.triggerConfig,
        m.checkCommand ?? null,
        m.targetRepo,
        m.dispatchProvider,
        m.dispatchLabel,
        m.playbookId ?? null,
        m.promptTemplate,
        m.enabled ? 1 : 0,
        m.lastCheckedAt ?? null,
        m.lastStatus,
        m.triggerCount
      );
  }

  // ---- LEARNED RULES ----
  listRules(): LearnedRule[] {
    const rows = this.db
      .prepare("SELECT * FROM learned_rules WHERE status != 'dismissed' ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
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
    }));
  }

  getRule(id: string): LearnedRule | undefined {
    return this.listRules().find((r) => r.id === id);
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
    this.indexSearch('rule', r.id, 'rule', r.title, `${r.ruleContent} ${r.impact}`);
  }

  // ---- RECURSIVE SELF-IMPROVEMENT (RSI) LOOPS ----
  listRsiLoops(): RsiLoop[] {
    const rows = this.db.prepare('SELECT * FROM rsi_loops ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => {
      const title = String(r.title);
      const targetRepo = String(r.target_repo);
      const fallbackText = String(r.prompt_template || '');
      let blueprint: RsiBlueprint = {
        objective: fallbackText,
        groundTruthHarvest: '',
        traceForensics: '',
        mutationRules: '',
        fitnessGates: '',
        promotionGate: '',
      };
      if (r.blueprint_json) {
        try {
          blueprint = JSON.parse(String(r.blueprint_json));
        } catch {
          // keep fallback
        }
      }
      const promptTemplate = blueprint.groundTruthHarvest
        ? compileRsiBlueprint({ title, targetRepo }, blueprint)
        : fallbackText;
      return {
        id: String(r.id),
        title,
        tag: String(r.tag),
        description: String(r.description),
        provider: (r.provider as ProviderId) || 'claude',
        targetRepo,
        workspaceMode: (r.workspace_mode as RsiLoop['workspaceMode']) || 'worktree',
        blueprint,
        promptTemplate,
        runCount: Number(r.run_count || 0),
        lastRunAt: r.last_run_at ? String(r.last_run_at) : undefined,
        lastSessionId: r.last_session_id ? String(r.last_session_id) : undefined,
        createdAt: String(r.created_at),
      };
    });
  }

  getRsiLoop(id: string): RsiLoop | undefined {
    return this.listRsiLoops().find((l) => l.id === id);
  }

  upsertRsiLoop(loop: RsiLoop) {
    const compiled = compileRsiBlueprint({ title: loop.title, targetRepo: loop.targetRepo }, loop.blueprint);
    this.db
      .prepare(
        `INSERT INTO rsi_loops (
          id, title, tag, description, provider, target_repo, workspace_mode,
          blueprint_json, prompt_template, run_count, last_run_at, last_session_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          tag = excluded.tag,
          description = excluded.description,
          provider = excluded.provider,
          target_repo = excluded.target_repo,
          workspace_mode = excluded.workspace_mode,
          blueprint_json = excluded.blueprint_json,
          prompt_template = excluded.prompt_template,
          run_count = excluded.run_count,
          last_run_at = excluded.last_run_at,
          last_session_id = excluded.last_session_id`
      )
      .run(
        loop.id,
        loop.title,
        loop.tag,
        loop.description,
        loop.provider,
        loop.targetRepo,
        loop.workspaceMode,
        JSON.stringify(loop.blueprint),
        compiled,
        loop.runCount,
        loop.lastRunAt ?? null,
        loop.lastSessionId ?? null,
        loop.createdAt
      );
  }

  deleteRsiLoop(id: string) {
    this.db.prepare('DELETE FROM rsi_loops WHERE id = ?').run(id);
  }

  // ---- FULL TEXT SEARCH ----
  search(query: string): SearchHit[] {
    const cleaned = query
      .trim()
      .replace(/[^\w\s-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => `"${tok}"*`)
      .join(' ');
    if (!cleaned) return [];
    try {
      const rows = this.db
        .prepare(
          `SELECT entity_kind, entity_id, provider, title, snippet(search_fts, 4, '', '', '…', 14) as sub
           FROM search_fts
           WHERE search_fts MATCH ? AND entity_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1)
           LIMIT 25`
        )
        .all(cleaned) as Record<string, unknown>[];
      return rows.map((r) => ({
        kind: r.entity_kind as SearchHit['kind'],
        id: String(r.entity_id),
        title: String(r.title),
        subtitle: String(r.sub || ''),
        provider: ['claude', 'codex', 'agy'].includes(String(r.provider))
          ? (String(r.provider) as SearchHit['provider'])
          : undefined,
        matchCount: 1,
        matchedTurns: [],
      }));
    } catch {
      return [];
    }
  }

  // ============================================================================
  // RODEO V2: PROJECTS, GOALS, ROUTINES, RUNS, INBOX & SAVED CHECKS
  // ============================================================================

  private seedAndMigrateV2() {
    if (!this.db.prepare('SELECT 1 FROM projects LIMIT 1').get()) {
      this.upsertProject(workspaceProject(this.defaultRepoPath));
    }

    const projects = this.listProjects(false);
    // Convert user-defined improvement loops into goals and routines once.
    for (const loop of this.listRsiLoops()) {
      if (loop.id === 'rsi-system-quality') continue;
      const goalId = `goal-${loop.id.replace(/^rsi-/, '')}`;
      const routineId = `rt-${loop.id.replace(/^rsi-/, '')}`;
      const matchedProjectId = this.matchProjectForCwd(loop.targetRepo, projects);
      const { goal, routine } = convertRsiLoopToGoalAndRoutine(loop, matchedProjectId);
      if (!this.getGoal(goalId)) {
        this.upsertGoal(goal);
      }
      if (!this.getRoutine(routineId)) {
        this.upsertRoutine(routine);
      }
    }

    this.syncSessionsToRuns();
  }

  public matchProjectForCwd(cwd: string, cachedProjects?: Project[]): string {
    const clean = path.resolve(cwd || this.defaultRepoPath);
    const projects = cachedProjects || this.listProjects(false);

    // Exact or subdirectory prefix match (longest repo path wins)
    let bestId: string | undefined;
    let bestLen = 0;
    for (const p of projects) {
      for (const repo of p.repos) {
        const resRepo = path.resolve(repo);
        if (clean === resRepo || clean.startsWith(resRepo + path.sep) || clean.startsWith(resRepo + '-')) {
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

  public syncSessionsToRuns() {
    const projects = this.listProjects(false);
    const solos = this.listSolos(700);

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
            : s.origin === 'watchdog'
              ? 'routine_check'
              : s.origin === 'playbook'
                ? 'routine_manual'
                : 'quick_launch';
        const originLabel =
          s.origin === 'discovered'
            ? 'CLI Discovered · Auto-linked'
            : s.origin === 'watchdog'
              ? 'Routine Check'
              : 'Rodeo Launch';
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
    return rows.map((r) => {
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
        ciBranches: JSON.parse(String(r.ci_branches_json || '["main","*"]')),
        ciStatus: String(r.ci_status || 'Armed'),
        dataSources: JSON.parse(String(r.data_sources_json || '[]')),
        shipCommands: JSON.parse(String(r.ship_commands_json || '[]')),
        sessionCount: counts.get(id) || 0,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  getProject(id: string): Project | undefined {
    return this.listProjects(true).find((p) => p.id === id);
  }

  // Mark a new review pass in an existing session, so the queue shows when it started.
  touchWorkItemRun(runId: string) {
    this.db.prepare('UPDATE work_item_runs SET created_at = ? WHERE run_id = ?').run(new Date().toISOString(), runId);
  }

  workItemForRun(runId: string) {
    const row = this.db.prepare('SELECT item_key FROM work_item_runs WHERE run_id = ? LIMIT 1').get(runId) as { item_key: string } | undefined;
    return row?.item_key;
  }

  linkWorkItemRun(itemKey: string, runId: string) {
    this.db
      .prepare('INSERT INTO work_item_runs (item_key, run_id, created_at) VALUES (?, ?, ?)')
      .run(itemKey, runId, new Date().toISOString());
  }

  // All runs for each work item, newest first.
  workItemRuns() {
    const rows = this.db
      .prepare('SELECT item_key, run_id, created_at FROM work_item_runs ORDER BY created_at DESC')
      .all() as { item_key: string; run_id: string; created_at: string }[];
    const runs = new Map<string, { runId: string; startedAt: string }[]>();
    for (const r of rows) runs.set(r.item_key, [...(runs.get(r.item_key) ?? []), { runId: r.run_id, startedAt: r.created_at }]);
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
      .prepare('INSERT OR REPLACE INTO project_suggestion_dismissals (repo_path, dismissed_at) VALUES (?, ?)')
      .run(repoPath, new Date().toISOString());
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
          ci_branches_json, ci_status, data_sources_json, ship_commands_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          emblem = excluded.emblem,
          icon_json = COALESCE(excluded.icon_json, projects.icon_json),
          repos_json = excluded.repos_json,
          primary_repo = excluded.primary_repo,
          github_remote = excluded.github_remote,
          ci_branches_json = excluded.ci_branches_json,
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
        JSON.stringify(p.ciBranches),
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

  logGoalMeasurements(
    goalId: string,
    values: Measurement[],
    source: 'manual' | 'probe' | 'report' = 'manual'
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
  listRoutines(): Routine[] {
    const rows = this.db.prepare('SELECT * FROM routines ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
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
      checkIntervalMin:
        r.check_interval_min !== null && r.check_interval_min !== undefined
          ? Number(r.check_interval_min)
          : undefined,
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
    }));
  }

  getRoutine(id: string): Routine | undefined {
    return this.listRoutines().find((rt) => rt.id === id);
  }

  upsertRoutine(rt: Routine) {
    this.db
      .prepare(
        `INSERT INTO routines (
          id, project_id, goal_id, title, description, trigger_kind, event_type,
          cron_expr, catch_up_on_wake, check_command, check_interval_min,
          dedupe_cursor, last_scheduled_slot, shape, provider, workspace_mode,
          gate_mode, prompt_template, steps_json, blueprint_json, target_repo,
          enabled, run_count, last_run_at, last_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          check_interval_min = excluded.check_interval_min,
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
        rt.checkIntervalMin ?? null,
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
      costUsd: r.cost_usd !== null && r.cost_usd !== undefined ? Number(r.cost_usd) : undefined,
      prUrl: r.pr_url ? String(r.pr_url) : undefined,
      externalEventId: r.external_event_id ? String(r.external_event_id) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listRuns(limit = 160): RunRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM runs WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM solo_sessions WHERE internal_subrun=1) ORDER BY updated_at DESC LIMIT ?'
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateRun(r));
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
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ? OR session_id = ?').get(id, id) as
      Record<string, unknown> | undefined;
    return r ? this.hydrateRun(r) : undefined;
  }

  upsertRun(run: RunRecord) {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, project_id, goal_id, routine_id, session_id, session_kind, provider,
          origin, origin_label, title, instruction, status, repo_path, worktree_path,
          branch_name, diff_stat, outcome_summary, measured_value, cost_usd, pr_url,
          external_event_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          cost_usd = COALESCE(excluded.cost_usd, runs.cost_usd),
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
        run.costUsd ?? null,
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
      repoPath: r.repo_path ? String(r.repo_path) : undefined,
      status: r.status as InboxItem['status'],
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
    };
  }

  listOpenInbox(): InboxItem[] {
    const rows = this.db
      .prepare("SELECT * FROM inbox_items WHERE status = 'open' ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateInbox(r));
  }

  getInboxItem(id: string): InboxItem | undefined {
    const r = this.db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    return r ? this.hydrateInbox(r) : undefined;
  }

  createInboxItem(item: Omit<InboxItem, 'id' | 'status' | 'createdAt'> & { id?: string }): InboxItem {
    if (item.runId) {
      this.db
        .prepare("UPDATE inbox_items SET status = 'dismissed' WHERE run_id = ? AND status = 'open'")
        .run(item.runId);
    }
    const full: InboxItem = {
      ...item,
      id: item.id || `inb-${crypto.randomUUID().slice(0, 8)}`,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO inbox_items (
          id, project_id, goal_id, routine_id, run_id, session_id, kind,
          category_label, title, summary, primary_action, primary_label,
          measured_value, repo_path, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        full.createdAt
      );
    return full;
  }

  resolveInboxItem(id: string, status: 'resolved' | 'dismissed' = 'resolved') {
    this.db
      .prepare('UPDATE inbox_items SET status = ?, resolved_at = ? WHERE id = ?')
      .run(status, new Date().toISOString(), id);
  }

  // ---- SAVED CHECKS ----
  listSavedChecks(): SavedCheckSeries[] {
    const seriesRows = this.db
      .prepare('SELECT * FROM saved_check_series ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return seriesRows.map((s) => {
      const id = String(s.id);
      const entryRows = this.db
        .prepare('SELECT * FROM saved_check_entries WHERE series_id = ? ORDER BY created_at DESC LIMIT 15')
        .all(id) as Record<string, unknown>[];
      const entries: SavedCheckEntry[] = entryRows.map((e) => ({
        id: String(e.id),
        seriesId: id,
        report: e.report_json ? JSON.parse(String(e.report_json)) : undefined,
        runId: e.run_id ? String(e.run_id) : undefined,
        summary: String(e.summary),
        measuredValue: e.measured_value ? String(e.measured_value) : undefined,
        status: (e.status as SavedCheckEntry['status']) || 'ok',
        rawOutput: e.raw_output ? String(e.raw_output) : undefined,
        createdAt: String(e.created_at),
      }));
      return {
        id,
        projectId: String(s.project_id),
        routineId: s.routine_id ? String(s.routine_id) : undefined,
        title: String(s.title),
        command: s.command ? String(s.command) : undefined,
        targetRepo: s.target_repo ? String(s.target_repo) : undefined,
        reportView: (s.report_view as SavedCheckSeries['reportView']) ?? undefined,
        reportPeriod:
          s.report_period === 'last7Days' || s.report_period === 'previousWeek' ? s.report_period : undefined,
        reportSources: s.report_sources ? JSON.parse(String(s.report_sources)) : undefined,
        trendSummary: String(s.trend_summary || ''),
        lastRunAt: s.last_run_at ? String(s.last_run_at) : undefined,
        entries,
      };
    });
  }

  deleteSavedCheck(id: string) {
    const series = this.listSavedChecks().find((s) => s.id === id);
    if (series) this.versions.archive({ kind: 'check', id }, series);
    this.db.prepare('DELETE FROM saved_check_series WHERE id = ?').run(id);
  }

  upsertSavedCheckSeries(s: Omit<SavedCheckSeries, 'entries'> & { entries?: SavedCheckEntry[] }) {
    this.db
      .prepare(
        `INSERT INTO saved_check_series (
          id, project_id, routine_id, title, command, trend_summary, last_run_at, created_at, report_sources, target_repo, report_period, report_view
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          command = excluded.command,
          routine_id = excluded.routine_id,
          report_sources = excluded.report_sources,
          report_period = excluded.report_period,
          report_view = excluded.report_view,
          target_repo = excluded.target_repo,
          trend_summary = excluded.trend_summary,
          last_run_at = COALESCE(excluded.last_run_at, saved_check_series.last_run_at)`
      )
      .run(
        s.id,
        s.projectId,
        s.routineId ?? null,
        s.title,
        s.command ?? null,
        s.trendSummary,
        s.lastRunAt ?? null,
        new Date().toISOString(),
        s.reportSources ? JSON.stringify(s.reportSources) : null,
        s.targetRepo ?? null,
        s.reportPeriod ?? null,
        s.reportView ?? null
      );
  }

  appendSavedCheckEntry(entry: SavedCheckEntry) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO saved_check_entries (
          id, series_id, run_id, summary, measured_value, status, raw_output, created_at, report_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.seriesId,
        entry.runId ?? null,
        entry.summary,
        entry.measuredValue ?? null,
        entry.status,
        entry.rawOutput ?? null,
        entry.createdAt,
        entry.report ? JSON.stringify(entry.report) : null
      );
    this.db
      .prepare('UPDATE saved_check_series SET last_run_at = ?, trend_summary = ? WHERE id = ?')
      .run(entry.createdAt, entry.summary.slice(0, 120), entry.seriesId);
  }
}
