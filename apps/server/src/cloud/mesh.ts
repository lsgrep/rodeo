import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { CloudAccount } from './account.js';
import { FileStorage } from './fileStorage.js';
import { TrustedDevices } from './trustedDevices.js';

export const RELAY_URL = 'wss://api.rdo.run/v1/mesh';
const ENABLED = 'rodeo-mesh';
const TOKEN_EVERY_MS = 60_000;
const INITIAL_TOKEN_RETRY_MS = 2_000;
const MAX_RESTART_DELAY_MS = 30_000;

export type MeshPeer = { deviceId: string; name: string; addr: string; ready: boolean; epoch: number };
export type MeshStatus = {
  enabled: boolean;
  connected: boolean;
  addr?: string;
  relay?: string;
  webTransport?: boolean;
  peers: MeshPeer[];
  error?: string;
};

type SidecarStatus = {
  addr: string;
  connected: boolean;
  need_token?: boolean;
  relay?: string;
  webtransport?: boolean;
  peers: { device_id: string; name: string; addr: string; ready: boolean; epoch: number }[];
};

type Options = {
  binary?: string;
  relay?: string;
  socket: string;
  e2eSocket?: string;
  restartDelayMs?: number;
  tokenRetryDelayMs?: number;
  trustedDevices?: TrustedDevices;
};

// Select the packaged sidecar for this machine or the local build from source.
export function meshBinary(): string | undefined {
  const name = process.platform === 'win32' ? 'rodeo-mesh.exe' : 'rodeo-mesh';
  return [
    process.env.RODEO_MESH_BIN,
    path.join(import.meta.dirname, 'mesh', process.platform + '-' + process.arch, name),
    path.resolve(import.meta.dirname, '../../../../dist/mesh/' + name),
  ].find((candidate) => candidate && existsSync(candidate));
}

// Keeps this Mac on the account's device mesh while the user wants it there.
// The sidecar exposes a separate Unix socket to the account's other devices.
export class Mesh {
  private readonly settings: FileStorage;
  readonly trustedDevices: TrustedDevices;
  private readonly unsubTrust: () => void;
  private child?: ChildProcess;
  private tokenTimer?: NodeJS.Timeout;
  private tokenRetryTimer?: NodeJS.Timeout;
  private tokenRetryDelay: number;
  private sendingToken?: Promise<void>;
  private restartTimer?: NodeJS.Timeout;
  private restartDelay: number;
  private state: Omit<MeshStatus, 'enabled'> = { connected: false, peers: [] };

  constructor(
    private readonly account: CloudAccount,
    private readonly home: string,
    private readonly options: Options,
  ) {
    this.settings = new FileStorage(path.join(home, 'cloud.json'));
    this.trustedDevices = options.trustedDevices ?? new TrustedDevices(home);
    this.unsubTrust = this.trustedDevices.onChange(() => this.sendAllowlist());
    this.restartDelay = options.restartDelayMs ?? 1000;
    this.tokenRetryDelay = options.tokenRetryDelayMs ?? INITIAL_TOKEN_RETRY_MS;
  }

  status(): MeshStatus {
    return { enabled: this.settings.getItem(ENABLED) === 'on', ...this.state };
  }

  async connect(): Promise<MeshStatus> {
    const deviceId = await this.deviceId();
    if (!deviceId) throw Error('Register this Mac with `rodeo login` for GitHub or `rodeo login --provider google` for Google.');
    if (!(this.options.binary ?? meshBinary())) {
      throw Error('The mesh helper is missing. Run `npm run build:mesh`.');
    }
    this.settings.setItem(ENABLED, 'on');
    this.start(deviceId);
    return this.status();
  }

  disconnect(): MeshStatus {
    this.settings.removeItem(ENABLED);
    this.stop();
    return this.status();
  }

  // Reconnects after the server restarts if the user left the mesh on.
  async resume(): Promise<void> {
    if (this.settings.getItem(ENABLED) !== 'on') return;
    const deviceId = await this.deviceId();
    if (deviceId) this.start(deviceId);
  }

