import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { formatCloudSummary, getCloudStatus, startCloudLogin } from '../src/cloud.js';
import { isWebLink, isWorkspaceUrl } from '../src/links.js';
import { parseDeepLink } from '../src/deep-link.js';
import { parseNullSeparatedEnv } from '../src/env.js';
import { checkHealth, readRecentDesktopLog, resolveBackendPaths } from '../src/server.js';
import { renderSplashHtml } from '../src/splash.js';
import { clampWindowBounds, loadWindowState, saveWindowState } from '../src/window-state.js';

test('parseNullSeparatedEnv parses KEY=VALUE entries including = in values', () => {
  const parsed = parseNullSeparatedEnv('PATH=/opt/homebrew/bin:/usr/bin\0FOO=a=b=c\0\0INVALID\0');
  assert.deepEqual(parsed, {
    PATH: '/opt/homebrew/bin:/usr/bin',
    FOO: 'a=b=c',
  });
});

test('resolveBackendPaths resolves dev monorepo paths', () => {
  const paths = resolveBackendPaths({
    isPackaged: false,
    resourcesPath: '/unused',
    distDir: '/repo/apps/desktop/dist',
    repoRoot: '/repo',
  });
  assert.equal(paths.runnerEntry, '/repo/apps/desktop/dist/backend-runner.js');
  assert.equal(paths.serverEntry, '/repo/apps/server/src/runtime/facade.ts');
  assert.equal(paths.hostEntry, '/repo/apps/server/src/sessionHost.ts');
  assert.equal(paths.webDist, '/repo/apps/web/dist');
  assert.equal(paths.repoRoot, '/repo');
  assert.deepEqual(paths.execArgv, ['--import', 'tsx']);
});

test('resolveBackendPaths resolves packaged asar.unpacked and Resources/backend paths', () => {
  const paths = resolveBackendPaths({
    isPackaged: true,
    resourcesPath: '/Applications/Rodeo.app/Contents/Resources',
    distDir: '/Applications/Rodeo.app/Contents/Resources/app.asar/dist',
    repoRoot: '/Users/me/code',
  });
  assert.equal(
    paths.runnerEntry,
    '/Applications/Rodeo.app/Contents/Resources/app.asar.unpacked/dist/backend-runner.js',
  );
  assert.equal(paths.serverEntry, '/Applications/Rodeo.app/Contents/Resources/backend/server.js');
  assert.equal(paths.hostEntry, '/Applications/Rodeo.app/Contents/Resources/backend/sessionHost.js');
  assert.equal(paths.webDist, '/Applications/Rodeo.app/Contents/Resources/backend/web');
  assert.equal(paths.repoRoot, '/Users/me/code');
  assert.deepEqual(paths.execArgv, []);
});

test('checkHealth handles a refused connection and accepts a ready host', async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    if (calls === 1) throw new Error('ECONNREFUSED');
    return new Response(JSON.stringify({ ok: true, repoRoot: '/tmp/repo' }), { status: 200 });
  }) as unknown as typeof fetch;

  assert.equal(await checkHealth('http://127.0.0.1:4310', fakeFetch), null);
  const health = await checkHealth('http://127.0.0.1:4310', fakeFetch);
  assert.deepEqual(health, { ok: true, repoRoot: '/tmp/repo' });
});

