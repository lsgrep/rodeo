import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import type { Route } from 'playwright-core';
import { appleBrowser } from '../apple/browser.js';
import type { EvidenceSource } from '@rodeo/protocol';
import { fail } from '../db/systemVersions.js';

export const browserInstructions =
  'browser: /path for a signed-out Chromium load on this project. For a normal user journey, check the baseline. Only when the question is about launch reliability, a missing event or failure modes and the outcome could change the decision, compare separate simulated failures of critical downloads listed in the baseline using /path block filename.ext (one file per read). Preserve trailing slash. Compare observed progress, errors and event names against normal behavior. These independent measurements do not change an interactive tab. Never use credentials or custom code. Analytics requests are intercepted locally and never delivered. Synthetic observations cannot establish historical rates, GA ingestion or real user behavior.';

const asset =
  /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,92}\.(?:m?js|css|wasm|pck|data|bin|bundle|json|webp|png|jpe?g|svg|woff2?)(?:\.(?:gz|br))?$/i;
const pagePath = /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/?$/;
const restricted = /\b(?:logout|signout|delete|unsubscribe|admin|api|auth|oauth|webhook|reset)\b/i;
export function browserRequest(input: string) {
  const [path, block, file, extra] = input.split(' ');
  if (input.length > 160 || extra !== undefined || (path !== '/' && !pagePath.test(path))) return;
  if (block !== undefined && (block !== 'block' || !file || !asset.test(file))) return;
  if (restricted.test(path)) return;
  return { path, file };
}

export function publicHost(host?: string) {
  return (
    !!host &&
    host.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) &&
    !/\.(?:internal|local|localhost|test|invalid|home|lan)$/i.test(host) &&
    !isIP(host)
  );
}

// Chromium cannot resolve destinations. Only this read-only transport goes
// on the network. Pin a public address, keep TLS verification and never
// forward browser headers, cookies, redirect targets or form data.
async function download(url: URL, signal: AbortSignal, charge: (size: number) => void) {
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))
    throw Error('Unavailable address');
  const address = addresses.find((a) => a.family === 4) ?? addresses[0];
  return new Promise<{ status: number; body: Buffer; headers: Record<string, string> }>((resolve, reject) => {
    const request = get(
      url,
      {
        agent: false,
        signal,
        family: address.family,
        lookup: (_host, _opts, cb) => cb(null, address.address, address.family),
        headers: { 'accept-encoding': 'identity' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          try {
            charge(chunk.length);
            chunks.push(chunk);
          } catch {
            res.destroy(Error('Response limit'));
          }
        });
        res.on('end', () => {
          const headers: Record<string, string> = {};
          for (const name of [
            'content-type',
            'content-encoding',
            'content-security-policy',
            'cross-origin-opener-policy',
            'cross-origin-embedder-policy',
            'cross-origin-resource-policy',
            'access-control-allow-origin',
            'x-content-type-options',
          ]) {
            const val = res.headers[name];
            if (typeof val === 'string') headers[name] = val;
          }
          resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
        });
      }
    );
    request.setTimeout(12000, () => request.destroy(Error('Read timeout')));
    request.on('error', reject);
  });
}
const tagHost = 'www.googletagmanager.com';
const eventName = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

