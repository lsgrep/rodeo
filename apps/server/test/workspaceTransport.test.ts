import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import Fastify from 'fastify';
import type { WebSocket } from 'ws';
import type { LiveStepItem, ServerWsMessage } from '@rodeo/protocol';
import { workspaceEvents } from '../src/runtime/workspaceEvents.js';
import { apiCompression, workspaceResponse } from '../src/runtime/workspaceResponse.js';
import { protectHost } from '../src/runtime/access.js';

test('workspace reads revalidate behind authentication and skip compression on 304s', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const token = 'a'.repeat(64);
  protectHost(app, token);
  const url = '/api/snapshot';
  let data = 'workspace'.repeat(1000);
  app.get(url, { onSend: workspaceResponse }, async () => ({ data }));
  const headers = { authorization: 'Bearer ' + token, 'accept-encoding': 'gzip, br' };
  const first = await app.inject({ url, headers });
  assert.equal(first.headers['content-encoding'], 'gzip');
  assert.equal(first.headers['cache-control'], 'private, no-cache');
  assert.equal(first.headers.vary, 'Accept-Encoding');
  assert.deepEqual(JSON.parse(gunzipSync(first.rawPayload).toString()), { data });
  assert.ok(first.rawPayload.length < data.length);
  const conditional = { ...headers, 'if-none-match': first.headers.etag! };
  const same = await app.inject({ url, headers: conditional });
  assert.equal(same.statusCode, 304);
  assert.equal(same.headers['content-encoding'], undefined);
  assert.equal(same.body, '');
  const denied = await app.inject({ url, headers: { ...conditional, authorization: '' } });
  assert.equal(denied.statusCode, 401);
  const plain = await app.inject({ url, headers: { ...headers, 'accept-encoding': 'gzip;q=0' } });
  assert.deepEqual(plain.json(), { data });
  data = 'changed';
  const next = await app.inject({ url, headers: conditional });
  assert.equal(next.statusCode, 200);
  assert.notEqual(next.headers.etag, first.headers.etag);
  assert.deepEqual(next.json(), { data });
});

function client(events: ReturnType<typeof workspaceEvents>, mode?: string, nativeLive = false) {
  const frames: ServerWsMessage[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(data: string) { frames.push(JSON.parse(data)); },
  });
  return { frames, ...events.connect(socket as unknown as WebSocket, mode, nativeLive), close: () => socket.emit('close') };
}

test('Live conversation items only reach native clients while dashboard updates reach everyone', () => {
  const events = workspaceEvents(0);
  const dashboard = client(events, 'delta');
  const phone = client(events, 'delta', true);
  events.broadcast({ type: 'live.item', threadId: 't', item: {
    id: 'i', threadId: 't', seq: 1, role: 'user', text: 'private', createdAt: new Date().toISOString(),
  } });
  events.broadcast({ type: 'live.activity', threadId: 't', step: 'Checking runs' });
  events.broadcast({ type: 'state.updated' });
  assert.deepEqual(dashboard.frames.map(m => m.type), ['state.updated']);
  assert.deepEqual(phone.frames.map(m => m.type), ['live.item', 'live.activity', 'state.updated']);
  dashboard.close();
  phone.close();
});

test('rolling progress sends only new steps, with full replay on reconnect and for legacy clients', () => {
  const events = workspaceEvents();
  const current = client(events, 'delta');
  const legacy = client(events);
  const inbox = client(events, 'summary');
  const step = (index: number): LiveStepItem => ({ index, kind: 'text', title: String(index), timestamp: 'now' });
  const [a, b, c] = [step(1), step(2), step(3)];
  const frame = (recentSteps: LiveStepItem[], done = false): ServerWsMessage => ({
    type: 'session.progress',
    progress: { targetId: 'task', provider: 'claude', phase: done ? 'done' : 'responding',
      stepCount: 3, headline: 'live', startedAtMs: 1, lastEventAtMs: 2, recentSteps },
  });
  events.broadcast(frame([a, b]));
  events.broadcast(frame([b, c]));
  events.broadcast(frame([b, c]));
  assert.deepEqual(current.frames, [
    frame([a, b]), { ...frame([c]), retainedSteps: 1 }, { ...frame([]), retainedSteps: 2 },
  ]);
  assert.deepEqual(legacy.frames, [frame([a, b]), frame([b, c]), frame([b, c])]);
  events.broadcast({ type: 'message.delta', targetId: 'task', messageId: 'msg', delta: 'text' });
  assert.equal(inbox.frames.length, 1);
  assert.equal(inbox.frames[0].type, 'session.progress');
  assert.equal(inbox.frames[0].progress.recentSteps, undefined);
  inbox.watch('delta');
  assert.deepEqual(inbox.frames.at(-1), frame([b, c]));
  current.close();
  const reconnected = client(events, 'delta');
  assert.deepEqual(reconnected.frames, [frame([b, c])]);
  const replacement = frame([b, { ...c, title: 'changed' }]);
  events.broadcast(replacement);
  assert.deepEqual(reconnected.frames.at(-1), replacement);
  events.broadcast(frame([], true));
  assert.deepEqual(client(events, 'delta').frames, []);
  assert.equal(current.frames.length, 4);
});

