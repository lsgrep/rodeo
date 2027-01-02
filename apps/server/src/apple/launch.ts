import { containerRunner, RunnerError } from '../containerRunner.js';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { basename, dirname, join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProviderId } from '@rodeo/protocol';
import { configureCodexProxy, modelAccess, packageProxy, publicProxy, sessionProxy } from './gateway.js';
import { assertVolume, type Account } from './profiles.js';
import { signInBridge } from './signinBridge.js';
import { applyCandidate, snapshot } from './workspace.js';

// Package managers the guest installs with before it runs a check.
const installers = new Set(['npm', 'pnpm', 'yarn', 'bun']);

// The read-only mount starts below the private (0700) staging root.
async function stageFile(source: string | URL, target: string) {
  await copyFile(source, target);
  await chmod(target, 0o644);
}

export function inputFilePath(file: string, index: number, input = '/input') {
  return join(input, 'file-' + (index + 1), basename(file));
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
      offline?: boolean;
      session?: string;
      schema?: string;
      reply?: string;
      images?: string[];
      files?: string[];
    }
  | {
      kind: 'check';
      repo: string;
      bin: string;
      batch?: { command: string; bin: string; args: string[] }[];
      // Install the project's packages first, whatever the commands are.
      install?: boolean;
    }
  | { kind: 'guestSolo'; workspace: Server; provider: ProviderId; model: Server }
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
  | {
      kind: 'workspace';
      repo: string;
      patch?: boolean;
      offline?: boolean;
      images?: string[];
      files?: string[];
      allowImport: () => boolean;
    }
);

export async function manageVolume(provider: Account, volume: string, action: 'create' | 'delete') {
  assertVolume(provider, volume);
  await containerRunner().volume(action, volume);
}

export async function launch(task: Task | Internal) {
  task.signal?.throwIfAborted();
  const runner = containerRunner();
  await runner.check(task.signal);
  const name = 'rodeo-' + randomUUID();
  const root = await mkdtemp('/tmp/rodeo-vm-');
  const input = join(root, 'input');
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  const channels: string[] = [];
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
    // The parent is private to the host user. Guest and host UIDs can differ.
    await chmod(path, 0o666);
    channels.push(id);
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
    await chmod(input, 0o755);
    await stageFile(new URL('./guest.cjs', import.meta.url), join(input, 'guest.cjs'));
    // Closing the server (including unexpected exit) tears down the guest.
    let started = false;
    const lifetime = createServer(() => {
      started = true;
    });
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
    } else if (task.kind === 'guestSolo') {
      // The agent sees only a fresh client directory and the two fixed services.
      // Never stage a checkout, import a patch or mount a provider profile.
      spec.bin = task.provider;
      spec.guestSolo = true;
      if (task.provider === 'codex') configureCodexProxy(args);
      await stageFile(new URL('./relay.cjs', import.meta.url), join(input, 'relay.cjs'));
      await expose('model', task.model);
      await expose('workspace', task.workspace);
    } else if (task.kind === 'account') {
      assertVolume(task.provider, task.volume);
      await runner.volume('inspect', task.volume);
      spec.action = task.action;
      spec.bin = task.provider;
      for (const file of ['account.cjs', 'relay.cjs'])
        await stageFile(new URL('./' + file, import.meta.url), join(input, file));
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
        await chmod(join(input, 'project'), 0o755);
        spec.noWorkspace = true;
      } else {
        const staged = await snapshot(task.repo, join(input, 'project'), patch, task.signal);
        copied = staged.copied;
        if (staged.assets.length) spec.assets = staged.assets;
      }
      if (task.kind === 'check') {
        const bins = [task.bin, ...(task.batch ?? []).map((item) => item.bin)];
        const packages =
          task.install || bins.some((bin) => installers.has(bin)) ? packageProxy() : undefined;
        await expose('web', packages?.server ?? publicProxy('offline'));
        // The guest reports that its install ended and waits for this answer
        // before it runs any command.
        lifetime.once('connection', (socket) =>
          socket.once('data', () => {
            packages?.close();
            socket.write('offline');
          })
        );
      } else await expose('web', publicProxy(task.offline ? 'offline' : undefined));
      if (task.kind === 'check') {
        spec.check = true;
        spec.bin = task.bin;
        if (task.batch?.length) spec.batch = task.batch;
        if (task.install) spec.install = true;
      } else if (task.kind === 'workspace') {
        spec.workspace = true;
        spec.patch = patch;
        await stageFile(new URL('./workspace.cjs', import.meta.url), join(input, 'workspace.cjs'));
      } else {
        spec.bin = task.provider;
        spec.patch = patch;
        if (task.session) {
          await expose('session', sessionProxy(task.session));
          spec.session = true;
        }
        if (task.schema) await stageFile(task.schema, join(input, 'schema.json'));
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
        await chmod(join(input, 'images'), 0o755);
        for (const [index, file] of task.images.entries()) {
          await stageFile(file, join(input, 'images', String(index) + extname(file)));
        }
      }
      if (task.kind !== 'check' && task.files) {
        for (const [index, file] of task.files.entries()) {
          const target = inputFilePath(file, index, input);
          await mkdir(dirname(target));
          await chmod(dirname(target), 0o755);
          await stageFile(file, target);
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
    await chmod(join(input, 'task.json'), 0o644);
    task.signal?.throwIfAborted();
    const child = runner.run(name, root, channels, task.kind === 'account' ? task.volume : undefined);
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      for (const socket of sockets) socket.destroy();
      runner.cancel(child);
    };
    task.signal?.addEventListener('abort', cancel, { once: true });
    child.stdin.on('error', () => {});
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    const finished = new Promise<{ changed: boolean; output?: Buffer }>((resolve, reject) => {
      child.once('close', (code, signal) => {
        task.signal?.removeEventListener('abort', cancel);
        const finish = async () => {
          if (failed || signal || cancelled || code !== 0 || child.killed) {
            await runner.remove(name);
            if (!cancelled && (failed || !started)) throw new RunnerError(runner.setup);
            return { changed: false };
          }
          if ((spec.check || spec.reply || spec.patch) && !result)
            throw new RunnerError('The isolated runner returned no result. ' + runner.setup);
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
  // A verifier reserves the connection before installation. Start the frame
  // timeout only once it begins writing its result.
  socket.once('data', () => socket.setTimeout(30000, () => socket.destroy()));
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
