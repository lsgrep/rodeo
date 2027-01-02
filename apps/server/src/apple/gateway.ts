import { profile, type Account } from './profiles.js';
import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type OutgoingHttpHeaders, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect, type Socket } from 'node:net';
import { networkInterfaces, homedir } from 'node:os';
import { join } from 'node:path';
import ipaddr from 'ipaddr.js';
import type { ProviderId } from '@rodeo/protocol';

// The VM has no NIC. HTTPS clients reach the public internet via CONNECT.
// Resolve once on the host, reject mixed/private answers and dial the pinned IP.
// The profile VM has no public web proxy. Only its official CLI can reach
// the provider endpoints needed for the native account and model.
const providerHosts = {
  claude: [
    'api.anthropic.com',
    'claude.ai',
    'claude.com',
    'platform.claude.com',
    'console.anthropic.com',
    'api.claude.ai',
    'api.claude.com',
  ],
  agy: [
    'accounts.google.com',
    'oauth2.googleapis.com',
    'openidconnect.googleapis.com',
    'www.googleapis.com',
    'people.googleapis.com',
    'antigravity.google',
    'cloudcode-pa.googleapis.com',
    'daily-cloudcode-pa.googleapis.com',
    'daily-cloudcode-pa.sandbox.googleapis.com',
    'antigravity-pa.googleapis.com',
    'antigravity.googleapis.com',
    'cloudresourcemanager.googleapis.com',
    'generativelanguage.googleapis.com',
  ],
  // Yarn classic lockfiles name the second address.
  packages: ['registry.npmjs.org', 'registry.yarnpkg.com'],
};
export function publicProxy(provider?: Account | 'packages' | 'offline', allowed = () => true) {
  const server = createServer((_req, res) => res.writeHead(403).end());
  server.on('connect', async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    try {
      const host = /^((?:[a-z0-9-]+\.)+[a-z]{2,63}):443$/i.exec(req.url ?? '')?.[1];
      if (!host || /\.(local|lan|internal|localhost|home)$/i.test(host)) throw Error();
      if (provider === 'offline' || !allowed()) throw Error();
      if (provider && !providerHosts[provider].includes(host.toLowerCase())) throw Error();
      const ips = await lookup(host, { all: true, family: 4 });
      const local = new Set(
        Object.values(networkInterfaces())
          .flat()
          .map((i) => i?.address)
      );
      if (
        !ips.length ||
        ips.some((ip) => local.has(ip.address) || ipaddr.parse(ip.address).range() !== 'unicast')
      )
        throw Error();
      if (socket.destroyed) return;
      const remote = connect(443, ips[0].address);
      socket.once('close', () => remote.destroy());
      remote.setTimeout(300000, () => remote.destroy());
      remote.on('error', () => socket.destroy());
      remote.once('close', () => socket.destroy());
      remote.once('connect', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        remote.pipe(socket).pipe(remote);
      });
    } catch {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  return server;
}

// A check may fetch packages while they install. Closing is permanent, so the
// project's own commands and anything an install left running stay offline.
export function packageProxy() {
  const open = new Set<Socket>();
  let installing = true;
  const server = publicProxy('packages', () => installing);
  server.on('connection', (socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
  });
  const close = () => {
    installing = false;
    for (const socket of open) socket.destroy();
  };
  return { server, close };
}

// Only the server chooses the upstream, path and authorization headers.
// Never forward guest-supplied routing/connection headers or follow redirects.
function forward(target: URL, paths: RegExp, headers: OutgoingHttpHeaders) {
  return createServer((req, res) => {
    const path = req.url ?? '';
    if (req.method !== 'POST' || !paths.test(path)) return res.writeHead(403).end();
    const request = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const allowed: OutgoingHttpHeaders = {};
    for (const name of [
      'content-type',
      'content-encoding',
      'accept',
      'user-agent',
      'anthropic-version',
      'anthropic-beta',
      'openai-beta',
      'originator',
      'session_id',
      'mcp-protocol-version',
    ]) {
      if (req.headers[name]) allowed[name] = req.headers[name];
    }
    const upstream = request(
      target,
      {
        agent: false,
        method: 'POST',
        headers: { ...allowed, ...headers },
        path: target.pathname.replace(/\/$/, '') + (target.protocol === 'https:' ? path : ''),
      },
      (reply) => {
        res.writeHead(reply.statusCode ?? 502, {
          'content-type': reply.headers['content-type'] ?? 'application/json',
        });
        reply.on('error', () => res.destroy());
        reply.pipe(res);
      }
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.once('close', () => upstream.destroy());
    req.pipe(upstream);
  });
}

export function sessionProxy(url: string) {
  const endpoint = new URL(url);
  if (
    endpoint.protocol !== 'http:' ||
    endpoint.hostname !== '127.0.0.1' ||
    !/^\/[a-f0-9-]{36}$/.test(endpoint.pathname)
  )
    throw Error('Invalid Rodeo session endpoint.');
  return forward(endpoint, /^\/read$/, {});
}

const codexLogin = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json');

export function isolatedProviderConfigured(provider: ProviderId) {
  const native = provider !== 'codex' && profile(provider);
  if (native) return native.ready;
  switch (provider) {
    case 'codex':
      return !!process.env.OPENAI_API_KEY || existsSync(codexLogin());
    case 'claude':
      return !!process.env.ANTHROPIC_API_KEY;
    case 'agy':
      return false;
  }
}

export async function modelAccess(provider: ProviderId, args: string[]) {
  const env: Record<string, string> = {};
  const base = 'http://127.0.0.1:18082';
  if (provider === 'agy') {
    throw Error('Connect Antigravity in the System dashboard for isolated runs.');
  }
  if (provider === 'claude') {
    const api = process.env.ANTHROPIC_API_KEY;
    if (!api) throw Error('Connect Claude in the System dashboard for isolated runs.');
    env.ANTHROPIC_BASE_URL = base;
    env.ANTHROPIC_API_KEY = 'rodeo-vm';
    return { env, server: anthropicProxy(api) };
  }
  configureCodexProxy(args);
  return { env, server: await codexProxy() };
}

async function codexAuth() {
  const login = await readFile(codexLogin(), 'utf8')
    .then((s) => JSON.parse(s))
    .catch(() => undefined);
  const account = login?.tokens;
  const token = account?.access_token || login?.OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  if (!token) throw Error('The isolated runner needs a Codex login or OPENAI_API_KEY on the Rodeo server.');
  return { token, accountId: account?.account_id, chatgpt: !!account?.access_token };
}

export async function codexProxy(auth?: Awaited<ReturnType<typeof codexAuth>>) {
  const { token, accountId, chatgpt } = auth ?? (await codexAuth());
  const headers: OutgoingHttpHeaders = { authorization: 'Bearer ' + token };
  if (accountId) headers['chatgpt-account-id'] = accountId;
  return forward(
    new URL(chatgpt ? 'https://chatgpt.com/backend-api/codex' : 'https://api.openai.com/v1'),
    /^\/responses(?:\/compact)?$/,
    headers
  );
}

export function configureCodexProxy(args: string[]) {
  const base = 'http://127.0.0.1:18082';
  args.unshift(
    '-c',
    'model_provider="rodeo"',
    '-c',
    'model_providers.rodeo={name="Rodeo",base_url="' +
      base +
      '",wire_api="responses",supports_websockets=false}'
  );
}

function anthropicProxy(api: string) {
  return forward(
    new URL('https://api.anthropic.com'),
    /^\/v1\/messages(?:\/count_tokens)?(?:\?beta=true)?$/,
    { 'x-api-key': api }
  );
}

// Only a model socket crosses into a guest client. No account mounts, CLI
// login flows, owner settings or credentials are part of the launcher input.
export type GuestClient = { provider: ProviderId; model(): Promise<Server> };

export async function guestClients() {
  const clients: GuestClient[] = [];
  const codex = await codexAuth().catch(() => undefined);
  if (codex)
    clients.push({
      provider: 'codex',
      model: async () => {
        const current = await codexAuth();
        if (
          current.chatgpt !== codex.chatgpt ||
          current.accountId !== codex.accountId ||
          (!codex.accountId && current.token !== codex.token)
        )
          throw Error('Account changed.');
        return codexProxy(current);
      },
    });

  // Preserve existing Claude API setups. Never substitute a paid API key
  // for an owner's connected or explicitly disconnected container account.
  const claudeKey = () =>
    process.env.RODEO_GUEST_ANTHROPIC_API_KEY ||
    (!profile('claude') ? process.env.ANTHROPIC_API_KEY : undefined);
  const claude = claudeKey();
  if (claude)
    clients.push({
      provider: 'claude',
      model: async () => {
        if (claudeKey() !== claude) throw Error('Account changed.');
        return anthropicProxy(claude);
      },
    });

  const gemini = process.env.RODEO_GUEST_GEMINI_API_KEY;
  if (gemini)
    clients.push({
      provider: 'agy',
      model: async () => {
        if (process.env.RODEO_GUEST_GEMINI_API_KEY !== gemini) throw Error('Account changed.');
        return forward(
          new URL('https://generativelanguage.googleapis.com'),
          /^\/v1beta\/models\/[a-zA-Z0-9][a-zA-Z0-9._-]*:streamGenerateContent\?alt=sse$/,
          { 'x-goog-api-key': gemini }
        );
      },
    });
  return clients;
}
