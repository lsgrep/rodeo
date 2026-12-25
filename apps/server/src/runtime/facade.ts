import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionPaths } from './paths.js';

function launch(entry: URL, repoRoot: string, webDist: string) {
  const child = fork(entry, [repoRoot, webDist], {
    detached: true,
    execArgv: entry.pathname.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  return new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error('Session host exited during startup (' + code + ')')));
    child.once('message', (result: { error?: string }) => {
      child.unref();
      if (child.connected) child.disconnect();
      if (result.error) reject(new Error(result.error));
      else resolve();
    });
  });
}

// Hold a separate connection for the lifetime of this listener, even with no
// browser tabs open. Losing a tab or a streaming HTTP response never stops work.
async function attach(control: string, entry: URL, repoRoot: string, webDist: string, quiet: boolean, reuseWorkspace: boolean) {
  const deadline = Date.now() + 30_000;
  do {
    const socket = createConnection(control);
    try {
      await once(socket, 'connect');
      // A host can be retiring when connect() succeeds. Wait for it to
      // acknowledge the lease before advertising the listener as ready.
      const lines = createInterface({ input: socket });
      for await (const line of lines) {
        const host = JSON.parse(line);
        if (!host.authenticated) throw Error('Restart the older session host before using this version of Rodeo.');
        if (!reuseWorkspace && host.repoRoot !== repoRoot) {
          throw Error('Rodeo is already running for ' + host.repoRoot +
            '. Start there or use a separate RODEO_DATA_DIR.');
        }
        if (!quiet) console.log('[Rodeo Server] Session host PID ' + host.pid);
        return { socket, repoRoot: host.repoRoot as string };
      }
      socket.destroy();
    } catch (err) {
      socket.destroy();
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ECONNREFUSED' && code !== 'ECONNRESET') throw err;
    }
    await launch(entry, repoRoot, webDist);
    await delay(50);
  } while (Date.now() < deadline);
  throw Error('Timed out connecting to the local session host.');
}

function forward(client: Socket, path: string) {
  const upstream = createConnection(path);
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close).on('close', close);
  upstream.on('error', close).on('close', close);
  client.pipe(upstream).pipe(client);
}

// A desktop listener can join the CLI's active workspace via its private control
// socket. Explicit CLI launches still require the original working directory.
export async function startFacade(repoRoot: string, webDist: string, entry: URL, quiet = false, reuseWorkspace = false) {
  const paths = sessionPaths();
  // Reserve the public port before starting the database owner. Forward raw
  // streams so WebSocket upgrades, streaming responses and backpressure survive.
  const listener = createServer({ pauseOnConnect: true });
  listener.listen(Number(process.env.PORT || 4310), '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('Missing listener address');
  const lease = attach(paths.control, entry, repoRoot, webDist, quiet, reuseWorkspace).catch(error => {
    listener.close();
    throw error;
  });
  listener.on('connection', client => {
    client.on('error', () => client.destroy());
    void lease.then(() => {
      if (!client.destroyed) forward(client, paths.api);
    }, () => client.destroy());
  });
  const { socket: owner, repoRoot: activeRoot } = await lease;
  owner.resume();
  owner.on('error', () => owner.destroy());
  owner.on('close', () => {
    console.error('[Rodeo Server] Lost connection to the session host.');
    process.exit(1);
  });
  // The detached owner sees EOF even if this process is killed without notice.
  process.once('SIGINT', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
  const url = `http://127.0.0.1:${address.port}`;
  if (!quiet) console.log(`[Rodeo Server] Listening on ${url}`);
  return { url, repoRoot: activeRoot };
}
