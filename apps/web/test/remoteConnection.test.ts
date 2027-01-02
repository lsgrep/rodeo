import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { wsHub } from '../src/api';
import { linkRemoteSession } from '../src/cloud/gateway';
import { auth } from '../src/cloud/supabase';
import { watchRemoteMachine, type RemoteStatus } from '../src/remoteConnection';

const origin = 'https://cedar-ridge.remote.rdo.run';
const dashboard = 'https://rdo.run';

function browser(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const messages: unknown[] = [];
  const peer = { postMessage: (...args: unknown[]) => messages.push(args) } as unknown as Window;
  const events = Object.assign(new EventTarget(), {
    parent: peer, location: new URL(origin + '/arena#runs/abc'), setTimeout, clearTimeout,
  });
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { window: events, document: page });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  return {
    messages, peer, page, events,
    send(source: unknown, origin: string, data: unknown) {
      events.dispatchEvent(Object.assign(new Event('message'), { source, origin, data }));
    },
    async advance(ms: number) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
  };
}

test('remote health backs off, wakes online, and refreshes only once when the Mac returns', async t => {
  const { advance, messages, events } = browser(t);
  let online = false;
  const check = t.mock.method(globalThis, 'fetch', async () => online ? Response.json({ ok: true }) : new Response(null, { status: 502 }));
  const recover = t.mock.method(wsHub, 'recover', () => {});
  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  await advance(0);
  for (const delay of [1000, 2000, 4000, 8000, 10_000, 10_000]) {
    const count = check.mock.callCount();
    await advance(delay - 1);
    assert.equal(check.mock.callCount(), count);
    await advance(1);
    assert.equal(check.mock.callCount(), count + 1);
    assert.equal(states.at(-1), 'reconnecting');
  }
  assert.deepEqual(messages, []);
  online = true;
  events.dispatchEvent(new Event('online'));
  await advance(0);
  assert.equal(typeof states.at(-1), 'object');
  const count = check.mock.callCount();
  await advance(9999);
  assert.equal(check.mock.callCount(), count);
  await advance(1);
  assert.equal(check.mock.callCount(), count + 1);
  assert.equal(recover.mock.callCount(), 1);
  events.dispatchEvent(new Event('offline'));
  assert.equal(states.at(-1), 'reconnecting');
  await advance(30_000);
  assert.equal(check.mock.callCount(), count + 1);
  events.dispatchEvent(new Event('online'));
  await advance(0);
  assert.equal(recover.mock.callCount(), 2);
  stop();
  events.dispatchEvent(new Event('online'));
  await advance(10_000);
  assert.equal(check.mock.callCount(), count + 2);
});

test('hidden and closed workspaces cancel pending checks and ignore late failures', async t => {
  const { page, advance } = browser(t);
  const reads: Array<{ signal: AbortSignal; resolve: (value: Response) => void }> = [];
  t.mock.method(globalThis, 'fetch', (_: string, init: RequestInit) => new Promise<Response>(resolve => {
    reads.push({ signal: init.signal!, resolve });
  }));
  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads[0].signal.aborted, true);
  await advance(60_000);
  assert.equal(reads.length, 1);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads.length, 2);
  reads[0].resolve(new Response(null, { status: 502 }));
  await advance(0);
  stop();
  assert.equal(reads[1].signal.aborted, true);
  reads[1].resolve(Response.json({ ok: true }));
  await advance(10_000);
  assert.deepEqual(states, []);
  assert.equal(reads.length, 2);
});

test('only an expired gateway cookie requests login, and only the dashboard can wake the workspace', async t => {
  const { advance, peer, send, messages } = browser(t);
  let response = new Response(null, { status: 401 });
  const fetch = t.mock.method(globalThis, 'fetch', async () => response);
  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  await advance(0);
  assert.deepEqual(messages, []);
  response = new Response(null, { status: 401, headers: { 'X-Rodeo-Session': 'expired' } });
  await advance(1000);
  assert.deepEqual(messages, [[{ type: 'rodeo:renew-session' }, dashboard]]);
  const result = { type: 'rodeo:session-result', status: 200 };
  send({}, dashboard, result);
  send(peer, 'https://other.test', result);
  assert.equal(fetch.mock.callCount(), 2);
  response = Response.json({ ok: true }, { headers: { 'X-Rodeo-Device-Name': 'My%20Mac' } });
  send(peer, dashboard, result);
  await advance(0);
  assert.equal(fetch.mock.callCount(), 3);
  const last = states.at(-1);
  assert.ok(typeof last === 'object' && last.name === 'My Mac');
  stop();
});

test('denial or blocked cookies do not loop logins, and pop-outs can recover via a new shared cookie', async t => {
  const { advance, peer, send, messages, events } = browser(t);
  let expired = true;
  t.mock.method(globalThis, 'fetch', async () => expired
    ? new Response(null, { status: 401, headers: { 'X-Rodeo-Session': 'expired' } })
    : Response.json({ ok: true }));
  const states: RemoteStatus[] = [];
  for (const status of [403, 200]) {
    messages.length = 0;
    const stop = watchRemoteMachine(value => states.push(value));
    await advance(0);
    send(peer, dashboard, { type: 'rodeo:session-result', status });
    await advance(0);
    await advance(10_000);
    assert.equal(states.at(-1), 'expired');
    assert.equal(messages.length, 1);
    stop();
  }
  messages.length = 0;
  Object.assign(events, { parent: events });
  const stop = watchRemoteMachine(value => states.push(value));
  await advance(0);
  assert.equal(states.at(-1), 'expired');
  assert.deepEqual(messages, []);
  expired = false;
  await advance(1000);
  assert.equal(typeof states.at(-1), 'object');
  stop();
});

