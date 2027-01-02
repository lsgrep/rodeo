import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { meshSockets } from '../runtime/access.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { RodeoDb } from '../db/database.js';
import { previewMediaType } from './fileMedia.js';
import { workspaceRoot } from './workspaceAccess.js';

const maxBytes = 256 * 1024;
const maxLines = 10_000;
const privatePart = /^(?:\.(?:env(?:\..*)?|git|ssh|rodeo|aws|gnupg|npmrc|netrc|pypirc|docker)|id_(?:rsa|ecdsa|ed25519)|auth\.json|.*\.(?:pem|p12|pfx|key))$/i;
const isPrivate = (file: string) => file.split(path.sep).some(part => privatePart.test(part));
const outside = (relative: string) =>
  relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);

function previewText(bytes: Buffer, truncated: boolean) {
  if (!bytes.includes(0)) {
    try {
      // A byte cap may fall in the middle of a UTF-8 character. Also bound the number
      // of lines the browser will have to mount for a file full of short lines.
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
      const lines = content.split(/\r\n?|\n/, maxLines + 1);
      if (lines.length > maxLines) {
        return { content: lines.slice(0, maxLines).join('\n'), truncated: true };
      }
      return { content, truncated };
    } catch { /* Invalid UTF-8 is not a text preview. */ }
  }
  return { binary: true, content: '', truncated: false };
}

export class PreviewError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

// Resolve within the server's recorded workspaces, never a root supplied by the link.
// The caller owns the checked descriptor. Never reopen a path after validating it.
export function openPreviewFile(
  db: RodeoDb,
  roots: (string | undefined)[],
  requested?: string,
  listDirectory = false
) {
  if (typeof requested !== 'string' || !requested.trim() || requested.includes('\0')) {
    throw new PreviewError(400, 'A valid file path is required.');
  }
  // Isolated sessions report the guest's checkout path in their answers.
  const file = requested.startsWith('~/')
    ? path.join(homedir(), requested.slice(2))
    : requested.replace(/^\/home\/node\/project\//, '');
  const absolute = path.isAbsolute(file);
  const denied = (): never => { throw new PreviewError(403, 'This file is private or outside the workspace.'); };
  let matched = false;
  for (const dir of new Set(roots)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    let base = dir;
    let root = workspaceRoot(db, base, true);
    if (!root) {
      // Discovered CLI sessions can start in a subdirectory of a registered repository.
      const registered = [db.defaultRepoPath, ...db.listProjects(false).flatMap(p => p.repos)];
      const parent = registered.find(p => path.isAbsolute(p) && dir.startsWith(p + path.sep));
      if (!parent) continue;
      base = parent;
      root = workspaceRoot(db, base);
      if (!root) continue;
    }
    // The link may use either the recorded spelling or the canonical path (e.g. /var on macOS).
    let relative = path.relative(base, path.resolve(dir, file));
    if (absolute && outside(relative)) relative = path.relative(root, file);
    if (outside(relative)) {
      if (absolute) continue;
      throw new PreviewError(400, 'Invalid relative file path.');
    }
    matched = true;
    if (isPrivate(relative)) return denied();
    const target = path.join(root, relative);
    try {
      const real = fs.realpathSync(target);
      const canonical = path.relative(root, real);
      if (outside(canonical) || isPrivate(canonical)) return denied();
      const stat = fs.statSync(real);
      const name = relative || '.';
      if (stat.isDirectory()) {
        if (!listDirectory) throw new PreviewError(400, 'This link points to a folder.');
        const entries = fs.readdirSync(real).filter(n => !n.startsWith('.')).slice(0, 60)
          .map(n => path.join(name, n));
        return { path: name, absolutePath: target, entries };
      }
      if (!stat.isFile() || stat.nlink !== 1) return denied();
      const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const opened = fs.fstatSync(fd);
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1) return denied();
        const mediaType = previewMediaType(name, fd, opened.size);
        return { path: name, absolutePath: target, fd, size: opened.size, mediaType };
      } catch (error) {
        fs.closeSync(fd);
        throw error;
      }
    } catch (error) {
      if (error instanceof PreviewError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return denied();
    }
  }
  if (!matched) throw new PreviewError(403, 'This file is outside the available workspace.');
  throw new PreviewError(404, 'File not found. It may have moved or been deleted.');
}

