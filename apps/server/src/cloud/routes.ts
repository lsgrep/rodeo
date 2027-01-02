import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { CloudAccount } from './account.js';
import type { BrowserE2eManager } from './browserE2e.js';
import type { Mesh } from './mesh.js';
import type { ClaimInput, DevicePairing } from './pairing.js';
import type { TrustedDeviceRole } from './trustedDevices.js';

// Only answer this machine. A loopback Host blocks DNS rebinding, and a browser
// Origin must match it. The global guard also requires local authentication.
export function localOrigin(req: FastifyRequest): string | null {
  const host = req.headers.host ?? '';
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) return null;
  const origin = 'http://' + host;
  const sent = req.headers.origin;
  return sent && sent !== origin ? null : origin;
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)} · Rodeo</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e7e9ee;font:15px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}main{max-width:440px;padding:28px;border:1px solid #2a2f3a;border-radius:16px;background:#12151c}h1{margin:0 0 8px;font-size:20px}p{margin:0;color:#a9afbc}</style>
</head><body><main><h1>${escape(title)}</h1><p>${body}</p></main></body></html>`;
}

export function registerCloudRoutes(
  app: FastifyInstance,
  account: CloudAccount,
  mesh: Mesh,
  pairing?: DevicePairing,
  e2e?: BrowserE2eManager,
) {
  app.post<{ Querystring: { provider?: string } }>('/api/cloud/login', async (req, reply) => {
    const origin = localOrigin(req);
    if (!origin) return reply.code(403).send({ error: 'Not allowed' });
    const { provider = 'github' } = req.query;
    if (provider !== 'google' && provider !== 'github') {
      return reply.code(400).send({ error: 'Choose google or github.' });
    }
    return { url: await account.startLogin(origin + '/auth/callback', provider) };
  });

  app.get('/api/cloud/status', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    const status = await account.status();
    return status.signedIn ? { ...status, mesh: mesh.status() } : status;
  });

  app.post('/api/cloud/connect', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    try {
      return await mesh.connect();
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.post('/api/cloud/disconnect', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    return mesh.disconnect();
  });

  app.post('/api/cloud/logout', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    mesh.disconnect();
    await account.logout();
    return { signedIn: false };
  });

  const listDevices = () => ({
    ...mesh.trustedDevices.list(),
    ...(e2e ? { activeSessions: e2e.listActiveSessions() } : {}),
  });

  app.get('/api/cloud/devices', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    return listDevices();
  });

  app.post<{
    Body: {
      deviceId?: string;
      publicKey?: string;
      role?: TrustedDeviceRole;
      name?: string;
      expiresAt?: string;
    };
  }>('/api/cloud/devices', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    const { deviceId, publicKey, role, name, expiresAt } = req.body ?? {};
    try {
      mesh.trustedDevices.add({
        deviceId: deviceId ?? '',
        publicKey: publicKey ?? '',
        role: role as TrustedDeviceRole,
        name,
        expiresAt,
      });
      return listDevices();
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.delete<{ Params: { deviceId: string } }>('/api/cloud/devices/:deviceId', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    const removed = e2e
      ? e2e.revokeDeviceOrSession(req.params.deviceId)
      : mesh.trustedDevices.revoke(req.params.deviceId).removed;
    if (!removed) return reply.code(404).send({ error: 'Device not found in local allowlist.' });
    return { removed, ...listDevices() };
  });

  app.post<{ Body: { enforced?: boolean } }>('/api/cloud/devices/enforce', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    if (typeof req.body?.enforced !== 'boolean') {
      return reply.code(400).send({ error: 'enforced must be a boolean.' });
    }
    mesh.trustedDevices.setEnforced(req.body.enforced);
    return listDevices();
  });

  app.post('/api/cloud/devices/reset', async (req, reply) => {
    if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
    mesh.trustedDevices.reset();
    e2e?.reconcileTrust();
    return listDevices();
  });

  if (pairing) {
    app.post('/api/cloud/pair/start', async (req, reply) => {
      if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
      try {
        const started = await pairing.start();
        if (!mesh.status().enabled) {
          await mesh.connect().catch(() => {});
        }
        return started;
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
      }
    });

    app.get<{ Params: { sessionId: string } }>('/api/cloud/pair/:sessionId/status', async (req, reply) => {
      const session = pairing.get(req.params.sessionId, false);
      if (!session) return reply.code(404).send({ error: 'Pairing session not found.' });
      return session;
    });

    app.post<{ Body: Partial<ClaimInput> }>('/api/cloud/pair/claim', async (req, reply) => {
      const body = req.body ?? {};
      try {
        return pairing.claim({
          sessionId: body.sessionId ?? '',
          nonce: body.nonce ?? '',
          deviceId: body.deviceId ?? '',
          publicKey: body.publicKey ?? '',
          deviceName: body.deviceName,
          signature: body.signature ?? '',
        });
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
      }
    });

    app.post<{ Params: { sessionId: string } }>('/api/cloud/pair/:sessionId/confirm', async (req, reply) => {
      if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
      try {
        return pairing.confirm(req.params.sessionId);
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
      }
    });

    app.post<{ Params: { sessionId: string } }>('/api/cloud/pair/:sessionId/cancel', async (req, reply) => {
      if (!localOrigin(req)) return reply.code(403).send({ error: 'Not allowed' });
      try {
        return pairing.cancel(req.params.sessionId);
      } catch (e) {
        return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
      }
    });
  }

  app.get<{ Querystring: { code?: string; error?: string; error_description?: string } }>(
    '/auth/callback',
    async (req, reply) => {
      const html = reply.type('text/html; charset=utf-8');
      if (!localOrigin(req)) return html.code(403).send(page('Not allowed', 'Open this page on the Mac running Rodeo.'));
      const { code, error, error_description } = req.query;
      const retry = ' Try again with <code>rodeo login --provider google</code> or <code>rodeo login</code> for GitHub.';
      if (typeof code !== 'string' || !code.trim() || error !== undefined || error_description !== undefined) {
        const message = String(error_description ?? error ?? 'No valid sign-in code was returned.');
        return html.code(400).send(page('Sign-in didn’t finish', escape(message) + retry));
      }
      try {
        const status = await account.finishLogin(code);
        if (!status.signedIn) throw Error('No session after sign-in.');
        const device = status.device ? ` This Mac is registered as <strong>${escape(status.device.name)}</strong>.` : '';
        return html.send(
          page('Signed in to Rodeo', `Signed in as ${escape(status.account.name)}.${device} You can close this tab.`),
        );
      } catch (e) {
        return html.code(400).send(page('Sign-in didn’t finish', escape(e instanceof Error ? e.message : String(e)) + retry));
      }
    },
  );
}
