export const API_ORIGIN = 'https://api.rdo.run';

// https://developers.openai.com/api/docs/models/gpt-live-transcribe
export const dictationUsdPerMinute = 0.017;
const dictationCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 3,
});

export function formatDictationCost(audioSeconds: number): string {
  if (!Number.isFinite(audioSeconds) || audioSeconds < 0) return '—';
  const usd = (audioSeconds / 60) * dictationUsdPerMinute;
  return usd > 0 && usd < 0.001 ? '<$0.001' : dictationCurrency.format(usd);
}

// Monitoring is separate from the public directory. Never send a bearer token
// to a URL learned from an endpoint probe.
export const relayServers = [
  { role: 'Primary', host: 'api.rdo.run', location: 'Tokyo · Google Cloud', path: '/v1/admin/health' },
  { role: 'Standby', host: 'relay-us.rdo.run', location: 'N. Virginia · AWS Lightsail', path: '/v1/admin/relays/us/health' },
] as const;

interface RelayEndpointProbe {
  id: string;
  url: string;
  region?: string;
  status: string;
  reachable: boolean;
  tcpRttMs: number | null;
  httpRttMs: number | null;
  speedGrade: 'fast' | 'good' | 'slow' | 'offline';
  checkedAt: string;
  error?: string;
}

interface RelayConnectionInfo {
  deviceId: string;
  name: string;
  ownerPrefix: string;
  kind: 'host' | 'client' | 'gateway' | string;
  transport: 'webtransport' | 'websocket' | string;
  remoteAddr?: string;
  connectedAt: string;
  connectedSec: number;
  lastActivitySec: number;
  framesIn: number;
  framesOut: number;
  bytesIn: number;
  bytesOut: number;
  outQueue: number;
  ctrlQueue: number;
}

interface GatewaySessionInfo {
  deviceName: string;
  host: string;
  activeRequests: number;
  expiresInSec: number;
}

interface ProductionAdminHealth {
  collectedAt: string;
  overallStatus: 'healthy' | 'degraded' | 'critical';
  issues: string[];
  relay: {
    startedAt: string;
    uptimeSec: number;
    connectedDevices: number;
    connectedAccounts: number;
    webTransportSessions: number;
    activeHandshakes: number;
    traffic: {
      Sent: number;
      Received: number;
      Diverted: number;
      QueueFull: number;
      SendErrors: number;
      SocketDrops: number;
      TunnelDrops: number;
    };
    connections?: RelayConnectionInfo[];
    recentErrors: Array<{
      timestamp: string;
      source: string;
      level: string;
      message: string;
    }>;
  };
  gateway?: {
    dictation?: {
      active: number;
      completed: number;
      noSpeech: number;
      failed: number;
      audioSeconds: number;
    };
    activeSessions: number;
    activeAccounts: number;
    activeWorkspaces: number;
    browserWebTransport: boolean;
    sessions: GatewaySessionInfo[];
  };
  runtime: {
    goVersion: string;
    goos: string;
    goarch: string;
    numCpu: number;
    goroutines: number;
    heapAllocBytes: number;
    heapInuseBytes: number;
    heapSysBytes: number;
    sysBytes: number;
    numGc: number;
    lastGcPauseMs: number;
  };
  endpoints: RelayEndpointProbe[];
}

export type RelayState =
  | { data: ProductionAdminHealth; error?: never }
  | { data?: never; error: string; status?: number };

export async function readRelay(
  server: typeof relayServers[number],
  token: string,
  probe: boolean,
): Promise<RelayState> {
  try {
    const res = await fetch(API_ORIGIN + server.path + (probe ? '?probe=1' : ''), {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { status: res.status, error: `HTTP ${res.status}` };
    const data: ProductionAdminHealth = await res.json();
    if (!data.relay?.traffic || !data.runtime || !Array.isArray(data.issues) ||
        !Array.isArray(data.relay.recentErrors) || !Array.isArray(data.endpoints) ||
        !Number.isFinite(Date.parse(data.collectedAt))) {
      return { error: 'Invalid telemetry' };
    }
    return { data };
  } catch (error) {
    return { error: error instanceof Error && error.name === 'TimeoutError' ? 'Timed out' : 'Telemetry unavailable' };
  }
}
