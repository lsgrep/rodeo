import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import { packageProxy, publicProxy } from '../src/apple/gateway.js';

const dial = net.connect;

async function port(t: TestContext, server: Server) {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

// Send every outgoing connection to a local server that repeats what it hears.
async function internet(t: TestContext) {
  const echo = net.createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.pipe(socket);
  });
  const local = await port(t, echo);
  const dialled: string[] = [];
  const names: string[] = [];
  const lookup = t.mock.method(dns, 'lookup', async (host: string) => {
    names.push(host);
    return [{ address: '104.16.0.35', family: 4 }];
  });
  const connect = t.mock.method(net, 'connect', (_port: number, host: string) => {
    dialled.push(host);
    return dial(local, '127.0.0.1');
  });
  syncBuiltinESMExports();
  t.after(() => {
    lookup.mock.restore();
    connect.mock.restore();
    syncBuiltinESMExports();
  });
  return { dialled, names };
}

async function tunnel(t: TestContext, to: number, host: string) {
  const socket: Socket = dial(to, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.on('error', () => {});
  socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
  const [reply] = await once(socket, 'data');
  return { socket, status: Number(String(reply).split(' ')[1]) };
}

test('a check reaches package registries until its install ends and nothing else', async (t) => {
  const { dialled, names } = await internet(t);
  const packages = packageProxy();
  const to = await port(t, packages.server);
  for (const host of ['example.com', 'api.github.com', 'registry.npmjs.org.example.com', 'npmjs.org', 'localhost'])
    assert.equal((await tunnel(t, to, host)).status, 403, host);
  assert.deepEqual(names, [], 'a refused address is never looked up');
  for (const host of ['registry.npmjs.org', 'registry.yarnpkg.com'])
    assert.equal((await tunnel(t, to, host)).status, 200, host);
  assert.equal(dialled.length, 2);
  const { socket } = await tunnel(t, to, 'registry.npmjs.org');
  socket.write('hello');
  assert.equal(String((await once(socket, 'data'))[0]), 'hello');

  const ended = once(socket, 'close');
  packages.close();
  await ended;
  assert.equal((await tunnel(t, to, 'registry.npmjs.org')).status, 403, 'a new connection is refused');
  assert.equal(dialled.length, 3);
});

test('a check without packages to install has no network at any time', async (t) => {
  const { names } = await internet(t);
  const to = await port(t, publicProxy('offline'));
  for (const host of ['registry.npmjs.org', 'example.com'])
    assert.equal((await tunnel(t, to, host)).status, 403, host);
  assert.deepEqual(names, []);
});
