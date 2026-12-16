import fs from 'node:fs';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

export async function registerWebStaticRoutes(app: FastifyInstance, webDist: string): Promise<boolean> {
  if (!fs.existsSync(webDist)) return false;

  await app.register(fastifyStatic, {
    root: webDist,
    prefix: '/',
  });

  app.setNotFoundHandler((req, reply) => {
    const pathname = req.url.split('?')[0] ?? '';
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/(?:arena|dashboard)(?:\/|$)/.test(pathname)) {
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
