import fs from 'node:fs';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const LOCAL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data: https://avatars.githubusercontent.com",
  "font-src 'self' data:",
  "media-src 'self' blob: data:",
  "connect-src 'self' ws: wss: https://*.supabase.co https://api.rdo.run",
  "frame-src 'self' https://*.remote.rdo.run",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

export async function registerWebStaticRoutes(app: FastifyInstance, webDist: string): Promise<boolean> {
  if (!fs.existsSync(webDist)) return false;

  await app.register(fastifyStatic, {
    root: webDist,
    prefix: '/',
    preCompressed: true,
    cacheControl: false,
    setHeaders(res, file) {
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (/\.html?(?:\.br|\.gz)?$/i.test(file)) {
        res.setHeader('Content-Security-Policy', LOCAL_CSP);
      }
      // Content-addressed Vite assets are immutable; static fonts and audio reuse a 7-day private cache.
      const hashed = /\/assets\/[^/]+-[\w-]{8}\.(?:js|css|woff2?)(?:\.br|\.gz)?$/.test(file);
      const staticMedia = /\/(?:fonts|sounds)\/[^/]+\.(?:woff2?|mp3|wav|caf)(?:\.br|\.gz)?$/i.test(file);
      res.setHeader(
        'Cache-Control',
        hashed
          ? 'private, max-age=31536000, immutable'
          : staticMedia
            ? 'private, max-age=604800, stale-while-revalidate=86400'
            : 'no-cache'
      );
    },
  });

  app.setNotFoundHandler((req, reply) => {
    const pathname = req.url.split('?')[0] ?? '';
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/(?:arena|dashboard|admin)(?:\/|$)/.test(pathname)) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({
      message: `Route ${req.method}:${req.url} not found`,
      error: 'Not Found',
      statusCode: 404,
    });
  });

  return true;
}
