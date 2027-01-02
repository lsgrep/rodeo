import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from '../src/api';
import type { User } from '@supabase/auth-js';
import { MachineStatus } from '../src/components/MachineStatus';
import { BrowserAccess, RemotePanel } from '../src/components/RemoteAccess';
import { linkAppearance } from '../src/theme';
import { AccessDenied, enableGateway, gatewayStatus, isOnline, readSharedFile, remoteConnectUrl, SignInRequired } from '../src/cloud/gateway.ts';
import { auth } from '../src/cloud/supabase.ts';

const session = (token: string, id = 'owner') => ({
  data: { session: { access_token: token, user: { id } } }, error: null,
});

test('a rejected dashboard session gets one refresh before checking browser access again', async t => {
  t.mock.method(auth(), 'getSession', async () => session('old'));
  const refresh = t.mock.method(auth(), 'refreshSession', async () => session('fresh'));
  const requests: string[] = [];
  const status = { enabled: true, device_id: 'gateway' };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.rdo.run/v1/gateway');
    assert.equal(init.method, 'GET');
    requests.push(new Headers(init.headers).get('Authorization')!);
    return requests.length === 1 ? new Response(null, { status: 401 }) : Response.json(status);
  });
  assert.deepEqual(await gatewayStatus(), status);
  assert.deepEqual(requests, ['Bearer old', 'Bearer fresh']);
  assert.equal(refresh.mock.callCount(), 1);
});

test('a revoked session prompts for sign-in and never loops or replays across accounts', async t => {
  t.mock.method(auth(), 'getSession', async () => session('old'));
  const refresh = t.mock.method(auth(), 'refreshSession', async () => session('fresh'));
  const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(gatewayStatus(), SignInRequired);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(refresh.mock.callCount(), 1);

  refresh.mock.mockImplementation(async () => ({ data: { session: null }, error: { status: 400 } }));
  await assert.rejects(enableGateway(), SignInRequired);
  assert.equal(send.mock.callCount(), 3);

  refresh.mock.mockImplementation(async () => session('other-token', 'other'));
  await assert.rejects(enableGateway(), /account changed/);
  assert.equal(send.mock.callCount(), 4);
});

test('an unavailable gateway never triggers a token refresh or reports access as off', async t => {
  t.mock.method(auth(), 'getSession', async () => session('good'));
  const refresh = t.mock.method(auth(), 'refreshSession', async () => session('fresh'));
  const send = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(gatewayStatus(), /503/);
  send.mock.mockImplementation(async () => Response.json({}));
  await assert.rejects(gatewayStatus(), /Could not check/);
  send.mock.mockImplementation(async () => Response.json({ enabled: true }));
  await assert.rejects(gatewayStatus(), /Could not check/);
  assert.equal(refresh.mock.callCount(), 0);

  const render = (busy: boolean, status?: { enabled: boolean }) => renderToStaticMarkup(
    React.createElement(BrowserAccess, { busy, status, onRetry() {}, onTurnOff() {} }),
  );
  assert.match(render(true), /Checking device/);
  assert.match(render(false), /Try again/);
  assert.doesNotMatch(render(true) + render(false), /Off\.|Turn off/);
  assert.match(render(false, { enabled: false }), /Off\./);
  assert.match(render(false, { enabled: true }), /Turn off/);
});

test('only a refused shared link counts as access denied', async t => {
  t.mock.method(auth(), 'getSession', async () => session('good'));
  const { signal } = new AbortController();
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Refused' }, { status: 403 }));
  await assert.rejects(readSharedFile('link', signal), AccessDenied);
  send.mock.mockImplementation(async () => Response.json({ error: 'The sharing Mac is unavailable.' }, { status: 503 }));
  await assert.rejects(readSharedFile('link', signal), (error: Error) => {
    assert.ok(!(error instanceof AccessDenied));
    assert.match(error.message, /unavailable/);
    return true;
  });
});

test('a device is online while the relay keeps recording it', () => {
  const now = Date.parse('2026-12-17T16:00:00Z');
  assert.equal(isOnline('2026-12-17T15:59:10Z', now), true);
  assert.equal(isOnline('2026-12-17T15:57:00Z', now), false);
  assert.equal(isOnline(null, now), false);
});

test('the login reaches the named gateway in the fragment, never the query', () => {
  const url = new URL(remoteConnectUrl('tok+en/=', 'cedar-ridge'));
  assert.equal(url.origin + url.pathname, 'https://cedar-ridge.remote.rdo.run/_rodeo/connect');
  assert.equal(url.search, '');
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(fragment.get('token'), 'tok+en/=');
  assert.equal(fragment.has('device'), false);
});