test('terminal output and exit only reach clients currently attached to that terminal', () => {
  const events = workspaceEvents();
  const first = client(events, 'delta');
  const second = client(events, 'summary');
  first.terminals.add('a');
  second.terminals.add('b');
  const output = { type: 'pty.output', ptyKey: 'a', data: 'hello' } as const;
  events.broadcast(output);
  second.terminals.add('a');
  first.terminals.delete('a');
  const exit = { type: 'pty.exit', ptyKey: 'a', exitCode: 0 } as const;
  events.broadcast(exit);
  events.broadcast(output);
  assert.deepEqual(first.frames, [output]);
  assert.deepEqual(second.frames, [exit]);
});

test('stream context survives the last detail refresh but never leaks into the next turn or another run', () => {
  const events = workspaceEvents();
  const contextWindow = { model: 'small', maxTokens: 200, usedTokens: 15, remainingTokens: 185, unknownTokens: 15 };
  const progress = { targetId: 's', provider: 'claude', stepCount: 1, startedAtMs: 1, lastEventAtMs: 2, headline: 'step' } as const;
  for (const phase of ['thinking', 'done'] as const) {
    events.broadcast({ type: 'session.progress', progress: { ...progress, phase, contextWindow } });
    assert.deepEqual(events.streamContext('s'), contextWindow);
    assert.equal(events.streamContext('other'), undefined);
  }
  events.broadcast({ type: 'session.progress', progress: { ...progress, phase: 'starting' } });
  assert.equal(events.streamContext('s'), undefined);
});

test('workspace WebSocket heartbeat keeps responsive sockets warm and terminates dead ones', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const events = workspaceEvents(20);
  let pings = 0;
  let terminated = false;
  let autoPong = true;
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    send() {},
    ping() {
      pings++;
      if (autoPong) socket.emit('pong');
    },
    terminate() {
      terminated = true;
      socket.readyState = 3;
      socket.emit('close');
    },
  });
  events.connect(socket as unknown as WebSocket, 'delta');
  t.mock.timers.tick(40);
  assert.equal(pings, 2, 'expected periodic keepalive pings');
  assert.equal(terminated, false);

  autoPong = false;
  t.mock.timers.tick(20);
  assert.equal(pings, 3);
  assert.equal(terminated, false, 'wait a full interval for the pong');
  t.mock.timers.tick(20);
  assert.equal(terminated, true, 'expected unresponsive half-open socket to terminate');
});

test('apiCompression compresses /api/* payloads >= 1 KiB with negotiated gzip or zstd and respects backpressure', async t => {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onSend', apiCompression);
  const large = { diff: 'patch-line\n'.repeat(300) };
  const small = { ok: true };
  app.get('/api/git/diff', async () => large);
  app.get('/api/health', async () => small);

  const gz = await app.inject({ url: '/api/git/diff', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(JSON.parse(gunzipSync(gz.rawPayload).toString()), large);
  assert.ok(gz.rawPayload.length < JSON.stringify(large).length / 2);

  const tiny = await app.inject({ url: '/api/health', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(tiny.headers['content-encoding'], undefined);
  assert.deepEqual(tiny.json(), small);

  // Backpressure drops intermediate progress frames for congested delta sockets and recovers with a full base frame.
  const events = workspaceEvents(0);
  const frames: ServerWsMessage[] = [];
  const congestedSocket = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount: 0,
    send(data: string) { frames.push(JSON.parse(data)); },
  });
  events.connect(congestedSocket as unknown as WebSocket, 'delta');
  const stepA: LiveStepItem = { index: 1, kind: 'tool_call', title: 'Read', timestamp: 'now' };
  const stepB: LiveStepItem = { index: 2, kind: 'tool_output', title: 'Done', timestamp: 'now' };
  const stepC: LiveStepItem = { index: 3, kind: 'tool_call', title: 'Edit', timestamp: 'now' };
  const mk = (recentSteps: LiveStepItem[]): ServerWsMessage => ({
    type: 'session.progress',
    progress: { targetId: 't1', provider: 'claude', phase: 'tool_running', stepCount: recentSteps.length, headline: 'work', startedAtMs: 1, lastEventAtMs: 2, recentSteps },
  });
  events.broadcast(mk([stepA]));
  congestedSocket.bufferedAmount = 2 * 1024 * 1024;
  events.broadcast(mk([stepA, stepB]));
  assert.equal(frames.length, 1, 'congested socket drops intermediate progress');
  congestedSocket.bufferedAmount = 0;
  events.broadcast(mk([stepA, stepB, stepC]));
  assert.equal(frames.length, 2);
  assert.equal((frames[1] as Extract<ServerWsMessage, { type: 'session.progress' }>).retainedSteps, undefined, 'recovers with full progress window');
  assert.equal((frames[1] as Extract<ServerWsMessage, { type: 'session.progress' }>).progress.recentSteps?.length, 3);
});
