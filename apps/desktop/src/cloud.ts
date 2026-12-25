import { readAuthToken } from './server.js';

export type LoginProvider = 'github' | 'google';

export type MeshPeer = {
  deviceId: string;
  name: string;
  addr: string;
  ready: boolean;
  epoch: number;
};

export type MeshStatus = {
  enabled: boolean;
  connected: boolean;
  addr?: string;
  peers: MeshPeer[];
  error?: string;
};

export type CloudStatus =
  | { signedIn: false; loginError?: string }
  | {
      signedIn: true;
      account: { name: string; email?: string; handle?: string };
      device: { id: string; name: string } | null;
      mesh?: MeshStatus;
    };

async function cloudFetch<T>(
  baseUrl: string,
  method: 'GET' | 'POST',
  endpoint: string,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const token = readAuthToken(dataDir);
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(`${baseUrl}${endpoint}`, {
      method,
      headers,
      signal: controller.signal,
      redirect: 'error',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (body as { error?: string }).error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function getCloudStatus(
  baseUrl: string,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudStatus | null> {
  try {
    return await cloudFetch<CloudStatus>(baseUrl, 'GET', '/api/cloud/status', dataDir, fetchImpl);
  } catch {
    return null;
  }
}

export async function startCloudLogin(
  baseUrl: string,
  provider: LoginProvider,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const query = provider === 'google' ? '?provider=google' : '?provider=github';
  const { url } = await cloudFetch<{ url: string }>(
    baseUrl,
    'POST',
    `/api/cloud/login${query}`,
    dataDir,
    fetchImpl,
  );
  return url;
}

export async function connectCloud(
  baseUrl: string,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MeshStatus> {
  return cloudFetch<MeshStatus>(baseUrl, 'POST', '/api/cloud/connect', dataDir, fetchImpl);
}

export async function disconnectCloud(
  baseUrl: string,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MeshStatus> {
  return cloudFetch<MeshStatus>(baseUrl, 'POST', '/api/cloud/disconnect', dataDir, fetchImpl);
}

export async function logoutCloud(
  baseUrl: string,
  dataDir?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await cloudFetch<{ signedIn: false }>(baseUrl, 'POST', '/api/cloud/logout', dataDir, fetchImpl);
}

export function formatCloudSummary(status: CloudStatus | null, pendingAction?: string): {
  accountLabel: string;
  pairLabel?: string;
} {
  if (pendingAction === 'login') {
    return { accountLabel: 'Account: Waiting for browser sign-in…' };
  }
  if (!status) {
    return { accountLabel: 'Account: Unavailable' };
  }
  if (!status.signedIn) {
    return { accountLabel: 'Account: Not signed in' };
  }

  const name = status.account.name || status.account.handle || status.account.email || 'Signed in';
  const accountLabel = status.device ? `Account: ${name} (${status.device.name})` : `Account: ${name}`;

  if (pendingAction === 'connect') {
    return { accountLabel, pairLabel: 'Pairing: Connecting…' };
  }
  if (pendingAction === 'disconnect') {
    return { accountLabel, pairLabel: 'Pairing: Disconnecting…' };
  }

  const mesh = status.mesh;
  if (mesh?.connected) {
    const readyPeers = mesh.peers.filter((p) => p.ready).length;
    const totalPeers = mesh.peers.length;
    const peerInfo =
      totalPeers > 0
        ? ` · ${readyPeers}/${totalPeers} device${totalPeers === 1 ? '' : 's'}`
        : '';
    return { accountLabel, pairLabel: `Paired & Connected${peerInfo}` };
  }
  if (mesh?.error) {
    return { accountLabel, pairLabel: `Paired: Disconnected` };
  }
  return { accountLabel, pairLabel: 'Devices: Not connected' };
}
