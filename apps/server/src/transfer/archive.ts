import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, openSync } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { openPromise, type Entry, type ZipFile } from 'yauzl';
import yazl from 'yazl';
import { z } from 'zod';
import type { TransferExport, TransferPreview, TransferResult } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { agentFile, collectFiles, configLimit, inspect } from './agentFiles.js';
import { absolute, exportProjects, localPath, projectList, remotesSchema, repoPlan } from './projects.js';
import { exportRuns, runList, turns } from './runs.js';

const manifest = z.object({
  format: z.literal('rodeo-transfer-v1'), home: absolute,
  projects: projectList, remotes: remotesSchema, runs: runList,
});
const manifestLimit = 32 * 1024 * 1024;
const maxTotal = 64 * 1024 ** 3;
const maxFiles = 100_000;

export async function exportArchive(db: RodeoDb, home: string, options: TransferExport): Promise<TransferResult> {
  const folder = localPath(options.folder, home);
  const { files, skipped } = await collectFiles(home, options.providers, options.history);
  const runs = options.history ? exportRuns(db, options.providers) : [];
  const meta = manifest.parse({
    format: 'rodeo-transfer-v1', home, runs, ...await exportProjects(db.listProjects(false)),
  });
  const header = Buffer.from(JSON.stringify(meta));
  if (header.length > manifestLimit || files.length + 2 > maxFiles ||
      files.reduce((n, f) => n + f.size, 0) > maxTotal)
    throw Error('Export is too large. Select fewer agents.');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'rodeo-' + new Date().toISOString().slice(0, 10) + '-' + randomUUID().slice(0, 8) + '.zip');
  const handle = await open(file, 'wx', 0o600);
  const zip = new yazl.ZipFile();
  const output = zip.outputStream as Readable;
  zip.on('error', error => output.destroy(error));
  const writing = pipeline(output, handle.createWriteStream());
  try {
    zip.addBuffer(header, 'rodeo.json', { mode: 0o100600 });
    const add = (name: string, read: () => Readable, mtime = new Date()) => {
      zip.addReadStreamLazy(name, { mtime, mode: 0o100600, compressionLevel: 1 }, cb => {
        try {
          const stream = read();
          stream.on('error', error => output.destroy(error));
          cb(null, stream);
        } catch (error) {
          output.destroy(error as Error);
        }
      });
    };
    if (runs.length) add('turns.jsonl', () => Readable.from(turns(db, runs)));
    for (const { name, mtime, size, content } of files) {
      if (content || !size) zip.addBuffer(content ?? Buffer.alloc(0), name, { mtime, mode: 0o100600 });
      else add(name, () => createReadStream(join(home, name), {
        fd: openSync(join(home, name), constants.O_RDONLY | constants.O_NOFOLLOW), end: size - 1,
      }), mtime);
    }
    zip.end();
    await writing;
    return { file, projects: meta.projects.length, runs: runs.length, files: files.length, skipped, cloned: 0 };
  } catch (error) {
    output.destroy();
    await writing.catch(() => {});
    await rm(file, { force: true });
    throw error;
  }
}

export async function* readEntry(zip: ZipFile, entry: Entry) {
  const stream = await zip.openReadStreamPromise(entry);
  let crc = 0;
  for await (const chunk of stream) {
    crc = crc32(chunk, crc);
    yield chunk as Buffer;
  }
  if (crc !== entry.crc32) throw Error('Checksum failed for ' + entry.fileName);
}

export async function readText(zip: ZipFile, entry: Entry) {
  const chunks = [];
  for await (const chunk of readEntry(zip, entry)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export interface Archive {
  zip: ZipFile;
  entries: Entry[];
  meta: z.infer<typeof manifest>;
  preview: TransferPreview;
}

export async function withArchive<T>(
  db: RodeoDb, home: string, file: string, use: (archive: Archive) => Promise<T>,
) {
  const path = localPath(file, home);
  if (!path.endsWith('.zip') || !(await inspect(path))?.isFile()) throw Error('Choose a Rodeo ZIP file.');
  const zip = await openPromise(path, { autoClose: false, strictFileNames: true });
  try {
    const entries = [];
    const names = new Set<string>();
    const hash = createHash('sha256');
    const files = [];
    let historyFiles = 0;
    let size = 0;
    let header;
    if (zip.entryCount > maxFiles) throw Error('Too many files in this archive.');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      size += entry.uncompressedSize;
      if ((mode && mode !== 0o100000) || entry.isEncrypted() || names.has(name) || size > maxTotal)
        throw Error('Unsupported or oversized archive entry.');
      names.add(name);
      hash.update(JSON.stringify([name, entry.uncompressedSize, entry.crc32]));
      if (name === 'rodeo.json') {
        if (entry.uncompressedSize > manifestLimit) throw Error('Project list too large.');
        header = entry;
        continue;
      }
      if (name !== 'turns.jsonl') {
        const spec = agentFile(name);
        if (!spec) throw Error('Unexpected file in the archive.');
        if (spec.kind === 'history') historyFiles++;
        else {
          if (entry.uncompressedSize > configLimit) throw Error('Configuration file too large.');
          files.push(name);
        }
      }
      entries.push(entry);
    }
    if (!header) throw Error('Missing Rodeo transfer manifest.');
    const text = await readText(zip, header);
    const meta = manifest.parse(JSON.parse(text));
    const plan = repoPlan(meta.projects, meta.remotes, db.listProjects(false), meta.home, home);
    const fingerprint = hash.update(text).update(JSON.stringify(plan)).digest('hex');
    return await use({ zip, entries, meta, preview: {
      ...plan, fingerprint, historyFiles, files, runs: meta.runs.length,
    } });
  } finally {
    zip.close();
  }
}
