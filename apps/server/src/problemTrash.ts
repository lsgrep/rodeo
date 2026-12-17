import type { FastifyInstance } from 'fastify';
import type { TrashedProblem } from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import { fail } from './db/systemVersions.js';

type Collection = TrashedProblem['collection'];
type Request = { Params: { id: string }; Querystring: { revision?: string } };

export function registerProblemTrash(
  app: FastifyInstance,
  db: RodeoDb,
  busy: (collection: Collection, id: string) => boolean,
  notify: () => void,
  cleanupWorktree?: (item: {
    workspace?: { worktreePath: string; repoPath: string; branchName?: string };
  }) => void
) {
  const sql = db.db;
  sql.exec(`CREATE TABLE IF NOT EXISTS problem_trash (
    id TEXT PRIMARY KEY, collection TEXT NOT NULL, deleted_at TEXT NOT NULL, body TEXT NOT NULL
  )`);

  // Move the entire record atomically. Active lists, agent context and handoffs
  // only query the original tables. Neither operation touches runs or worktrees.
  function move(collection: Collection, id: string, revision: string | undefined, restore: boolean) {
    if (!revision || !/^[1-9]\d*$/.test(revision)) fail('A current revision is required.');
    if (busy(collection, id)) fail('Wait for the active step to finish before deleting.', 409);
    const at = new Date().toISOString();
    sql.exec('BEGIN IMMEDIATE');
    try {
      const row = restore
        ? sql.prepare('SELECT body FROM problem_trash WHERE id=? AND collection=?').get(id, collection)
        : sql.prepare(`SELECT body FROM ${collection} WHERE id=?`).get(id);
      if (!row) fail('Problem not found.', 404);
      const item = JSON.parse(String(row.body));
      if (item.revision !== Number(revision)) fail('This problem changed. Refresh and try again.', 409);
      if (!restore && collection === 'problems') {
        const last = item.attempts.at(-1);
        const status = last && db.getSolo(last.sessionId, false)?.status;
        if (['running', 'collaborating', 'awaiting_approval'].includes(status))
          fail('Finish or stop the linked run before deleting this plan.', 409);
      }
      item.revision++;
      if (restore) {
        sql
          .prepare(`INSERT INTO ${collection} (id,updated,body) VALUES (?,?,?)`)
          .run(id, at, JSON.stringify(item));
        sql.prepare('DELETE FROM problem_trash WHERE id=?').run(id);
      } else {
        sql
          .prepare('INSERT INTO problem_trash (id,collection,deleted_at,body) VALUES (?,?,?,?)')
          .run(id, collection, at, JSON.stringify(item));
        sql.prepare(`DELETE FROM ${collection} WHERE id=?`).run(id);
      }
      sql.exec('COMMIT');
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
    notify();
    return { ok: true };
  }

  for (const collection of ['investigations', 'problems'] as const) {
    app.delete<Request>(`/api/${collection}/:id`, async (req) =>
      move(collection, req.params.id, req.query.revision, false)
    );
    app.post<Request>(`/api/${collection}/:id/restore`, async (req) =>
      move(collection, req.params.id, req.query.revision, true)
    );
  }
  app.delete<{ Params: { id: string } }>('/api/problem-trash/:id', async (req) => {
    const row = sql
      .prepare('SELECT collection, body FROM problem_trash WHERE id=?')
      .get(req.params.id);
    if (!row) fail('Trashed item not found.', 404);
    const item = JSON.parse(String(row.body));
    sql.prepare('DELETE FROM problem_trash WHERE id=?').run(req.params.id);
    if (row.collection === 'problems') cleanupWorktree?.(item);
    notify();
    return { ok: true };
  });
  app.delete('/api/problem-trash', async () => {
    const rows = sql.prepare("SELECT body FROM problem_trash WHERE collection='problems'").all();
    sql.prepare('DELETE FROM problem_trash').run();
    for (const r of rows) cleanupWorktree?.(JSON.parse(String(r.body)));
    notify();
    return { ok: true };
  });
  return () =>
    sql
      .prepare(
        `SELECT id, collection, deleted_at AS deletedAt,
    json_extract(body,'$.projectId') AS projectId, json_extract(body,'$.title') AS title,
    json_extract(body,'$.revision') AS revision FROM problem_trash ORDER BY deleted_at DESC`
      )
      .all() as unknown as TrashedProblem[];
}
