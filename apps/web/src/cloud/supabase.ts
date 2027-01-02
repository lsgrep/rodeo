import { GoTrueClient, type User } from '@supabase/auth-js';
import { safeNext } from './callback';

// Public values. Row-level security guards account data.
export const SUPABASE_URL = 'https://kmiutwomiikkibyknaui.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_iav_i_-aANXJU2t88m0_Lg_vRoe6jAK';
const NEXT_KEY = 'rodeo.signin.next';

let client: GoTrueClient | undefined;

// Only the auth client, so the homepage avoids the REST, realtime and storage SDKs.
export function auth(): GoTrueClient {
  client ??= new GoTrueClient({
    url: SUPABASE_URL + '/auth/v1',
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + SUPABASE_PUBLISHABLE_KEY },
    storageKey: 'sb-kmiutwomiikkibyknaui-auth-token',
    flowType: 'pkce',
    detectSessionInUrl: false,
  });
  return client;
}

export type SignInProvider = 'google' | 'github';

export async function signIn(provider: SignInProvider, next: string): Promise<void> {
  sessionStorage.setItem(NEXT_KEY, safeNext(next));
  const { error } = await auth().signInWithOAuth({
    provider,
    options: {
      redirectTo: window.location.origin + '/auth/callback',
      // Supabase includes email and profile by default for Google.
      scopes: provider === 'google' ? 'openid' : undefined,
    },
  });
  if (error) throw error;
}

export function signInDestination(): string {
  return safeNext(sessionStorage.getItem(NEXT_KEY));
}

export function takeNext(): string {
  const next = signInDestination();
  sessionStorage.removeItem(NEXT_KEY);
  return next;
}

export async function currentUser(): Promise<User | null> {
  const { data } = await auth().getSession();
  return data.session?.user ?? null;
}

export type Identity = { name: string; handle?: string; email?: string; avatar?: string };

export function identity(user: User): Identity {
  const meta = user.user_metadata;
  const field = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
  const handle = field(meta.user_name);
  const avatar = field(meta.avatar_url);
  return {
    name: field(meta.full_name) || field(meta.name) || handle || user.email || 'Rodeo user',
    handle,
    email: user.email,
    // Keep the auth origin's image allowlist narrow. Other accounts use initials.
    avatar: avatar?.startsWith('https://avatars.githubusercontent.com/') ? avatar : undefined,
  };
}
