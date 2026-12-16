import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
