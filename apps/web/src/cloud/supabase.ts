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

export async function signInWithGitHub(next: string): Promise<void> {
  sessionStorage.setItem(NEXT_KEY, safeNext(next));
  const { error } = await auth().signInWithOAuth({
    provider: 'github',
    options: { redirectTo: window.location.origin + '/auth/callback' },
  });
  if (error) throw error;
}

export function takeNext(): string {
  const next = sessionStorage.getItem(NEXT_KEY);
  sessionStorage.removeItem(NEXT_KEY);
  return safeNext(next);
}

export async function currentUser(): Promise<User | null> {
  const { data } = await auth().getSession();
  return data.session?.user ?? null;
}

export type Identity = { name: string; handle?: string; email?: string; avatar?: string };

export function identity(user: User): Identity {
  const meta = user.user_metadata as Record<string, string | undefined>;
  return {
    name: meta.full_name || meta.name || meta.user_name || user.email || 'Rodeo user',
    handle: meta.user_name,
    email: user.email,
    avatar: meta.avatar_url,
  };
}
