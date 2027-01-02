import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { fileLink, type SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { meshSockets } from '../runtime/access.js';
import { fileScope, openPreviewFile, PreviewError, readFilePreview } from './filePreview.js';
import { sendPreviewMedia } from './fileMedia.js';

type Scope = ReturnType<typeof fileScope>;
type File = ReturnType<typeof readFilePreview>;
type Ref = { id: string; target: string };
type Source = { id: string; taskId?: string };
type Params = Source & { fileId: string };
type Selector = { key?: string; path?: string; parentId?: string };
type Context = {
  transcript?: (solo: SoloSession) => { text: string }[];
  changedFiles?: (root: string) => string[];
};

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const complete = (file: File) => !file.isDirectory && !file.binary && !file.truncated;
const missing = () => new PreviewError(404, 'File reference not found in this workspace.');

function* links(text: string, base?: string) {
  if (!text.includes('[')) return;
  const nodes = [...fromMarkdown(text.slice(-262144)).children].reverse();
  const definitions = new Map<string, string>();
  const referenced = new Set<string>();
  while (nodes.length) {
    const node = nodes.pop()!;
    if ('children' in node) nodes.push(...[...node.children].reverse());
    if (node.type === 'linkReference' || node.type === 'imageReference') referenced.add(node.identifier);
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if (node.type === 'link' || node.type === 'image') {
      const link = fileLink(node.url, base);
      if (link) yield link.path;
    }
  }
  for (const id of referenced) {
    const link = fileLink(definitions.get(id) || '', base);
    if (link) yield link.path;
  }
}

function* recordedPaths(db: RodeoDb, scope: Scope, context: Context) {
  const { task, run, sessionId } = scope;
  const card = task?.approachCard;
  yield* card?.filesChanged ?? [];
  for (const text of [task?.resultExcerpt, card?.summary, card?.mechanism, card?.tradeoffs,
    task?.judgment?.comparisonSummary, task?.judgment?.headline, task?.judgment?.rationale,
    run?.outcomeSummary, run?.instruction]) {
    if (text) yield* links(text);
  }
  if (sessionId) {
    // A search result can land in an older turn, outside the normal UI window.
    const messages = db.db.prepare(`SELECT text FROM messages WHERE target_id=? AND instr(text, '[')>0
      ORDER BY rowid DESC`).iterate(sessionId);
    for (const m of messages) yield* links(String(m.text));
    const solo = db.getSolo(sessionId, false);
    if (solo && context.transcript) {
      for (const m of context.transcript(solo).reverse()) yield* links(m.text);
    }
  }
  if (task?.worktreePath && context.changedFiles) yield* context.changedFiles(task.worktreePath);
}

function refById(db: RodeoDb, scope: Scope, id: string): Ref {
  const row = db.db.prepare('SELECT id, target FROM preview_files WHERE owner=? AND task_id=? AND id=?')
    .get(scope.owner, scope.taskId, id);
  if (!row) throw missing();
  return row as Ref;
}

function existing(db: RodeoDb, scope: Scope, lookup: string) {
  return db.db.prepare('SELECT id, target FROM preview_files WHERE owner=? AND task_id=? AND lookup=?')
    .get(scope.owner, scope.taskId, lookup) as Ref | undefined;
}

function read(db: RodeoDb, scope: Scope, target: string) {
  return readFilePreview(db, scope.roots(target), target, !!scope.task);
}

function remember(db: RodeoDb, scope: Scope, lookup: string, path: string, file: File) {
  const ref = { id: randomUUID(), target: file.absolutePath || path };
  db.db.prepare('INSERT INTO preview_files(id, owner, task_id, lookup, target) VALUES(?,?,?,?,?)')
    .run(ref.id, scope.owner, scope.taskId, lookup, ref.target);
  return ref;
}

// A digest is a selector, never a permission. Remote clients can select a recorded
// link, a changed file or a child of an already approved document, never a raw path.
function resolve(db: RodeoDb, scope: Scope, context: Context, remote: boolean, body: Selector) {
  const local = !remote && typeof body?.path === 'string';
  const key = local ? digest(body.path!) : body?.key;
  if (!key || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || (remote && body.path !== undefined)) {
    throw new PreviewError(400, 'Invalid file reference.');
  }
  if (body.parentId !== undefined && typeof body.parentId !== 'string') throw missing();
  const parent = body.parentId ? refById(db, scope, body.parentId) : undefined;
  const lookup = parent ? parent.id + '/' + key : key;
  const cached = existing(db, scope, lookup);
  if (cached) return cached.id;
  let requested: string | undefined;
  if (parent) {
    const file = read(db, scope, parent.target);
    if (file.isDirectory) {
      const entry = file.entries?.find(entry => digest(entry) === key);
      if (entry) requested = path.join(file.absolutePath!, path.basename(entry));
    } else if (/\.(md|mdx|markdown)$/i.test(file.path)) {
      if (digest(file.path) === key) return parent.id;
      for (const link of links(file.content, file.path)) {
        if (digest(link) === key) {
          // Bind relative links to this document's checkout, even in a multi-repo project.
          requested = link.startsWith('/') || link.startsWith('~/') ? link
            : file.absolutePath!.slice(0, -file.path.length) + link;
          break;
        }
      }
    }
  } else if (local) {
    requested = body.path;
  } else {
    for (const candidate of recordedPaths(db, scope, context)) {
      if (digest(candidate) === key) { requested = candidate; break; }
    }
  }
  if (!requested || requested.length > 4096) throw missing();
  return remember(db, scope, lookup, requested, read(db, scope, requested)).id;
}

function save(db: RodeoDb, ref: Ref, file: File) {
  if (!complete(file)) throw new PreviewError(400, 'Only complete text files can be saved.');
  const version = digest(file.content);
  const prior = db.db.prepare(`SELECT id, version FROM file_snapshots WHERE file_id=?
    ORDER BY saved_at DESC, rowid DESC LIMIT 1`).get(ref.id);
  if (prior?.version === version) return prior.id as string;
  const id = randomUUID();
  const now = Date.now();
  db.db.prepare('INSERT INTO file_snapshots(id, file_id, path, content, version, saved_at) VALUES(?,?,?,?,?,?)')
    .run(id, ref.id, file.path, file.content, version, now);
  // Keep the eight most recent versions and any older version still being shared.
  db.db.prepare(`DELETE FROM file_snapshots WHERE file_id=? AND id NOT IN
    (SELECT id FROM file_snapshots WHERE file_id=? ORDER BY saved_at DESC, rowid DESC LIMIT 8)
    AND NOT EXISTS (SELECT 1 FROM snapshot_grants WHERE snapshot_id=file_snapshots.id AND expires>?)`)
    .run(ref.id, ref.id, now);
  return id;
}

// Snapshotting is best effort. A stale link or full disk must not fail the agent run.
export function captureOutputs(db: RodeoDb, source: Source, answer: string, outputs: string[] = []) {
  try {
    const scope = fileScope(db, source);
    const paths = new Set([...links(answer), ...outputs]);
    for (const path of Array.from(paths).slice(0, 10)) {
      try {
        const lookup = digest(path);
        const ref = existing(db, scope, lookup);
        const file = read(db, scope, ref?.target ?? path);
        if (complete(file)) save(db, ref ?? remember(db, scope, lookup, path, file), file);
      } catch (err) {
        if (!(err instanceof PreviewError)) throw err;
      }
    }
  } catch (err) {
    if (err instanceof PreviewError) return;
    console.warn('Could not save file previews for this run.');
  }
}

export function registerFileRoutes(app: FastifyInstance, db: RodeoDb, context: Context = {}) {
  for (const base of ['/api/sessions/:id/files', '/api/pipelines/:id/tasks/:taskId/files']) {
    app.post<{ Params: Source; Body: Selector }>(base + '/resolve', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      return { id: resolve(db, fileScope(db, req.params), context, meshSockets.has(req.raw.socket), req.body) };
    });

    app.get<{ Params: Params; Querystring: { snapshot?: string } }>(base + '/:fileId/preview', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const scope = fileScope(db, req.params);
      const ref = refById(db, scope, req.params.fileId);
      const snapshots = db.db.prepare(`SELECT id, saved_at AS savedAt FROM file_snapshots
        WHERE file_id=? ORDER BY saved_at DESC, rowid DESC`).all(ref.id);
      const meta = { id: ref.id, snapshots, canManage: true };
      let snapshot = req.query.snapshot;
      if (snapshot !== undefined && typeof snapshot !== 'string') throw missing();
      if (!snapshot || snapshot === 'live') {
        try {
          const { absolutePath, ...file } = read(db, scope, ref.target);
          return { ...meta, ...file, version: complete(file) ? digest(file.content) : undefined };
        } catch (err) {
          if (snapshot || !(err instanceof PreviewError) || !snapshots.length) throw err;
          snapshot = String(snapshots[0].id);
        }
      }
      const saved = db.db.prepare('SELECT path, content FROM file_snapshots WHERE file_id=? AND id=?')
        .get(ref.id, snapshot);
      if (!saved) throw missing();
      const grants = db.db.prepare(`SELECT id, recipient, expires FROM snapshot_grants
        WHERE snapshot_id=? AND expires>? ORDER BY expires DESC`).all(snapshot, Date.now());
      return { ...meta, ...saved, snapshot, grants, truncated: false };
    });

    app.route<{ Params: Params }>({
      method: ['GET', 'HEAD'],
      url: base + '/:fileId/media',
      handler(req, reply) {
        reply.header('Cache-Control', 'no-store');
        const scope = fileScope(db, req.params);
        const { target } = refById(db, scope, req.params.fileId);
        return sendPreviewMedia(reply, openPreviewFile(db, scope.roots(target), target));
      },
    });

    app.post<{ Params: Params; Body: { version: string } }>(base + '/:fileId/snapshots', async req => {
      const scope = fileScope(db, req.params);
      const ref = refById(db, scope, req.params.fileId);
      const file = read(db, scope, ref.target);
      if (req.body?.version !== digest(file.content)) {
        throw new PreviewError(409, 'This file changed. Reload it before saving a snapshot.');
      }
      return { id: save(db, ref, file) };
    });

    app.delete<{ Params: Params & { snapshot: string } }>(base + '/:fileId/snapshots/:snapshot', async req => {
      const ref = refById(db, fileScope(db, req.params), req.params.fileId);
      db.db.prepare('DELETE FROM file_snapshots WHERE id=? AND file_id=?').run(req.params.snapshot, ref.id);
      return { ok: true };
    });
  }
}
