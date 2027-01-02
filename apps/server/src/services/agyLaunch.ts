import { setTimeout as sleep } from 'node:timers/promises';

// Pace starts on this host without holding a slot for the duration of a turn.
export function createLaunchGate(intervalMs: number) {
  let tail = Promise.resolve();
  let next = 0;
  return (signal?: AbortSignal) => {
    const ready = tail.then(async () => {
      signal?.throwIfAborted();
      const wait = next - performance.now();
      if (wait > 0) await sleep(Math.ceil(wait), undefined, { signal });
      signal?.throwIfAborted();
      next = performance.now() + intervalMs;
    });
    tail = ready.catch(() => {});
    return ready;
  };
}

export const waitForAgyLaunch = createLaunchGate(2000);
