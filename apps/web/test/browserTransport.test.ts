import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readLines } from '../src/browserTransport';
import { RodeoWsHub } from '../src/api';

test('WebTransport reads split UTF-8, coalesced lines and fails closed on an incomplete record', async () => {
  const bytes = new TextEncoder().encode('ready\nt1:🌵\ne1:{}\nt2:');
  const lines: string[] = [];
  const stream = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(bytes.slice(0, 11)); c.enqueue(bytes.slice(11)); c.close(); },
  });
  await assert.rejects(readLines(stream, line => lines.push(line)), /stream ended/);
  assert.deepEqual(lines, ['ready', 't1:🌵', 'e1:{}']);
});

function setup(t: TestContext, url = 'https://cedar-ridge.remote.rdo.run/arena') {
  const originals = ['window', 'WebSocket', 'WebTransport'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
    readyState = 0;
    sent: string[] = [];
    onopen!: () => void;
    onclose!: () => void;
    constructor(readonly url: string) { sockets.push(this); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.onclose(); } }
    send(data: string) { this.sent.push(data); }
  }
  let retry!: () => void;
  Object.assign(globalThis, {
    WebSocket: FakeSocket, WebTransport: class {},
    window: Object.assign(new EventTarget(), {
      location: new URL(url),
      setTimeout(fn: () => void) { retry = fn; return 1; }, clearTimeout() {},
    }),
  });
  return { sockets, retry: () => retry(), hub: new RodeoWsHub() };
}

test('remote workspaces try WebTransport by default and replay queued input once on an older gateway', async t => {
  const { hub, sockets, retry } = setup(t);
  const ticket = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const stop = hub.subscribe(() => {});
  const msg = { type: 'pty.input', ptyKey: 'demo', data: 'a' } as const;
  hub.send(msg);
  assert.equal(sockets.length, 0);
  assert.equal(ticket.mock.calls[0].arguments[0], '/_rodeo/ticket?progress=delta');
  await new Promise(resolve => setImmediate(resolve));
  retry();
  assert.match(sockets[0].url, /\/ws\?progress=delta/);
  sockets[0].readyState = 1;
  sockets[0].onopen();
  assert.deepEqual(sockets[0].sent, [JSON.stringify(msg)]);
  stop();
});

for (const [name, url] of [
  ['explicit opt-out', 'https://cedar-ridge.remote.rdo.run/arena?webtransport=0'],
  ['guest workspace', 'https://guest.remote.rdo.run/arena'],
  ['unsupported browser', 'https://cedar-ridge.remote.rdo.run/arena'],
]) {
  test(name + ' uses ordinary WebSocket immediately', t => {
    const { hub, sockets } = setup(t, url);
    if (name === 'unsupported browser') Reflect.deleteProperty(globalThis, 'WebTransport');
    const stop = hub.subscribe(() => {});
    assert.match(sockets[0].url, /\/ws\?progress=delta/);
    stop();
  });
}
