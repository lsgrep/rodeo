import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { chromium } from 'playwright-core';
import { startIsolatedRun } from './environment.js';

// No browser port is published. Bridge one Playwright connection over a private
// Unix socket. Asset interception stays in browserEvidence on the host.
export async function isolatedBrowser(args: string[], signal: AbortSignal) {
  let guest: Socket | undefined;
  let resolve!: (socket: Socket) => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<Socket>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const vm = await startIsolatedRun({
    kind: 'browser',
    args,
    signal,
    onConnect(socket) {
      if (guest) return socket.destroy();
      guest = socket;
      resolve(socket);
    },
  });
  vm.child.stdin.end();
  vm.child.stdout.resume();
  vm.child.stderr.resume();
  const local = createServer();
  const timeout = setTimeout(() => reject(Error('Chromium VM timed out.')), 20000);
  void vm.finished.then(() => reject(Error('Chromium stopped.')), reject);
  try {
    const channel = await ready;
    local.once('connection', (socket) => {
      local.close();
      socket.on('error', () => channel.destroy());
      socket.on('close', () => channel.destroy());
      channel.on('close', () => socket.destroy());
      socket.pipe(channel).pipe(socket);
    });
    await once(local.listen(0, '127.0.0.1'), 'listening');
    const address = local.address();
    if (!address || typeof address === 'string') throw Error('Cannot start browser bridge.');
    const browser = await chromium.connect('ws://127.0.0.1:' + address.port + '/rodeo', { timeout: 10000 });
    browser.once('disconnected', () => channel.destroy());
    return browser;
  } catch (e) {
    guest?.destroy();
    vm.cancel();
    await vm.finished.catch(() => {});
    throw e;
  } finally {
    local.close();
    clearTimeout(timeout);
  }
}
