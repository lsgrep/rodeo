import { createServer } from 'node:net';
import { acquire, profile, saveProfile, type Account } from './profiles.js';
import { launch, type Task } from './launch.js';

type Agent = Extract<Task, { kind: 'agent' }>;

// Construct the signed-in client's arguments from the supported project turn
// options. Never forward unrestricted flags, command paths, or extra configs.
export function clientArgs(provider: Account, task: Agent) {
  const flags = task.patch || task.probe ? task.args.slice(0, -1) : task.args;
  const prompt = task.patch || task.probe ? task.args.at(-1)! : undefined;
  const args: string[] = [];
  for (const flag of ['--model', '--effort', '--json-schema', '--input-format', '--output-format']) {
    const index = flags.indexOf(flag);
    if (index !== -1) args.push(flag, flags[index + 1]);
  }
  if (provider === 'claude') {
    // Claude reserves "workspace" and silently omits servers using that name.
    const noWorkspace = !!task.noWorkspace;
    const project = 'rodeo_workspace';
    const tools: string[] = noWorkspace ? [] : [`mcp__${project}__shell`, `mcp__${project}__attachment`];
    const mcpServers: Record<string, unknown> = noWorkspace
      ? {}
      : { [project]: { command: '/usr/local/bin/node', args: ['/input/relay.cjs'] } };
    if (task.session) {
      mcpServers.rodeo = { type: 'http', url: 'http://127.0.0.1:18081/read' };
      tools.push('mcp__rodeo__read');
    }
    for (const flag of ['--verbose', '--include-partial-messages']) if (flags.includes(flag)) args.push(flag);
    args.push(
      '-p',
      '--restricted',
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
            'Your project is in a separate VM. Use the workspace shell tool for ALL project reads, web requests, editing and testing. Use the attachment tool for attached images.',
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
        permissions: { allow: task.noWorkspace ? [] : ['mcp(workspace/*)'], deny },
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

// Only stdio MCP crosses between VMs. The project guest receives no account
// volume. Its stdin closes to produce the diff only on successful completion.
export async function pairedRun(provider: Account, volume: string, task: Agent) {
  let commit = false;
  const worker = await launch({
    kind: 'workspace',
    args: [],
    repo: task.repo,
    images: task.images,
    signal: task.signal,
    patch: task.patch,
    allowImport: () => commit,
  });
  worker.child.stderr.resume();
  worker.child.stdin.on('error', () => {});
  const workspace = workspaceBridge(worker);
  try {
    await Promise.race([
      worker.ready,
      worker.finished.then(() => {
        throw Error('Project VM stopped during setup.');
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
          throw Error('VM sign-in expired. Reconnect in System → Agents.');
        }
        if (child.exitCode !== 0 || child.killed || task.signal?.aborted) return { changed: false };
        if (worker.child.exitCode !== null || worker.child.signalCode)
          throw Error('Project VM stopped unexpectedly.');
        commit = true;
        worker.child.stdin.end();
        const result = await worker.finished;
        if (worker.child.exitCode !== 0 || worker.child.killed)
          throw Error('Project VM could not finish the turn.');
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

export async function startAppleRun(task: Task) {
  if (task.kind !== 'agent' || task.provider === 'codex' || !profile(task.provider)) return launch(task);
  const provider = task.provider;
  const release = await acquire(provider, task.signal);
  try {
    const selected = profile(provider);
    if (!selected?.ready || !selected.volume) throw Error('Connect the VM account in System → Agents.');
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
          throw Error('VM sign-in expired. Reconnect in System → Agents.');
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
