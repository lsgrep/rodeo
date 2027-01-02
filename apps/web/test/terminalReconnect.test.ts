import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { RodeoWsHub } from '../src/api';

function setup(t: TestContext) {
  let socket: FakeSocket;
  let reconnect: () => void;
  let delay = 0;
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeSocket.CONNECTING;
    sent: unknown[] = [];
    onopen!: () => void;
    onclose!: () => void;
    onmessage!: (event: { data: string }) => void;
    constructor(readonly url: string) { socket = this; }
    open() { this.readyState = FakeSocket.OPEN; this.onopen(); }
    close() { this.readyState = 3; this.onclose(); }
    send(message: string) { this.sent.push(JSON.parse(message)); }
  }
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
    Reflect.deleteProperty(globalThis, 'window');
  });
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    window: Object.assign(new EventTarget(), {
      location: { protocol: 'http:', host: 'localhost' },
      setTimeout(callback: () => void, ms: number) { reconnect = callback; delay = ms; return 1; },
      clearTimeout() {},
    }),
  });
  return {
    wsHub: new RodeoWsHub(), get socket() { return socket; }, get delay() { return delay; },
    reconnect() { reconnect(); },
  };
}

test('reconnect replays mounted terminals before queued input without starting another shell', t => {
  const fixture = setup(t);
  const { wsHub } = fixture;
  const updates: string[] = [];
  const unsubscribe = wsHub.subscribe(msg => updates.push(msg.type));
  t.after(unsubscribe);
  const ptyKey = 'session:shell';
  const request = { type: 'pty.attach', ptyKey, provider: 'zsh', cwd: '/tmp' } as const;
  const detach = wsHub.attachTerminal(request);
  fixture.socket.open();
  assert.deepEqual(fixture.socket.sent, [request]);
  fixture.socket.close();
  let retried = 0;
  const retry = () => { retried++; };
  wsHub.addEventListener('open', retry);
  t.after(() => wsHub.removeEventListener('open', retry));
  const input = { type: 'pty.input', ptyKey, data: 'pwd\r' } as const;
  wsHub.send(input);
  fixture.reconnect();
  assert.equal(retried, 0);
  fixture.socket.open();
  assert.equal(retried, 1);
  wsHub.removeEventListener('open', retry);
  assert.deepEqual(fixture.socket.sent, [{ type: 'pty.replay', ptyKey }, input]);
  assert.deepEqual(updates, ['state.updated', 'state.updated']);
  detach();
  assert.deepEqual(fixture.socket.sent.at(-1), { type: 'pty.detach', ptyKey });
  fixture.socket.close();
  fixture.reconnect();
  fixture.socket.open();
  assert.equal(retried, 1);
  assert.deepEqual(fixture.socket.sent, []);
});

test('progress windows are reconstructed independently per run, including after reconnect', t => {
  const fixture = setup(t);
  const received: string[][] = [];
  t.after(fixture.wsHub.subscribe(msg => {
    if (msg.type === 'session.progress') received.push(msg.progress.recentSteps!.map(item => item.title));
  }));
  const progress = (targetId: string, titles: string[], retainedSteps?: number) => {
    fixture.socket.onmessage({ data: JSON.stringify({ type: 'session.progress', retainedSteps,
      progress: { targetId, recentSteps: titles.map(title => ({ title })) } }) });
  };
  assert.match(fixture.socket.url, /\/ws\?progress=delta/);
  fixture.socket.open();
  progress('a', ['1', '2']);
  progress('b', ['other']);
  progress('a', ['3'], 1);
  progress('a', [], 2);
  fixture.socket.close();
  fixture.reconnect();
  fixture.socket.open();
  progress('a', ['fresh']);
  progress('a', ['next'], 1);
  assert.deepEqual(received, [['1', '2'], ['other'], ['2', '3'], ['2', '3'], ['fresh'], ['fresh', 'next']]);
});

