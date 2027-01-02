import type { SystemLogEntry } from './index.js';

export type HealthSeverity = 'healthy' | 'degraded' | 'critical';
export type RelaySpeedGrade = 'fast' | 'good' | 'slow' | 'offline';
export type RelayEndpointSource = 'directory' | 'local' | 'default' | 'active';

export interface RelayProbeResult {
  id: string;
  url: string;
  region?: string;
  status: 'active' | 'draining' | 'custom';
  source: RelayEndpointSource;
  reachable: boolean;
  tcpRttMs: number | null;
  httpRttMs: number | null;
  speedGrade: RelaySpeedGrade;
  checkedAt: string;
  error?: string;
}

export interface AdminMeshPeer {
  deviceId: string;
  name: string;
  addr: string;
  ready: boolean;
  epoch: number;
}

export interface AdminMeshHealth {
  enabled: boolean;
  connected: boolean;
  activeRelay?: string;
  webTransport?: boolean;
  addr?: string;
  peersTotal: number;
  peersReady: number;
  error?: string;
  peers: AdminMeshPeer[];
}

export interface AdminRelayHealth {
  directoryUrl: string;
  directoryReachable: boolean;
  directoryError?: string;
  probedAt: string;
  mesh: AdminMeshHealth;
  endpoints: RelayProbeResult[];
}

export interface AdminRoutePerf {
  method: string;
  route: string;
  count: number;
  errors: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
}

export interface AdminLatencyBucket {
  timestamp: string;
  requests: number;
  errors: number;
  avgMs: number;
  p95Ms: number;
}

export interface AdminHttpPerf {
  startedAt: string;
  totalRequests: number;
  errorCount: number;
  serverErrorCount: number;
  clientErrorCount: number;
  errorRatePercent: number;
  requestsPerMin: number;
  latencyMs: {
    avg: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  slowestRoutes: AdminRoutePerf[];
  recentBuckets: AdminLatencyBucket[];
}

export interface AdminSystemHealth {
  platform: string;
  arch: string;
  nodeVersion: string;
  hostname: string;
  uptimeSec: number;
  osUptimeSec: number;
  cpuCount: number;
  loadAvg: [number, number, number];
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
    systemTotalBytes: number;
    systemFreeBytes: number;
    systemUsedPercent: number;
    heapUsedPercent: number;
  };
  eventLoop: {
    meanMs: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
  };
}

export interface AdminDatabaseHealth {
  name: string;
  sizeBytes: number;
  walSizeBytes: number;
  journalMode: string;
  queryLatencyMs: number;
  counts: {
    projects: number;
    runs: number;
    activeRuns: number;
    failedRuns24h: number;
    routines: number;
    inboxOpen: number;
    logEntries: number;
  };
}

export interface AdminRealtimeHealth {
  wsClients: number;
  wsProgressStreams: number;
  activePtys: number;
  stateRevision: number;
}

export interface AdminErrorSourceSummary {
  source: string;
  errors: number;
  warnings: number;
}

export interface AdminErrorHealth {
  totalErrors: number;
  totalWarnings: number;
  bySource: AdminErrorSourceSummary[];
  recent: SystemLogEntry[];
}

export interface AdminHealthSnapshot {
  collectedAt: string;
  overallStatus: HealthSeverity;
  issues: string[];
  system: AdminSystemHealth;
  database: AdminDatabaseHealth;
  realtime: AdminRealtimeHealth;
  http: AdminHttpPerf;
  relays: AdminRelayHealth;
  errors: AdminErrorHealth;
}
