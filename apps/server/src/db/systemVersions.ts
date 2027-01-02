import { initialAgents, initialMrReview, type AgentDefaults, type MrReviewSettings } from '@rodeo/protocol';
import { agentSchema } from '../services/agentDefaults.js';
import { mrReviewSchema } from '../services/mrReview.js';
import { routineChoices } from '../services/routineChoices.js';
import { isDeepStrictEqual } from 'node:util';
import type {
  DefinitionChange,
  DefinitionKind,
  DefinitionRef,
  Goal,
  LearnedRule,
  Project,
  Routine,
  SystemVersion,
} from '@rodeo/protocol';
import type { RodeoDb } from './database.js';

export interface Records {
  agent: AgentDefaults & { id: string };
  mr_review: MrReviewSettings & { id: string };
  project: Project;
  goal: Goal;
  routine: Routine;
  rule: LearnedRule;
}

// Only definition fields participate in a diff or overwrite a live record on restore.
const fields = {
  agent: ['provider', 'claude', 'codex', 'agy'],
  mr_review: ['provider', 'checks', 'replyFormat'],
  project: [
    'name',
    'emblem',
    'repos',
    'primaryRepo',
    'githubRemote',
    'dataSources',
    'shipCommands',
  ],
  goal: [
    'title',
    'projectId',
    'brief',
    'metricLabel',
    'additionalMetrics',
    'baselineValue',
    'targetValue',
    'direction',
    'metricProbeCommand',
    'checklist',
    'links',
    'status',
    'routineId',
  ],
  routine: [
    'title',
    'projectId',
    'goalId',
    'description',
    'triggerKind',
    'eventType',
    'cronExpr',
    'catchUpOnWake',
    'checkCommand',
    'reportSources',
    'reportPeriod',
    'reportView',
    'onFail',
    'shape',
    'provider',
    'workspaceMode',
    'gateMode',
    'promptTemplate',
    'steps',
    'blueprint',
    'targetRepo',
    'enabled',
  ],
  rule: ['title', 'ruleContent', 'impact', 'targets', 'targetRepo'],
} as const satisfies { [K in DefinitionKind]: readonly (keyof Records[K])[] };

export type Definition = DefinitionRef & { values: Record<string, unknown> };
export type Config = Map<string, Definition>;
export const keyOf = (ref: DefinitionRef) => ref.kind + ':' + ref.id;
export const labelOf = (entry: Definition) =>
  entry.kind === 'agent'
    ? 'Agent defaults'
    : entry.kind === 'mr_review'
      ? 'Merge request review'
      : String(entry.values.name ?? entry.values.title);

// An old version can hold definitions that Rodeo no longer has.
const known = ({ kind, values }: Definition) =>
  kind in fields && (kind !== 'routine' || routineChoices.safeParse(values).success);

export function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function differences(before: Config, after: Config): DefinitionChange[] {
  const result: DefinitionChange[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key);
    const b = after.get(key);
    const entry = (b ?? a)!;
    const changes = fields[entry.kind]
      .filter((name) => !isDeepStrictEqual(a?.values[name], b?.values[name]))
      .map((name) => ({ name, before: a?.values[name], after: b?.values[name] }));
    if (changes.length)
      result.push({
        kind: entry.kind,
        id: entry.id,
        label: labelOf(entry),
        action: !a ? 'added' : !b ? 'removed' : 'changed',
        fields: changes,
      });
  }
  return result;
}

