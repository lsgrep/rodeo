import negotiate from '@fastify/accept-negotiator';
import type { onSendAsyncHookHandler } from 'fastify';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';

const gzipAsync = promisify(zlib.gzip);
const zstdCompressFn = (zlib as unknown as {
  zstdCompress?: (buf: zlib.InputType, opts: unknown, cb: (err: Error | null, res: Buffer) => void) => void;
}).zstdCompress;
const zstdAsync = typeof zstdCompressFn === 'function'
  ? (input: string | Buffer): Promise<Buffer> =>
      new Promise((resolve, reject) => {
        zstdCompressFn(input, {}, (err, res) => (err ? reject(err) : resolve(res)));
      })
  : undefined;

export function matchesEtag(ifNoneMatch: string | undefined, tag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(',').some(value => {
    const validator = value.trim();
    return validator === '*' || validator === tag || validator === tag.slice(2);
  });
}

export function pickEncoding(acceptEncoding: string | undefined): 'zstd' | 'gzip' | 'identity' {
  if (!acceptEncoding) return 'identity';
  const accepted = acceptEncoding.toLowerCase();
  const candidates = zstdAsync ? ['zstd', 'gzip', 'identity'] : ['gzip', 'identity'];
  const picked = negotiate(accepted, candidates);
  return picked === 'zstd' || picked === 'gzip' ? picked : 'identity';
}

export async function compressPayload(payload: string | Buffer, encoding: 'zstd' | 'gzip'): Promise<Buffer> {
  if (encoding === 'zstd' && zstdAsync) return zstdAsync(payload);
  return gzipAsync(payload, { level: 1 });
}

// Frequently refreshed workspace reads use weak SHA-256 ETags and negotiated compression.
export const workspaceResponse: onSendAsyncHookHandler = async (request, reply, payload) => {
  if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
  const existingTag = reply.getHeader('etag');
  const tag = typeof existingTag === 'string' && existingTag
    ? existingTag
    : 'W/"' + createHash('sha256').update(payload).digest('base64url') + '"';
  reply.header('Cache-Control', 'private, no-cache');
  reply.header('Vary', 'Accept-Encoding');
  reply.header('ETag', tag);
  if (matchesEtag(request.headers['if-none-match'], tag)) {
    reply.removeHeader('content-encoding');
    reply.code(304);
    return null;
  }

  const byteLen = Buffer.byteLength(payload);
  if (byteLen < 2048) return payload;
  const encoding = pickEncoding(request.headers['accept-encoding']);
  if (encoding === 'identity') return payload;
  const body = await compressPayload(payload, encoding);
  reply.header('Content-Encoding', encoding);
  return body;
};

// Compress all other non-streaming /api/* JSON and diff responses >= 1 KiB.
export const apiCompression: onSendAsyncHookHandler = async (request, reply, payload) => {
  if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
  if (!request.url.startsWith('/api/')) return payload;
  if (reply.getHeader('content-encoding') || reply.getHeader('etag')) return payload;
  reply.header('Vary', 'Accept-Encoding');
  if (Buffer.byteLength(payload) < 1024) return payload;
  const encoding = pickEncoding(request.headers['accept-encoding']);
  if (encoding === 'identity') return payload;
  const body = await compressPayload(payload, encoding);
  reply.header('Content-Encoding', encoding);
  return body;
};
