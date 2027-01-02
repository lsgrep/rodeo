import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { constants, accessSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const image = 'rodeo-agent:v1';
const appleSetup = 'Apple isolation unavailable. Check container system status and run npx rdo.run setup:apple.';
const dockerSetup = 'Docker isolation unavailable. Run npm run check:docker on the Linux host.';

export class RunnerError extends Error {
  // Goal and investigation routes only display errors intended for the user.
  readonly statusCode = 503;
}

export interface ContainerRunner {
  readonly name: 'apple' | 'docker';
  readonly setup: string;
  check(signal?: AbortSignal): Promise<void>;
  run(name: string, root: string, sockets: string[], account?: string): ChildProcessWithoutNullStreams;
  runGuest(name: string, entrypoint: string): ChildProcessWithoutNullStreams;
  guestTools(name: string, entrypoint: string): ChildProcessWithoutNullStreams;
  cancel(child: ChildProcessWithoutNullStreams): void;
  remove(name: string): Promise<void>;
  volume(action: 'inspect' | 'create' | 'delete', volume: string): Promise<void>;
}

export function selectRunner(
  platform = process.platform,
  arch = process.arch,
  choice = process.env.RODEO_RUNNER
) {
  const selected = choice || (platform === 'darwin' ? 'apple' : 'docker');
  if (selected === 'apple' && platform === 'darwin' && arch === 'arm64') return 'apple';
  if (selected === 'docker' && platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return 'docker';
  throw new RunnerError(
    'Use RODEO_RUNNER=apple on Apple Silicon or RODEO_RUNNER=docker on Linux (x64 or arm64).'
  );
}

export function containerRunner(): ContainerRunner {
  const name = selectRunner();
  const docker = name === 'docker';
  const setup = docker ? dockerSetup : appleSetup;
  const paths = docker
    ? ['/usr/bin/docker', '/usr/local/bin/docker', '/bin/docker']
    : [
        join(homedir(), '.local/share/rodeo/apple-container/bin/container'),
        '/usr/local/bin/container',
        '/opt/homebrew/bin/container',
      ];
  const cli = paths.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!cli) throw new RunnerError(docker ? 'Install the Docker CLI and run npm run setup:docker.' : setup);
  // Only local bind mounts work for the private Unix sockets. Ignore user CLI
  // config, including proxies that Docker would inject into the container.
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  if (docker) {
    const host = process.env.DOCKER_HOST || 'unix:///var/run/docker.sock';
    if (
      !host.startsWith('unix:///') ||
      (process.env.DOCKER_CONTEXT && process.env.DOCKER_CONTEXT !== 'default')
    )
      throw new RunnerError(
        'Docker requires a local Linux daemon. Unset DOCKER_CONTEXT and use a local unix:/// Docker socket.'
      );
    Object.assign(env, { DOCKER_HOST: host, DOCKER_CONFIG: '/nonexistent/rodeo-docker' });
  } else {
    Object.assign(env, { HOME: homedir(), TMPDIR: process.env.TMPDIR });
  }
  const flags = docker
    ? ['--pull=never', '--security-opt', 'no-new-privileges', '--pids-limit', '512']
    : ['--progress', 'none'];
  const base = ['run', '--rm', ...flags, '--network', 'none'];
  const command = (args: string[], signal?: AbortSignal, timeout = 10000) =>
    exec(cli, args, { env, timeout, signal, killSignal: 'SIGKILL' });

  return {
    name,
    setup,
    async check(signal) {
      try {
        if (docker) await command(['version', '--format', '{{.Server.Version}}'], signal);
      } catch {
        signal?.throwIfAborted();
        throw new RunnerError(
          'Cannot reach Docker. Start the local daemon and check socket permissions with docker version.'
        );
      }
      try {
        // Never pull a missing agent image from the public registry.
        await command(['image', 'inspect', image], signal);
      } catch {
        signal?.throwIfAborted();
        throw new RunnerError(
          docker ? 'Docker image ' + image + ' unavailable. Run npm run setup:docker.' : setup
        );
      }
    },
    run(id, root, sockets, account) {
      // A missing source must never create a host directory (Docker -v).
      const mount = (file: string, target: string) => {
        const source = join(root, file);
        return docker
          ? ['--mount', 'type=bind,src=' + source + ',dst=' + target + ',readonly']
          : ['-v', source + ':' + target + (file === 'input' ? ':ro' : '')];
      };
      const mounts = mount('input', '/input');
      for (const socket of sockets) mounts.push(...mount(socket, '/run/' + socket));
      if (account) mounts.push('-v', account + ':/account');
      return spawn(
        cli,
        [
          ...base,
          '--name',
          id,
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
          ...mounts,
          image,
          'node',
          '/input/guest.cjs',
        ],
        { env, detached: true, stdio: 'pipe' }
      );
    },
    // One offline, memory-backed workspace per invitation. No mounts or provider credentials.
    runGuest(id, entrypoint) {
      return spawn(
        cli,
        [
          ...base,
          '--name',
          id,
          '--cap-drop',
          'ALL',
          '--user',
          'node',
          '--cpus',
          '2',
          '--memory',
          '2g',
          '--ulimit',
          'nofile=1024:1024',
          ...(docker ? [] : ['--ulimit', 'nproc=256:256']),
          '--read-only',
          '--tmpfs',
          '/tmp:size=128m,mode=1777,exec,nosuid,nodev',
          '--tmpfs',
          '/workspace:size=512m,mode=0700,uid=1000,gid=1000,exec,nosuid,nodev',
          '--init',
          '-i',
          image,
          '/usr/bin/python3',
          '-I',
          '-c',
          entrypoint,
        ],
        { env, detached: true, stdio: 'pipe' }
      );
    },
    guestTools(id, entrypoint) {
      // Only the fixed MCP server runs here. Tool arguments travel on stdin.
      return spawn(
        cli,
        ['exec', '-i', '-u', 'node', '-w', '/workspace', id, '/usr/local/bin/node', '-e', entrypoint],
        { env, detached: true, stdio: 'pipe' }
      );
    },
    cancel(child) {
      // docker run forwards TERM and can wait forever for an unresponsive
      // guest. Stop the client, then force-remove the guest by name on close.
      child.kill(docker ? 'SIGKILL' : 'SIGTERM');
    },
    async remove(id) {
      if (!docker) {
        await command(['delete', '--force', id]).catch(() => {});
        return;
      }
      // On lifetime disconnect Docker can already be auto-removing the
      // container. In that case rm -f fails before the name has disappeared.
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          await command(['rm', '--force', id]);
          return;
        } catch {
          const listing = await command(['container', 'ls', '-aq', '--filter', 'name=^/' + id + '$']).catch(
            () => undefined
          );
          if (!listing) break;
          if (!listing.stdout.trim()) return;
          await delay(100 * (attempt + 1));
        }
      }
      throw new RunnerError('Could not confirm Docker cleanup. Check docker container ls -a for ' + id + '.');
    },
    async volume(action, volume) {
      if (action === 'inspect') {
        await command(['volume', 'inspect', volume]).catch(() => {
          throw new RunnerError(
            'Account volume unavailable. Check the local runner and reconnect the account.'
          );
        });
        return;
      }
      const remove = () => command(['volume', docker ? 'rm' : 'delete', volume]);
      if (action === 'delete') {
        await remove();
        return;
      }
      await this.check();
      await command(['volume', 'create', ...(docker ? [] : ['-s', '512M']), volume]);
      try {
        // Initialize only the new account disk, with no project or host mounts.
        await command(
          [
            ...base,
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
          undefined,
          30000
        );
      } catch {
        await remove().catch(() => {});
        throw new RunnerError(setup);
      }
    },
  };
}