  stop(): void {
    clearInterval(this.tokenTimer);
    clearTimeout(this.tokenRetryTimer);
    this.tokenRetryTimer = undefined;
    clearTimeout(this.restartTimer);
    const child = this.child;
    this.child = undefined;
    child?.stdin?.end();
    child?.kill();
    this.state = { connected: false, peers: [] };
  }

  private async deviceId(): Promise<string | undefined> {
    const status = await this.account.status();
    return status.signedIn ? status.device?.id : undefined;
  }

  private start(deviceId: string): void {
    if (this.child) return;
    const binary = this.options.binary ?? meshBinary();
    if (!binary) return;
    const args = ['-stdio', '-device', deviceId, '-home', this.home, '-relay', this.options.relay ?? RELAY_URL];
    args.push('-socket', this.options.socket);
    if (this.options.e2eSocket) args.push('-e2e-socket', this.options.e2eSocket);
    const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.on('error', (error) => (this.state = { ...this.state, error: error.message }));
    createInterface({ input: child.stdout! }).on('line', (line) => this.report(line));
    createInterface({ input: child.stderr! }).on('line', (line) => (this.state = { ...this.state, error: line }));
    child.on('exit', () => this.exited(child, deviceId));
    void this.sendToken();
    this.tokenTimer = setInterval(() => void this.sendToken(), TOKEN_EVERY_MS);
  }

  private report(line: string): void {
    let status: SidecarStatus;
    try {
      status = JSON.parse(line);
    } catch {
      return;
    }
    if (status.connected) this.restartDelay = this.options.restartDelayMs ?? 1000;
    const wasConnected = this.state.connected;
    this.state = {
      connected: status.connected,
      addr: status.addr,
      ...(status.relay ? { relay: status.relay } : {}),
      ...(status.webtransport !== undefined ? { webTransport: status.webtransport } : {}),
      peers: status.peers.map((p) => ({ deviceId: p.device_id, name: p.name, addr: p.addr, ready: p.ready, epoch: p.epoch })),
    };
    if (status.need_token || (wasConnected && !status.connected)) {
      void this.sendToken();
    }
  }

  // Restart a sidecar that died while the mesh is still wanted, backing off.
  private exited(child: ChildProcess, deviceId: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    clearInterval(this.tokenTimer);
    clearTimeout(this.tokenRetryTimer);
    this.tokenRetryTimer = undefined;
    this.state = { ...this.state, connected: false };
    if (this.settings.getItem(ENABLED) !== 'on') return;
    this.restartTimer = setTimeout(() => this.start(deviceId), this.restartDelay);
    this.restartDelay = Math.min(this.restartDelay * 2, MAX_RESTART_DELAY_MS);
  }

  private async sendToken(): Promise<void> {
    if (this.sendingToken) return this.sendingToken;
    const work = this.pushTokenOnce().finally(() => {
      if (this.sendingToken === work) this.sendingToken = undefined;
    });
    this.sendingToken = work;
    return work;
  }

  private async pushTokenOnce(): Promise<void> {
    const token = await this.account.accessToken().catch(() => null);
    if (!this.child?.stdin?.writable) return;
    if (token) {
      clearTimeout(this.tokenRetryTimer);
      this.tokenRetryTimer = undefined;
      this.tokenRetryDelay = this.options.tokenRetryDelayMs ?? INITIAL_TOKEN_RETRY_MS;
      this.child.stdin.write(JSON.stringify({ ...token, allowlist: this.trustedDevices.wireFormat() }) + '\n');
      return;
    }
    // Right after waking from sleep, Wi-Fi/DNS may take a few seconds before Supabase refresh succeeds.
    if (!this.tokenRetryTimer) {
      const delay = this.tokenRetryDelay;
      this.tokenRetryDelay = Math.min(delay * 2, MAX_RESTART_DELAY_MS);
      this.tokenRetryTimer = setTimeout(() => {
        this.tokenRetryTimer = undefined;
        void this.sendToken();
      }, delay);
    }
  }

  private sendAllowlist(): void {
    if (this.child?.stdin?.writable) {
      this.child.stdin.write(JSON.stringify({ allowlist: this.trustedDevices.wireFormat() }) + '\n');
    }
  }
}
