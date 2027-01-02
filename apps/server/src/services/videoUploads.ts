import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

function invalid(): never {
  throw Object.assign(new Error('Invalid or expired video upload. Attach the video again.'), { statusCode: 400 });
}

export function videoType(data: Buffer, size: number) {
  if (data.length < 16 || data.readUInt32BE() < 16 || data.readUInt32BE() > size ||
      data.toString('latin1', 4, 8) !== 'ftyp') return;
  const brand = data.toString('latin1', 8, 12);
  if (brand === 'qt  ') return 'video/quicktime';
  if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/.test(brand)) return 'video/mp4';
}

export function checkVideoHeader(data: Buffer, mov: boolean, size = data.length) {
  if (videoType(data, size) !== (mov ? 'video/quicktime' : 'video/mp4')) invalid();
}

const name = /^[0-9a-f-]{36}\.(mov|mp4)$/;
const directory = (home: string) => join(home, 'video-uploads');

export function uploadedVideo(home: string, ref: string) {
  const file = ref.slice('video-upload:'.length);
  const ext = name.exec(file)?.[1];
  if (!ext) invalid();
  return { source: join(directory(home), file), ext };
}

export async function claimVideo(source: string, target: string) {
  try { await rename(source, target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') invalid();
    throw error;
  }
}

export function registerVideoUploads(app: FastifyInstance, home: string) {
  const dir = directory(home);
  const writing = new Set<string>();
  // Reclaim abandoned uploads, including those left behind across restarts.
  const sweep = async () => {
    for (const file of await readdir(dir).catch(() => [])) {
      if (!name.test(file.replace(/\.\d+\.part$/, ''))) continue;
      const path = join(dir, file);
      const info = await stat(path).catch(() => undefined);
      if (info && info.mtimeMs < Date.now() - 86400000) await rm(path, { force: true });
    }
  };
  const cleanup = () => sweep().catch(err => app.log.warn(err));
  void cleanup();
  const timer = setInterval(cleanup, 3600000).unref();
  app.addHook('onClose', async () => { clearInterval(timer); });

  app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post<{ Querystring: { id?: string; offset: string; total: string; ext: string }; Body: Buffer }>(
      '/api/video-uploads', { bodyLimit: 4 * 1024 * 1024 }, async req => {
        const { id, ext } = req.query;
        const offset = Number(req.query.offset);
        const total = Number(req.query.total);
        const data = req.body;
        if (!Buffer.isBuffer(data) || !data.length || !Number.isSafeInteger(offset) || offset < 0 ||
            !Number.isSafeInteger(total) || offset + data.length > total || (ext !== 'mov' && ext !== 'mp4')) invalid();
        const file = offset === 0 ? randomUUID() + '.' + ext : id;
        if (typeof file !== 'string' || name.exec(file)?.[1] !== ext || writing.has(file)) invalid();
        const partial = join(dir, file + '.' + total + '.part');
        writing.add(file);
        try {
          const complete = offset + data.length === total;
          if (offset === 0) {
            checkVideoHeader(data, ext === 'mov', total);
            await mkdir(dir, { recursive: true, mode: 0o700 });
          } else {
            const size = (await stat(partial).catch(() => undefined))?.size;
            if (size !== offset) {
              // A lost response can cause a retry after the append (or final rename).
              // Acknowledge only a matching tail, never append the same bytes twice.
              const target = complete ? join(dir, file) : partial;
              const handle = await open(target, 'r').catch(() => invalid());
              try {
                if ((await handle.stat()).size !== offset + data.length) invalid();
                const tail = Buffer.alloc(data.length);
                const { bytesRead } = await handle.read(tail, 0, tail.length, offset);
                if (bytesRead !== tail.length || !tail.equals(data)) invalid();
              } finally {
                await handle.close();
              }
              return { id: file, complete };
            }
          }
          await appendFile(partial, data, { flag: offset ? 'a' : 'wx', mode: 0o600, flush: complete });
          if (complete) await rename(partial, join(dir, file));
          return { id: file, complete };
        } finally {
          writing.delete(file);
        }
      });
  });
}