export class SystemVersions {
  constructor(private db: RodeoDb) {
    db.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_defaults (
        id INTEGER PRIMARY KEY CHECK (id=1), settings TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mr_review_settings (
        id INTEGER PRIMARY KEY CHECK (id=1), settings TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS system_versions (
        version INTEGER PRIMARY KEY AUTOINCREMENT,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        changes TEXT NOT NULL,
        config TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS definition_archive (
        key TEXT PRIMARY KEY, record TEXT NOT NULL
      );
    `);
    const config = this.read();
    if (!this.current()) this.insert('Initial configuration', config, []);
    else {
      const changes = differences(this.at(this.current()), config);
      if (changes.length) this.insert('Configuration changes detected at startup', config, changes);
    }
  }

  current(): number {
    return (
      (this.db.db.prepare('SELECT MAX(version) AS n FROM system_versions').get()?.n as number) || 0
    );
  }

  agents(): AgentDefaults {
    const row = this.db.db.prepare('SELECT settings FROM agent_defaults WHERE id=1').get();
    return row
      ? agentSchema.parse(JSON.parse(String(row.settings)))
      : structuredClone(initialAgents);
  }

  writeAgents(settings: AgentDefaults) {
    this.db.db
      .prepare('INSERT OR REPLACE INTO agent_defaults(id,settings) VALUES(1,?)')
      .run(JSON.stringify(agentSchema.parse(settings)));
  }

  mrReview(): MrReviewSettings {
    const row = this.db.db.prepare('SELECT settings FROM mr_review_settings WHERE id=1').get();
    return row
      ? mrReviewSchema.parse(JSON.parse(String(row.settings)))
      : structuredClone(initialMrReview);
  }

  writeMrReview(settings: MrReviewSettings) {
    this.db.db
      .prepare('INSERT OR REPLACE INTO mr_review_settings(id,settings) VALUES(1,?)')
      .run(JSON.stringify(mrReviewSchema.parse(settings)));
  }

  read(): Config {
    const config: Config = new Map();
    const add = <K extends DefinitionKind>(kind: K, rows: Records[K][]) => {
      for (const row of rows) {
        const values: Record<string, unknown> = {};
        for (const name of fields[kind]) {
          const value = row[name as keyof Records[K]];
          if (value !== undefined) values[name] = value;
        }
        const entry = { kind, id: row.id, values };
        config.set(keyOf(entry), entry);
      }
    };
    add('agent', [{ id: 'defaults', ...this.agents() }]);
    add('mr_review', [{ id: 'defaults', ...this.mrReview() }]);
    add('project', this.db.listProjects(false));
    add('goal', this.db.listGoals());
    add('routine', this.db.listRoutines());
    add('rule', this.db.listRules());
    return config;
  }

  at(version: number): Config {
    const row = this.db.db
      .prepare('SELECT config FROM system_versions WHERE version = ?')
      .get(version);
    if (!row) fail('Version not found.', 404);
    const entries: [string, Definition][] = JSON.parse(String(row.config));
    const config: Config = new Map(entries.filter(([, entry]) => known(entry)));
    // Versions saved before the agent picker used Claude with the CLI's own model.
    if (!config.has('agent:defaults'))
      config.set('agent:defaults', {
        kind: 'agent',
        id: 'defaults',
        values: structuredClone(initialAgents),
      });
    if (!config.has('mr_review:defaults'))
      config.set('mr_review:defaults', {
        kind: 'mr_review',
        id: 'defaults',
        values: structuredClone(initialMrReview) as unknown as Record<string, unknown>,
      });
    return config;
  }

  history(): SystemVersion[] {
    const rows = this.db.db
      .prepare(
        'SELECT version, summary, created_at, changes FROM system_versions ORDER BY version DESC'
      )
      .all();
    return rows.map((row) => {
      const changes: DefinitionChange[] = JSON.parse(String(row.changes));
      return {
        version: Number(row.version),
        createdAt: String(row.created_at),
        summary: String(row.summary),
        changes: changes.filter((change) => change.kind in fields),
      };
    });
  }

  private insert(summary: string, config: Config, changes: DefinitionChange[]) {
    this.db.db
      .prepare('INSERT INTO system_versions(summary,created_at,changes,config) VALUES(?,?,?,?)')
      .run(summary, new Date().toISOString(), JSON.stringify(changes), JSON.stringify([...config]));
    this.db.activity.record(
      'Upgrades',
      'Saved configuration v' +
        this.current() +
        ' · ' +
        changes.length +
        (changes.length === 1 ? ' change' : ' changes')
    );
  }

  // Synchronous SQLite transaction. Model calls and filesystem actions stay outside it.
  commit<T>(summary: string, write: () => T, expected?: number): T {
    this.db.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.current();
      if (expected !== undefined && expected !== current)
        fail('Configuration changed. Preview again.', 409);
      const before = this.at(current);
      const result = write();
      const after = this.read();
      const changes = differences(before, after);
      if (changes.length) this.insert(summary, after, changes);
      this.db.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }
  }

  archive(ref: DefinitionRef, record: Records[DefinitionKind]) {
    this.db.db
      .prepare('INSERT OR REPLACE INTO definition_archive(key,record) VALUES(?,?)')
      .run(keyOf(ref), JSON.stringify(record));
  }

  // Counters and ledgers survive a removal followed by a restore.
  merge<K extends DefinitionKind>(kind: K, entry: Definition, live?: Records[K]): Records[K] {
    const archived =
      !live &&
      this.db.db.prepare('SELECT record FROM definition_archive WHERE key = ?').get(keyOf(entry));
    let row: Records[K] = live ?? (archived && JSON.parse(String(archived.record)));
    if (!row) {
      const now = new Date().toISOString();
      if (kind === 'routine') {
        const ready = (entry.values.enabled ?? true) || entry.values.triggerKind === 'manual';
        row = {
          id: entry.id,
          runCount: 0,
          lastStatus: ready ? 'Ready' : 'Paused',
          createdAt: now,
          updatedAt: now,
        } as unknown as Records[K];
      } else if (kind === 'goal') {
        const baseVal = String(entry.values.baselineValue ?? '');
        row = {
          id: entry.id,
          currentValue: baseVal,
          progressPct: 0,
          trendPoints: [],
          ledger: [],
          createdAt: now,
          updatedAt: now,
        } as unknown as Records[K];
      } else if (kind === 'rule') {
        row = {
          id: entry.id,
          source: 'Authored in System Upgrades',
          status: 'proposed',
          createdAt: now,
        } as unknown as Records[K];
      }
    }
    if (!row) fail('The original record is unavailable. Refresh history.', 409);
    const result = { ...row };
    for (const field of fields[kind]) {
      Reflect.set(result, field, entry.values[field]);
    }
    return result;
  }
}
