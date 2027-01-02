import { meshSockets } from '../runtime/access.js';
import { RunnerError } from '../containerRunner.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { VmAccount, VmAccountAction } from '@rodeo/protocol';
import { isolatedProviderConfigured } from './gateway.js';
import { acquire, newVolume, profile, profileBusy, saveProfile, type Account } from './profiles.js';
import { launch, manageVolume } from './launch.js';
import { pairedRun } from './environment.js';

const exec = promisify(execFile);

class QuotaExhausted extends Error {}

// Provider errors can contain account identifiers. Only expose a fixed category.
export function projectCheckFailure(provider: Account, diagnostic: string) {
  if (
    provider === 'agy' &&
    /quota/i.test(diagnostic) &&
    /resource_exhausted|exhausted|exceeded|out of quota|usage limit/i.test(diagnostic)
  )
    return new QuotaExhausted();
  return Error('Model check failed.');
}

// Verify the fresh CLI can actually invoke a tool in a different VM. The answer
// is deliberately absent from the prompt and from the signed-in filesystem.
export async function verifyAccount(provider: Account, volume: string, signal: AbortSignal, model?: string) {
  const repo = await mkdtemp('/tmp/rodeo-check-');
  try {
    await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q', repo]);
    const marker = randomUUID();
    await writeFile(join(repo, 'check.txt'), marker);
    await exec('/usr/bin/git', ['-C', repo, 'add', 'check.txt']);
    const prompt =
      'Call the workspace shell tool exactly once to run cat check.txt in the project container. Return just the contents of that file. No other tools.';
    const args = provider === 'claude' ? ['-p', '--output-format', 'text', prompt] : ['-p', prompt];
    // The Antigravity CLI default can draw from a different weekly quota.
    if (provider === 'agy' && model) args.unshift('--model', model);
    const vm = await pairedRun(provider, volume, {
      kind: 'agent',
      provider,
      repo,
      args,
      signal,
      patch: false,
      probe: true,
    });
    vm.child.stdin.end();
    let diagnostic = '';
    vm.child.stderr.on('data', (chunk) => {
      if (provider === 'agy') diagnostic = (diagnostic + chunk.toString()).slice(-8192);
    });
    let output = '';
    vm.child.stdout.on('data', (chunk) => {
      output = (output + chunk.toString()).slice(-8192);
    });
    await vm.finished;
    signal.throwIfAborted();
    if (vm.child.exitCode !== 0 || !output.includes(marker)) throw projectCheckFailure(provider, diagnostic);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

type Operation = { phase: VmAccount['phase']; controller: AbortController };
const defaults = {
  manageVolume,
  verifyAccount,
  async native(
    provider: Account,
    volume: string,
    action: 'login' | 'logout',
    signal: AbortSignal,
    opened: () => void,
    responded?: () => void
  ) {
    const vm = await launch({
      kind: 'account',
      action,
      args: [],
      provider,
      volume,
      signal,
      opened,
      responded,
    });
    vm.child.stdin.end();
    vm.child.stdout.resume();
    vm.child.stderr.resume();
    await vm.finished;
    signal.throwIfAborted();
    if (vm.child.exitCode !== 0) throw Error('Account operation failed.');
  },
};

export function accountManager(
  changed: () => void,
  options: Partial<typeof defaults> & { agyModel?: () => string } = {}
) {
  const ops = { ...defaults, ...options };
  const active = new Map<Account, Operation>();
  const messages = new Map<Account, string>();
  function read(provider: Account): VmAccount {
    const saved = profile(provider);
    const ready = isolatedProviderConfigured(provider);
    return {
      mode: saved?.volume ? 'profile' : ready ? 'server' : 'off',
      ready,
      issue: saved?.issue,
      phase: active.get(provider)?.phase ?? 'idle',
      busy: profileBusy(provider),
      message: messages.get(provider),
    };
  }
  async function run(provider: Account, action: Exclude<VmAccountAction, 'cancel'>, operation: Operation) {
    const release = await acquire(provider);
    const limit = AbortSignal.timeout(action === 'connect' ? 300000 : 120000);
    const signal = AbortSignal.any([operation.controller.signal, limit]);
    const saved = profile(provider);
    let volume = saved?.volume;
    let signedIn = false;
    let error = 'The isolated runner could not start. Check the service and agent image.';
    try {
      if (action === 'disconnect') {
        if (!volume) return;
        saveProfile(provider, { volume, ready: false });
        error = 'Disconnect failed. The profile is disabled. Retry when the container service is running.';
        await ops.native(provider, volume, 'logout', signal, () => {});
        await ops.manageVolume(provider, volume, 'delete');
        saveProfile(provider, { ready: false });
        return;
      }
      if (action === 'connect') {
        if (!volume) {
          volume = newVolume(provider);
          await ops.manageVolume(provider, volume, 'create');
        }
        saveProfile(provider, { volume, ready: false });
        error = 'Sign-in did not complete. Connect again and approve in your browser.';
        await ops.native(
          provider,
          volume,
          'login',
          signal,
          () => {
            if (!signal.aborted && operation.phase === 'starting') operation.phase = 'browser';
          },
          () => {
            if (!signal.aborted) operation.phase = 'finishing';
          }
        );
        signedIn = true;
      }
      if (!volume) throw Error();
      signal.throwIfAborted();
      operation.phase = 'checking';
      saveProfile(provider, { volume, ready: false });
      error = 'Could not verify the project tool. Test again or reconnect your account.';
      await ops.verifyAccount(
        provider,
        volume,
        AbortSignal.any([signal, AbortSignal.timeout(100000)]),
        provider === 'agy' ? ops.agyModel?.() : undefined
      );
      signal.throwIfAborted();
      saveProfile(provider, { volume, ready: true });
    } catch (cause) {
      if (operation.controller.signal.aborted) error = 'Cancelled.';
      else if (limit.aborted) error = 'Connection timed out. Try again.';
      else if (cause instanceof RunnerError) error = cause.message;
      else if (volume && cause instanceof QuotaExhausted) {
        saveProfile(provider, { volume, ready: false, issue: 'quota' });
        return;
      }
      messages.set(provider, error);
      if (
        action === 'connect' &&
        !saved?.volume &&
        volume &&
        !signedIn &&
        profile(provider)?.volume === volume
      ) {
        try {
          await ops.manageVolume(provider, volume, 'delete');
          saveProfile(provider, { ready: false });
        } catch {
          /* Retain the reference so Disconnect can retry cleanup. */
        }
      }
    } finally {
      release();
      active.delete(provider);
      changed();
    }
  }
  function start(provider: Account, action: VmAccountAction) {
    const current = active.get(provider);
    if (action === 'cancel') {
      if (!current || current.phase === 'disconnecting') return;
      current.phase = 'cancelling';
      current.controller.abort();
      return read(provider);
    }
    if (current || profileBusy(provider)) return;
    const state = read(provider);
    if (action !== 'connect' && state.mode !== 'profile') return;
    if (state.mode === 'server') return;
    const operation: Operation = {
      phase: action === 'disconnect' ? 'disconnecting' : action === 'test' ? 'checking' : 'starting',
      controller: new AbortController(),
    };
    messages.delete(provider);
    active.set(provider, operation);
    void run(provider, action, operation);
    return read(provider);
  }
  return { read, start, busy: () => active.size > 0 };
}

// Require a dashboard JSON request even after protectHost authenticates the connection.
function dashboardRequest(req: FastifyRequest) {
  const { origin, host } = req.headers;
  if (!origin || !host || req.headers['x-rodeo-account'] !== '1' ||
      req.headers['content-type'] !== 'application/json') return false;
  if (meshSockets.has(req.raw.socket)) return origin === 'https://' + host;
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) &&
    (origin === 'http://' + host || /^http:\/\/(localhost|127\.0\.0\.1):5173$/.test(origin));
}

export function registerAccounts(app: FastifyInstance, manager: ReturnType<typeof accountManager>) {
  app.get('/api/system/vm-accounts', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { agy: manager.read('agy'), claude: manager.read('claude') };
  });
  app.post('/api/system/vm-accounts', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!dashboardRequest(req))
      return reply.code(403).send({ message: 'Use the Rodeo dashboard to manage accounts.' });
    const { provider, action } = (req.body ?? {}) as { provider: Account; action: VmAccountAction };
    if (
      !['claude', 'agy'].includes(provider) ||
      !['connect', 'test', 'disconnect', 'cancel'].includes(action)
    )
      return reply.code(400).send({ message: 'Unknown account operation.' });
    const state = manager.start(provider, action);
    if (!state)
      return reply
        .code(409)
        .send({ message: 'Account unavailable or in use. Try again when the turn finishes.' });
    return state;
  });
}
