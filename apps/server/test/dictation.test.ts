import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDictation } from '../src/dictation.js';
import { meshSockets, protectHost, untrustedSockets } from '../src/runtime/access.js';

test('dictation accepts bounded recording uploads only from authenticated clients', async t => {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async req => {
    if (req.headers.peer === 'owner') meshSockets.add(req.raw.socket);
    if (req.headers.peer === 'untrusted') untrustedSockets.add(req.raw.socket);
  });
  const token = 'a'.repeat(64);
  protectHost(app, token);
  let key = '';
  const uploads: File[] = [];
  let status = 200;
  registerDictation(app, async () => key, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-key');
    assert.ok(init?.body instanceof FormData);
    assert.equal(init.body.get('model'), 'gpt-transcribe');
    uploads.push(init.body.get('file') as File);
    return Response.json({ text: '  Fix the API. ', secret: key }, { status });
  });
  const headers = { host: 'localhost', authorization: 'Bearer ' + token };
  const payload = { format: 'mp4', data: Buffer.from('0000ftypM4A ').toString('base64') };
  const post = { url: '/api/dictation', method: 'POST' as const, headers, payload };
  assert.equal((await app.inject({ ...post, headers: { host: 'localhost' } })).statusCode, 401);
  assert.equal((await app.inject({ ...post, headers: { peer: 'untrusted' } })).statusCode, 403);
  assert.equal((await app.inject(post)).statusCode, 503);
  key = 'test-key';
  assert.equal((await app.inject({ ...post, url: '/api/dictation/session', payload: {} })).statusCode, 404);
  for (const invalid of [{ data: '!!!' }, { format: 'webm' }, { format: 'exe' }, { model: 'other' }]) {
    assert.equal((await app.inject({ ...post, payload: { ...payload, ...invalid } })).statusCode, 400);
  }
  assert.equal(uploads.length, 0);
  const result = await app.inject(post);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(result.json(), { text: 'Fix the API.' });
  assert.equal(uploads[0].type, 'audio/mp4');
  assert.equal(await uploads[0].text(), '0000ftypM4A ');
  const web = await app.inject({ ...post, headers: { peer: 'owner' },
    payload: { format: 'webm', data: Buffer.from('1a45dfa30102', 'hex').toString('base64') } });
  assert.deepEqual(web.json(), result.json());
  assert.equal(uploads[1].type, 'audio/webm');
  status = 403;
  const denied = await app.inject(post);
  assert.equal(denied.statusCode, 502);
  assert.doesNotMatch(denied.body, /test-key/);
});
