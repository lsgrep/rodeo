import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { launchPromptBlocks, memoryFileLine, memoryLimit, type MemoryRevision } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { getMemoryEmbedder } from './memoryEmbeddings.js';

const selection = z
  .array(
    z
      .object({
        id: z.string().uuid(),
        version: z.number().int().positive(),
        scope: z.enum(['project', 'personal']),
      })
      .strict()
  )
  .max(memoryLimit);

// Keep recalled context out of titles, preset directives and later @run
// snapshots. The original launch prompt retains its versioned copy.
export function withoutMemory(text: string) {
  return text
    .replace(memoryFileLine, '')
    .replaceAll('\n\n' + launchPromptBlocks.memoryHint, '')
    .replaceAll('\n\n' + launchPromptBlocks.memory + '\n', '')
    .replace(/(?:\n\n)?<rodeo-memory>\n[^\n]*\n<\/rodeo-memory>/g, '');
}

const owner = (projectId: string) => ({ role: 'owner' as const, projectId });

// matchProjectForCwd has a fallback project for unknown directories. That
// fallback must never connect an unrelated folder to a project's memory.
export function ownsRepo(db: RodeoDb, projectId: string, repoPath: string) {
  return !!db.db
    .prepare(
      `SELECT 1 FROM projects WHERE id=?
      AND (primary_repo=? OR ? IN (SELECT value FROM json_each(repos_json)))`
    )
    .get(projectId, repoPath, repoPath);
}

// A folder per project, because agents are given access to the whole folder.
export const memoryFile = (db: RodeoDb, projectId: string) =>
  join(dirname(db.dbPath), 'memory', encodeURIComponent(projectId).replaceAll('.', '%2E'), 'notes.md');

// Track the last written digest per notes.md path so repeated launches do not
// rewrite unchanged files synchronously on the event loop.
const writtenSignatures = new Map<string, string>();
let tmpSeq = 0;

function approvedSignature(db: RodeoDb, projectId: string): { count: number; sig: string } {
  const row = db.db
    .prepare(
      `SELECT count(*) AS n, max(updated_at) AS latest, sum(version) AS vsum
       FROM memory_current
       WHERE scope_key IN (?, '') AND archived = 0 AND review = 'approved'`
    )
    .get(projectId);
  const count = Number(row?.n ?? 0);
  return { count, sig: `${count}:${row?.latest ?? 0}:${row?.vsum ?? 0}` };
}

// Point to the full set only when it holds more than the prompt already does.
function filePointer(db: RodeoDb, projectId: string, supplied: MemoryRevision[]) {
  const { count, sig } = approvedSignature(db, projectId);
  if (count <= supplied.length) return '';
  const file = memoryFile(db, projectId);
  if (writtenSignatures.get(file) !== sig || !existsSync(file)) {
    const all = db.memories.approved(owner(projectId));
    const dir = dirname(file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const note = (m: MemoryRevision) =>
      `- ${m.text.replace(/\s+/g, ' ')} (${[m.kind, m.collection, m.scope, m.updatedAt.slice(0, 10)].filter(Boolean).join(', ')})`;
    const temporary = `${file}.${process.pid}.${++tmpSeq}`;
    writeFileSync(temporary, '# Saved notes, newest first\n\n' + all.map(note).join('\n') + '\n', { mode: 0o600 });
    renameSync(temporary, file);
    writtenSignatures.set(file, sig);
  }
  return '\n\n' + launchPromptBlocks.memoryFile(file);
}

function block(selected: MemoryRevision[]) {
  if (!selected.length) return '';
  const records = selected.map(({ id, version, scope, author, text }) => ({ id, version, scope, author, text }));
  return (
    '\n\n' +
    launchPromptBlocks.memory +
    '\n<rodeo-memory>\n' +
    JSON.stringify(records).replaceAll('<', '\\u003c') +
    '\n</rodeo-memory>'
  );
}

export async function recallWithEmbeddings(
  db: RodeoDb,
  projectId: string,
  task: string,
  accept?: (memory: MemoryRevision) => boolean
): Promise<MemoryRevision[]> {
  const embedder = getMemoryEmbedder();
  const queryEmbedding = await embedder.embedQuery(task);
  return db.memories.recall(
    owner(projectId),
    task,
    accept,
    queryEmbedding ? { queryEmbedding, embeddingModel: embedder.model } : undefined
  );
}

// The owner previewed this launch, so supply exactly what they left checked.
export function launchMemory(db: RodeoDb, projectId: string, task: string, input: unknown) {
  const refs = selection.safeParse(input);
  if (!refs.success) throw Object.assign(Error('Invalid memory selection'), { statusCode: 400 });
  if (!refs.data.length) return '';
  const recalled = db.memories.recall(owner(projectId), task);
  const selected = recalled.filter((memory) =>
    refs.data.some((r) => r.id === memory.id && r.version === memory.version && r.scope === memory.scope)
  );
  if (selected.length !== refs.data.length)
    throw Object.assign(Error('Memory changed. Refresh the preview before launching.'), { statusCode: 409 });
  // The file would bring back anything they unchecked.
  return (selected.length === recalled.length ? filePointer(db, projectId, selected) : '') + block(selected);
}

export async function launchMemoryAsync(db: RodeoDb, projectId: string, task: string, input: unknown) {
  const refs = selection.safeParse(input);
  if (!refs.success) throw Object.assign(Error('Invalid memory selection'), { statusCode: 400 });
  if (!refs.data.length) return '';
  const recalled = await recallWithEmbeddings(db, projectId, task);
  const selected = recalled.filter((memory) =>
    refs.data.some((r) => r.id === memory.id && r.version === memory.version && r.scope === memory.scope)
  );
  if (selected.length !== refs.data.length)
    throw Object.assign(Error('Memory changed. Refresh the preview before launching.'), { statusCode: 409 });
  return (selected.length === recalled.length ? filePointer(db, projectId, selected) : '') + block(selected);
}

// Every launch without a preview: phones, routines, reviews and fixes.
export function autoMemory(db: RodeoDb, projectId: string, repoPath: string, task: string) {
  try {
    if (!ownsRepo(db, projectId, repoPath)) return '';
    const selected = db.memories.recall(owner(projectId), withoutMemory(task));
    return filePointer(db, projectId, selected) + block(selected);
  } catch {
    // Memory helps a task. It must never prevent one from starting.
    db.activity.record('Runs', 'Memory recall failed', 'warning', projectId);
    return '';
  }
}

export async function autoMemoryAsync(db: RodeoDb, projectId: string, repoPath: string, task: string) {
  try {
    if (!ownsRepo(db, projectId, repoPath)) return '';
    const selected = await recallWithEmbeddings(db, projectId, withoutMemory(task));
    return filePointer(db, projectId, selected) + block(selected);
  } catch {
    db.activity.record('Runs', 'Memory recall failed', 'warning', projectId);
    return '';
  }
}
