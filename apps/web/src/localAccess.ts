import { useEffect, useState } from 'react';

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

export function useImageUrl(path?: string) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!path || !localToken()) return;
    const controller = new AbortController();
    let object: string | undefined;
    setUrl(undefined);
    void apiFetch(path, { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (!controller.signal.aborted && /^image\/(png|jpeg|webp)$/.test(blob.type)) {
        object = URL.createObjectURL(blob);
        setUrl(object);
      }
    }).catch(() => {});
    return () => {
      controller.abort();
      if (object) URL.revokeObjectURL(object);
    };
  }, [path]);
  return localToken() ? url : path;
}

export function useScreenshot(id?: string) {
  return useImageUrl(id ? '/api/investigation-screenshots/' + encodeURIComponent(id) : undefined);
}