test('the panel keeps the Mac display name separate from its single DNS label', () => {
  const device = { id: '12345678-1234-4abc-9876-123456789abc', name: 'Sam’s MacBook Pro (2)', remote_name: 'silver-mesa-2' };
  const panel = renderToStaticMarkup(React.createElement(RemotePanel, { device, onClose() {} }));
  assert.ok(panel.includes(device.name));
  assert.match(panel, /title="https:\/\/silver-mesa-2\.remote\.rdo\.run"/);
  assert.ok(!panel.includes(device.id));
  for (const name of ['', 'wrong.host', 'evil.test/', '-leading', 'trailing-', 'a'.repeat(64), device.name]) {
    assert.throws(() => remoteConnectUrl('token', name), /Invalid machine hostname/);
  }
});

test('Open carries the dashboard appearance into the separate remote origin', (t) => {
  const saved = new Map([['rodeo.theme', 'daylight'], ['rodeo.font', 'plex']]);
  Object.assign(globalThis, { window: { localStorage: { getItem: (key: string) => saved.get(key) } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const fragment = () => new URLSearchParams(new URL(remoteConnectUrl('token', 'device-1')).hash.slice(1));
  assert.equal(fragment().get('theme'), 'daylight');
  assert.equal(fragment().get('font'), 'plex');
  saved.clear();
  assert.equal(fragment().get('theme'), 'graphite');
  assert.equal(fragment().get('font'), 'geist');
});

test('the workspace and dashboard panel use the iOS device symbols for the host platform', () => {
  for (const [platform, kind] of [
    ['macOS arm64', 'mac'], [' Darwin  x64', 'mac'],
    ['win32 x64', 'windows'], ['Windows', 'windows'],
    ['LINUX arm64', 'linux'], ['freebsd x64', 'unknown'], [undefined, 'unknown'],
  ] as const) {
    const device = { name: 'MacBook Pro', remote_name: 'silver-mesa', platform };
    const local = renderToStaticMarkup(React.createElement(MachineStatus, { platform }));
    const remote = renderToStaticMarkup(React.createElement(MachineStatus, { device: device.remote_name, platform }));
    const panel = renderToStaticMarkup(React.createElement(RemotePanel, { device, onClose() {} }));
    for (const html of [local, remote, panel]) {
      assert.ok(html.includes(`data-platform="${kind}"`), platform);
    }
    assert.equal(remote.includes('machine-ping'), true);
    assert.equal(local.includes('machine-ping'), false);
  }
});

test('appearance changes only travel between the dashboard and the expected workspace frame', (t) => {
  const events = new EventTarget();
  Object.assign(globalThis, { window: events });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const sent: unknown[] = [];
  const received: unknown[] = [];
  const peer = { postMessage: (...args: unknown[]) => sent.push(args) } as unknown as Window;
  const origin = 'https://rdo.run';
  const disconnect = linkAppearance(peer, [origin, 'https://preview.rdo.run']);
  const detail = { key: 'rodeo.theme', id: 'daylight' };
  const data = { type: 'rodeo:appearance', ...detail };
  const message = (source: unknown, origin: string) =>
    events.dispatchEvent(Object.assign(new Event('message'), { source, origin, data }));
  events.addEventListener('rodeo:apply-appearance', (event) => received.push((event as CustomEvent).detail));
  message({}, origin);
  message(peer, 'https://other.test');
  assert.deepEqual(received, []);
  message(peer, origin);
  assert.deepEqual(received, [detail]);
  assert.deepEqual(sent, []);
  events.dispatchEvent(new CustomEvent('rodeo:appearance', { detail }));
  assert.deepEqual(sent, [[data, origin]]);
  disconnect();
  message(peer, origin);
  assert.deepEqual(received, [detail]);
});

test('remote ping measures the selected Mac and rejects unavailable responses', async (t) => {
  Object.assign(globalThis, { window: { location: new URL('https://cedar-ridge.remote.rdo.run/arena') } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const name = 'Alex’s MacBook Pro (2)';
  let online = true;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/health');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    if (!online) return new Response('Unreachable', { status: 502 });
    return Response.json({ ok: true }, { headers: { 'X-Rodeo-Device-Name': encodeURIComponent(name) } });
  });
  const { signal } = new AbortController();
  const result = await api.pingMachine(signal);
  assert.equal(result.name, name);
  assert.ok(Number.isInteger(result.ms) && result.ms >= 0);
  online = false;
  await assert.rejects(api.pingMachine(signal), /Health check failed/);
});
