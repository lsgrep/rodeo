import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { once } from 'node:events';
import { meshSockets, issueToken, protectHost } from '../src/runtime/access.js';
import { rulePath, workspaceRoot } from '../src/services/workspaceAccess.js';
import type { RodeoDb } from '../src/db/database.js';

test('only authenticated local clients may use HTTP and terminal routes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-access-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = issueToken(dir);
  const token = issueToken(dir);
  assert.notEqual(old, token);
  assert.equal(statSync(join(dir, 'auth.token')).mode & 0o777, 0o600);
  const app = Fastify();
  t.after(() => app.close());
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  protectHost(app, token);
  app.get('/api/data', () => 'ok');
  app.get('/ws', { websocket: true }, socket => socket.close());
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const headers = { host: new URL(url).host, authorization: 'Bearer ' + token };
  const get = (h: Record<string,string>) => app.inject({ url: '/api/data', headers: h });
  assert.equal((await get({})).statusCode, 401);
  assert.equal((await get({ ...headers, authorization: 'Bearer ' + old })).statusCode, 401);
  assert.equal((await get({ ...headers, host: 'other.example' })).statusCode, 403);
  assert.equal((await get({ ...headers, origin: 'null' })).statusCode, 403);
  assert.equal((await get({ ...headers, origin: url })).statusCode, 200);
  const ws = url.replace('http:', 'ws:') + '/ws';
  await assert.rejects(once(new WebSocket(ws), 'open'), /401/);
  await assert.rejects(once(new WebSocket(ws, ['rodeo', token], { origin: 'https://foreign.example' }), 'open'), /403/);
  await once(new WebSocket(ws, ['rodeo', token], { origin: url }), 'open');
});

test('remote owners can manage their workspace while device authentication stays local', async t => {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async req => { meshSockets.add(req.raw.socket); });
  protectHost(app, 'a'.repeat(64));
  const blocked = ['/api/cloud/status', '/api/cloud/login', '/auth/callback'];
  const allowed = ['/api/system/vm-accounts', '/api/system/acp', '/api/system/transfer/export', '/api/integrations', '/api/health'];
  for (const url of [...blocked, ...allowed]) app.get(url, () => 'ok');
  const writes = ['/api/integrations/jira', '/api/projects/example', '/api/definitions/example'];
  for (const url of writes) app.put(url, () => 'ok');
  for (const url of [...blocked, ...allowed]) {
    const res = await app.inject({ url, headers: { host: 'localhost:4310', authorization: 'Bearer ' + 'a'.repeat(64) } });
    assert.equal(res.statusCode, blocked.includes(url) ? 403 : 200);
  }
  for (const url of writes) {
    const origin = 'https://12345678-1234-1234-1234-123456789abc.remote.rdo.run';
    assert.equal((await app.inject({ method: 'PUT', url, headers: { origin } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'PUT', url, headers: { origin: 'https://foreign.example' } })).statusCode, 403);
  }
});

test('file access requires registered roots and safe rule paths', t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-root-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = { defaultRepoPath: root, listProjects: () => [] } as unknown as RodeoDb;
  assert.ok(workspaceRoot(db, root));
  assert.equal(workspaceRoot(db, tmpdir()), undefined);
  assert.equal(rulePath(root, 'AGENTS.md'), join(root, 'AGENTS.md'));
  assert.throws(() => rulePath(root, '../AGENTS.md'));
  writeFileSync(join(root, 'other'), '');
  symlinkSync('other', join(root, 'AGENTS.md'));
  symlinkSync(tmpdir(), join(root, '.gemini'));
  assert.throws(() => rulePath(root, 'AGENTS.md'));
  assert.throws(() => rulePath(root, '.gemini/rules/rodeo-learned.md'));
});
