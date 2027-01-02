import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  installChunkErrorRecovery,
  isChunkLoadError,
  reloadOnceForChunkError,
} from '../src/chunkRecovery.js';
import { ErrorBoundary } from '../src/components/ErrorBoundary.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

test('isChunkLoadError recognizes stale dynamic import and preload errors across browsers', () => {
  assert.equal(
    isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://juniper-bluff.remote.rdo.run/assets/GoalsWorkspace-C942uqhR.js')),
    true,
  );
  assert.equal(isChunkLoadError(new Error('error loading dynamically imported module')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/GoalsWorkspace-EZPgFP9q.css')), true);
  assert.equal(isChunkLoadError(Object.assign(new Error('boom'), { name: 'ChunkLoadError' })), true);
  assert.equal(isChunkLoadError(new Error('Cannot read properties of undefined')), false);
  assert.equal(isChunkLoadError(null), false);
});

test('reloadOnceForChunkError reloads once and suppresses loops within the cooldown window', () => {
  const storage = memoryStorage();
  let now = 1_000;
  let reloads = 0;

  assert.equal(
    reloadOnceForChunkError({ storage, now: () => now, reload: () => { reloads += 1; }, cooldownMs: 15_000 }),
    true,
  );
  assert.equal(reloads, 1);

  // Within cooldown: do not loop.
  now += 5_000;
  assert.equal(
    reloadOnceForChunkError({ storage, now: () => now, reload: () => { reloads += 1; }, cooldownMs: 15_000 }),
    false,
  );
  assert.equal(reloads, 1);

  // After cooldown: allow reload again for a subsequent deploy.
  now += 20_000;
  assert.equal(
    reloadOnceForChunkError({ storage, now: () => now, reload: () => { reloads += 1; }, cooldownMs: 15_000 }),
    true,
  );
  assert.equal(reloads, 2);
});

test('installChunkErrorRecovery intercepts vite:preloadError and prevents default when reloading', () => {
  const storage = memoryStorage();
  const listeners = new Map<string, Set<EventListener>>();
  const target = {
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
  };

  let reloads = 0;
  const dispose = installChunkErrorRecovery(target as unknown as Window, {
    storage,
    now: () => 10_000,
    reload: () => { reloads += 1; },
  });

  let prevented = false;
  const firstEvent = { preventDefault: () => { prevented = true; } } as unknown as Event;
  for (const fn of listeners.get('vite:preloadError') ?? []) fn(firstEvent);
  assert.equal(reloads, 1);
  assert.equal(prevented, true);

  // Second preload error inside cooldown should not prevent default or reload again.
  let secondPrevented = false;
  const secondEvent = { preventDefault: () => { secondPrevented = true; } } as unknown as Event;
  for (const fn of listeners.get('vite:preloadError') ?? []) fn(secondEvent);
  assert.equal(reloads, 1);
  assert.equal(secondPrevented, false);

  dispose();
  assert.equal(listeners.get('vite:preloadError')?.size ?? 0, 0);
});

test('ErrorBoundary renders stale-chunk guidance and generic fallback without crashing', () => {
  const staleBoundary = new ErrorBoundary({ children: null });
  staleBoundary.state = ErrorBoundary.getDerivedStateFromError(
    new TypeError('Failed to fetch dynamically imported module: /assets/GoalsWorkspace-C942uqhR.js'),
  );
  const staleHtml = renderToStaticMarkup(staleBoundary.render() as React.ReactElement);
  assert.match(staleHtml, /Workspace updated/);
  assert.match(staleHtml, /Reload page/);
  assert.doesNotMatch(staleHtml, /Try again/);

  const genericBoundary = new ErrorBoundary({ children: null });
  genericBoundary.state = ErrorBoundary.getDerivedStateFromError(new Error('Unexpected render failure'));
  const genericHtml = renderToStaticMarkup(genericBoundary.render() as React.ReactElement);
  assert.match(genericHtml, /Something went wrong/);
  assert.match(genericHtml, /Unexpected render failure/);
  assert.match(genericHtml, /Try again/);
  assert.match(genericHtml, /Reload page/);
});
