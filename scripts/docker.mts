import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { containerRunner, image } from '../apps/server/src/containerRunner.js';
import { startIsolatedRun } from '../apps/server/src/apple/environment.js';

async function check() {
  if (process.platform !== 'linux' || containerRunner().name !== 'docker')
    throw Error('Run this check on Linux with the Docker runner selected.');
  if (process.argv.includes('--build')) {
    // Target the same local socket as the session host, even if the user's
    // Docker CLI config points at a different context.
    const host = process.env.DOCKER_HOST || 'unix:///var/run/docker.sock';
    try {
      execFileSync('docker', ['--host', host, 'version'], { stdio: 'ignore', timeout: 10000 });
    } catch {
      throw Error('Start the local Docker daemon and check permissions with docker version.');
    }
    // Only the dedicated Dockerfile directory is sent to the builder.
    execFileSync('docker', ['--host', host, 'build', '-t', image, 'apps/server/apple'], { stdio: 'inherit' });
  }
  const repo = await mkdtemp('/tmp/rodeo-docker-check-');
  try {
    const git = (...args: string[]) =>
      execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo });
    git('init', '-q');
    await writeFile(join(repo, 'marker'), 'ready', { mode: 0o600 });
    git('add', 'marker');
    // Exercise the actual mounts, guest and result channel without a provider.
    const run = await startIsolatedRun({
      kind: 'check',
      repo,
      bin: 'sh',
      signal: AbortSignal.timeout(60000),
      args: [
        '-ec',
        `
        test "$(id -u)" != 0
        test "$(cat marker)" = ready
        test ! -w /input/project/marker
        test ! -e /var/run/docker.sock
        test ! -e /run/model
        test "$(ls /sys/class/net)" = lo
        for tool in git make node npm pnpm yarn bun codex claude agy chromium; do "$tool" --version; done
      `,
      ],
    });
    run.child.stdin.end();
    run.child.stdout.pipe(process.stdout);
    run.child.stderr.pipe(process.stderr);
    await run.finished;
    if (run.child.exitCode !== 0 || run.child.killed) throw Error('Docker guest self-test failed.');
    console.log('Docker runner ready. Configure the Goal agent on the Rodeo server before investigating.');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

check().catch((error) => {
  console.error(error.message);
  console.error(
    'Check /usr/bin/git, local Docker access, /tmp bind mounts and Unix sockets. Rebuild with npm run setup:docker.'
  );
  process.exitCode = 1;
});
