import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CloudAccount } from '../src/cloud/account.js';
import {
  formatEd25519PublicKey,
  formatP256PublicKey,
  publicKeyFingerprint,
  signP256Raw,
  validateDevicePublicKey,
  verifyDeviceSignature,
} from '../src/cloud/deviceCrypto.js';
import { DeviceKey } from '../src/cloud/deviceKey.js';
import { FileStorage } from '../src/cloud/fileStorage.js';
import {
  DevicePairing,
  pairingClaimMessage,
  pairingConfirmCode,
  pairingReceiptMessage,
} from '../src/cloud/pairing.js';
import { TrustedDevices } from '../src/cloud/trustedDevices.js';

function makeEd25519PhoneKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyText: formatEd25519PublicKey(publicKey),
    sign: (msg: Buffer) => sign(null, msg, privateKey).toString('base64'),
  };
}

function makeP256PhoneKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicKeyText: formatP256PublicKey(publicKey),
    sign: (msg: Buffer) => signP256Raw(privateKey, msg).toString('base64'),
  };
}

function setup(t: { after: (fn: () => void) => void }, nowMs = Date.parse('2026-12-30T10:00:00.000Z')) {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-pair-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const storage = new FileStorage(join(home, 'cloud.json'));
  storage.setItem(
    'rodeo-cloud',
    JSON.stringify({
      access_token: 'tok',
      refresh_token: 'ref',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'u1', aud: 'authenticated', email: 'y@example.com', user_metadata: { full_name: 'Sam' }, app_metadata: {}, created_at: '' },
    }),
  );
  storage.setItem('rodeo-device', JSON.stringify({ id: 'mac-uuid-1', name: 'Sam MacBook' }));
  let clock = nowMs;
  const account = new CloudAccount(home);
  const trusted = new TrustedDevices(home);
  const pairing = new DevicePairing(home, account, trusted, () => clock);
  return {
    home,
    pairing,
    trusted,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('mutual-auth pairing pins the exact Mac mesh Ed25519 key and supports Ed25519 & P-256 admin devices', async (t) => {
  const { home, pairing, trusted } = setup(t);
  const expectedMacMeshKey = DeviceKey.load(home).publicKey;

  for (const [deviceId, deviceName, phone] of [
    ['iphone-1', 'Sam iPhone', makeEd25519PhoneKey()],
    ['android-1', 'Sam Pixel', makeP256PhoneKey()],
  ] as const) {
    const started = await pairing.start();
    assert.equal(started.state, 'waiting');
    // Paired Mac public key MUST match the exact Ed25519 key used by rodeo-mesh on the mesh.
    assert.equal(started.macPublicKey, expectedMacMeshKey);
    assert.ok(started.uri?.startsWith('rodeo://pair?'));
    assert.ok(started.uri!.length < 220, `URI too long for compact QR: ${started.uri!.length}`);

    const parsed = new URL(started.uri!);
    assert.equal(parsed.searchParams.get('v'), '2');
    const macId = parsed.searchParams.get('m')!;
    const fp = parsed.searchParams.get('fp')!;
    const nonce = parsed.searchParams.get('n')!;
    const sessionId = parsed.searchParams.get('s')!;
    assert.equal(macId, 'mac-uuid-1');
    assert.equal(fp, started.macKeyFingerprint);

    const transcript = pairingClaimMessage({
      macId,
      macKeyFingerprint: fp,
      sessionId,
      nonce,
      deviceId,
      publicKey: phone.publicKeyText,
      deviceName,
    });
    const claimed = pairing.claim({
      sessionId,
      nonce,
      deviceId,
      publicKey: phone.publicKeyText,
      deviceName,
      signature: phone.sign(transcript),
    });

    assert.equal(claimed.state, 'pending_confirm');
    assert.equal(claimed.confirmCode, pairingConfirmCode(transcript));
    assert.equal(claimed.macPublicKey, expectedMacMeshKey);
    assert.equal(publicKeyFingerprint(claimed.macPublicKey), fp);

    const receipt = pairingReceiptMessage({
      macId,
      macKeyFingerprint: fp,
      sessionId,
      nonce,
      deviceId,
      publicKey: phone.publicKeyText,
    });
    assert.equal(
      verifyDeviceSignature(claimed.macPublicKey, receipt, Buffer.from(claimed.macSignature, 'base64')),
      true,
    );

    assert.equal(trusted.state().devices.some((d) => d.deviceId === deviceId), false);
    const status = pairing.get(sessionId, false);
    assert.equal(status?.uri, undefined);
    assert.equal(status?.state, 'pending_confirm');

    const done = pairing.confirm(sessionId);
    assert.equal(done.state, 'completed');
    assert.equal(trusted.state().enforced, false);
    assert.equal(trusted.state().devices.some((d) => d.deviceId === deviceId && d.role === 'admin'), true);

    assert.throws(() => pairing.confirm(sessionId), /No device|not/);
    assert.throws(
      () =>
        pairing.claim({
          sessionId,
          nonce,
          deviceId: 'attacker',
          publicKey: phone.publicKeyText,
          signature: phone.sign(transcript),
        }),
      /no longer accepting/,
    );
  }

  assert.equal(trusted.state().devices.length, 2);
});

test('rejects non-canonical base64 keys, wrong nonce, bad signatures, expired sessions, and protects pending_confirm from eviction', async (t) => {
  const { pairing, trusted, advance } = setup(t);
  const phone = makeEd25519PhoneKey();

  // Non-canonical base64 must fail strict validation.
  assert.throws(() => validateDevicePublicKey(phone.publicKeyText + '$$$'), /canonical base64/);

  const started = await pairing.start();
  const parsed = new URL(started.uri!);
  const fp = parsed.searchParams.get('fp')!;
  const nonce = parsed.searchParams.get('n')!;
  const sessionId = parsed.searchParams.get('s')!;

  const transcript = pairingClaimMessage({
    macId: started.macId,
    macKeyFingerprint: fp,
    sessionId,
    nonce,
    deviceId: 'iphone-2',
    publicKey: phone.publicKeyText,
    deviceName: 'iPhone',
  });
  const validSig = Buffer.from(phone.sign(transcript), 'base64');

  assert.throws(
    () =>
      pairing.claim({
        sessionId,
        nonce: 'wrong-nonce',
        deviceId: 'iphone-2',
        publicKey: phone.publicKeyText,
        deviceName: 'iPhone',
        signature: validSig.toString('base64'),
      }),
    /nonce/,
  );

  const badSig = Buffer.from(validSig);
  badSig[0] ^= 0xff;
  assert.throws(
    () =>
      pairing.claim({
        sessionId,
        nonce,
        deviceId: 'iphone-2',
        publicKey: phone.publicKeyText,
        deviceName: 'iPhone',
        signature: badSig.toString('base64'),
      }),
    /signature/i,
  );

  // Transition session 1 into pending_confirm, then start 5 waiting sessions -> pending_confirm must NOT be evicted!
  pairing.claim({
    sessionId,
    nonce,
    deviceId: 'iphone-2',
    publicKey: phone.publicKeyText,
    deviceName: 'iPhone',
    signature: validSig.toString('base64'),
  });
  for (let i = 0; i < 5; i++) {
    await pairing.start();
  }
  assert.equal(pairing.get(sessionId)?.state, 'pending_confirm');

  const cancelled = pairing.cancel(sessionId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(trusted.state().devices.length, 0);

  const s2 = await pairing.start();
  const p2 = new URL(s2.uri!);
  advance(5 * 60_000 + 1);
  assert.throws(
    () =>
      pairing.claim({
        sessionId: p2.searchParams.get('s')!,
        nonce: p2.searchParams.get('n')!,
        deviceId: 'iphone-3',
        publicKey: phone.publicKeyText,
        deviceName: 'iPhone',
        signature: validSig.toString('base64'),
      }),
    /expired/,
  );
});

test('repeats the receipt for a phone that lost it, and never for another device', async (t) => {
  // Must match apps/ios/Tests/PairingChecks.swift.
  assert.equal(pairingConfirmCode(Buffer.from('rodeo-pair-v2:claim\nvector')), '270184');

  const { pairing, trusted } = setup(t);
  const started = await pairing.start();
  const params = new URL(started.uri!).searchParams;
  const [sessionId, nonce] = [params.get('s')!, params.get('n')!];
  const claimAs = (phone: ReturnType<typeof makeEd25519PhoneKey>, deviceId = 'iphone-1', deviceName = 'iPhone') =>
    pairing.claim({
      sessionId,
      nonce,
      deviceId,
      deviceName,
      publicKey: phone.publicKeyText,
      signature: phone.sign(
        pairingClaimMessage({
          macId: started.macId,
          macKeyFingerprint: started.macKeyFingerprint,
          sessionId,
          nonce,
          deviceId,
          publicKey: phone.publicKeyText,
          deviceName,
        }),
      ),
    });

  const phone = makeEd25519PhoneKey();
  const first = claimAs(phone);
  assert.deepEqual(claimAs(phone), first);
  const late = /no longer accepting/;
  assert.throws(() => claimAs(makeEd25519PhoneKey()), late);
  assert.throws(() => claimAs(makeEd25519PhoneKey(), 'iphone-2'), late);
  assert.throws(() => claimAs(phone, 'iphone-2'), late);
  assert.throws(() => claimAs(phone, 'iphone-1', 'Renamed'), late);
  assert.throws(
    () => pairing.claim({ sessionId, nonce, deviceId: 'iphone-1', deviceName: 'iPhone', publicKey: phone.publicKeyText, signature: 'AAAA' }),
    /signature/i,
  );

  pairing.confirm(sessionId);
  assert.deepEqual(trusted.state().devices.map((d) => d.publicKey), [phone.publicKeyText]);
  assert.throws(() => claimAs(phone), late);
});
