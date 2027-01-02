import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_STORAGE_KEY = 'rodeo:chunk-reload-at';
const RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unable to preload css/i,
  /chunkloaderror/i,
  /loading chunk [\w-]+ failed/i,
];

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') {
    return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error));
  }
  if (error instanceof Error) {
    if (error.name === 'ChunkLoadError') return true;
    if (CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error.message))) return true;
    const cause = (error as Error & { cause?: unknown }).cause;
    return cause ? isChunkLoadError(cause) : false;
  }
  if (typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') {
      return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
    }
  }
  return false;
}

export interface ChunkReloadOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
  reload?: () => void;
  cooldownMs?: number;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function reloadOnceForChunkError(options: ChunkReloadOptions = {}): boolean {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const now = (options.now ?? Date.now)();
  const cooldownMs = options.cooldownMs ?? RELOAD_COOLDOWN_MS;
  const reload = options.reload ?? (() => {
    if (typeof window !== 'undefined') window.location.reload();
  });

  try {
    const raw = storage?.getItem(RELOAD_STORAGE_KEY);
    const lastReloadAt = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(lastReloadAt) && now - lastReloadAt < cooldownMs) {
      return false;
    }
    storage?.setItem(RELOAD_STORAGE_KEY, String(now));
  } catch {
    // If sessionStorage is blocked, avoid an infinite reload loop.
    return false;
  }

  reload();
  return true;
}

export function installChunkErrorRecovery(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> | undefined = typeof window !== 'undefined' ? window : undefined,
  options: ChunkReloadOptions = {},
): () => void {
  if (!target) return () => {};
  const onPreloadError = (event: Event) => {
    if (reloadOnceForChunkError(options)) {
      event.preventDefault();
    }
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}

export function lazyWithRecovery<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  options: ChunkReloadOptions = {},
): LazyExoticComponent<T> {
  return lazy(() =>
    loader().catch((error) => {
      if (isChunkLoadError(error) && reloadOnceForChunkError(options)) {
        // Keep Suspense fallback visible while the browser reloads to the new build.
        return new Promise<{ default: T }>(() => {});
      }
      throw error;
    }),
  );
}
