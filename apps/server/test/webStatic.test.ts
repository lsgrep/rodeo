import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerWebStaticRoutes } from '../src/webStatic.js';

test('production static server serves index.html for /, /arena, and legacy /dashboard while preserving 404s', async (t) => {
  const tempDist = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-web-dist-'));
  fs.writeFileSync(path.join(tempDist, 'index.html'), '<!doctype html><title>Rodeo SPA</title>');
  fs.writeFileSync(path.join(tempDist, 'rodeo.svg'), '<svg></svg>');

  const app = Fastify();
  app.get('/api/health', async () => ({ ok: true }));
  const registered = await registerWebStaticRoutes(app, tempDist);
  assert.equal(registered, true);

  t.after(async () => {
    await app.close();
    fs.rmSync(tempDist, { recursive: true, force: true });
  });

  for (const route of ['/', '/arena', '/arena/', '/dashboard', '/dashboard/']) {
    const res = await app.inject({ method: 'GET', url: route });
    assert.equal(res.statusCode, 200, `expected 200 for ${route}`);
    assert.equal(res.headers['cache-control'], 'no-cache', `expected no-cache for ${route}`);
    assert.match(res.body, /Rodeo SPA/);
  }

  const svgRes = await app.inject({ method: 'GET', url: '/rodeo.svg' });
  assert.equal(svgRes.statusCode, 200);
  assert.equal(svgRes.body, '<svg></svg>');

  const apiRes = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(apiRes.statusCode, 200);
  assert.deepEqual(apiRes.json(), { ok: true });

  const missingApi = await app.inject({ method: 'GET', url: '/api/missing' });
  assert.equal(missingApi.statusCode, 404);

  const missingPage = await app.inject({ method: 'GET', url: '/unknown-page' });
  assert.equal(missingPage.statusCode, 404);
});

test('built assets negotiate compression and only versioned bundles are immutable', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-web-dist-'));
  const url = '/assets/main-AVx3_7-2.js';
  const script = Buffer.from('console.log("workspace")');
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(root + url, script);
  fs.writeFileSync(root + url + '.br', brotliCompressSync(script));
  fs.writeFileSync(root + url + '.gz', gzipSync(script));
  fs.writeFileSync(root + '/remote.html', '<title>Remote</title>');
  const app = Fastify();
  t.after(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await registerWebStaticRoutes(app, root);
  for (const [accept, coding, bytes] of [
    ['gzip, deflate, br', 'br', brotliCompressSync(script)],
    ['gzip, br;q=0', 'gzip', gzipSync(script)],
    ['identity', undefined, script],
  ] as const) {
    const res = await app.inject({ url, headers: { 'accept-encoding': accept } });
    assert.equal(res.headers['content-encoding'], coding);
    assert.match(String(res.headers['content-type']), /javascript/);
    assert.equal(res.headers.vary, 'Accept-Encoding');
    assert.match(String(res.headers['cache-control']), /immutable/);
    assert.deepEqual(res.rawPayload, bytes);
  }
  const page = await app.inject({ url: '/remote.html', headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(page.headers['cache-control'], 'no-cache');
  assert.equal(page.body, '<title>Remote</title>');
});
