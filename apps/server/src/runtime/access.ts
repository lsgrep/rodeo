import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';

// Only the private mesh listener can mark a connection. HTTP headers are untrusted.
export const meshSockets = new WeakSet<Socket>();

export function issueToken(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  const file = join(home, 'auth.token');
  const tmp = file + '.' + randomBytes(12).toString('hex');
  writeFileSync(tmp, token + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
  return token;
}

export function protectHost(app: FastifyInstance, token: string) {
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host } = req.headers;
    const route = req.routeOptions.url ?? '';
    const remote = meshSockets.has(req.raw.socket);
    const deny = () => reply.code(403).send({ error: 'Access denied' });
    reply.header('X-Content-Type-Options', 'nosniff');
    if (remote) {
      if (req.method !== 'GET' && /^\/api\/(projects|definitions)(\/|$)/.test(route)) return deny();
      if (/^\/(?:auth\/|api\/(?:cloud\/|system\/vm-accounts|integrations(?:\/|$)))/.test(route)) return deny();
      if (origin && !/^https:\/\/[a-f0-9-]{36}\.remote\.rdo\.run$/.test(origin)) return deny();
      return;
    }
    reply.header('X-Frame-Options', 'DENY');
    if (!host || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return deny();
    if (origin !== undefined && origin !== 'http://' + host) return deny();
    if (req.headers['sec-fetch-site'] === 'cross-site' && route !== '/auth/callback' && route !== '/*') return deny();
    // Public static assets and the PKCE redirect never grant an API session.
    if (route === '/auth/callback' || route === '/*') return;
    // The server selects the first subprotocol. Keep the credential out of the
    // negotiated protocol, URL, access logs and cookie jar.
    const protocols = req.headers['sec-websocket-protocol']?.split(',').map(p => p.trim());
    const supplied = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : route === '/ws' && protocols?.[0] === 'rodeo' ? protocols[1] ?? '' : '';
    if (!/^[a-f0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
      return reply.code(401).send({ error: 'Unlock Rodeo with the local auth.token file.' });
    }
  });
}
