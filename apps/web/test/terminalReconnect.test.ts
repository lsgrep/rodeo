import assert from 'node:assert/strict';
import test from 'node:test';
import { wsHub } from '../src/api';

test('reconnect replays mounted terminals before queued input without starting another shell', t => {
  let socket: FakeSocket;
  let reconnect: () => void;
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = FakeSocket.CONNECTING;
    sent: unknown[] = [];
    onopen!: () => void;
    onclose!: () => void;
    constructor() { socket = this; }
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
    window: {
      location: { protocol: 'http:', host: 'localhost' },
      setTimeout(callback: () => void) { reconnect = callback; return 1; },
      clearTimeout() {},
    },
  });
  const updates: string[] = [];
  const unsubscribe = wsHub.subscribe(msg => updates.push(msg.type));
  t.after(unsubscribe);
  const ptyKey = 'session:shell';
  const request = { type: 'pty.attach', ptyKey, provider: 'zsh', cwd: '/tmp' } as const;
  const detach = wsHub.attachTerminal(request);
  socket!.open();
  assert.deepEqual(socket!.sent, [request]);
  socket!.close();
  const input = { type: 'pty.input', ptyKey, data: 'pwd\r' } as const;
  wsHub.send(input);
  reconnect!();
  socket!.open();
  assert.deepEqual(socket!.sent, [{ type: 'pty.replay', ptyKey }, input]);
  assert.deepEqual(updates, ['state.updated', 'state.updated']);
  detach();
  socket!.close();
  reconnect!();
  socket!.open();
  assert.deepEqual(socket!.sent, []);
});
