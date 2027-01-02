import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateDevicePublicKey } from './deviceCrypto.js';

export const TRUSTED_DEVICES_FILE = 'trusted-devices.json';
export type TrustedDeviceRole = 'admin' | 'browser' | 'peer';

export type TrustedDevice = {
  deviceId: string;
  publicKey: string;
  role: TrustedDeviceRole;
  name?: string;
  addedAt: string;
  // For browsers, null means explicit local approval. Missing on legacy grants.
  approvedByDeviceId?: string | null;
  expiresAt?: string;
};

export type TrustedDeviceView = TrustedDevice & { expired: boolean };

export type TrustedDevicesState = {
  enforced: boolean;
  devices: TrustedDevice[];
};

export type TrustedDevicesWire = {
  version: 1;
  enforced: boolean;
  devices: {
    device_id: string;
    public_key: string;
    role: TrustedDeviceRole;
    name?: string;
    added_at: string;
    approved_by_device_id?: string | null;
    expires_at?: string;
  }[];
};

type AddDeviceInput = {
  approvedByDeviceId?: string;
  deviceId: string;
  publicKey: string;
  role: TrustedDeviceRole;
  name?: string;
  expiresAt?: string;
};

const ROLES = new Set<TrustedDeviceRole>(['admin', 'browser', 'peer']);

export { validateDevicePublicKey };

function validateIsoTimestamp(value: string, field: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw Error(`${field} must be a valid ISO-8601 timestamp.`);
  }
  return new Date(parsed).toISOString();
}

function isExpired(device: TrustedDevice, nowMs: number): boolean {
  if (!device.expiresAt) return false;
  const parsed = Date.parse(device.expiresAt);
  return Number.isNaN(parsed) || parsed <= nowMs;
}

// Local Mac trust root (RIP-0022). Stores approved devices under ~/.rodeo/trusted-devices.json
// with mode 0600 and atomic writes. Never imports or trusts Supabase device rows automatically.
export class TrustedDevices {
  private readonly file: string;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly home: string) {
    this.file = join(home, TRUSTED_DEVICES_FILE);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  state(): TrustedDevicesState {
    const wire = this.readWire();
    return {
      enforced: wire.enforced,
      devices: wire.devices.map((d) => ({
        deviceId: d.device_id,
        publicKey: d.public_key,
        role: d.role,
        ...(d.name ? { name: d.name } : {}),
        addedAt: d.added_at,
        ...(d.approved_by_device_id !== undefined ? { approvedByDeviceId: d.approved_by_device_id } : {}),
        ...(d.expires_at ? { expiresAt: d.expires_at } : {}),
      })),
    };
  }

  list(now = new Date()): { enforced: boolean; devices: TrustedDeviceView[] } {
    const current = this.state();
    const nowMs = now.getTime();
    return {
      enforced: current.enforced,
      devices: current.devices.map((d) => ({ ...d, expired: isExpired(d, nowMs) })),
    };
  }

  wireFormat(): TrustedDevicesWire {
    return this.readWire();
  }

  setEnforced(enforced: boolean): TrustedDevicesState {
    const current = this.readWire();
    current.enforced = Boolean(enforced);
    this.writeWire(current);
    this.emit();
    return this.state();
  }

  add(input: AddDeviceInput, now = new Date()): TrustedDevicesState {
    const deviceId = input.deviceId?.trim();
    if (!deviceId) throw Error('deviceId is required.');
    validateDevicePublicKey(input.publicKey);
    if (!ROLES.has(input.role)) {
      throw Error('role must be "admin", "browser", or "peer".');
    }
    const expiresAt = input.expiresAt ? validateIsoTimestamp(input.expiresAt, 'expiresAt') : undefined;
    const name = input.name?.trim() || undefined;

    const current = this.readWire();
    const previous = current.devices.find((d) => d.device_id === deviceId);
    if (input.approvedByDeviceId) {
      if (input.role !== 'browser' || !current.devices.some(
        (d) => d.device_id === input.approvedByDeviceId && d.role === 'admin',
      )) throw Error('Invalid approving device.');
      if (previous && previous.role !== 'browser') throw Error('Device ID already in use.');
    }
    if (previous?.role === 'admin' && (input.role !== 'admin' || previous.public_key !== input.publicKey)) {
      current.devices = current.devices.filter((d) => d.approved_by_device_id !== deviceId);
    }
    const nextRecord = {
      device_id: deviceId,
      public_key: input.publicKey,
      role: input.role,
      ...(name ? { name } : {}),
      added_at: now.toISOString(),
      ...(input.role === 'browser' ? { approved_by_device_id: input.approvedByDeviceId ?? null } : {}),
      ...(expiresAt ? { expires_at: expiresAt } : {}),
    };
    const idx = current.devices.findIndex((d) => d.device_id === deviceId);
    if (idx >= 0) current.devices[idx] = nextRecord;
    else current.devices.push(nextRecord);
    this.writeWire(current);
    this.emit();
    return this.state();
  }

  revoke(deviceId: string): { removed: boolean; state: TrustedDevicesState } {
    const id = deviceId?.trim();
    const current = this.readWire();
    const before = current.devices.length;
    // Commit revocation and all dependent grants together, before notifying listeners.
    current.devices = current.devices.filter((d) => d.device_id !== id && d.approved_by_device_id !== id);
    const removed = current.devices.length !== before;
    if (removed) {
      this.writeWire(current);
      this.emit();
    }
    return { removed, state: this.state() };
  }

  reset(): TrustedDevicesState {
    this.writeWire({ version: 1, enforced: false, devices: [] });
    this.emit();
    return this.state();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private readWire(): TrustedDevicesWire {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<TrustedDevicesWire>;
      const devices = Array.isArray(parsed.devices)
        ? parsed.devices.filter(
            (d): d is TrustedDevicesWire['devices'][number] =>
              Boolean(d && typeof d.device_id === 'string' && typeof d.public_key === 'string' && ROLES.has(d.role)),
          )
        : [];
      return {
        version: 1,
        enforced: Boolean(parsed.enforced),
        devices,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, enforced: false, devices: [] };
      }
      throw error;
    }
  }

  private writeWire(wire: TrustedDevicesWire): void {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const tmp = this.file + '.' + randomBytes(12).toString('hex');
    writeFileSync(tmp, JSON.stringify(wire, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
