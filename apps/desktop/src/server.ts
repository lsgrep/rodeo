import { fork, type ChildProcess } from 'node:child_process';
import { closeSync, fchmodSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type HealthResponse = { ok: true; repoRoot: string };

export type ServerState = 'stopped' | 'starting' | 'running' | 'error';

export type ServerStatusSnapshot = {
  state: ServerState;
  url: string;
  port: string;
  owned: boolean;
};

export type BackendPaths = {
  runnerEntry: string;
  serverEntry: string;
  hostEntry: string;
  webDist: string;
  repoRoot: string;
  execArgv: string[];
};

export function resolveBackendPaths(opts: {
  isPackaged: boolean;
  resourcesPath: string;
  distDir: string;
  repoRoot: string;
}): BackendPaths {
  if (opts.isPackaged) {
    const backendDir = path.join(opts.resourcesPath, 'backend');
    const unpackedDist = opts.distDir.replace(/app\.asar([/\\]|$)/, 'app.asar.unpacked$1');
    return {
      runnerEntry: path.join(unpackedDist, 'backend-runner.js'),
      serverEntry: path.join(backendDir, 'server.js'),
      hostEntry: path.join(backendDir, 'sessionHost.js'),
      webDist: path.join(backendDir, 'web'),
      repoRoot: opts.repoRoot,
      execArgv: [],
    };
  }

  const monorepoRoot = path.resolve(opts.distDir, '../../..');
  return {
    runnerEntry: path.join(opts.distDir, 'backend-runner.js'),
    serverEntry: path.join(monorepoRoot, 'apps/server/src/runtime/facade.ts'),
    hostEntry: path.join(monorepoRoot, 'apps/server/src/sessionHost.ts'),
    webDist: path.join(monorepoRoot, 'apps/web/dist'),
    repoRoot: opts.repoRoot,
    execArgv: ['--import', 'tsx'],
  };
}

export function readAuthToken(dataDir?: string): string | null {
  if (!dataDir) return null;
  try {
    const token = readFileSync(path.join(dataDir, 'auth.token'), 'utf8').trim();
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function readRecentDesktopLog(dataDir: string, maxLines = 25): string {
  try {
    const content = readFileSync(path.join(dataDir, 'desktop.log'), 'utf8');
    const lines = content.split(/\r?\n/);
    return lines.slice(-maxLines).join('\n').trim();
  } catch {
    return '';
  }
}

export async function checkHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  dataDir?: string,
): Promise<HealthResponse | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1_500);
    try {
      const token = readAuthToken(dataDir);
      const headers = token ? { authorization: `Bearer ${token}` } : undefined;
      const res = await fetchImpl(`${baseUrl}/api/health`, { signal: controller.signal, headers, redirect: 'error' });
      if (!res.ok) return null;
      const health = (await res.json()) as HealthResponse;
      return health?.ok === true && typeof health.repoRoot === 'string' ? health : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export class ServerManager {
  private child?: ChildProcess;
  private status: ServerStatusSnapshot;
  private starting?: Promise<string>;

  constructor(
    private readonly paths: BackendPaths,
    private readonly env: NodeJS.ProcessEnv & { RODEO_DATA_DIR: string },
    private readonly hooks: {
      onStatusChange: () => void;
      onUnexpectedExit: () => void;
    },
  ) {
    this.status = { state: 'stopped', url: '', port: env.PORT || '4310', owned: false };
  }

  getStatus(): ServerStatusSnapshot {
    return this.status;
  }

  private setState(state: ServerState, url = '') {
    this.status = {
      state, url, port: url ? new URL(url).port : this.status.port, owned: !!this.child,
    };
    this.hooks.onStatusChange();
  }

  ensureRunning(): Promise<string> {
    if (this.starting) return this.starting;
    if (this.status.state === 'running') return Promise.resolve(this.status.url);
    this.starting = this.start().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async start(): Promise<string> {
    this.setState('starting');
    const dir = this.env.RODEO_DATA_DIR;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const log = openSync(path.join(dir, 'desktop.log'), 'a', 0o600);
    try {
      fchmodSync(log, 0o600);
      const { runnerEntry, serverEntry, repoRoot, webDist, hostEntry, execArgv } = this.paths;
      const child = fork(runnerEntry, [serverEntry, repoRoot, webDist, hostEntry], {
        cwd: repoRoot,
        execArgv,
        env: { ...this.env, PORT: this.status.port, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', log, log, 'ipc'],
      });
      this.child = child;

      // Only send credentials to a listener that our own child has bound.
      // A different program (including another Rodeo install) may own 4310.
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Timed out starting the Rodeo listener.')), 35_000);
        child.once('message', (message: { url: string }) => {
          clearTimeout(timer);
          if (/^http:\/\/127\.0\.0\.1:\d+$/.test(message?.url)) resolve(message.url);
          else reject(Error('Invalid listener address.'));
        });
        child.once('error', err => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          reject(Error(`Rodeo listener exited during startup (${signal || code}).`));
          if (this.child !== child) return;
          this.child = undefined;
          if (this.status.state === 'running') {
            this.setState('error');
            this.hooks.onUnexpectedExit();
          }
        });
      });
      const health = await checkHealth(url, fetch, dir);
      if (!health || this.child !== child) throw Error('Could not verify the local Rodeo server.');
      this.setState('running', url);
      return url;
    } catch (error) {
      await this.stopAsync();
      this.setState('error');
      throw error;
    } finally {
      closeSync(log);
    }
  }

  async restart(): Promise<string> {
    if (this.starting) return this.starting;
    await this.stopAsync();
    return this.ensureRunning();
  }

  async stopAsync(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.setState('stopped');
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }
}