export function readFilePreview(
  db: RodeoDb,
  roots: (string | undefined)[],
  requested?: string,
  listDirectory = false
): {
  path: string; absolutePath?: string; content: string; truncated: boolean;
  isDirectory?: boolean; entries?: string[]; binary?: boolean; mediaType?: string;
} {
  const { path, absolutePath, entries, fd, size, mediaType } = openPreviewFile(db, roots, requested, listDirectory);
  if (entries) return { path, absolutePath, isDirectory: true, entries, content: '', truncated: false };
  try {
    if (mediaType) return { path, absolutePath, binary: true, mediaType, content: '', truncated: false };
    const buffer = Buffer.alloc(Math.min(size, maxBytes));
    const bytes = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0));
    return { path, absolutePath, ...previewText(bytes, size > bytes.length) };
  } finally {
    fs.closeSync(fd);
  }
}

export function previewFile(db: RodeoDb, reply: FastifyReply, roots: (string | undefined)[], requested?: string, listDirectory = false) {
  reply.header('Cache-Control', 'no-store');
  if (meshSockets.has(reply.request.raw.socket)) return reply.code(403).send({ error: 'Use a file ID.' });
  try {
    const preview = readFilePreview(db, roots, requested, listDirectory);
    if (preview.isDirectory) delete preview.absolutePath;
    return preview;
  } catch (e) {
    if (e instanceof PreviewError) return reply.code(e.statusCode).send({ error: e.message });
    throw e;
  }
}

export function fileScope(db: RodeoDb, { id, taskId }: { id: string; taskId?: string }) {
  if (taskId !== undefined) {
    const pipeline = db.getPipeline(id);
    const task = pipeline?.stages.flatMap(s => s.tasks).find(t => t.id === taskId);
    if (!pipeline || !task) throw new PreviewError(404, 'Task not found.');
    const roots = [task.worktreePath, pipeline.promotedWorktreePath, pipeline.repoPath];
    return { owner: id, taskId, task, sessionId: task.sessionId, roots: () => roots };
  }
  const run = db.getRun(id);
  const solo = db.getSolo(run?.sessionId || id, false);
  const sessionId = solo?.id || run?.sessionId || id;
  if (!solo && !run) throw new PreviewError(404, 'Session not found.');
  const worktree = solo?.worktreePath || run?.worktreePath;
  const managed = worktree && db.worktrees.get(worktree);
  const owner = managed && managed.sessionId === sessionId ? managed : undefined;
  const projectId = owner?.projectId || run?.projectId;
  const project = projectId ? db.listProjects(false).find(p => p.id === projectId) : undefined;
  return {
    owner: sessionId, taskId: '', sessionId, run, solo,
    roots(file: string) {
      // Imported runs can store the worktree itself as repoPath. Prefer its files,
      // then the recorded source repository, even for relative links.
      const roots = [worktree, solo?.cwd, owner?.repoPath, run?.repoPath];
      if (project && (path.isAbsolute(file) || file.startsWith('~/'))) {
        roots.push(project.primaryRepo, ...project.repos);
      } else if (worktree && project) {
        roots.push(project.primaryRepo);
      }
      return roots;
    },
  };
}

export function registerSessionFileRoute(app: FastifyInstance, db: RodeoDb) {
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/sessions/:id/file',
    async (req, reply) => {
      const scope = fileScope(db, req.params);
      return previewFile(db, reply, scope.roots(typeof req.query.path === 'string' ? req.query.path : ''), req.query.path);
    }
  );
}
