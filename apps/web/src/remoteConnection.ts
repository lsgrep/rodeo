import { api, RemoteSessionExpired, wsHub } from './api';

const dashboard = 'https://rdo.run';
const interval = 10_000;
type Measurement = Awaited<ReturnType<typeof api.pingMachine>>;
export type RemoteStatus = Measurement | 'reconnecting' | 'expired';

// Keep the selected workspace mounted while its network or session recovers.
export function watchRemoteMachine(update: (status: RemoteStatus) => void) {
  let current: AbortController | undefined;
  let timer: number;
  let failures = 0;
  let outageStart = 0;
  let previousCheck = 0;
  let needsRecovery = false;
  let sessionAnswered = false;

  async function measure() {
    if (document.hidden || current) return;
    window.clearTimeout(timer);
    current = new AbortController();
    const { signal } = current;
    const started = performance.now();
    try {
      const ping = wsHub.transportMeasurement ?? await api.pingMachine(AbortSignal.any([signal, AbortSignal.timeout(8000)]));
      if (signal.aborted) return;
      update(ping);
      if (needsRecovery) wsHub.recover(outageStart);
      else wsHub.wake();
      needsRecovery = false;
      failures = 0;
      sessionAnswered = false;
    } catch (error) {
      if (signal.aborted) return;
      if (!failures) outageStart = started;
      failures++;
      // A single missed ping with an open socket is a silent retry. Recovering
      // would close a quiet socket and force a full workspace refresh.
      if (error instanceof RemoteSessionExpired) {
        needsRecovery = true;
        // Pop-outs have no signed-in parent. Don't keep opening new sessions
        // when access was denied or the browser didn't accept the new cookie.
        if (window.parent === window || sessionAnswered) {
          update('expired');
        } else {
          update('reconnecting');
          window.parent.postMessage({ type: 'rodeo:renew-session' }, dashboard);
        }
      } else if (!wsHub.connected || (failures > 1 && !wsHub.receivedSince(previousCheck))) {
        // Traffic before the last two checks cannot prove the socket is still alive.
        if (!needsRecovery && failures > 1) outageStart = previousCheck;
        needsRecovery = true;
        update('reconnecting');
      }
    }
    // Only fresh workspace traffic can defer the next outage indication.
    // Gateway-only WebTransport probes cannot establish that the Mac is live.
    previousCheck = started;
    current = undefined;
    const delay = failures ? Math.min(interval, 1000 * 2 ** (failures - 1)) : interval;
    timer = window.setTimeout(measure, delay);
  }

  function stop() {
    current?.abort();
    current = undefined;
    window.clearTimeout(timer);
  }
  function sync() {
    stop();
    void measure();
  }
  function offline() {
    stop();
    needsRecovery = true;
    if (!failures) {
      outageStart = performance.now();
      failures = 1;
    }
    update('reconnecting');
  }
  function sessionResult(event: MessageEvent) {
    if (event.origin !== dashboard || event.source !== window.parent || event.data?.type !== 'rodeo:session-result') return;
    sessionAnswered = true;
    if (event.data.status === 200) sync();
    else update('expired');
  }

  void measure();
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('offline', offline);
  window.addEventListener('online', sync);
  window.addEventListener('message', sessionResult);
  return () => {
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('offline', offline);
    window.removeEventListener('online', sync);
    window.removeEventListener('message', sessionResult);
    stop();
  };
}
