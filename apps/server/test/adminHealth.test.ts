import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { RodeoDb } from '../src/db/database.js';
import {
  AdminHealthService,
  AdminTelemetry,
  gradeRelayLatency,
  registerAdminHealthRoutes,
} from '../src/services/adminHealth.js';

function tempDir(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('gradeRelayLatency classifies speeds accurately', () => {
  assert.equal(gradeRelayLatency(false, null), 'offline');
  assert.equal(gradeRelayLatency(false, 40), 'offline');
  assert.equal(gradeRelayLatency(true, 35), 'fast');
  assert.equal(gradeRelayLatency(true, 80), 'fast');
  assert.equal(gradeRelayLatency(true, 150), 'good');
  assert.equal(gradeRelayLatency(true, 260), 'slow');
});

test('AdminTelemetry tracks percentiles, error rates, slowest routes, and reset', () => {
  const telemetry = new AdminTelemetry();
  try {
    const base = Date.now();
    telemetry.recordHttp('GET', '/api/snapshot', 200, 12, base);
    telemetry.recordHttp('GET', '/api/snapshot', 200, 18, base);
    telemetry.recordHttp('POST', '/api/runs', 500, 240, base);
    telemetry.recordHttp('GET', '/api/projects', 404, 30, base);

    const snap = telemetry.httpSnapshot(base);
    assert.equal(snap.totalRequests, 4);
    assert.equal(snap.errorCount, 2);
    assert.equal(snap.serverErrorCount, 1);
    assert.equal(snap.clientErrorCount, 1);
    assert.equal(snap.errorRatePercent, 50);
    assert.equal(snap.latencyMs.max, 240);
    assert.equal(snap.slowestRoutes[0]?.route, '/api/runs');
    assert.equal(snap.slowestRoutes[0]?.errors, 1);
    assert.equal(snap.recentBuckets.length, 1);

    telemetry.reset();
    const afterReset = telemetry.httpSnapshot(base);
    assert.equal(afterReset.totalRequests, 0);
    assert.equal(afterReset.slowestRoutes.length, 0);
    assert.equal(afterReset.recentBuckets.length, 0);
  } finally {
    telemetry.close();
  }
});

test('AdminHealthService collects relay probes, local relays, DB metrics, and evaluates health', async () => {
  const dir = tempDir('rodeo-admin-health-');
  const dbPath = path.join(dir, 'rodeo.db');
  const db = new RodeoDb(dir, dbPath);
  const telemetry = new AdminTelemetry();

  fs.writeFileSync(
    path.join(dir, 'relays.json'),
    JSON.stringify({
      relays: [{ id: 'local-eu', url: 'wss://eu.example.test/v1/mesh', region: 'eu-central' }],
    }),
    'utf8'
  );

  db.activity.record('Server', 'Sample error event', 'error');
  db.activity.record('Scheduler', 'Sample warning event', 'warning');

  try {
    const service = new AdminHealthService({
      db,
      rodeoHome: dir,
      telemetry,
      getMeshStatus: () => ({
        enabled: true,
        connected: true,
        addr: 'fd00::1',
        relay: 'wss://us.example.test/v1/mesh',
        webTransport: true,
        peers: [{ deviceId: 'dev-1', name: 'MacBook', addr: 'fd00::2', ready: true, epoch: 1 }],
      }),
      getRealtimeStats: () => ({
        wsClients: 2,
        wsProgressStreams: 1,
        activePtys: 1,
        stateRevision: 42,
      }),
      relayCallbacks: {
        fetchDirectory: async () => [
          { id: 'us-east', url: 'wss://us.example.test/v1/mesh', region: 'us-east', status: 'active' },
          { id: 'ap-south', url: 'wss://ap.example.test/v1/mesh', region: 'ap-south', status: 'draining' },
        ],
        probeTcp: async (url) => {
          if (url.includes('us.example.test')) return { ok: true, rttMs: 24.5 };
          if (url.includes('eu.example.test')) return { ok: true, rttMs: 112.0 };
          return { ok: false, rttMs: null, error: 'TCP timeout' };
        },
        probeHttp: async (url) => {
          if (url.includes('us.example.test')) return { ok: true, rttMs: 38.2 };
          return { ok: false, rttMs: null, error: 'HTTP 503' };
        },
      },
    });

    const snapshot = await service.collect(true);
    assert.equal(snapshot.relays.directoryReachable, true);
    assert.equal(snapshot.relays.mesh.connected, true);
    assert.equal(snapshot.relays.mesh.webTransport, true);
    assert.equal(snapshot.relays.mesh.peersReady, 1);

    // Sorted fastest reachable first
    assert.equal(snapshot.relays.endpoints[0]?.id, 'us-east');
    assert.equal(snapshot.relays.endpoints[0]?.speedGrade, 'fast');
    assert.equal(snapshot.relays.endpoints[1]?.id, 'local-eu');
    assert.equal(snapshot.relays.endpoints[1]?.source, 'local');
    assert.equal(snapshot.relays.endpoints[1]?.speedGrade, 'good');

    assert.equal(snapshot.database.name, 'rodeo.db');
    assert.equal(snapshot.database.journalMode, 'wal');
    assert.equal(snapshot.realtime.wsClients, 2);
    assert.equal(snapshot.realtime.activePtys, 1);
    assert.ok(snapshot.errors.totalErrors >= 1);
    assert.ok(snapshot.errors.totalWarnings >= 1);
  } finally {
    telemetry.close();
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerAdminHealthRoutes serves GET and POST reset endpoints', async () => {
  const dir = tempDir('rodeo-admin-routes-');
  const dbPath = path.join(dir, 'rodeo.db');
  const db = new RodeoDb(dir, dbPath);
  const app = Fastify({ logger: false });

  app.get('/api/test-ok', async () => ({ ok: true }));
  app.get('/api/test-fail', async (_req, reply) => reply.code(500).send({ error: 'boom' }));

  registerAdminHealthRoutes(app, {
    db,
    rodeoHome: dir,
    getMeshStatus: () => ({ enabled: false, connected: false, peers: [] }),
    getRealtimeStats: () => ({ wsClients: 0, wsProgressStreams: 0, activePtys: 0, stateRevision: 1 }),
    relayCallbacks: {
      fetchDirectory: async () => [],
      probeTcp: async () => ({ ok: true, rttMs: 15 }),
      probeHttp: async () => ({ ok: true, rttMs: 22 }),
    },
  });

  try {
    await app.inject({ method: 'GET', url: '/api/test-ok' });
    await app.inject({ method: 'GET', url: '/api/test-fail' });

    const res = await app.inject({ method: 'GET', url: '/api/system/admin-health?probe=1' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.http.totalRequests, 2);
    assert.equal(body.http.serverErrorCount, 1);
    assert.equal(body.overallStatus, 'critical');

    const resetRes = await app.inject({ method: 'POST', url: '/api/system/admin-health/reset' });
    assert.equal(resetRes.statusCode, 200);
    const resetBody = resetRes.json();
    assert.equal(resetBody.http.totalRequests, 0);
    assert.equal(resetBody.http.serverErrorCount, 0);
  } finally {
    await app.close();
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerAdminHealthRoutes blocks non-founder callers with 403', async () => {
  const dir = tempDir('rodeo-admin-forbidden-');
  const dbPath = path.join(dir, 'rodeo.db');
  const db = new RodeoDb(dir, dbPath);
  const app = Fastify({ logger: false });

  registerAdminHealthRoutes(app, {
    db,
    rodeoHome: dir,
    isAuthorized: () => false,
    getMeshStatus: () => ({ enabled: false, connected: false, peers: [] }),
    getRealtimeStats: () => ({ wsClients: 0, wsProgressStreams: 0, activePtys: 0, stateRevision: 1 }),
  });

  try {
    const res = await app.inject({ method: 'GET', url: '/api/system/admin-health' });
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.json(), { error: 'Founder access required.' });

    const resetRes = await app.inject({ method: 'POST', url: '/api/system/admin-health/reset' });
    assert.equal(resetRes.statusCode, 403);
  } finally {
    await app.close();
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
