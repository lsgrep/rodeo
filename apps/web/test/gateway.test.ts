import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from '../src/api';
import { Dashboard } from '../src/components/Dashboard';
import { MachineStatus } from '../src/components/MachineStatus';
import { linkAppearance } from '../src/theme';
import { isOnline, remoteConnectUrl } from '../src/cloud/gateway.ts';

test('a device is online while the relay keeps recording it', () => {
  const now = Date.parse('2026-12-17T16:00:00Z');
  assert.equal(isOnline('2026-12-17T15:59:10Z', now), true);
  assert.equal(isOnline('2026-12-17T15:57:00Z', now), false);
  assert.equal(isOnline(null, now), false);
});

test('the login reaches the gateway in the fragment, never the query', () => {
  const url = new URL(remoteConnectUrl('tok+en/=', 'device-1'));
  assert.equal(url.origin + url.pathname, 'https://device-1.remote.rdo.run/_rodeo/connect');
  assert.equal(url.search, '');
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(fragment.get('token'), 'tok+en/=');
  assert.equal(fragment.has('device'), false);
});

test('Open carries the dashboard appearance into the separate remote origin', (t) => {
  const saved = new Map([['rodeo.theme', 'daylight'], ['rodeo.font', 'plex']]);
  Object.assign(globalThis, { window: { localStorage: { getItem: (key: string) => saved.get(key) } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const fragment = () => new URLSearchParams(new URL(remoteConnectUrl('token', 'device-1')).hash.slice(1));
  assert.equal(fragment().get('theme'), 'daylight');
  assert.equal(fragment().get('font'), 'plex');
  saved.clear();
  assert.equal(fragment().get('theme'), 'obsidian');
  assert.equal(fragment().get('font'), 'geist');
});

test('Devices has the shared appearance controls and only remote machines show ping', () => {
  const dashboard = renderToStaticMarkup(React.createElement(Dashboard));
  assert.match(dashboard, /Theme, currently Obsidian Pitch/);
  assert.match(dashboard, /Interface font, currently Geist Mono/);
  const local = renderToStaticMarkup(React.createElement(MachineStatus, {}));
  assert.match(local, /Local/);
  assert.doesNotMatch(local, /machine-ping/);
  const remote = renderToStaticMarkup(React.createElement(MachineStatus, { device: 'mac-1' }));
  assert.match(remote, /Remote · mac-1/);
  assert.match(remote, /Pinging/);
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
  Object.assign(globalThis, { window: { location: new URL('https://mac-1.remote.rdo.run/arena') } });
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
