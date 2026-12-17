export const DEFAULT_NEXT = '/dashboard';

export type CallbackResult =
  | { kind: 'code'; code: string }
  | { kind: 'error'; message: string }
  | { kind: 'none' };

// Only follow same-site paths after sign-in, never another origin.
export function safeNext(value: string | null): string {
  if (!value || /[\x00-\x1f\x7f]/.test(value) || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return DEFAULT_NEXT;
  return value;
}

// Supabase returns the PKCE code in the query and errors in the query or the hash.
export function readCallback(search: string, hash: string): CallbackResult {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const error = query.get('error') ?? fragment.get('error');
  if (error) {
    const message = query.get('error_description') ?? fragment.get('error_description') ?? error;
    return { kind: 'error', message };
  }
  const code = query.get('code');
  return code ? { kind: 'code', code } : { kind: 'none' };
}
