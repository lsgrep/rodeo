// Verifies canonical "ed25519:<base64(32B)>" and "p256:<base64(65B)>" device signatures
// using WebCrypto, with an RFC 8032 pure-TS Ed25519 fallback for older browser engines.

const P = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const BY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;

type ExtPoint = [bigint, bigint, bigint, bigint];

function mod(a: bigint, m = P): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m = P): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint): bigint {
  return modPow(a, P - 2n, P);
}

function pointAdd(p: ExtPoint, q: ExtPoint): ExtPoint {
  const [x1, y1, z1, t1] = p;
  const [x2, y2, z2, t2] = q;
  const a = mod((y1 - x1) * (y2 - x2));
  const b = mod((y1 + x1) * (y2 + x2));
  const c = mod(2n * D * t1 * t2);
  const d = mod(2n * z1 * z2);
  const e = mod(b - a);
  const f = mod(d - c);
  const g = mod(d + c);
  const h = mod(b + a);
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}

function scalarMult(p: ExtPoint, n: bigint): ExtPoint {
  let res: ExtPoint = [0n, 1n, 1n, 0n];
  let cur = p;
  let k = n;
  while (k > 0n) {
    if (k & 1n) res = pointAdd(res, cur);
    cur = pointAdd(cur, cur);
    k >>= 1n;
  }
  return res;
}

function bytesToNumberLE(bytes: Uint8Array): bigint {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    n = (n << 8n) | BigInt(bytes[i]!);
  }
  return n;
}

function encodePoint(p: ExtPoint): Uint8Array {
  const zInv = modInv(p[2]);
  const x = mod(p[0] * zInv);
  const y = mod(p[1] * zInv);
  const out = new Uint8Array(32);
  let v = y;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (x & 1n) out[31]! |= 0x80;
  return out;
}

function decodePoint(bytes: Uint8Array): ExtPoint | null {
  if (bytes.length !== 32) return null;
  const copy = new Uint8Array(bytes);
  const x0 = (copy[31]! >> 7) & 1;
  copy[31]! &= 0x7f;
  const y = bytesToNumberLE(copy);
  if (y >= P) return null;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  const v7 = mod(v3 * v3 * v);
  const uv7 = mod(u * v7);
  let x = mod(mod(u * v3) * modPow(uv7, (P - 5n) / 8n));
  const vx2 = mod(v * mod(x * x));
  if (vx2 !== u) {
    if (vx2 === mod(-u)) {
      const sqrtM1 = modPow(2n, (P - 1n) / 4n);
      x = mod(x * sqrtM1);
    } else {
      return null;
    }
  }
  if (x === 0n && x0 === 1) return null;
  if (Number(x & 1n) !== x0) x = P - x;
  return [x, y, 1n, mod(x * y)];
}

async function verifyEd25519Fallback(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> {
  if (pub.length !== 32 || sig.length !== 64) return false;
  const rBytes = sig.subarray(0, 32);
  const s = bytesToNumberLE(sig.subarray(32, 64));
  if (s >= L) return false;
  const A = decodePoint(pub);
  const R = decodePoint(rBytes);
  if (!A || !R) return false;

  const combined = new Uint8Array(64 + msg.length);
  combined.set(rBytes, 0);
  combined.set(pub, 32);
  combined.set(msg, 64);
  const hBuf = new Uint8Array(await crypto.subtle.digest('SHA-512', combined));
  const k = bytesToNumberLE(hBuf) % L;

  const B: ExtPoint = [BX, BY, 1n, mod(BX * BY)];
  const lhs = encodePoint(scalarMult(B, s));
  const rhs = encodePoint(pointAdd(R, scalarMult(A, k)));
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= lhs[i]! ^ rhs[i]!;
  return diff === 0;
}

export function decodeBase64Strict(b64: string, expectedLen?: number): Uint8Array | null {
  try {
    const bin = atob(b64);
    if (expectedLen !== undefined && bin.length !== expectedLen) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    // Canonical check
    let roundtrip = '';
    for (let i = 0; i < out.length; i++) roundtrip += String.fromCharCode(out[i]!);
    if (btoa(roundtrip) !== b64) return null;
    return out;
  } catch {
    return null;
  }
}

export async function verifyCanonicalDeviceSignature(
  publicKeyText: string,
  message: Uint8Array,
  signatureB64: string,
): Promise<boolean> {
  const sep = publicKeyText.indexOf(':');
  if (sep <= 0) return false;
  const alg = publicKeyText.slice(0, sep);
  const body = publicKeyText.slice(sep + 1);
  const sig = decodeBase64Strict(signatureB64, 64);
  if (!sig) return false;

  if (alg === 'ed25519') {
    const pub = decodeBase64Strict(body, 32);
    if (!pub) return false;
    try {
      const key = await crypto.subtle.importKey('raw', pub as BufferSource, { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig as BufferSource, message as BufferSource);
    } catch {
      return verifyEd25519Fallback(pub, message, sig);
    }
  }

  if (alg === 'p256') {
    const pub = decodeBase64Strict(body, 65);
    if (!pub || pub[0] !== 0x04) return false;
    try {
      const key = await crypto.subtle.importKey(
        'raw',
        pub as BufferSource,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      );
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        sig as BufferSource,
        message as BufferSource,
      );
    } catch {
      return false;
    }
  }

  return false;
}