test('failed connections back off, retry when online and reset after opening', t => {
  const fixture = setup(t);
  const unsubscribe = fixture.wsHub.subscribe(() => {});
  for (let i = 0; i < 8; i++) {
    fixture.socket.close();
    const max = Math.min(500 * 2 ** i, 20_000);
    assert.ok(fixture.delay >= 0.75 * max && fixture.delay <= max);
    if (i < 7) fixture.reconnect();
  }
  const old = fixture.socket;
  window.dispatchEvent(new Event('online'));
  assert.notEqual(fixture.socket, old);
  fixture.socket.open();
  old.onclose();
  assert.ok(fixture.wsHub.connected);
  fixture.socket.close();
  assert.ok(fixture.delay <= 500);
  unsubscribe();
  const last = fixture.socket;
  window.dispatchEvent(new Event('online'));
  assert.equal(fixture.socket, last);
});

test('changing views while connecting or offline uses the latest progress subscription', t => {
  const fixture = setup(t);
  const { wsHub } = fixture;
  wsHub.watchProgress('summary');
  t.after(wsHub.subscribe(() => {}));
  assert.match(fixture.socket.url, /progress=summary/);
  wsHub.watchProgress('delta');
  fixture.socket.open();
  wsHub.watchProgress('delta');
  wsHub.watchProgress('summary');
  assert.deepEqual(fixture.socket.sent, [
    { type: 'session.watch', mode: 'delta' }, { type: 'session.watch', mode: 'summary' },
  ]);
  fixture.socket.close();
  wsHub.watchProgress('delta');
  fixture.reconnect();
  assert.match(fixture.socket.url, /progress=delta/);
  fixture.socket.open();
  assert.deepEqual(fixture.socket.sent, []);
});

test('leaving the workspace releases the socket, but an immediate remount keeps it', async t => {
  const fixture = setup(t);
  const { wsHub } = fixture;
  const unsubscribe = wsHub.subscribe(() => {});
  const socket = fixture.socket;
  socket.open();
  unsubscribe();
  const remounted = wsHub.subscribe(() => {});
  await Promise.resolve();
  assert.equal(fixture.socket, socket);
  assert.equal(wsHub.connected, true);
  remounted();
  await Promise.resolve();
  assert.equal(wsHub.connected, false);
  assert.equal(socket.readyState, 3);
});

test('health recovery replaces a stale socket and keeps a socket that delivered a live update', t => {
  const fixture = setup(t);
  const { wsHub } = fixture;
  const updates: string[] = [];
  const unsubscribe = wsHub.subscribe(msg => updates.push(msg.type));
  const stale = fixture.socket;
  stale.open();
  const started = performance.now();
  wsHub.recover(started);
  assert.equal(stale.readyState, 3);
  assert.notEqual(fixture.socket, stale);
  assert.deepEqual(updates, ['state.updated', 'state.updated']);
  const fresh = fixture.socket;
  fresh.open();
  assert.equal(wsHub.receivedSince(started), false);
  fresh.onmessage({ data: JSON.stringify({ type: 'toast', message: 'Live' }) });
  assert.equal(wsHub.receivedSince(started), true);
  wsHub.recover(started);
  assert.equal(fixture.socket, fresh);
  assert.equal(wsHub.connected, true);
  unsubscribe();
  wsHub.recover(performance.now());
  assert.equal(fixture.socket, fresh);
});

test('health recovery skips a pending socket backoff and replays the mounted terminal', t => {
  const fixture = setup(t);
  const { wsHub } = fixture;
  const ptyKey = 'session:shell';
  const detach = wsHub.attachTerminal({ type: 'pty.attach', ptyKey, provider: 'zsh', cwd: '/tmp' });
  const dropped = fixture.socket;
  dropped.open();
  dropped.close();
  wsHub.recover(performance.now());
  assert.notEqual(fixture.socket, dropped);
  fixture.socket.open();
  assert.deepEqual(fixture.socket.sent, [{ type: 'pty.replay', ptyKey }]);
  detach();
});
