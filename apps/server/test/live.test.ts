import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerLiveRoutes } from '../src/live/routes.js';
import { RodeoDb } from '../src/db/database.js';
import { protectHost, meshSockets } from '../src/runtime/access.js';

test('Live excludes browsers, uses local and direct mobile mesh auth, accepts only audio offers and returns only SDP', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-live-'));
  const app = Fastify();
  t.after(async () => { await app.close(); await rm(home, { recursive: true }); });
  const token = 'a'.repeat(64);
  app.addHook('onRequest', async req => {
    if (req.headers.mesh) meshSockets.add(req.raw.socket);
  });
  protectHost(app, token);
  let calls = 0;
  const db = new RodeoDb(home, join(home, 'rodeo.db'));
  t.after(() => db.db.close());
  for (const key of ['OPENAI_API_KEY', 'RODEO_LIVE_API_KEY']) {
    const value = process.env[key];
    delete process.env[key];
    if (value !== undefined) t.after(() => { process.env[key] = value; });
  }
  registerLiveRoutes(app, db, home, () => {}, undefined, async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/live/sessions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fake-secret');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.transport, { type: 'webrtc', sdp: payload.sdp });
    assert.equal(body.session.model, 'gpt-live-1.2');
    assert.equal(body.session.delegation.type, 'responses');
    assert.equal(body.session.delegation.responses.tools[0].name, 'rodeo');
    assert.equal(body.session.delegation.responses.parallel_tool_calls, false);
    assert.deepEqual(body.session.delegation.responses.tools[0].parameters.required, ['question']);
    return calls <= 2 ? Response.json({ transport: { sdp: 'v=0 answer' }, session: { id: 'private' } })
      : new Response('fake-secret', { status: 401 });
  });
  const headers = { host: 'localhost', authorization: 'Bearer ' + token };
  const payload = { sdp: 'v=0\r\nm=audio 9' };
  const post = { method: 'POST' as const, url: '/api/live/session', headers, payload };
  assert.equal((await app.inject({ ...post, headers: { host: 'localhost' } })).statusCode, 401);
  const remote = { mesh: '1', host: '11111111-1111-1111-1111-111111111111.rodeo.mesh:4310' };
  const browser = { ...headers, 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-origin' };
  assert.equal((await app.inject({ ...post, headers: browser })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/live/threads', headers: browser })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/live/status', headers: { mesh: '1', host: 'mac.remote.rdo.run' } })).statusCode, 404);
  assert.equal((await app.inject({ ...post, headers: { mesh: '1', origin: 'https://unrelated.example' } })).statusCode, 404);
  assert.equal((await app.inject(post)).statusCode, 503);
  await writeFile(join(home, 'live.key'), 'fake-secret');
  assert.equal((await app.inject({ url: '/api/live/status', headers })).json().configured, true);
  assert.equal((await app.inject({ url: '/api/live/status', headers })).json().features.talk, true);
  for (const extra of [{ controls: true, runs: [] }, { sdp: payload.sdp + '\r\nm=video 9' }]) {
    assert.equal((await app.inject({ ...post, payload: { ...payload, ...extra } })).statusCode, 400);
  }
  assert.equal(calls, 0);
  assert.deepEqual((await app.inject(post)).json(), { sdp: 'v=0 answer' });
  assert.deepEqual((await app.inject({ ...post, headers: remote })).json(), { sdp: 'v=0 answer' });
  const denied = await app.inject(post);
  assert.equal(denied.statusCode, 502);
  assert.doesNotMatch(denied.body, /fake-secret/);
});