test('the dashboard renews only its own workspace through one temporary gateway frame', async t => {
  const client = auth();
  const session = t.mock.method(client, 'getSession', async () => ({ data: { session: { access_token: 'synthetic' } } }));
  const { advance, peer, send, messages, page } = browser(t);
  const frames = new Set<HTMLIFrameElement>();
  Object.assign(page, {
    createElement: () => ({ contentWindow: {}, remove(this: HTMLIFrameElement) { frames.delete(this); } }),
    body: { append: (frame: HTMLIFrameElement) => frames.add(frame) },
  });
  const unlink = linkRemoteSession(peer, 'cedar-ridge');
  const request = { type: 'rodeo:renew-session' };
  const result = { type: 'rodeo:session-result', status: 200 };
  send({}, origin, request);
  send(peer, 'https://other.test', request);
  assert.equal(session.mock.callCount(), 0);
  send(peer, origin, request);
  send(peer, origin, request);
  await advance(0);
  assert.equal(session.mock.callCount(), 1);
  const [frame] = frames;
  assert.equal(frame.hidden, true);
  const url = new URL(frame.src);
  assert.equal(url.origin + url.pathname + url.search, origin + '/_rodeo/connect');
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(fragment.get('token'), 'synthetic');
  assert.equal(fragment.get('renew'), '1');
  send(peer, origin, result);
  send(frame.contentWindow, 'https://other.test', result);
  assert.equal(frames.size, 1);
  assert.deepEqual(messages, []);
  send(frame.contentWindow, origin, result);
  assert.deepEqual(messages, [[result, origin]]);
  assert.equal(frames.size, 0);
  send(peer, origin, request);
  assert.equal(session.mock.callCount(), 1);
  await advance(30_000);
  send(peer, origin, request);
  await advance(0);
  assert.equal(frames.size, 1);
  await advance(15_000);
  assert.equal(frames.size, 0);
  await advance(15_000);
  send(peer, origin, request);
  unlink();
  await advance(0);
  assert.equal(frames.size, 0);
});

test('an open live WebSocket suppresses a single transient health blip and wakes backed-off sockets', async t => {
  const { advance } = browser(t);
  let healthy = true;
  let socketOpen = true;
  t.mock.getter(wsHub, 'connected', () => socketOpen);
  const wake = t.mock.method(wsHub, 'wake', () => {});
  const recover = t.mock.method(wsHub, 'recover', () => {});
  t.mock.method(globalThis, 'fetch', async () => healthy ? Response.json({ ok: true }) : new Response(null, { status: 502 }));

  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  await advance(0);
  assert.equal(states.length, 1);
  assert.equal(typeof states[0], 'object');
  assert.equal(wake.mock.callCount(), 1);

  // One transient health failure while WebSocket is OPEN should silently retry in 1s without flashing 'reconnecting'.
  healthy = false;
  await advance(10_000);
  assert.equal(states.length, 1);

  // If the 1s retry succeeds, the user never saw a false 'reconnecting' state.
  healthy = true;
  await advance(1000);
  assert.equal(states.length, 2);
  assert.equal(typeof states[1], 'object');

  assert.equal(recover.mock.callCount(), 0);
  assert.equal(wake.mock.callCount(), 2);

  // Two consecutive failures escalate to 'reconnecting' even if the socket hasn't noticed EOF yet.
  healthy = false;
  await advance(10_000);
  assert.equal(states.at(-1) === 'reconnecting', false);
  await advance(1000);
  assert.equal(states.at(-1), 'reconnecting');

  healthy = true;
  await advance(2000);
  assert.equal(recover.mock.callCount(), 1);

  socketOpen = false;
  healthy = false;
  await advance(10_000);
  assert.equal(states.at(-1), 'reconnecting');
  healthy = true;
  await advance(1000);
  assert.equal(recover.mock.callCount(), 2);
  stop();
});

test('fresh workspace traffic defers recovery only while events keep arriving', async t => {
  const { advance } = browser(t);
  let live = true;
  let healthy = false;
  t.mock.getter(wsHub, 'connected', () => true);
  t.mock.method(wsHub, 'receivedSince', () => live);
  const recover = t.mock.method(wsHub, 'recover', () => {});
  t.mock.method(globalThis, 'fetch', async () => healthy ? Response.json({ ok: true }) : new Response(null, { status: 502 }));
  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  await advance(0);
  await advance(1000);
  assert.deepEqual(states, []);
  live = false;
  await advance(2000);
  assert.deepEqual(states, ['reconnecting']);
  healthy = true;
  await advance(4000);
  assert.equal(recover.mock.callCount(), 1);
  stop();
});

test('a WebTransport heartbeat replaces HTTP polling while the Mac responds', async t => {
  const { advance } = browser(t);
  const ping = { name: 'Mac', ms: 17 };
  let measurement: typeof ping | undefined = ping;
  t.mock.getter(wsHub, 'transportMeasurement', () => measurement);
  const http = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
  const states: RemoteStatus[] = [];
  const stop = watchRemoteMachine(status => states.push(status));
  await advance(0);
  assert.deepEqual(states, [ping]);
  assert.equal(http.mock.callCount(), 0);
  measurement = undefined;
  await advance(10_000);
  assert.equal(http.mock.callCount(), 1);
  stop();
});
