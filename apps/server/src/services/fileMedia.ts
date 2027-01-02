import fs from 'node:fs';
import path from 'node:path';
import type { FastifyReply } from 'fastify';
import type { openPreviewFile } from './filePreview.js';
import { videoType } from './videoUploads.js';

// Serve only known passive formats with matching file signatures. In particular,
// SVG and other markup stay in the escaped source viewer.
const jpeg = (b: Buffer) => b.toString('hex', 0, 3) === 'ffd8ff' ? 'image/jpeg' : undefined;
const formats: Record<string, (header: Buffer, size: number) => string | undefined> = {
  '.jpg': jpeg,
  '.jpeg': jpeg,
  '.png': b => b.toString('hex', 0, 8) === '89504e470d0a1a0a' ? 'image/png' : undefined,
  '.gif': b => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)) ? 'image/gif' : undefined,
  '.webp': b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : undefined,
  '.avif': b => /^ftypavi[fs]$/.test(b.toString('latin1', 4, 12)) ? 'image/avif' : undefined,
  '.mp4': videoType,
  '.m4v': videoType,
  '.mov': videoType,
  '.webm': b => b.toString('hex', 0, 4) === '1a45dfa3' ? 'video/webm' : undefined,
};

export function previewImageType(name: string, bytes: Buffer) {
  const type = formats[path.extname(name).toLowerCase()]?.(bytes.subarray(0, 16), bytes.length);
  return type?.startsWith('image/') ? type : undefined;
}

export function previewMediaType(name: string, fd: number, size: number) {
  const identify = formats[path.extname(name).toLowerCase()];
  if (!identify) return;
  const header = Buffer.alloc(16);
  const bytes = header.subarray(0, fs.readSync(fd, header, 0, header.length, 0));
  return identify(bytes, size);
}

function byteRange(range: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start <= end) return { start, end };
}

export function sendPreviewMedia(reply: FastifyReply, file: ReturnType<typeof openPreviewFile>) {
  const { fd, size, mediaType } = file;
  if (fd === undefined) return reply.code(400).send({ error: 'This link points to a folder.' });
  let stream: fs.ReadStream | undefined;
  try {
    if (!mediaType) return reply.code(415).send({ error: 'This file is not a supported image or video.' });
    reply.header('Accept-Ranges', 'bytes').header('Cross-Origin-Resource-Policy', 'same-origin');
    const { range } = reply.request.headers;
    const bytes = range ? byteRange(range, size) : { start: 0, end: size - 1 };
    if (!bytes) return reply.code(416).header('Content-Range', 'bytes */' + size).send();
    const { start, end } = bytes;
    if (range) reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`);
    reply.type(mediaType).header('Content-Length', end - start + 1);
    if (reply.request.method === 'HEAD') return reply.send();
    stream = fs.createReadStream(file.absolutePath, { fd, start, end });
    return reply.send(stream);
  } finally {
    // Once handed off, the stream closes its descriptor even on a cancelled seek.
    if (!stream) fs.closeSync(fd);
  }
}