test('checkHealth sends Bearer token from auth.token when present', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rodeo-desktop-test-'));
  const token = 'a'.repeat(64);
  try {
    writeFileSync(path.join(dir, 'auth.token'), token + '\n', 'utf8');
    let seenAuth: string | undefined;
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      seenAuth = (init?.headers as Record<string, string> | undefined)?.authorization;
      return new Response(JSON.stringify({ ok: true, repoRoot: '/tmp/repo' }), { status: 200 });
    }) as unknown as typeof fetch;

    const health = await checkHealth('http://127.0.0.1:4310', fakeFetch, dir);
    assert.deepEqual(health, { ok: true, repoRoot: '/tmp/repo' });
    assert.equal(seenAuth, `Bearer ${token}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseDeepLink maps rodeo:// routes safely to local arena URLs', () => {
  assert.deepEqual(parseDeepLink('rodeo://inbox'), { urlPath: '/arena#inbox', view: 'inbox' });
  assert.deepEqual(parseDeepLink('rodeo://runs/run-42'), { urlPath: '/arena#runs/run-42', view: 'runs' });
  assert.deepEqual(parseDeepLink('rodeo://settings'), { urlPath: '/arena#system', view: 'system' });
  assert.deepEqual(parseDeepLink('rodeo://arena'), { urlPath: '/arena' });
  assert.deepEqual(parseDeepLink('rodeo://unknown/path'), { urlPath: '/arena' });
  assert.equal(parseDeepLink('https://example.com'), null);
});

test('clampWindowBounds keeps visible bounds and recenters off-screen windows', () => {
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];
  const ok = clampWindowBounds({ x: 100, y: 80, width: 1200, height: 800, backgroundColor: '#112233' }, displays);
  assert.equal(ok.x, 100);
  assert.equal(ok.y, 80);
  assert.equal(ok.width, 1200);
  assert.equal(ok.height, 800);
  assert.equal(ok.backgroundColor, '#112233');

  const offscreen = clampWindowBounds({ x: 5000, y: 5000, width: 1200, height: 800 }, displays);
  assert.equal(offscreen.x, 360);
  assert.equal(offscreen.y, 140);
});

test('saveWindowState and loadWindowState round-trip persisted window bounds', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rodeo-window-state-'));
  try {
    const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    saveWindowState(dir, { x: 120, y: 90, width: 1400, height: 900, isMaximized: true, backgroundColor: '#1a1b26' });
    const loaded = loadWindowState(dir, displays);
    assert.equal(loaded.x, 120);
    assert.equal(loaded.y, 90);
    assert.equal(loaded.width, 1400);
    assert.equal(loaded.height, 900);
    assert.equal(loaded.isMaximized, true);
    assert.equal(loaded.backgroundColor, '#1a1b26');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderSplashHtml escapes content and renders recovery actions on error', () => {
  const loading = decodeURIComponent(renderSplashHtml({ message: 'Starting…' }));
  assert.match(loading, /Starting…/);
  assert.doesNotMatch(loading, /retry-btn/);

  const err = decodeURIComponent(
    renderSplashHtml({
      title: 'Failed',
      message: '<script>alert(1)</script>',
      isError: true,
      logTail: 'Error: EADDRINUSE',
    }),
  );
  assert.match(err, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(err, /retry-btn/);
  assert.match(err, /Error: EADDRINUSE/);
});

test('readRecentDesktopLog returns last N lines safely', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rodeo-log-test-'));
  try {
    writeFileSync(path.join(dir, 'desktop.log'), 'line1\nline2\nline3\nline4\n', 'utf8');
    assert.equal(readRecentDesktopLog(dir, 3), 'line3\nline4');
    assert.equal(readRecentDesktopLog(path.join(dir, 'missing'), 5), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('formatCloudSummary formats signed-out, signed-in, and paired states', () => {
  assert.deepEqual(formatCloudSummary(null), { accountLabel: 'Account: Unavailable' });
  assert.deepEqual(formatCloudSummary({ signedIn: false }), { accountLabel: 'Account: Not signed in' });
  assert.deepEqual(formatCloudSummary({ signedIn: false }, 'login'), {
    accountLabel: 'Account: Waiting for browser sign-in…',
  });
  assert.deepEqual(
    formatCloudSummary({
      signedIn: true,
      account: { name: 'Sam' },
      device: { id: 'd1', name: 'MacBook Pro' },
      mesh: {
        enabled: true,
        connected: true,
        peers: [{ deviceId: 'p1', name: 'iPhone', addr: '10.0.0.2', ready: true, epoch: 1 }],
      },
    }),
    {
      accountLabel: 'Account: Sam (MacBook Pro)',
      pairLabel: 'Paired & Connected · 1/1 device',
    },
  );
});

test('getCloudStatus and startCloudLogin send Bearer token and parse responses', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rodeo-cloud-test-'));
  const token = 'b'.repeat(64);
  try {
    writeFileSync(path.join(dir, 'auth.token'), token + '\n', 'utf8');
    const seen: { url: string; method?: string; auth?: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({
        url,
        method: init?.method,
        auth: (init?.headers as Record<string, string> | undefined)?.authorization,
      });
      if (url.endsWith('/api/cloud/status')) {
        return new Response(JSON.stringify({ signedIn: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ url: 'https://auth.example/oauth' }), { status: 200 });
    }) as unknown as typeof fetch;

    const status = await getCloudStatus('http://127.0.0.1:4310', dir, fakeFetch);
    assert.deepEqual(status, { signedIn: false });
    const loginUrl = await startCloudLogin('http://127.0.0.1:4310', 'google', dir, fakeFetch);
    assert.equal(loginUrl, 'https://auth.example/oauth');
    assert.equal(seen[0]?.auth, `Bearer ${token}`);
    assert.equal(seen[1]?.url, 'http://127.0.0.1:4310/api/cloud/login?provider=google');
    assert.equal(seen[1]?.method, 'POST');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only the current desktop workspace can receive the unlock token', () => {
  const origin = 'http://127.0.0.1:50432';
  assert.equal(isWorkspaceUrl(origin + '/arena#goals', origin), true);
  for (const url of [
    'http://127.0.0.1:4310/arena', 'http://localhost:50432/arena', origin + '/auth/callback',
    'https://example.org/arena', 'file:///arena', 'data:text/html,hello', 'invalid',
  ]) assert.equal(isWorkspaceUrl(url, origin), false, url);
  assert.equal(isWebLink('https://rdo.run/'), true);
  assert.equal(isWebLink('file:///tmp/file'), false);
  assert.equal(isWebLink('rodeo://inbox'), false);
});
