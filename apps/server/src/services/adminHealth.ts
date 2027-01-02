import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { FastifyInstance } from 'fastify';
import type {
  AdminDatabaseHealth,
  AdminErrorHealth,
  AdminHealthSnapshot,
  AdminHttpPerf,
  AdminLatencyBucket,
  AdminRealtimeHealth,
  AdminRelayHealth,
  AdminRoutePerf,
  AdminSystemHealth,
  HealthSeverity,
  RelayEndpointSource,
  RelayProbeResult,
  RelaySpeedGrade,
  SystemLogEntry,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { RELAY_URL, type MeshStatus } from '../cloud/mesh.js';

const DEFAULT_RELAY_DIRECTORY_URL = 'https://api.rdo.run/v1/relays';
const MAX_SAMPLES = 1000;
const MAX_ROUTE_SAMPLES = 200;
const MAX_BUCKETS = 30;
const RELAY_PROBE_TIMEOUT_MS = 2500;
const RELAY_CACHE_TTL_MS = 15_000;

interface RouteStats {
  method: string;
  route: string;
  count: number;
  errors: number;
  sumMs: number;
  maxMs: number;
  samples: number[];
}

interface BucketAcc {
  minuteKey: number;
  requests: number;
  errors: number;
  sumMs: number;
  samples: number[];
}

interface CandidateRelay {
  id: string;
  url: string;
  region?: string;
  status: 'active' | 'draining' | 'custom';
  source: RelayEndpointSource;
}

export interface RelayProbeCallbacks {
  fetchDirectory?: (url: string) => Promise<Array<{ id?: string; url?: string; region?: string; status?: string }>>;
  probeTcp?: (rawUrl: string) => Promise<{ ok: boolean; rttMs: number | null; error?: string }>;
  probeHttp?: (rawUrl: string) => Promise<{ ok: boolean; rttMs: number | null; error?: string }>;
}

function round1(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function gradeRelayLatency(reachable: boolean, rttMs: number | null): RelaySpeedGrade {
  if (!reachable || rttMs === null) return 'offline';
  if (rttMs <= 80) return 'fast';
  if (rttMs <= 200) return 'good';
  return 'slow';
}

function sanitizeRelayUrl(raw?: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null;
    if (!parsed.host) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

async function defaultFetchDirectory(
  directoryUrl: string
): Promise<Array<{ id?: string; url?: string; region?: string; status?: string }>> {
  const res = await fetch(directoryUrl, {
    signal: AbortSignal.timeout(3000),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const body = (await res.json()) as unknown;
  if (Array.isArray(body)) {
    return body as Array<{ id?: string; url?: string; region?: string; status?: string }>;
  }
  if (body && typeof body === 'object' && Array.isArray((body as { relays?: unknown }).relays)) {
    return (body as { relays: Array<{ id?: string; url?: string; region?: string; status?: string }> }).relays;
  }
  return [];
}

async function defaultProbeTcp(rawUrl: string): Promise<{ ok: boolean; rttMs: number | null; error?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, rttMs: null, error: 'Invalid relay URL' };
  }
  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'ws:' ? 80 : 443;

  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    const finish = (result: { ok: boolean; rttMs: number | null; error?: string }) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(RELAY_PROBE_TIMEOUT_MS);
    socket.once('connect', () => {
      finish({ ok: true, rttMs: round1(performance.now() - started) });
    });
    socket.once('timeout', () => {
      finish({ ok: false, rttMs: null, error: 'TCP timeout' });
    });
    socket.once('error', (err) => {
      finish({ ok: false, rttMs: null, error: err.message || 'TCP error' });
    });
  });
}

async function defaultProbeHttp(rawUrl: string): Promise<{ ok: boolean; rttMs: number | null; error?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, rttMs: null, error: 'Invalid relay URL' };
  }
  const protocol = parsed.protocol === 'ws:' ? 'http:' : 'https:';
  const healthUrl = `${protocol}//${parsed.host}/healthz`;
  const started = performance.now();
  try {
    const res = await fetch(healthUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(RELAY_PROBE_TIMEOUT_MS),
    });
    const rttMs = round1(performance.now() - started);
    if (!res.ok) {
      return { ok: false, rttMs, error: `HTTP ${res.status}` };
    }
    return { ok: true, rttMs };
  } catch (err) {
    return {
      ok: false,
      rttMs: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function readLocalRelays(rodeoHome: string): CandidateRelay[] {
  const filePath = path.join(rodeoHome, 'relays.json');
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { relays?: unknown }).relays)
        ? (raw as { relays: unknown[] }).relays
        : [];
    const out: CandidateRelay[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as { id?: string; url?: string; region?: string; status?: string };
      const url = sanitizeRelayUrl(entry.url);
      if (!url) continue;
      out.push({
        id: entry.id?.trim() || new URL(url).host,
        url,
        region: entry.region?.trim() || undefined,
        status: entry.status === 'draining' ? 'draining' : 'custom',
        source: 'local',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export class AdminTelemetry {
  private startedAt = new Date().toISOString();
  private totalRequests = 0;
  private errorCount = 0;
  private serverErrorCount = 0;
  private clientErrorCount = 0;
  private samples: number[] = [];
  private routes = new Map<string, RouteStats>();
  private buckets = new Map<number, BucketAcc>();
  private readonly loopMonitor = monitorEventLoopDelay({ resolution: 20 });

  constructor() {
    this.loopMonitor.enable();
  }

  close() {
    this.loopMonitor.disable();
  }

  reset() {
    this.startedAt = new Date().toISOString();
    this.totalRequests = 0;
    this.errorCount = 0;
    this.serverErrorCount = 0;
    this.clientErrorCount = 0;
    this.samples = [];
    this.routes.clear();
    this.buckets.clear();
    this.loopMonitor.reset();
  }

  recordHttp(method: string, route: string, statusCode: number, durationMs: number, now = Date.now()) {
    const cleanMs = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    const isError = statusCode >= 400;
    this.totalRequests++;
    if (isError) {
      this.errorCount++;
      if (statusCode >= 500) this.serverErrorCount++;
      else this.clientErrorCount++;
    }

    this.samples.push(cleanMs);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }

    const key = `${method} ${route}`;
    let routeStats = this.routes.get(key);
    if (!routeStats) {
      if (this.routes.size >= 200) {
        const oldest = this.routes.keys().next().value;
        if (oldest) this.routes.delete(oldest);
      }
      routeStats = { method, route, count: 0, errors: 0, sumMs: 0, maxMs: 0, samples: [] };
      this.routes.set(key, routeStats);
    }
    routeStats.count++;
    if (isError) routeStats.errors++;
    routeStats.sumMs += cleanMs;
    if (cleanMs > routeStats.maxMs) routeStats.maxMs = cleanMs;
    routeStats.samples.push(cleanMs);
    if (routeStats.samples.length > MAX_ROUTE_SAMPLES) {
      routeStats.samples.shift();
    }

    const minuteKey = Math.floor(now / 60_000) * 60_000;
    let bucket = this.buckets.get(minuteKey);
    if (!bucket) {
      bucket = { minuteKey, requests: 0, errors: 0, sumMs: 0, samples: [] };
      this.buckets.set(minuteKey, bucket);
      const cutoff = minuteKey - (MAX_BUCKETS - 1) * 60_000;
      for (const k of this.buckets.keys()) {
        if (k < cutoff) this.buckets.delete(k);
      }
    }
    bucket.requests++;
    if (isError) bucket.errors++;
    bucket.sumMs += cleanMs;
    if (bucket.samples.length < MAX_ROUTE_SAMPLES) {
      bucket.samples.push(cleanMs);
    }
  }

  httpSnapshot(now = Date.now()): AdminHttpPerf {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const avg = sorted.length ? sum / sorted.length : 0;

    const currentMinute = Math.floor(now / 60_000) * 60_000;
    const recentWindowStart = currentMinute - 4 * 60_000;
    let recentReqCount = 0;
    let activeMinutes = 0;
    const recentBuckets: AdminLatencyBucket[] = [];

    const sortedKeys = [...this.buckets.keys()].sort((a, b) => a - b);
    for (const k of sortedKeys) {
      const b = this.buckets.get(k)!;
      const bSorted = [...b.samples].sort((x, y) => x - y);
      recentBuckets.push({
        timestamp: new Date(b.minuteKey).toISOString(),
        requests: b.requests,
        errors: b.errors,
        avgMs: round1(b.requests ? b.sumMs / b.requests : 0),
        p95Ms: round1(percentile(bSorted, 95)),
      });
      if (k >= recentWindowStart) {
        recentReqCount += b.requests;
        activeMinutes++;
      }
    }

    const slowestRoutes: AdminRoutePerf[] = [...this.routes.values()]
      .map((r) => {
        const rSorted = [...r.samples].sort((a, b) => a - b);
        return {
          method: r.method,
          route: r.route,
          count: r.count,
          errors: r.errors,
          avgMs: round1(r.count ? r.sumMs / r.count : 0),
          p95Ms: round1(percentile(rSorted, 95)),
          maxMs: round1(r.maxMs),
        };
      })
      .sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count)
      .slice(0, 12);

    return {
      startedAt: this.startedAt,
      totalRequests: this.totalRequests,
      errorCount: this.errorCount,
      serverErrorCount: this.serverErrorCount,
      clientErrorCount: this.clientErrorCount,
      errorRatePercent: this.totalRequests ? round1((this.errorCount / this.totalRequests) * 100) : 0,
      requestsPerMin: activeMinutes ? round1(recentReqCount / activeMinutes) : 0,
      latencyMs: {
        avg: round1(avg),
        p50: round1(percentile(sorted, 50)),
        p95: round1(percentile(sorted, 95)),
        p99: round1(percentile(sorted, 99)),
        max: round1(sorted.length ? sorted[sorted.length - 1] : 0),
      },
      slowestRoutes,
      recentBuckets,
    };
  }

  eventLoopSnapshot() {
    const toMs = (ns: number) => (Number.isFinite(ns) && ns > 0 ? round1(ns / 1_000_000) : 0);
    return {
      meanMs: toMs(this.loopMonitor.mean),
      p95Ms: toMs(this.loopMonitor.percentile(95)),
      p99Ms: toMs(this.loopMonitor.percentile(99)),
      maxMs: toMs(this.loopMonitor.max),
    };
  }
}

export interface AdminHealthDeps {
  db: RodeoDb;
  rodeoHome: string;
  getMeshStatus: () => MeshStatus;
  getRealtimeStats: () => AdminRealtimeHealth;
  isAuthorized?: () => Promise<boolean> | boolean;
  telemetry: AdminTelemetry;
  relayDirectoryUrl?: string;
  relayCallbacks?: RelayProbeCallbacks;
}

const DEFAULT_FOUNDER_HANDLES = ['lsgrep'];

function csvSet(raw?: string): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isFounderIdentity(account?: { email?: string; handle?: string } | null): boolean {
  if (process.env.RODEO_ADMIN === '1') return true;
  if (!account) return false;
  const emails = csvSet(process.env.RODEO_ADMIN_EMAILS);
  const handles = csvSet(process.env.RODEO_ADMIN_HANDLES);
  if (!emails.size && !handles.size) {
    for (const h of DEFAULT_FOUNDER_HANDLES) handles.add(h);
  }
  if (account.email && emails.has(account.email.trim().toLowerCase())) return true;
  if (account.handle && handles.has(account.handle.trim().toLowerCase())) return true;
  return false;
}

export class AdminHealthService {
  private relayCache?: { expiresAt: number; data: Omit<AdminRelayHealth, 'mesh'> };
  private readonly directoryUrl: string;
  private readonly fetchDirectory: NonNullable<RelayProbeCallbacks['fetchDirectory']>;
  private readonly probeTcp: NonNullable<RelayProbeCallbacks['probeTcp']>;
  private readonly probeHttp: NonNullable<RelayProbeCallbacks['probeHttp']>;

  constructor(private readonly deps: AdminHealthDeps) {
    this.directoryUrl =
      deps.relayDirectoryUrl ?? process.env.RODEO_RELAY_DIRECTORY_URL ?? DEFAULT_RELAY_DIRECTORY_URL;
    this.fetchDirectory = deps.relayCallbacks?.fetchDirectory ?? defaultFetchDirectory;
    this.probeTcp = deps.relayCallbacks?.probeTcp ?? defaultProbeTcp;
    this.probeHttp = deps.relayCallbacks?.probeHttp ?? defaultProbeHttp;
  }

  async collect(forceProbe = false): Promise<AdminHealthSnapshot> {
    const [relays] = await Promise.all([this.collectRelays(forceProbe)]);
    const system = this.collectSystem();
    const database = this.collectDatabase();
    const realtime = this.deps.getRealtimeStats();
    const http = this.deps.telemetry.httpSnapshot();
    const errors = this.collectErrors();
    const { overallStatus, issues } = this.evaluateHealth({ system, database, http, relays, errors });

    return {
      collectedAt: new Date().toISOString(),
      overallStatus,
      issues,
      system,
      database,
      realtime,
      http,
      relays,
      errors,
    };
  }

  private collectSystem(): AdminSystemHealth {
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const [l1, l5, l15] = os.loadavg();

    return {
      platform: os.platform(),
      arch: os.arch(),
      nodeVersion: process.version,
      hostname: os.hostname(),
      uptimeSec: Math.floor(process.uptime()),
      osUptimeSec: Math.floor(os.uptime()),
      cpuCount: os.cpus().length || 1,
      loadAvg: [round1(l1), round1(l5), round1(l15)],
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
        systemTotalBytes: totalMem,
        systemFreeBytes: freeMem,
        systemUsedPercent: totalMem ? round1((usedMem / totalMem) * 100) : 0,
        heapUsedPercent: mem.heapTotal ? round1((mem.heapUsed / mem.heapTotal) * 100) : 0,
      },
      eventLoop: this.deps.telemetry.eventLoopSnapshot(),
    };
  }

  private collectDatabase(): AdminDatabaseHealth {
    const sqlite = this.deps.db.db;
    const t0 = performance.now();
    sqlite.prepare('SELECT 1').get();
    const queryLatencyMs = round1(performance.now() - t0);

    const journalRow = sqlite.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    const countOf = (sql: string, ...params: string[]) => {
      try {
        const row = sqlite.prepare(sql).get(...params) as { n?: number } | undefined;
        return Number(row?.n ?? 0);
      } catch {
        return 0;
      }
    };

    const since24h = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    const statSize = (filePath: string) => {
      try {
        return fs.statSync(filePath).size;
      } catch {
        return 0;
      }
    };

    return {
      name: path.basename(this.deps.db.dbPath),
      sizeBytes: statSize(this.deps.db.dbPath),
      walSizeBytes: statSize(`${this.deps.db.dbPath}-wal`),
      journalMode: String(journalRow?.journal_mode ?? 'unknown'),
      queryLatencyMs,
      counts: {
        projects: countOf('SELECT COUNT(*) AS n FROM projects'),
        runs: countOf('SELECT COUNT(*) AS n FROM runs'),
        activeRuns: countOf("SELECT COUNT(*) AS n FROM runs WHERE status IN ('running', 'collaborating')"),
        failedRuns24h: countOf("SELECT COUNT(*) AS n FROM runs WHERE status = 'error' AND started_at >= ?", since24h),
        routines: countOf('SELECT COUNT(*) AS n FROM routines'),
        inboxOpen: countOf("SELECT COUNT(*) AS n FROM inbox_items WHERE status IN ('open', 'unread')"),
        logEntries: countOf('SELECT COUNT(*) AS n FROM system_log'),
      },
    };
  }

  private collectErrors(): AdminErrorHealth {
    const entries = this.deps.db.activity.recent(0);
    const bySourceMap = new Map<string, { errors: number; warnings: number }>();
    const recent: SystemLogEntry[] = [];
    let totalErrors = 0;
    let totalWarnings = 0;

    for (const entry of entries) {
      if (entry.level !== 'error' && entry.level !== 'warning') continue;
      if (entry.level === 'error') totalErrors++;
      else totalWarnings++;

      const bucket = bySourceMap.get(entry.source) ?? { errors: 0, warnings: 0 };
      if (entry.level === 'error') bucket.errors++;
      else bucket.warnings++;
      bySourceMap.set(entry.source, bucket);

      if (recent.length < 60) {
        recent.push(entry);
      }
    }

    const bySource = [...bySourceMap.entries()]
      .map(([source, counts]) => ({ source, ...counts }))
      .sort((a, b) => b.errors - a.errors || b.warnings - a.warnings);

    return { totalErrors, totalWarnings, bySource, recent };
  }

  private async collectRelays(forceProbe: boolean): Promise<AdminRelayHealth> {
    const meshStatus = this.deps.getMeshStatus();
    const mesh: AdminRelayHealth['mesh'] = {
      enabled: meshStatus.enabled,
      connected: meshStatus.connected,
      activeRelay: meshStatus.relay,
      webTransport: meshStatus.webTransport,
      addr: meshStatus.addr,
      peersTotal: meshStatus.peers.length,
      peersReady: meshStatus.peers.filter((p) => p.ready).length,
      error: meshStatus.error,
      peers: meshStatus.peers,
    };

    const now = Date.now();
    if (!forceProbe && this.relayCache && now < this.relayCache.expiresAt) {
      return { ...this.relayCache.data, mesh };
    }

    let directoryReachable = false;
    let directoryError: string | undefined;
    const candidates: CandidateRelay[] = [];

    try {
      const remoteList = await this.fetchDirectory(this.directoryUrl);
      directoryReachable = true;
      for (const entry of remoteList) {
        const url = sanitizeRelayUrl(entry.url);
        if (!url) continue;
        candidates.push({
          id: entry.id?.trim() || new URL(url).host,
          url,
          region: entry.region?.trim() || undefined,
          status: entry.status === 'draining' ? 'draining' : 'active',
          source: 'directory',
        });
      }
    } catch (err) {
      directoryError = err instanceof Error ? err.message : String(err);
    }

    for (const local of readLocalRelays(this.deps.rodeoHome)) {
      candidates.push(local);
    }

    if (mesh.activeRelay) {
      const activeUrl = sanitizeRelayUrl(mesh.activeRelay);
      if (activeUrl) {
        candidates.push({
          id: new URL(activeUrl).host,
          url: activeUrl,
          status: 'active',
          source: 'active',
        });
      }
    }

    candidates.push({
      id: 'primary',
      url: RELAY_URL,
      status: 'active',
      source: 'default',
    });

    // Deduplicate by URL, keeping the highest-priority metadata (directory/local/active before default).
    const deduped = new Map<string, CandidateRelay>();
    for (const candidate of candidates) {
      if (!deduped.has(candidate.url)) {
        deduped.set(candidate.url, candidate);
      }
    }

    const probedAt = new Date().toISOString();
    const endpoints: RelayProbeResult[] = await Promise.all(
      [...deduped.values()].map(async (ep) => {
        const [tcp, http] = await Promise.all([this.probeTcp(ep.url), this.probeHttp(ep.url)]);
        const reachable = tcp.ok || http.ok;
        const primaryRtt = tcp.rttMs ?? http.rttMs;
        return {
          id: ep.id,
          url: ep.url,
          region: ep.region,
          status: ep.status,
          source: ep.source,
          reachable,
          tcpRttMs: tcp.rttMs,
          httpRttMs: http.rttMs,
          speedGrade: gradeRelayLatency(reachable, primaryRtt),
          checkedAt: probedAt,
          error: reachable ? undefined : tcp.error || http.error,
        };
      })
    );

    endpoints.sort((a, b) => {
      if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
      const aRtt = a.tcpRttMs ?? a.httpRttMs ?? Infinity;
      const bRtt = b.tcpRttMs ?? b.httpRttMs ?? Infinity;
      return aRtt - bRtt;
    });

    const data: Omit<AdminRelayHealth, 'mesh'> = {
      directoryUrl: this.directoryUrl,
      directoryReachable,
      directoryError,
      probedAt,
      endpoints,
    };
    this.relayCache = { expiresAt: now + RELAY_CACHE_TTL_MS, data };
    return { ...data, mesh };
  }

  private evaluateHealth(input: {
    system: AdminSystemHealth;
    database: AdminDatabaseHealth;
    http: AdminHttpPerf;
    relays: AdminRelayHealth;
    errors: AdminErrorHealth;
  }): { overallStatus: HealthSeverity; issues: string[] } {
    const issues: string[] = [];
    let severity: HealthSeverity = 'healthy';
    const escalate = (next: HealthSeverity, reason: string) => {
      issues.push(reason);
      if (next === 'critical' || (next === 'degraded' && severity === 'healthy')) {
        severity = next;
      }
    };

    if (input.http.serverErrorCount > 0 && input.http.errorRatePercent >= 10) {
      escalate('critical', `Elevated HTTP error rate (${input.http.errorRatePercent}% · ${input.http.serverErrorCount} 5xx)`);
    } else if (input.http.serverErrorCount > 0) {
      escalate('degraded', `${input.http.serverErrorCount} HTTP 5xx server ${input.http.serverErrorCount === 1 ? 'error' : 'errors'} recorded`);
    }

    if (input.system.eventLoop.p95Ms >= 250) {
      escalate('critical', `High event loop lag (p95 ${input.system.eventLoop.p95Ms} ms)`);
    } else if (input.system.eventLoop.p95Ms >= 100) {
      escalate('degraded', `Elevated event loop lag (p95 ${input.system.eventLoop.p95Ms} ms)`);
    }

    if (input.system.memory.systemUsedPercent >= 95) {
      escalate('critical', `System memory pressure (${input.system.memory.systemUsedPercent}% used)`);
    } else if (input.system.memory.systemUsedPercent >= 88) {
      escalate('degraded', `High system memory usage (${input.system.memory.systemUsedPercent}% used)`);
    }

    if (input.database.queryLatencyMs >= 100) {
      escalate('degraded', `Slow SQLite query latency (${input.database.queryLatencyMs} ms)`);
    }

    if (input.relays.mesh.enabled && !input.relays.mesh.connected) {
      escalate('degraded', input.relays.mesh.error ? `Mesh disconnected: ${input.relays.mesh.error}` : 'Mesh enabled but disconnected');
    }

    const reachableRelays = input.relays.endpoints.filter((r) => r.reachable);
    if (input.relays.endpoints.length > 0 && reachableRelays.length === 0) {
      escalate('degraded', 'No relay endpoints reachable');
    }

    return { overallStatus: severity, issues };
  }
}

export function registerAdminHealthRoutes(app: FastifyInstance, deps: Omit<AdminHealthDeps, 'telemetry'>) {
  const telemetry = new AdminTelemetry();
  const service = new AdminHealthService({ ...deps, telemetry });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url;
    if (!route?.startsWith('/api/') || req.method === 'OPTIONS') return;
    if (route === '/api/system/admin-health' || route === '/api/system/admin-health/reset' || route === '/api/health') {
      return;
    }
    telemetry.recordHttp(req.method, route, reply.statusCode, reply.elapsedTime);
  });

  app.addHook('onClose', async () => {
    telemetry.close();
  });

  app.get<{ Querystring: { probe?: string } }>('/api/system/admin-health', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (deps.isAuthorized && !(await deps.isAuthorized())) {
      return reply.code(403).send({ error: 'Founder access required.' });
    }
    return service.collect(req.query.probe === '1');
  });

  app.post('/api/system/admin-health/reset', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (deps.isAuthorized && !(await deps.isAuthorized())) {
      return reply.code(403).send({ error: 'Founder access required.' });
    }
    telemetry.reset();
    return service.collect(false);
  });

  return { telemetry, service };
}
