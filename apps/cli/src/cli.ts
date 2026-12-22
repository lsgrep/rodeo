import { LocalRodeo, type LoginProvider, type MeshStatus } from './local.js';
import type { createUI } from './ui.js';

export type Deps = {
  baseUrl: string;
  localFetch?: typeof fetch;
  startForeground: (quiet: boolean) => Promise<{ url: string; repoRoot: string }>;
  setupApple: () => void;
  startBackground: () => void;
  open: (url: string) => void;
  sleep: (ms: number) => Promise<void>;
  ui: ReturnType<typeof createUI>;
};

const START_TIMEOUT_MS = 30_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
const POLL_MS = 1000;

// Start Rodeo in the background if needed, then wait until it answers.
async function ensureRunning(rodeo: LocalRodeo, deps: Deps): Promise<boolean> {
  if (await rodeo.health()) return true;
  deps.ui.background();
  deps.startBackground();
  const ready = await deps.ui.wait('Waiting for the dashboard', async () => {
    for (let waited = 0; waited < START_TIMEOUT_MS; waited += 250) {
      if (await rodeo.health()) return true;
      await deps.sleep(250);
    }
    return false;
  });
  if (!ready) deps.ui.error('Rodeo did not start. Run `rodeo start` to see why.');
  return ready;
}

async function status(rodeo: LocalRodeo, { ui }: Deps): Promise<number> {
  const health = await ui.wait('Checking Rodeo', () => rodeo.health());
  if (!health) {
    ui.stopped();
    return 1;
  }
  ui.running(rodeo.baseUrl, health.repoRoot);
  const cloud = await ui.wait('Checking devices', () => rodeo.status());
  if (!cloud.signedIn) {
    ui.signedOut();
    return 0;
  }
  ui.account(cloud, 'status');
  ui.mesh(cloud.mesh);
  return 0;
}

async function connect(rodeo: LocalRodeo, deps: Deps): Promise<number> {
  const { ui } = deps;
  if (!(await ensureRunning(rodeo, deps))) return 1;
  if (!(await rodeo.status()).signedIn) {
    ui.error('Sign in first with `rodeo login` for GitHub or `rodeo login --provider google` for Google.');
    return 1;
  }
  const last = await ui.wait('Connecting to Rodeo cloud', async () => {
    await rodeo.connect();
    let mesh: MeshStatus | undefined;
    for (let waited = 0; waited < CONNECT_TIMEOUT_MS; waited += POLL_MS) {
      const cloud = await rodeo.status();
      mesh = cloud.signedIn ? cloud.mesh : undefined;
      if (mesh?.connected) break;
      await deps.sleep(POLL_MS);
    }
    return mesh;
  });
  if (last?.connected) {
    ui.mesh(last);
    return 0;
  }
  ui.error('Could not reach Rodeo cloud yet. It keeps trying; check `rodeo status`.' + (last?.error ? ' Last error: ' + last.error : ''));
  return 1;
}

async function disconnect(rodeo: LocalRodeo, deps: Deps): Promise<number> {
  if (!(await ensureRunning(rodeo, deps))) return 1;
  await deps.ui.wait('Disconnecting devices', () => rodeo.disconnect());
  deps.ui.success('Disconnected from your other devices.');
  return 0;
}

async function login(rodeo: LocalRodeo, deps: Deps, provider: LoginProvider = 'github'): Promise<number> {
  const { ui } = deps;
  if (!(await ensureRunning(rodeo, deps))) return 1;
  const retry = provider === 'google' ? 'rodeo login --provider google' : 'rodeo login';
  const current = await rodeo.status();
  // Older hosts can keep the OAuth session after a rejected registration.
  const unregistered = 'This Mac was not registered. Run `rodeo logout` locally, then use the original account or revoke the Mac on its dashboard before switching accounts.';
  if (current.signedIn) {
    if (!current.device) throw Error(unregistered);
    ui.account(current, 'already');
    ui.switchAccount(retry);
    return 0;
  }
  const name = provider === 'google' ? 'Google' : 'GitHub';
  const url = await rodeo.login(provider);
  ui.browser(url, name);
  deps.open(url);
  const account = await ui.wait(`Waiting for ${name} sign-in`, async () => {
    for (let waited = 0; waited < LOGIN_TIMEOUT_MS; waited += POLL_MS) {
      const cloud = await rodeo.status();
      if (cloud.signedIn) {
        if (!cloud.device) throw Error(unregistered);
        return cloud;
      }
      if (cloud.loginError) throw Error(cloud.loginError);
      await deps.sleep(POLL_MS);
    }
  });
  if (account) {
    ui.account(account, 'login');
    return 0;
  }
  ui.error('Timed out waiting for sign-in. Run `' + retry + '` to try again.');
  return 1;
}

async function logout(rodeo: LocalRodeo, deps: Deps): Promise<number> {
  if (!(await ensureRunning(rodeo, deps))) return 1;
  await deps.ui.wait('Signing out', () => rodeo.logout());
  deps.ui.success('Signed out. This Mac stays registered until you revoke it at https://rdo.run/dashboard.');
  return 0;
}

export async function runCli(argv: string[], deps: Deps): Promise<number> {
  const [command, ...rest] = argv;
  const { ui } = deps;
  const rodeo = new LocalRodeo(deps.baseUrl, deps.localFetch);
  if (command !== 'login' && rest.length) {
    ui.help('Expected a single command.');
    return 1;
  }
  try {
    switch (command) {
      case 'start': {
        const { url, repoRoot } = await ui.wait('Starting Rodeo', () => deps.startForeground(ui.pretty));
        ui.running(url, repoRoot, true);
        return 0;
      }
      case '--version':
      case '-v':
        ui.version();
        return 0;
      case 'setup:apple':
        deps.setupApple();
        return 0;
      case 'status':
        return await status(rodeo, deps);
      case 'login': {
        if (!rest.length) return await login(rodeo, deps);
        const [flag, provider] = rest;
        if (rest.length !== 2 || flag !== '--provider' || (provider !== 'github' && provider !== 'google')) {
          ui.error('Usage: rodeo login [--provider google|github]');
          return 1;
        }
        return await login(rodeo, deps, provider);
      }
      case 'logout':
        return await logout(rodeo, deps);
      case 'connect':
        return await connect(rodeo, deps);
      case 'disconnect':
        return await disconnect(rodeo, deps);
      case undefined:
      case '--help':
      case '-h':
      case 'help':
        ui.help();
        return 0;
      default:
        ui.help('Unknown command.');
        return 1;
    }
  } catch (error) {
    if (command === 'start' && (error as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      ui.error('Port in use. Set PORT to a free port or use PORT=0 to pick one automatically.');
      return 1;
    }
    if (command === 'start' && error instanceof Error && /no such module: fts5/i.test(error.message)) {
      ui.error('This Node.js build lacks SQLite FTS5. Install the official Node.js 24 distribution.');
      return 1;
    }
    ui.error('rodeo ' + command + ': ' + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
}