export async function launchTab(
  pageUrl: URL,
  stop: AbortSignal,
  fetchAsset: typeof download = download,
  file?: string,
  interactive = false
) {
  stop.throwIfAborted();
  const browser = await appleBrowser([
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ], stop)
    .catch(() =>
      fail(
        'Chromium unavailable. Check Apple Container and run npx rdo.run setup:apple.',
        409
      )
    );
  const close = () => void browser.close().catch(() => {});
  stop.addEventListener('abort', close, { once: true });
  try {
    stop.throwIfAborted();
    const ctx = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    await ctx.routeWebSocket('**/*', (socket) => socket.close());
    const page = await ctx.newPage();
    ctx.on('page', (other) => {
      if (other !== page) void other.close().catch(() => {});
    });
    page.setDefaultTimeout(4500);
    page.setDefaultNavigationTimeout(15000);
    const events = new Set<string>(),
      files = new Map<string, number>(),
      errors = new Set<string>();
    const state = { blocked: 0, skipped: 0, failed: 0, redirected: false, navigation: pageUrl.href };
    let requests = 0,
      bytes = 0;
    const charge = (size: number) => {
      bytes += size;
      if (bytes > (interactive ? 128 : 64) * 1024 * 1024) throw Error('Transfer limit');
    };
    page.on('pageerror', (err) =>
      errors.add(
        [
          'TypeError',
          'SyntaxError',
          'ReferenceError',
          'RangeError',
          'SecurityError',
          'NotSupportedError',
        ].includes(err.name)
          ? err.name
          : 'Page error'
      )
    );
    const routeRequest = async (route: Route) => {
      const r = route.request(),
        u = new URL(r.url());
      const deny = () => {
        state.skipped++;
        return route.abort();
      };
      if (stop.aborted || ++requests > (interactive ? 480 : 160)) return deny();
      if (
        (u.hostname === 'google-analytics.com' || u.hostname.endsWith('.google-analytics.com')) &&
        u.pathname.endsWith('/collect')
      ) {
        for (const line of (r.postData() ?? '').slice(0, 16000).split('\n')) {
          for (const event of new URLSearchParams(u.search.slice(1) + '&' + line).getAll('en'))
            if (eventName.test(event) && events.size < 30) events.add(event);
        }
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': pageUrl.origin,
            'access-control-allow-credentials': 'true',
          },
        });
      }
      if (r.method() !== 'GET' || u.protocol !== 'https:' || u.username || u.password || u.port)
        return deny();
      const name = u.pathname.split('/').at(-1)!;
      const main = r.isNavigationRequest() && r.frame() === page.mainFrame() && u.href === state.navigation;
      const tag =
        !r.isNavigationRequest() &&
        u.hostname === tagHost &&
        u.pathname === '/gtag/js' &&
        /^\?id=G-[A-Z0-9]+$/.test(u.search);
      if (main) state.navigation = '';
      else if (!tag) {
        if (
          r.isNavigationRequest() ||
          u.origin !== pageUrl.origin ||
          !asset.test(name) ||
          !pagePath.test(u.pathname) ||
          restricted.test(u.pathname) ||
          u.search.length > 200
        )
          return deny();
        if (file === name) {
          state.blocked++;
          return route.abort('failed');
        }
      }
      try {
        const response = await fetchAsset(u, stop, charge);
        if (!main && !tag) files.set(name, response.status);
        if (response.status >= 300 && response.status < 400) {
          if (main) state.redirected = true;
          return deny();
        }
        if (response.status >= 400) state.failed++;
        return await route.fulfill(response);
      } catch {
        state.failed++;
        return route.abort();
      }
    };
    await ctx.route('**/*', (route) => routeRequest(route).catch(() => route.abort().catch(() => {})));
    return {
      page,
      state,
      files,
      events,
      errors,
      async close() {
        stop.removeEventListener('abort', close);
        await browser.close().catch(() => {});
      },
    };
  } catch (error) {
    stop.removeEventListener('abort', close);
    await browser.close().catch(() => {});
    throw error;
  }
}

export async function browserEvidence(
  host: string | undefined,
  argument: string,
  signal?: AbortSignal
): Promise<EvidenceSource> {
  if (!host || !publicHost(host)) fail('No public website configured for this project.', 409);
  return observePage(host, argument, signal, download);
}

