import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { join } from 'node:path';
import { GoTrueClient, type User } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config.js';
import { DeviceKey } from './deviceKey.js';
import { FileStorage } from './fileStorage.js';

const DEVICE = 'rodeo-device';
const SESSION = 'rodeo-cloud';

class PairingConflict extends Error {
  constructor() {
    super('This Mac is already paired. Use the original Rodeo account or revoke the Mac at https://rdo.run/dashboard from that account first.');
  }
}

type Device = { id: string; name: string };

export type CloudStatus =
  | { signedIn: false; loginError?: string }
  | {
      signedIn: true;
      account: { name: string; email?: string; handle?: string };
      device: Device | null;
    };

function deviceName(): string {
  if (process.platform === 'darwin') {
    try {
      return execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim().slice(0, 100);
    } catch {
      // Fall back to the host name below.
    }
  }
  return os.hostname().slice(0, 100);
}

export const machinePlatform = (process.platform === 'darwin' ? 'macOS' : process.platform) + ' ' + process.arch;

function identity(user: User) {
  const meta = user.user_metadata;
  const field = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
  const handle = field(meta.user_name);
  return {
    name: field(meta.full_name) || field(meta.name) || handle || user.email || 'Rodeo user',
    email: user.email,
    handle,
  };
}

// The signed-in Rodeo cloud account and this Mac's registration. The session host
// is the only process that refreshes tokens, so the CLI and web UI never race it.
export class CloudAccount {
  private readonly storage: FileStorage;
  private readonly auth: GoTrueClient;
  // The session is saved before this Mac is registered, so status waits for both.
  private finishing?: Promise<void>;
  private refreshing?: Promise<{ access_token: string; expires_at?: number } | null>;
  private loginError?: string;

  constructor(private readonly home: string) {
    this.storage = new FileStorage(join(home, 'cloud.json'));
    this.auth = new GoTrueClient({
      url: SUPABASE_URL + '/auth/v1',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + SUPABASE_PUBLISHABLE_KEY },
      storageKey: SESSION,
      storage: this.storage,
      flowType: 'pkce',
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
  }

  async startLogin(callbackUrl: string, provider: 'github' | 'google' = 'github'): Promise<string> {
    if (this.finishing) throw Error('This Mac is already finishing sign-in.');
    this.loginError = undefined;
    const { data, error } = await this.auth.signInWithOAuth({
      provider,
      options: { redirectTo: callbackUrl, skipBrowserRedirect: true, scopes: provider === 'google' ? 'openid' : undefined },
    });
    if (error) throw error;
    return data.url;
  }

  async finishLogin(code: string): Promise<CloudStatus> {
    if (this.finishing) throw Error('This Mac is already finishing sign-in.');
    const work = this.exchangeAndRegister(code);
    this.finishing = work.catch(() => {});
    try {
      await work;
    } finally {
      this.finishing = undefined;
    }
    return this.status();
  }

  private async exchangeAndRegister(code: string): Promise<void> {
    const { data } = await this.auth.getSession();
    if (data.session && this.storage.getItem(DEVICE)) throw Error('This Mac is already signed in.');
    const { error } = await this.auth.exchangeCodeForSession(code);
    if (error) throw error;
    this.loginError = undefined;
    this.storage.removeItem(DEVICE);
    try {
      await this.registerDevice();
    } catch (err) {
      // Supabase saves a session before the device insert. Do not report a
      // successful login or leave a token for the mesh if registration failed.
      this.loginError = err instanceof PairingConflict ? err.message : 'Could not register this Mac. Please try signing in again.';
      await this.auth.signOut({ scope: 'local' }).catch(() => {});
      this.storage.removeItem(SESSION);
      throw Error(this.loginError);
    }
  }

  async status(): Promise<CloudStatus> {
    await this.finishing;
    const { data } = await this.auth.getSession();
    const user = data.session?.user;
    if (!user) return this.loginError ? { signedIn: false, loginError: this.loginError } : { signedIn: false };
    const device = this.storage.getItem(DEVICE);
    return { signedIn: true, account: identity(user), device: device ? JSON.parse(device) : null };
  }

  // A current access token for the mesh sidecar, refreshed here if it is about to expire.
  // Never returns an already-expired JWT (e.g. right after waking from sleep before Wi-Fi is up).
  async accessToken(): Promise<{ access_token: string; expires_at?: number } | null> {
    await this.finishing;
    const { data } = await this.auth.getSession();
    const session = data.session;
    if (!session) return null;
    if (session.expires_at && session.expires_at - Date.now() / 1000 < 300) {
      if (!this.refreshing) {
        const work = this.refreshExpiringSession(session).finally(() => {
          if (this.refreshing === work) this.refreshing = undefined;
        });
        this.refreshing = work;
      }
      return this.refreshing;
    }
    return { access_token: session.access_token, expires_at: session.expires_at };
  }

  private async refreshExpiringSession(
    fallback: { access_token: string; expires_at?: number },
  ): Promise<{ access_token: string; expires_at?: number } | null> {
    const refreshed = await this.auth.refreshSession().catch(() => null);
    const latest = refreshed?.data.session ?? fallback;
    if (latest.expires_at && latest.expires_at <= Date.now() / 1000) return null;
    return { access_token: latest.access_token, expires_at: latest.expires_at };
  }

  async logout(): Promise<void> {
    await this.finishing;
    this.loginError = undefined;
    // Keep the dashboard session available to revoke this Mac if transferring it.
    const { error } = await this.auth.signOut({ scope: 'local' });
    if (error) throw error;
    this.storage.removeItem(DEVICE);
  }

  private async registerDevice(): Promise<Device> {
    const { data } = await this.auth.getSession();
    if (!data.session) throw Error('Sign in before registering this Mac.');
    const db = new PostgrestClient(SUPABASE_URL + '/rest/v1', {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + data.session.access_token },
    });

    let key = DeviceKey.load(this.home);
    const lookup = () => db
      .from('devices')
      .select('id, name, revoked_at')
      .eq('public_key', key.publicKey)
      .maybeSingle();
    const insert = (publicKey: string) =>
      db
        .from('devices')
        .insert({ name: deviceName(), public_key: publicKey, platform: machinePlatform })
        .select('id, name')
        .single();
    const existing = await lookup();
    if (existing.error) throw existing.error;
    if (existing.data && !existing.data.revoked_at) return this.saveDevice(existing.data);

    // A revoked key stays retired. For a previous owner, RLS hides the row
    // and the database signals revocation without revealing the owner's ID.
    if (existing.data) key = key.rotate();
    let created = await insert(key.publicKey);
    if (!existing.data && created.error?.code === '23505' && created.error.hint === 'rodeo_device_key_revoked') {
      key = key.rotate();
      created = await insert(key.publicKey);
    }
    if (created.error?.code === 'PT409' || created.error?.code === '23505') {
      // Another login may have completed between the lookup and insert.
      const winner = await lookup();
      if (winner.error) throw winner.error;
      if (winner.data && !winner.data.revoked_at) return this.saveDevice(winner.data);
      throw new PairingConflict();
    }
    if (created.error) throw created.error;
    return this.saveDevice(created.data);
  }

  private saveDevice(device: Device): Device {
    const saved = { id: device.id, name: device.name };
    this.storage.setItem(DEVICE, JSON.stringify(saved));
    return saved;
  }
}
