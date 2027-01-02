export const DEFAULT_NEXT = '/dashboard';

export type CallbackResult =
  | { kind: 'code'; code: string }
  | { kind: 'error'; message: string }
  | { kind: 'none' };

// Only follow same-site paths after sign-in, never another origin.
export function safeNext(value: string | null): string {
  if (!value || /[\x00-\x1f\x7f]/.test(value) || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return DEFAULT_NEXT;
  const { pathname } = new URL(value, 'https://rdo.run');
  if (/^\/(login|auth\/callback)(\/|$)/.test(pathname)) return DEFAULT_NEXT;
  return value;
}

// Supabase returns the PKCE code in the query and errors in the query or the hash.
export function readCallback(search: string, hash: string, messages = {
  loginCancelled: 'Sign-in canceled. You can try again.',
  retryLogin: 'Please try signing in again.',
  invalidLink: 'Invalid sign-in link. Try again.',
}): CallbackResult {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const error = query.get('error') ?? fragment.get('error');
  if (error) {
    const fallback = error === 'access_denied' ? messages.loginCancelled : messages.retryLogin;
    const message = query.get('error_description') || fragment.get('error_description') || fallback;
    return { kind: 'error', message };
  }
  if (query.getAll('code').length > 1) return { kind: 'error', message: messages.invalidLink };
  const code = query.get('code');
  return code ? { kind: 'code', code } : { kind: 'none' };
}

// Keep the entire destination in the fragment so snapshot tokens stay in the browser.
export function loginPath({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>, expired = false) {
  const next = safeNext(pathname + search + hash);
  const params = new URLSearchParams();
  if (next !== DEFAULT_NEXT) params.set('next', next);
  if (expired) params.set('expired', '1');
  return params.size ? '/login#' + params : '/login';
}

export function readLogin({ search, hash }: Pick<Location, 'search' | 'hash'>) {
  const fragment = new URLSearchParams(hash.slice(1));
  const next = safeNext(fragment.get('next') ?? new URLSearchParams(search).get('next'));
  const target = new URL(next, 'https://rdo.run');
  const snapshot = /^\/dashboard\/?$/.test(target.pathname) && new URLSearchParams(target.hash.slice(1)).has('snapshot');
  return { next, snapshot, expired: fragment.get('expired') === '1' };
}