// Transport injection for deterministic tests with no live site.
export async function observePage(
  host: string,
  argument: string,
  signal: AbortSignal | undefined,
  fetchAsset: typeof download,
  waitMs?: number
): Promise<EvidenceSource> {
  const req = browserRequest(argument);
  if (!req) fail('Choose a public page path and optionally one asset filename.', 422);
  const { path, file } = req;
  const pageUrl = new URL('https://' + host + path);
  const ended = new AbortController();
  const stop = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(55000), ended.signal]);
  stop.throwIfAborted();
  const tab = await launchTab(pageUrl, stop, fetchAsset, file);
  const { page, events, files, errors, state } = tab;
  try {
    const response = await page
      .goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: 22000 })
      .catch((error) => {
        if (state.redirected)
          fail('Page redirected. Use the final public path on the same host. Check the trailing slash.', 422);
        throw error;
      });
    if (!response?.ok())
      fail('Page unavailable. Use its exact public path including any trailing slash.', 422);
    await page.waitForTimeout(waitMs ?? (file ? 32000 : 12000));
    const snapshot = await page.evaluate(() => {
      const layer = (window as Window & { dataLayer?: unknown[] }).dataLayer;
      const names = Array.isArray(layer)
        ? layer
            .slice(-100)
            .flatMap((entry: any) =>
              entry?.[0] === 'event' && typeof entry[1] === 'string' ? [entry[1].slice(0, 41)] : []
            )
        : [];
      const progress = document.querySelector('[role=progressbar],progress,#progress');
      const pct =
        progress?.getAttribute('aria-valuenow') ?? progress?.textContent?.trim().match(/^(\d{1,3})%$/)?.[1];
      return { names, pct, elapsed: Math.round(performance.now() / 1000) };
    });
    const percent =
      typeof snapshot.pct === 'string' && /^\d{1,3}$/.test(snapshot.pct) && Number(snapshot.pct) <= 100
        ? snapshot.pct + '%'
        : undefined;
    const queued = [
      ...new Set(snapshot.names.filter((n) => typeof n === 'string' && eventName.test(n))),
    ].slice(0, 30);
    const observed = [...new Set([...queued, ...events])];
    const summary = [
      percent && 'Progress ' + percent,
      ...errors,
      ...observed.filter((e) => !['page_view', 'scroll', 'user_engagement'].includes(e)),
      snapshot.elapsed + 's observed',
    ]
      .filter(Boolean)
      .join(' · ');
    const { blocked, failed, skipped } = state;
    const caution =
      file && !blocked
        ? 'The requested asset was never intercepted. This simulation is inconclusive.'
        : undefined;
    return {
      id: 'R1',
      kind: caution ? 'context' : 'report',
      label: file
        ? (blocked ? 'Blocked download · ' : 'No matching download · ') + file + ' · ' + path
        : 'Browser baseline · ' + path,
      caution,
      browserSummary: summary,
      text: [
        'Signed-out Chromium · ' + pageUrl.href + ' · collected ' + new Date().toISOString(),
        file
          ? 'Simulated network failure · ' +
            file +
            ' · ' +
            blocked +
            (blocked === 1 ? ' attempt' : ' attempts') +
            ' blocked locally'
          : 'Normal load · no injected failures',
        'HTTP ' + response.status() + ' · ' + summary,
        'Queued events · ' + (queued.join(', ') || 'none observed'),
        'GA collection requests intercepted locally · ' + ([...events].join(', ') || 'none observed'),
        'Static resources · ' +
          ([...files]
            .sort(
              ([a], [b]) =>
                Number(/\.(gz|wasm|pck|bin|data)$/.test(b)) - Number(/\.(gz|wasm|pck|bin|data)$/.test(a))
            )
            .slice(0, 30)
            .map(([n, status]) => n + ' (' + status + ')')
            .join(', ') || 'none observed'),
        failed + ' other request failures · ' + skipped + ' requests excluded by browser policy.',
        caution,
        'Synthetic observation only. No user actions. Only the public page, first-party static assets and GA tag script can load. No analytics requests were sent to GA. These synthetic events cannot appear in GA reports. No population rates can be inferred.',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  } catch (e) {
    if (e instanceof Error && 'statusCode' in e) throw e;
    fail('Browser check interrupted or page unavailable. Check the public path, network and timeout.', 422);
  } finally {
    ended.abort();
    await tab.close();
  }
}
