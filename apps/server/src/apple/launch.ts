import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { ProviderId } from '@rodeo/protocol';
import { modelAccess, publicProxy, sessionProxy } from './gateway.js';
import { assertVolume, type Account } from './profiles.js';
import { signInBridge } from './signinBridge.js';
import { applyCandidate, snapshot } from './workspace.js';

const image = 'rodeo-agent:v1';
const exec = promisify(execFile);
const setup = 'Apple isolation unavailable. Run npx rdo.run setup:apple and check container system status.';
const minimalEnv = () => ({
  HOME: homedir(),
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  TMPDIR: process.env.TMPDIR,
});

function containerCLI() {
  const cli = [
    join(homedir(), '.local/share/rodeo/apple-container/bin/container'),
    '/usr/local/bin/container',
    '/opt/homebrew/bin/container',
  ].find((bin) => existsSync(bin));
  if (!cli || process.platform !== 'darwin' || process.arch !== 'arm64') throw Error(setup);
  return cli;
}

export type Task = {
  args: string[];
  signal?: AbortSignal;
} & (
  | {
      kind: 'agent';
      provider: ProviderId;
      repo: string;
      patch?: boolean;
      probe?: boolean;
      noWorkspace?: boolean;
      session?: string;
      schema?: string;
      reply?: string;
      images?: string[];
    }
  | {
      kind: 'check';
      repo: string;
      bin: string;
      batch?: { command: string; bin: string; args: string[] }[];
    }
  | { kind: 'browser'; onConnect: (socket: Socket) => void }
);

type Internal = { args: string[]; signal?: AbortSignal } & (
  | {
      kind: 'account';
      provider: Account;
      volume: string;
      action: 'login' | 'logout' | 'status' | 'run';
      session?: string;
      workspace?: Server;
      opened?: () => void;
      responded?: () => void;
      open?: (url: string) => Promise<void>;
    }
  | { kind: 'workspace'; repo: string; patch?: boolean; images?: string[]; allowImport: () => boolean }
);

export async function manageVolume(provider: Account, volume: string, action: 'create' | 'delete') {
  assertVolume(provider, volume);
  const cli = containerCLI();
  const opts = { env: minimalEnv(), timeout: 30000 };
  if (action === 'delete') {
    await exec(cli, ['volume', 'delete', volume], opts);
    return;
  }
  await exec(cli, ['image', 'inspect', image], opts).catch(() => {
    throw Error(setup);
  });
  await exec(cli, ['volume', 'create', '-s', '512M', volume], opts);
  try {
    // One empty disk, no network or host mounts. Only initialize its owner.
    await exec(
      cli,
      [
        'run',
        '--rm',
        '--progress',
        'none',
        '--network',
        'none',
        '--user',
        'root',
        '-v',
        volume + ':/account',
        image,
        'install',
        '-d',
        '-m',
        '0700',
        '-o',
        '1000',
        '-g',
        '1000',
        '/account/home',
      ],
      opts
    );
  } catch (e) {
    await exec(cli, ['volume', 'delete', volume], opts).catch(() => {});
    throw e;
  }
}

