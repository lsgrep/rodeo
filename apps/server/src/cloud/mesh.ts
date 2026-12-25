import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { CloudAccount } from './account.js';
import { FileStorage } from './fileStorage.js';

export const RELAY_URL = 'wss://api.rdo.run/v1/mesh';
const ENABLED = 'rodeo-mesh';
const TOKEN_EVERY_MS = 60_000;
const MAX_RESTART_DELAY_MS = 30_000;

export type MeshPeer = { deviceId: string; name: string; addr: string; ready: boolean; epoch: number };
export type MeshStatus = { enabled: boolean; connected: boolean; addr?: string; peers: MeshPeer[]; error?: string };

type SidecarStatus = {
  addr: string;
  connected: boolean;
  peers: { device_id: string; name: string; addr: string; ready: boolean; epoch: number }[];
};

type Options = { binary?: string; relay?: string; socket: string; restartDelayMs?: number };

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
  private child?: ChildProcess;
  private tokenTimer?: NodeJS.Timeout;
  private restartTimer?: NodeJS.Timeout;
  private restartDelay: number;
  private state: Omit<MeshStatus, 'enabled'> = { connected: false, peers: [] };

  constructor(
    private readonly account: CloudAccount,
    private readonly home: string,
    private readonly options: Options,
  ) {
    this.settings = new FileStorage(path.join(home, 'cloud.json'));
    this.restartDelay = options.restartDelayMs ?? 1000;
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
    this.state = {
      connected: status.connected,
      addr: status.addr,
      peers: status.peers.map((p) => ({ deviceId: p.device_id, name: p.name, addr: p.addr, ready: p.ready, epoch: p.epoch })),
    };
  }

  // Restart a sidecar that died while the mesh is still wanted, backing off.
  private exited(child: ChildProcess, deviceId: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    clearInterval(this.tokenTimer);
    this.state = { ...this.state, connected: false };
    if (this.settings.getItem(ENABLED) !== 'on') return;
    this.restartTimer = setTimeout(() => this.start(deviceId), this.restartDelay);
    this.restartDelay = Math.min(this.restartDelay * 2, MAX_RESTART_DELAY_MS);
  }

  private async sendToken(): Promise<void> {
    const token = await this.account.accessToken().catch(() => null);
    if (token && this.child?.stdin?.writable) this.child.stdin.write(JSON.stringify(token) + '\n');
  }
}
