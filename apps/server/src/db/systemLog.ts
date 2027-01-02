import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { SystemLogEntry } from '@rodeo/protocol';

// Record lifecycle metadata only. Never copy prompts, command output, exceptions or request bodies.
export class SystemLog {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        source TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL,
        project_id TEXT, duration_ms INTEGER
      );
      CREATE TRIGGER IF NOT EXISTS trim_system_log AFTER INSERT ON system_log BEGIN
        DELETE FROM system_log WHERE id <= NEW.id - 500;
      END;
      -- Earlier Live builds appended exception text to these warnings.
      UPDATE system_log SET message = 'Live lookup failed'
        WHERE source = 'Server' AND level = 'warning' AND message GLOB 'Live lookup failed · *';
      CREATE TRIGGER IF NOT EXISTS log_run_started AFTER INSERT ON runs BEGIN
        INSERT INTO system_log(source,level,message,project_id)
        VALUES('Runs', CASE WHEN NEW.status='error' THEN 'error' ELSE 'info' END,
          NEW.provider || CASE WHEN NEW.origin='discovered_cli' THEN ' session discovered' ELSE ' run created' END || ' · ' || NEW.status, NEW.project_id);
      END;
      CREATE TRIGGER IF NOT EXISTS log_run_status AFTER UPDATE OF status ON runs
      WHEN OLD.status != NEW.status BEGIN
        INSERT INTO system_log(source,level,message,project_id)
        VALUES('Runs', CASE WHEN NEW.status='error' THEN 'error' WHEN NEW.status='awaiting_approval' THEN 'warning' ELSE 'info' END,
          NEW.provider || ' · ' || OLD.status || ' → ' || NEW.status, NEW.project_id);
      END;
    `);
  }

  record(
    source: SystemLogEntry['source'],
    message: string,
    level: SystemLogEntry['level'] = 'info',
    projectId?: string,
    durationMs?: number
  ) {
    this.db
      .prepare(
        'INSERT INTO system_log(source,message,level,project_id,duration_ms) VALUES(?,?,?,?,?)'
      )
      .run(
        source,
        message,
        level,
        projectId ?? null,
        durationMs === undefined ? null : Math.round(durationMs)
      );
  }
  recent(after = 0) {
    return this.db
      .prepare(
        `SELECT id,created_at AS createdAt,source,level,message,
      project_id AS projectId,duration_ms AS durationMs FROM system_log WHERE id > ? ORDER BY id DESC LIMIT 500`
      )
      .all(after) as unknown as SystemLogEntry[];
  }
}

export function registerSystemLog(app: FastifyInstance, log: SystemLog) {
  app.get<{ Querystring: { after?: string } }>('/api/system/logs', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const after = Number(req.query.after);
    return log.recent(Number.isSafeInteger(after) && after > 0 ? after : 0);
  });
  app.addHook('onResponse', async (req, reply) => {
    const path = req.routeOptions.url;
    if (!path?.startsWith('/api/') || path === '/api/system/logs' || req.method === 'OPTIONS')
      return;
    const failed = reply.statusCode >= 400;
    if(path==='/api/upgrades/preview' && req.headers.accept==='application/x-ndjson' && !failed)return;
    const action: Record<string, string> = {
      '/api/upgrades/preview': 'Upgrade preview',
      '/api/upgrades/apply': 'Apply upgrade',
      '/api/definitions/draft': 'Definition draft',
      '/api/routines/run': 'Run all routines',
      '/api/discovery/rescan': 'Rescan sessions',
      '/api/ship/commit-push': 'Commit and push',
      '/api/ship/command': 'Ship command',
    };
    if (!failed && !action[path]) return;
    const source = path.startsWith('/api/upgrades/')
      ? 'Upgrades'
      : path === '/api/routines/run'
        ? 'Scheduler'
        : 'Server';
    const result = failed ? 'failed · HTTP ' + reply.statusCode : 'completed';
    log.record(
      source,
      (action[path] ?? req.method + ' ' + path) + ' ' + result,
      failed ? 'error' : 'info',
      undefined,
      reply.elapsedTime
    );
  });
}
