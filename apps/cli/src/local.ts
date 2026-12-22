import { SUPABASE_URL } from '../../server/src/cloud/config.js';

export type LoginProvider = 'github' | 'google';
export type Health = { ok: true; repoRoot: string };

export type MeshStatus = {
  enabled: boolean;
  connected: boolean;
  addr?: string;
  peers: { deviceId: string; name: string; addr: string; ready: boolean; epoch: number }[];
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

  async login(provider: LoginProvider = 'github'): Promise<string> {
    const path = provider === 'github' ? '/api/cloud/login' : '/api/cloud/login?provider=google';
    const { url } = await this.request<{ url: string }>('POST', path);
    if (provider === 'github') return url;
    const authorize = new URL(url);
    const params = authorize.searchParams;
    if (params.get('provider') === provider) return url;

    // A running pre-Google host ignores the query. Its PKCE verifier and
    // callback work for either provider. Only adapt its exact Supabase request.
    if (authorize.origin + authorize.pathname !== SUPABASE_URL + '/auth/v1/authorize' ||
        authorize.username || authorize.password || authorize.hash || params.size !== 4 ||
        params.get('provider') !== 'github' || params.get('redirect_to') !== this.baseUrl + '/auth/callback' ||
        params.get('code_challenge_method') !== 's256' || !/^[\w-]{43}$/.test(params.get('code_challenge') ?? '')) {
      throw Error('This session host does not support Google sign-in. Update and restart Rodeo, then try again.');
    }
    params.set('provider', provider);
    params.set('scopes', 'openid');
    return authorize.href;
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