export async function launch(task: Task | Internal) {
  task.signal?.throwIfAborted();
  const cli = containerCLI();
  const env = minimalEnv();
  // Never auto-pull a missing image from a public registry.
  await exec(cli, ['image', 'inspect', image], { env, timeout: 10000 }).catch(() => {
    throw Error(setup);
  });
  const name = 'rodeo-' + randomUUID();
  const root = await mkdtemp('/tmp/rodeo-vm-');
  const input = join(root, 'input');
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  const volumes = ['-v', input + ':/input:ro'];
  const expose = async (id: string, server: Server) => {
    servers.push(server);
    const path = join(root, id);
    server.maxConnections = 64;
    server.on('connection', (sock) => {
      sockets.add(sock);
      sock.on('error', () => sock.destroy());
      sock.once('close', () => sockets.delete(sock));
    });
    await once(server.listen(path), 'listening');
    // The parent is private to this macOS user. VM sockets are owned by guest root.
    await chmod(path, 0o666);
    volumes.push('-v', path + ':/run/' + id);
  };
  let bridge: ReturnType<typeof signInBridge> | undefined;
  const cleanup = async () => {
    bridge?.close();
    for (const sock of sockets) sock.destroy();
    for (const server of servers) server.close();
    await rm(root, { recursive: true, force: true });
  };
  try {
    await mkdir(input);
    await copyFile(new URL('./guest.cjs', import.meta.url), join(input, 'guest.cjs'));
    // Closing the server (including unexpected exit) tears down the guest.
    const lifetime = createServer();
    // A large checkout can take longer than the client's MCP startup timeout.
    // Only start the signed-in client once the workspace can service a request.
    const ready = new Promise<void>((resolve) => {
      if (task.kind === 'workspace')
        lifetime.once('connection', (socket) => socket.once('data', () => resolve()));
    });
    await expose('lifetime', lifetime);
    const args = [...task.args];
    const spec: Record<string, unknown> = { args };
    let copied = new Set<string>();
    let result: Buffer | undefined;
    if (task.kind === 'browser') {
      spec.browser = true;
      await expose('browser', createServer(task.onConnect));
    } else if (task.kind === 'account') {
      assertVolume(task.provider, task.volume);
      await exec(cli, ['volume', 'inspect', task.volume], { env, timeout: 10000 });
      volumes.push('-v', task.volume + ':/account');
      spec.action = task.action;
      spec.bin = task.provider;
      for (const file of ['account.cjs', 'relay.cjs'])
        await copyFile(new URL('./' + file, import.meta.url), join(input, file));
      await expose('web', publicProxy(task.provider));
      if (task.action === 'login') {
        bridge = signInBridge(task.provider, task.opened ?? (() => {}), task.open, task.responded);
        await expose('signin', bridge.opener);
        await expose('callback', bridge.callback);
      }
      if (task.workspace) await expose('workspace', task.workspace);
      if (task.session) {
        await expose('session', sessionProxy(task.session));
        spec.session = true;
      }
    } else {
      const patch = task.kind !== 'check' && !!task.patch;
      const noWorkspace = task.kind === 'agent' && !!task.noWorkspace && !patch;
      if (noWorkspace) {
        await mkdir(join(input, 'project'));
        spec.noWorkspace = true;
      } else {
        const staged = await snapshot(task.repo, join(input, 'project'), patch, task.signal);
        copied = staged.copied;
        if (staged.assets.length) spec.assets = staged.assets;
      }
      await expose('web', publicProxy(task.kind === 'check' ? 'offline' : undefined));
      if (task.kind === 'check') {
        spec.check = true;
        spec.bin = task.bin;
        if (task.batch?.length) spec.batch = task.batch;
      } else if (task.kind === 'workspace') {
        spec.workspace = true;
        spec.patch = patch;
        await copyFile(new URL('./workspace.cjs', import.meta.url), join(input, 'workspace.cjs'));
      } else {
        spec.bin = task.provider;
        spec.patch = patch;
        if (task.session) {
          await expose('session', sessionProxy(task.session));
          spec.session = true;
        }
        if (task.schema) await copyFile(task.schema, join(input, 'schema.json'));
        spec.reply = !!task.reply;
        const access = await modelAccess(task.provider, args);
        spec.env = access.env;
        if (access.server) {
          spec.model = true;
          await expose('model', access.server);
        }
      }
      if (task.kind !== 'check' && task.images?.length) {
        await mkdir(join(input, 'images'));
        for (const [index, file] of task.images.entries()) {
          await copyFile(file, join(input, 'images', String(index) + extname(file)));
        }
      }
      if (patch || spec.reply || spec.check) {
        const limit = (patch ? 16 : 2) * 1024 * 1024;
        const receiver = createServer((socket) => {
          receiver.close();
          receiveResult(socket, limit, (data) => {
            result = data;
          });
        });
        await expose('result', receiver);
      }
    }
    await writeFile(join(input, 'task.json'), JSON.stringify(spec));
    task.signal?.throwIfAborted();
    const child = spawn(
      cli,
      [
        'run',
        '--rm',
        '--progress',
        'none',
        '--name',
        name,
        '--network',
        'none',
        '--cap-drop',
        'ALL',
        '--user',
        'node',
        '--cpus',
        '2',
        '--memory',
        '4g',
        '--init',
        '-i',
        ...volumes,
        image,
        'node',
        '/input/guest.cjs',
      ],
      { env, detached: true, stdio: 'pipe' }
    );
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      for (const socket of sockets) socket.destroy();
      child.kill('SIGTERM');
    };
    task.signal?.addEventListener('abort', cancel, { once: true });
    child.on('error', () => {
      cancelled = true;
    });
    const finished = new Promise<{ changed: boolean; output?: Buffer }>((resolve, reject) => {
      child.once('close', (code, signal) => {
        task.signal?.removeEventListener('abort', cancel);
        const finish = async () => {
          if (signal || cancelled || code !== 0 || child.killed) {
            await exec(cli, ['delete', '--force', name], { env, timeout: 10000 }).catch(() => {});
            return { changed: false };
          }
          if ((spec.check || spec.reply || spec.patch) && !result)
            throw Error('Apple VM returned no result.');
          if (task.kind === 'workspace' && task.patch) {
            if (!task.allowImport()) throw Error('Workspace stopped before the agent completed.');
            await applyCandidate(task.repo, result!, copied, join(input, 'project'));
          }
          if (task.kind === 'agent') {
            if (task.patch) await applyCandidate(task.repo, result!, copied, join(input, 'project'));
            if (task.reply) await writeFile(task.reply, result!, { flag: 'wx' });
          }
          return {
            changed: !!spec.check && !spec.batch && !!result?.length,
            output: spec.batch ? result : undefined,
          };
        };
        void finish().finally(cleanup).then(resolve, reject);
      });
    });
    void finished.catch(() => {});
    return { child, finished, cancel, ready };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// A large write followed by a half-close can stall in the Apple socket relay.
// Acknowledge only a complete, bounded frame, before the VM exits.
export function receiveResult(socket: Socket, limit: number, done: (data: Buffer) => void) {
  const header = Buffer.alloc(4);
  let headerBytes = 0;
  let payload: Buffer | undefined;
  let received = 0;
  socket.setTimeout(30000, () => socket.destroy());
  socket.on('data', function read(chunk: Buffer) {
    if (!payload) {
      const n = chunk.copy(header, headerBytes);
      headerBytes += n;
      if (headerBytes < header.length) return;
      const size = header.readUInt32BE();
      if (size > limit) return socket.destroy();
      payload = Buffer.alloc(size);
      chunk = chunk.subarray(n);
    }
    if (received + chunk.length > payload.length) return socket.destroy();
    received += chunk.copy(payload, received);
    if (received === payload.length) {
      socket.off('data', read);
      done(payload);
      socket.end(Buffer.from([1]));
    }
  });
}
