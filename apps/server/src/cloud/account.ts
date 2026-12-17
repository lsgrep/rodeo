import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { join } from 'node:path';
import { GoTrueClient, type User } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config.js';
import { DeviceKey } from './deviceKey.js';
import { FileStorage } from './fileStorage.js';

const DEVICE = 'rodeo-device';

type Device = { id: string; name: string };

export type CloudStatus =
  | { signedIn: false }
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

function platform(): string {
  return (process.platform === 'darwin' ? 'macOS' : process.platform) + ' ' + process.arch;
}

function identity(user: User) {
  const meta = user.user_metadata as Record<string, string | undefined>;
  return {
    name: meta.full_name || meta.name || meta.user_name || user.email || 'Rodeo user',
    email: user.email,
    handle: meta.user_name,
  };
}

// The signed-in Rodeo cloud account and this Mac's registration. The session host
// is the only process that refreshes tokens, so the CLI and web UI never race it.
export class CloudAccount {
  private readonly storage: FileStorage;
  private readonly auth: GoTrueClient;
  // The session is saved before this Mac is registered, so status waits for both.
  private finishing: Promise<unknown> = Promise.resolve();

  constructor(private readonly home: string) {
    this.storage = new FileStorage(join(home, 'cloud.json'));
    this.auth = new GoTrueClient({
      url: SUPABASE_URL + '/auth/v1',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + SUPABASE_PUBLISHABLE_KEY },
      storageKey: 'rodeo-cloud',
      storage: this.storage,
      flowType: 'pkce',
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
  }

  async startLogin(callbackUrl: string): Promise<string> {
    const { data, error } = await this.auth.signInWithOAuth({
      provider: 'github',
      options: { redirectTo: callbackUrl, skipBrowserRedirect: true },
    });
    if (error) throw error;
    return data.url;
  }

  async finishLogin(code: string): Promise<CloudStatus> {
    const work = (async () => {
      const { error } = await this.auth.exchangeCodeForSession(code);
      if (error) throw error;
      await this.registerDevice();
    })();
    this.finishing = work.catch(() => {});
    await work;
    return this.status();
  }

  async status(): Promise<CloudStatus> {
    await this.finishing;
    const { data } = await this.auth.getSession();
    const user = data.session?.user;
    if (!user) return { signedIn: false };
    const device = this.storage.getItem(DEVICE);
    return { signedIn: true, account: identity(user), device: device ? JSON.parse(device) : null };
  }

  // A current access token for the mesh sidecar, refreshed here if it is about to expire.
  async accessToken(): Promise<{ access_token: string; expires_at?: number } | null> {
    await this.finishing;
    const { data } = await this.auth.getSession();
    return data.session ? { access_token: data.session.access_token, expires_at: data.session.expires_at } : null;
  }

  async logout(): Promise<void> {
    // Revokes the refresh token. The device stays registered until revoked on the dashboard.
    await this.auth.signOut();
    this.storage.removeItem(DEVICE);
  }

  private async registerDevice(): Promise<Device> {
    const { data } = await this.auth.getSession();
    if (!data.session) throw Error('Sign in before registering this Mac.');
    const db = new PostgrestClient(SUPABASE_URL + '/rest/v1', {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + data.session.access_token },
    });

    let key = DeviceKey.load(this.home);
    const existing = await db
      .from('devices')
      .select('id, name, revoked_at')
      .eq('public_key', key.publicKey)
      .maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data && !existing.data.revoked_at) return this.saveDevice(existing.data);
    if (existing.data) key = key.rotate();

    const insert = (publicKey: string) =>
      db
        .from('devices')
        .insert({ name: deviceName(), public_key: publicKey, platform: platform() })
        .select('id, name')
        .single();
    let created = await insert(key.publicKey);
    // The key is registered to another account, so this Mac needs a fresh identity.
    if (created.error?.code === '23505') created = await insert(key.rotate().publicKey);
    if (created.error) throw created.error;
    return this.saveDevice(created.data);
  }

  private saveDevice(device: Device): Device {
    const saved = { id: device.id, name: device.name };
    this.storage.setItem(DEVICE, JSON.stringify(saved));
    return saved;
  }
}
