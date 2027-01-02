import { createServer, type Server } from 'node:net';
import { acquire, profile, saveProfile, type Account } from './profiles.js';
import type { GuestClient } from './gateway.js';
import { launch, type Task } from './launch.js';

type Agent = Extract<Task, { kind: 'agent' }>;
type Guest = Extract<Task, { kind: 'guestSolo' }>;

// Construct the signed-in client's arguments from the supported project turn
// options. Never forward unrestricted flags, command paths, or extra configs.
export function clientArgs(provider: Account, task: Agent | Pick<Guest, 'kind' | 'args'>) {
  const guest = task.kind === 'guestSolo';
  const inline = !guest && (task.patch || task.probe);
  const flags = inline ? task.args.slice(0, -1) : task.args;
  const prompt = inline ? task.args.at(-1)! : undefined;
  const noWorkspace = !guest && !!task.noWorkspace;
  const args: string[] = [];
  for (const flag of ['--model', '--effort', '--json-schema', '--input-format', '--output-format']) {
    const index = flags.indexOf(flag);
    if (index !== -1) args.push(flag, flags[index + 1]);
  }
  if (provider === 'claude') {
    // Claude reserves "workspace" and silently omits servers using that name.
    const project = 'rodeo_workspace';
    const tools: string[] = noWorkspace ? [] : [`mcp__${project}__shell`];
    if (!guest && !noWorkspace) tools.push(`mcp__${project}__attachment`);
    const mcpServers: Record<string, unknown> = noWorkspace
      ? {}
      : { [project]: { command: '/usr/local/bin/node', args: ['/input/relay.cjs'] } };
    if (!guest && task.session) {
      mcpServers.rodeo = { type: 'http', url: 'http://127.0.0.1:18081/read' };
      tools.push('mcp__rodeo__read');
    }
    for (const flag of ['--verbose', '--include-partial-messages']) if (flags.includes(flag)) args.push(flag);
    args.push(
      '-p',
      '--restricted',
      ...(guest ? ['--bare'] : []),
      '--tools',
      '',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--mcp-config',
      JSON.stringify({ mcpServers }),
      '--permission-mode',
      'dontAsk',
      ...(tools.length ? ['--allowedTools', tools.join(',')] : []),
      ...(noWorkspace
        ? []
        : [
            '--append-system-prompt',
            guest
              ? 'Use only the rodeo_workspace shell tool for files and commands in the temporary offline folder.'
              : 'Your project is in a separate container. Use the workspace shell tool for ALL project reads, web requests, editing and testing. Use the attachment tool for attached images.',
          ])
    );
    if (prompt !== undefined) args.push('--', prompt);
  } else {
    const deny = ['read_file', 'write_file', 'command', 'read_url', 'execute_url', 'download_url'].map(
      (action) => action + '(*)'
    );
    args.push(
      '--disable-slash-commands',
      '--settings',
      JSON.stringify({
        permissions: { allow: noWorkspace ? [] : ['mcp(workspace/*)'], deny },
        allowNonWorkspaceAccess: false,
      })
    );
    if (prompt !== undefined) args.push('-p', prompt);
  }
  return args;
}

export function workspaceBridge(worker: Awaited<ReturnType<typeof launch>>) {
  return createServer((socket) => {
    socket.on('error', () => socket.destroy());
    worker.child.stdout.pipe(socket);
    socket.pipe(worker.child.stdin, { end: false });
    socket.once('close', () => {
      worker.child.stdout.unpipe(socket);
      socket.unpipe(worker.child.stdin);
    });
  });
}

// Only stdio MCP crosses between containers. The project guest receives no account
// volume. Its stdin closes to produce the diff only on successful completion.
export async function pairedRun(provider: Account, volume: string, task: Agent) {
  let commit = false;
  const worker = await launch({
    kind: 'workspace',
    args: [],
    repo: task.repo,
    images: task.images,
    files: task.files,
    signal: task.signal,
    patch: task.patch,
    offline: task.offline,
    allowImport: () => commit,
  });
  worker.child.stderr.resume();
  worker.child.stdin.on('error', () => {});
  const workspace = workspaceBridge(worker);
  try {
    await Promise.race([
      worker.ready,
      worker.finished.then(() => {
        throw Error('Project container stopped during setup.');
      }),
    ]);
    const cli = await launch({
      kind: 'account',
      volume,
      provider,
      action: 'run',
      workspace,
      session: task.session,
      args: clientArgs(provider, task),
      signal: task.signal,
    });
    const cancel = () => {
      cli.cancel();
      worker.cancel();
    };
    const finished = (async () => {
      try {
        await cli.finished;
        const child = cli.child;
        if (child.exitCode === 78) {
          saveProfile(provider, { volume, ready: false });
          throw Error('Container sign-in expired. Reconnect in System → Agents.');
        }
        if (child.exitCode !== 0 || child.killed || task.signal?.aborted) return { changed: false };
        if (worker.child.exitCode !== null || worker.child.signalCode)
          throw Error('Project container stopped unexpectedly.');
        commit = true;
        worker.child.stdin.end();
        const result = await worker.finished;
        if (worker.child.exitCode !== 0 || worker.child.killed)
          throw Error('Project container could not finish the turn.');
        return result;
      } finally {
        if (!commit) {
          worker.cancel();
          await worker.finished.catch(() => {});
        }
      }
    })();
    void finished.catch(() => {});
    return { child: cli.child, cancel, finished };
  } catch (error) {
    worker.cancel();
    await worker.finished.catch(() => {});
    throw error;
  }
}

// Guest clients always take the disposable, model-only path. There is no
// branch here that can reopen a signed-in account or snapshot a project.
export async function startGuestRun(
  client: GuestClient,
  args: string[],
  workspace: Server,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const { provider } = client;
  if ('volume' in client || !['codex', 'claude', 'agy'].includes(provider))
    throw Error('Guest isolation unavailable.');
  return launch({
    kind: 'guestSolo',
    provider,
    workspace,
    signal,
    model: await client.model(),
    args: provider === 'codex' ? args : clientArgs(provider, { kind: 'guestSolo', args }),
  });
}

export async function startIsolatedRun(task: Task) {
  if (task.kind !== 'agent' || task.provider === 'codex' || !profile(task.provider)) return launch(task);
  const provider = task.provider;
  const release = await acquire(provider, task.signal);
  try {
    const selected = profile(provider);
    if (!selected?.ready || !selected.volume)
      throw Error('Connect the container account in System → Agents.');
    if (task.noWorkspace && !task.patch) {
      const cli = await launch({
        kind: 'account',
        volume: selected.volume,
        provider,
        action: 'run',
        session: task.session,
        args: clientArgs(provider, task),
        signal: task.signal,
      });
      const finished = cli.finished.then((res) => {
        if (cli.child.exitCode === 78) {
          saveProfile(provider, { volume: selected.volume, ready: false });
          throw Error('Container sign-in expired. Reconnect in System → Agents.');
        }
        return res;
      });
      void finished.finally(release).catch(() => {});
      return { child: cli.child, cancel: cli.cancel, finished };
    }
    const vm = await pairedRun(provider, selected.volume, task);
    void vm.finished.finally(release).catch(() => {});
    return vm;
  } catch (error) {
    release();
    throw error;
  }
}
