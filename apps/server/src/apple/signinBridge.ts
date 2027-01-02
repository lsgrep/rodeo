import { execFile } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import type { Account } from './profiles.js';

export function loginPort(provider: Account, raw: string) {
  const url = new URL(raw);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  const sites =
    provider === 'claude' ? ['https://claude.com', 'https://claude.ai'] : ['https://accounts.google.com'];
  if (
    !sites.includes(url.origin) ||
    url.username ||
    url.password ||
    !url.searchParams.get('state') ||
    !url.searchParams.get('code_challenge') ||
    redirect.protocol !== 'http:' ||
    redirect.hostname !== 'localhost' ||
    redirect.username ||
    redirect.password ||
    !redirect.port ||
    Number(redirect.port) < 1024
  )
    throw Error('Unexpected sign-in destination.');
  return Number(redirect.port);
}

export function openBrowser(url: string) {
  // No shell, browser history in Rodeo, request logging or provider output.
  return new Promise<void>((resolve, reject) => {
    execFile(process.platform === 'linux' ? '/usr/bin/xdg-open' : '/usr/bin/open', [url], { timeout: 10000 }, (err) =>
      err ? reject(Error('Unable to open the browser.')) : resolve()
    );
  });
}

// The browser returns to the same loopback port on the host. Splice the TCP
// connections without interpreting, logging or persisting authorization codes.
export function signInBridge(
  provider: Account,
  opened: () => void,
  open = openBrowser,
  responded?: () => void
) {
  const clients = new Set<Socket>();
  const queue: Socket[] = [];
  let control: Socket | undefined;
  const local = createServer((client) => {
    if (!control || clients.size >= 8) return client.destroy();
    clients.add(client);
    client.setTimeout(20000, () => client.destroy());
    client.on('error', () => client.destroy()).on('close', () => clients.delete(client));
    queue.push(client);
    control.write('c');
  });
  const close = () => {
    local.close();
    for (const client of clients) client.destroy();
    control?.destroy();
  };
  const callback = createServer((remote) => {
    const client = queue.shift();
    if (!client || client.destroyed) return remote.destroy();
    client.once('close', () => remote.destroy());
    remote.once('close', () => client.destroy());
    // The CLI has answered the browser. Only its exit code confirms sign-in.
    remote.once('data', () => responded?.());
    client.pipe(remote).pipe(client);
  });
  const opener = createServer((socket) => {
    if (control) return socket.destroy();
    control = socket;
    socket.once('close', close);
    let raw = '';
    const receive = (b: Buffer) => {
      raw += b.toString();
      if (raw.length > 16384) return close();
      if (!raw.endsWith('\n')) return;
      socket.off('data', receive);
      void (async () => {
        const url = raw.trim();
        const port = loginPort(provider, url);
        await once(local.listen(port, '127.0.0.1'), 'listening');
        if (socket.destroyed) return close();
        await open(url);
        if (!socket.destroyed) opened();
      })().catch(close);
    };
    socket.on('data', receive);
  });
  return { opener, callback, close };
}
