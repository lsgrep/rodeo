import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';

// Only the private mesh listener can mark a connection. HTTP headers are untrusted.
export const meshSockets = new WeakSet<Socket>();
// Untrusted E2E carrier connections (e.g. gateway when local allowlist is enforced).
// Restricted strictly to public web bundle assets and opaque E2E envelopes.
export const untrustedSockets = new WeakSet<Socket>();

const internalE2eSecret = randomBytes(32).toString('hex');

export function withInternalE2eRemote(headers: Record<string, string>): Record<string, string> {
  return { ...headers, 'x-rodeo-internal-e2e': internalE2eSecret };
}

export function issueToken(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  const file = join(home, 'auth.token');
  const tmp = file + '.' + randomBytes(12).toString('hex');
  writeFileSync(tmp, token + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
  return token;
}

// Filter delivery after normal host authentication. Mobile DirectMesh uses
// a .rodeo.mesh authority and strips Origin. Browser RPC and proxy requests
// use remote web authorities. The simulator uses authenticated loopback.
export function supportsNativeLive(req: FastifyRequest) {
  if (req.headers['sec-fetch-mode'] || req.headers['sec-fetch-site']) return false;
  if (!meshSockets.has(req.raw.socket)) return !untrustedSockets.has(req.raw.socket);
  return !req.headers.origin && req.headers.host?.endsWith('.rodeo.mesh:4310') === true;
}

export function protectHost(app: FastifyInstance, token: string) {
  app.addHook('onRequest', async (req, reply) => {
    const internalHeader = req.headers['x-rodeo-internal-e2e'];
    delete req.headers['x-rodeo-internal-e2e'];
    if (
      !meshSockets.has(req.raw.socket) &&
      !untrustedSockets.has(req.raw.socket) &&
      typeof internalHeader === 'string' &&
      internalHeader.length === internalE2eSecret.length &&
      timingSafeEqual(Buffer.from(internalHeader), Buffer.from(internalE2eSecret))
    ) {
      meshSockets.add(req.raw.socket);
    }

    const { origin, host } = req.headers;
    const route = req.routeOptions.url ?? '';
    const untrusted = untrustedSockets.has(req.raw.socket);
    const remote = meshSockets.has(req.raw.socket);
    const deny = () => reply.code(403).send({ error: 'Access denied' });
    reply.header('X-Content-Type-Options', 'nosniff');
    if (untrusted) {
      if (origin && !/^https:\/\/[a-f0-9-]{36}\.remote\.rdo\.run$/.test(origin)) return deny();
      const pathname = req.url.split('?')[0] ?? '';
      const isAllowedE2eRoute =
        route === '/api/e2e/info' ||
        route === '/api/e2e/approval/request' ||
        route === '/api/e2e/approval/:challengeId' ||
        route === '/api/e2e/session' ||
        route === '/api/e2e/rpc' ||
        route === '/ws/e2e';
      const isPublicStaticBundle =
        (req.method === 'GET' || req.method === 'HEAD') &&
        !pathname.startsWith('/api/') &&
        !pathname.startsWith('/auth/') &&
        pathname !== '/ws' &&
        !pathname.startsWith('/ws/');
      if (!isAllowedE2eRoute && !isPublicStaticBundle) {
        return reply.code(403).send({
          error: 'End-to-end encrypted browser approval required.',
          code: 'E2E_REQUIRED',
        });
      }
      return;
    }
    if (route.startsWith('/api/live/') && !supportsNativeLive(req)) {
      return reply.code(404).send({ error: 'Not found' });
    }
    if (remote) {
      // The relay admits only same-owner peers. The gateway proxies live requests
      // only for the device owner.
      // Device enrollment and login still require authenticated loopback.
      // Admin RPCs (/api/cloud/admin/*) verify an active role=admin signature in-handler.
      if (route.startsWith('/auth/') || (route.startsWith('/api/cloud/') &&
          !route.startsWith('/api/cloud/admin/') &&
          route !== '/api/cloud/pair/claim' && route !== '/api/cloud/pair/:sessionId/status')) return deny();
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
