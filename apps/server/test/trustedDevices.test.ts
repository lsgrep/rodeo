import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TRUSTED_DEVICES_FILE, TrustedDevices } from '../src/cloud/trustedDevices.js';

function makeEd25519Key(): string {
  const { publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return 'ed25519:' + der.subarray(12).toString('base64');
}

function makeHome(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-trust-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('defaults to unenforced empty list when file is absent', (t) => {
  const store = new TrustedDevices(makeHome(t));
  assert.deepEqual(store.state(), { enforced: false, devices: [] });
  assert.deepEqual(store.list(), { enforced: false, devices: [] });
});

test('adding a device validates key, stays opt-in until enforced, persists 0600, and fires onChange', (t) => {
  const home = makeHome(t);
  const store = new TrustedDevices(home);
  const key = makeEd25519Key();
  let changes = 0;
  store.onChange(() => changes++);

  const now = new Date('2026-12-30T10:00:00.000Z');
  const state = store.add(
    { deviceId: 'iphone-1', publicKey: key, role: 'admin', name: 'Sam iPhone' },
    now,
  );
  assert.equal(state.enforced, false);
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0].deviceId, 'iphone-1');
  assert.equal(state.devices[0].publicKey, key);
  assert.equal(state.devices[0].role, 'admin');
  assert.equal(state.devices[0].addedAt, '2026-12-30T10:00:00.000Z');
  assert.equal(changes, 1);

  const file = join(home, TRUSTED_DEVICES_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(raw.enforced, false);
  assert.equal(raw.devices[0].device_id, 'iphone-1');

  const enforced = store.setEnforced(true);
  assert.equal(enforced.enforced, true);
  assert.equal(changes, 2);
});

test('rejects invalid public keys, roles, and timestamps', (t) => {
  const store = new TrustedDevices(makeHome(t));
  assert.throws(() => store.add({ deviceId: 'd1', publicKey: 'rsa:abc', role: 'admin' }), /Unsupported/);
  assert.throws(() => store.add({ deviceId: 'd1', publicKey: 'ed25519:short', role: 'admin' }), /32 bytes/);
  assert.throws(() => store.add({ deviceId: 'd1', publicKey: makeEd25519Key() + '$$$', role: 'admin' }), /canonical base64/);
  assert.throws(
    () => store.add({ deviceId: 'd1', publicKey: makeEd25519Key(), role: 'root' as never }),
    /role/,
  );
  assert.throws(
    () => store.add({ deviceId: 'd1', publicKey: makeEd25519Key(), role: 'browser', expiresAt: 'not-a-date' }),
    /ISO-8601/,
  );
});

test('marks expired devices, revokes individually keeping enforcement, and resets cleanly', (t) => {
  const store = new TrustedDevices(makeHome(t));
  const k1 = makeEd25519Key();
  const k2 = makeEd25519Key();
  store.add({ deviceId: 'admin-1', publicKey: k1, role: 'admin' }, new Date('2026-12-30T10:00:00.000Z'));
  store.setEnforced(true);
  store.add(
    { deviceId: 'browser-1', publicKey: k2, role: 'browser', expiresAt: '2026-12-30T11:00:00.000Z' },
    new Date('2026-12-30T10:00:00.000Z'),
  );

  const before = store.list(new Date('2026-12-30T10:30:00.000Z'));
  assert.equal(before.devices.find((d) => d.deviceId === 'browser-1')?.expired, false);
  const after = store.list(new Date('2026-12-30T11:00:00.000Z'));
  assert.equal(after.devices.find((d) => d.deviceId === 'browser-1')?.expired, true);

  const revoked = store.revoke('browser-1');
  assert.equal(revoked.removed, true);
  assert.equal(revoked.state.enforced, true);
  assert.equal(revoked.state.devices.length, 1);

  const reset = store.reset();
  assert.deepEqual(reset, { enforced: false, devices: [] });
});

test('revoking or replacing an admin removes only its browser grants across restarts', (t) => {
  const home = makeHome(t);
  const store = new TrustedDevices(home);
  for (const id of ['a', 'b']) {
    store.add({ deviceId: id, role: 'admin', publicKey: makeEd25519Key() });
    store.add({ deviceId: 'web-' + id, role: 'browser', publicKey: makeEd25519Key(), approvedByDeviceId: id });
  }
  store.add({ deviceId: 'local', role: 'browser', publicKey: makeEd25519Key() });
  const restarted = new TrustedDevices(home);
  assert.equal(restarted.state().devices.find(d => d.deviceId === 'web-a')?.approvedByDeviceId, 'a');
  restarted.revoke('a');
  assert.deepEqual(store.state().devices.map(d => d.deviceId), ['b', 'web-b', 'local']);
  restarted.add({ deviceId: 'b', role: 'admin', publicKey: makeEd25519Key() });
  assert.deepEqual(store.state().devices.map(d => d.deviceId), ['b', 'local']);
});
