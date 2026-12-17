export type Health = { ok: true; repoRoot: string };

export type MeshStatus = {
  enabled: boolean;
  connected: boolean;
  addr?: string;
  peers: { deviceId: string; name: string; addr: string; ready: boolean; epoch: number }[];
  error?: string;
};

export type CloudStatus =
  | { signedIn: false }
  | {
      signedIn: true;
      account: { name: string; email?: string; handle?: string };
      device: { id: string; name: string } | null;
      mesh?: MeshStatus;
    };

// The local Rodeo server's HTTP API, as seen from the terminal.
export class LocalRodeo {
  constructor(readonly baseUrl: string, private readonly send = fetch) {}

  async health(): Promise<Health | null> {
    try {
      const res = await this.send(this.baseUrl + '/api/health');
      return res.ok ? ((await res.json()) as Health) : null;
    } catch {
      return null;
    }
  }

  status(): Promise<CloudStatus> {
    return this.request('GET', '/api/cloud/status');
  }

  async login(): Promise<string> {
    return (await this.request<{ url: string }>('POST', '/api/cloud/login')).url;
  }

  async logout(): Promise<void> {
    await this.request('POST', '/api/cloud/logout');
  }

  async connect(): Promise<void> {
    await this.request('POST', '/api/cloud/connect');
  }

  async disconnect(): Promise<void> {
    await this.request('POST', '/api/cloud/disconnect');
  }

  private async request<T>(method: 'GET' | 'POST', path: string): Promise<T> {
    const res = await this.send(this.baseUrl + path, { method });
    // The session host keeps running old code until it restarts.
    if (res.status === 404) throw Error('The running Rodeo is older than this CLI. Restart Rodeo, then try again.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Error((body as { error?: string }).error ?? `Rodeo answered ${res.status} for ${path}`);
    return body as T;
  }
}
