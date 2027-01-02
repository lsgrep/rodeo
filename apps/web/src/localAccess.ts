import { useEffect, useState } from 'react';
import { e2eApiFetch, isBrowserE2eActive } from './e2e/browserE2eClient';

const key = 'rodeo.local.access';

export function localToken() {
  if (typeof window === 'undefined' || !['127.0.0.1', 'localhost'].includes(window.location.hostname)) return null;
  return window.sessionStorage.getItem(key);
}

export async function unlock(token: string) {
  const response = await fetch('/api/health', { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' });
  if (!response.ok || !(await response.json()).ok) throw Error('Could not unlock Rodeo. Check the current token.');
  sessionStorage.setItem(key, token);
}

export async function apiFetch(url: string, init?: RequestInit) {
  if (isBrowserE2eActive()) return e2eApiFetch(url, init);
  const token = localToken();
  if (!token) return fetch(url, init);
  if (!url.startsWith('/api/')) throw Error('Invalid local API URL');
  const headers = new Headers(init?.headers);
  headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(url, { ...init, headers, redirect: 'error' });
  if (response.status === 401 && localToken() === token) {
    sessionStorage.removeItem(key);
    window.dispatchEvent(new Event('rodeo:lock'));
  }
  return response;
}

// Remote media elements can use the gateway session directly when unencrypted,
// including Range requests. Locally or under Browser E2E, only apiFetch can
// authenticate or decrypt the bytes into a Blob URL.
export function useMediaUrl(path?: string, mediaType?: string) {
  const authenticatedFetch = !!localToken() || isBrowserE2eActive();
  const [result, setResult] = useState<{ path: string; url?: string; failed?: boolean }>();
  useEffect(() => {
    if (!path || !authenticatedFetch) return;
    const controller = new AbortController();
    let object: string | undefined;
    setResult(undefined);
    void apiFetch(path, { signal: controller.signal }).then(async response => {
      const type = response.headers.get('content-type');
      if (!response.ok || !type || (mediaType ? type !== mediaType : !/^image\/(png|jpeg|webp)$/.test(type))) {
        throw Error('Media unavailable');
      }
      const blob = await response.blob();
      if (!controller.signal.aborted) {
        object = URL.createObjectURL(blob);
        setResult({ path, url: object });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ path, failed: true });
    });
    return () => {
      controller.abort();
      if (object) URL.revokeObjectURL(object);
    };
  }, [path, authenticatedFetch, mediaType]);
  if (!authenticatedFetch) return { url: path, failed: false };
  return result && result.path === path ? result : {};
}

export function useImageUrl(path?: string) {
  return useMediaUrl(path).url;
}

export function useScreenshot(id?: string) {
  return useImageUrl(id ? '/api/investigation-screenshots/' + encodeURIComponent(id) : undefined);
}
