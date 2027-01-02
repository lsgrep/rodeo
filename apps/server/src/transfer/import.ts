import { linkSync, lstatSync, renameSync, unlinkSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import type { TransferImport, TransferResult } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { type Archive, readEntry, readText } from './archive.js';
import { agentFile, checkParents, configLimit, inspect, portableSettings } from './agentFiles.js';
import { cloneMissing, destinations, restoreProject } from './projects.js';
import { RunImport } from './runs.js';

async function* lines(chunks: AsyncIterable<Buffer>) {
  const decoder = new StringDecoder('utf8');
  let line = '';
  for await (const chunk of chunks) {
    const parts = decoder.write(chunk).split('\n');
    for (let i = 0; i < parts.length; i++) {
      line += parts[i];
      if (line.length > 64 * 1024 ** 2) throw Error('Oversized history record.');
      if (i < parts.length - 1) {
        yield line;
        line = '';
      }
    }
  }
  line += decoder.end();
  if (line) yield line;
}

// Change workspace metadata only. Leave user prompts, answers and tool calls alone.
async function* remapHistory(chunks: AsyncIterable<Buffer>, move: (path: string) => string) {
  for await (let line of lines(chunks)) {
    if (line.includes('"cwd"') || line.includes('"project"')) {
      try {
        const row = JSON.parse(line);
        const metadata = row.type === 'session_meta' || row.type === 'turn_context' ? row.payload : row;
        for (const key of ['cwd', 'project']) {
          if (typeof metadata?.[key] === 'string' && move(metadata[key]) !== metadata[key]) {
            metadata[key] = move(metadata[key]);
            line = JSON.stringify(row);
          }
        }
      } catch { /* A CLI may still be writing the last record. */ }
    }
    yield line + '\n';
  }
}

function remapClaude(meta: Archive['meta'], move: (path: string) => string) {
  const encode = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-');
  const paths = [meta.home, ...meta.projects.flatMap(p => p.repos), ...meta.runs.map(r => r.cwd)];
  const map = new Map(paths.map(path => [encode(path), encode(move(path))]));
  const roots = [...map.keys()].sort((a, b) => b.length - a.length);
  return (name: string) => name.replace(/^\.claude\/projects\/([^/]+)\//, (prefix, dir: string) => {
    const root = roots.find(r => dir === r || dir.startsWith(r + '-'));
    return root ? '.claude/projects/' + map.get(root) + dir.slice(root.length) + '/' : prefix;
  });
}

export async function importArchive(
  db: RodeoDb, home: string, archive: Archive, input: TransferImport, clone = cloneMissing,
): Promise<TransferResult> {
  const { zip, entries, meta, preview } = archive;
  if (input.fingerprint !== preview.fingerprint) throw Error('The archive or projects changed. Preview again.');
  const { move, clones } = destinations(preview, input.repos, meta.home, home);
  const remap = remapClaude(meta, move);
  const stage = await mkdtemp(join(home, '.rodeo-transfer-'));
  const runs = new RunImport();
  type Staged = { tmp: string; target: string; name: string; original?: { ino: number; ctimeMs: number } };
  const files: Staged[] = [];
  const result: TransferResult = { projects: 0, runs: 0, files: 0, skipped: [], cloned: 0 };
  const published: Staged[] = [];
  try {
    for (const entry of entries) {
      if (entry.fileName === 'turns.jsonl') {
        for await (const line of lines(readEntry(zip, entry))) if (line) runs.add(line);
        continue;
      }
      const name = remap(entry.fileName);
      const spec = agentFile(name);
      if (!spec) throw Error('Unsupported agent file.');
      await checkParents(home, name);
      const target = join(home, name);
      const original = await inspect(target);
      if (original && (spec.kind !== 'settings' || !original.isFile() || original.nlink !== 1 ||
          original.size > configLimit)) {
        result.skipped.push(name);
        continue;
      }
      const tmp = join(stage, String(files.length));
      if (spec.kind === 'settings') {
        const current = original ? await readFile(target, 'utf8') : undefined;
        const content = portableSettings(spec.provider, await readText(zip, entry), current);
        if (current === content) {
          result.skipped.push(name);
          continue;
        }
        await writeFile(tmp, content, { mode: 0o600, flag: 'wx' });
      } else {
        const chunks = readEntry(zip, entry);
        const stream = name.endsWith('.jsonl') ? remapHistory(chunks, move) : chunks;
        const file = await open(tmp, 'wx', 0o600);
        await pipeline(stream, file.createWriteStream());
      }
      // Discovery uses mtime to distinguish live sessions from history.
      const stamp = Math.min(entry.getLastModDate().getTime(), Date.now() - 300_000) / 1000;
      await utimes(tmp, stamp, stamp);
      files.push({ tmp, target, name, original });
    }
    for (const repo of clones) {
      if (await clone(repo)) result.cloned++;
      else result.skipped.push('Reused ' + repo.destination);
    }
    for (const { name, target } of files) {
      await checkParents(home, name);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    }
    // Publish only after the entire archive has been checked. Exclusive links
    // also protect files created by an agent while the import was in progress.
    db.versions.commit('Imported workspace', () => {
      const ids = new Set(db.listProjects(false).map(p => p.id));
      for (const p of meta.projects) {
        if (ids.has(p.id)) {
          result.skipped.push('Project ' + p.name);
          continue;
        }
        db.upsertProject(restoreProject(p, move));
        ids.add(p.id);
        result.projects++;
      }
      result.runs = runs.restore(db, meta.runs, move, result.skipped);
      for (const file of files) {
        const { tmp, target, original } = file;
        if (original) {
          const current = lstatSync(target);
          if (current.ino !== original.ino || current.ctimeMs !== original.ctimeMs)
            throw Error('Local settings changed during import. Preview again.');
          linkSync(target, tmp + '.original');
          renameSync(tmp, target);
        } else {
          linkSync(tmp, target);
        }
        published.push(file);
      }
      result.files = published.length;
    });
    return result;
  } catch (error) {
    for (const { tmp, target, original } of published.reverse()) {
      if (original) renameSync(tmp + '.original', target);
      else unlinkSync(target);
    }
    throw error;
  } finally {
    runs.close();
    await rm(stage, { recursive: true, force: true });
  }
}
