// End-to-end encryption for Klei.
//
// Every browser/device has its own ECDH P-256 key pair. The private key is created
// non-extractable and lives only in this browser's IndexedDB; the server only ever
// sees the public half.
//
// To send, a fresh AES-256-GCM key encrypts the payload (bound to chat + message id
// as additional data). That content key is then wrapped separately for every
// device in the chat (including the sender's other devices) with a key derived via
// ECDH(sender device, recipient device) -> HKDF-SHA256(salt = message id).
// The server stores ciphertext plus wrapped keys and can read neither.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function unb64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const randomId = () => b64(crypto.getRandomValues(new Uint8Array(16))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function generateDeviceKey() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const raw = await subtle.exportKey('raw', kp.publicKey);
  return { privateKey: kp.privateKey, publicKey: b64(raw) };
}

const pubCache = new Map();
function importPub(pubB64) {
  let p = pubCache.get(pubB64);
  if (!p) {
    p = subtle.importKey('raw', unb64(pubB64), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    pubCache.set(pubB64, p);
  }
  return p;
}
let secretCache = new WeakMap(); // myPrivateKey -> Map(peerPub -> HKDF base key)
async function sharedSecret(myPriv, peerPubB64) {
  let byPeer = secretCache.get(myPriv);
  if (!byPeer) { byPeer = new Map(); secretCache.set(myPriv, byPeer); }
  let s = byPeer.get(peerPubB64);
  if (!s) {
    s = (async () => {
      const bits = await subtle.deriveBits({ name: 'ECDH', public: await importPub(peerPubB64) }, myPriv, 256);
      return subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    })();
    byPeer.set(peerPubB64, s);
  }
  return s;
}
export function resetCryptoCache() { secretCache = new WeakMap(); }

async function wrapKey(myPriv, peerPub, salt, purpose = 'wrap') {
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(`kin/${purpose}/v1`) },
    await sharedSecret(myPriv, peerPub),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt a JSON payload; returns ciphertext + the raw content key to be wrapped per device. */
export async function encryptPayload(obj, aad) {
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(obj)));
  return { ct: b64(ct), iv: b64(iv), rawKey: new Uint8Array(await subtle.exportKey('raw', key)) };
}

/** Wrap the content key for each device: { deviceId: base64(iv || ciphertext) } */
export async function sealForDevices(devices, rawKey, myPriv, salt) {
  const out = {};
  await Promise.all(devices.map(async (d) => {
    const k = await wrapKey(myPriv, d.publicKey, salt);
    const iv = rand(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, k, rawKey));
    const packed = new Uint8Array(12 + ct.length);
    packed.set(iv);
    packed.set(ct, 12);
    out[d.id] = b64(packed);
  }));
  return out;
}

export async function openPayload({ ct, iv, envelope, aad, salt }, myPriv, senderPub) {
  const packed = unb64(envelope);
  const k = await wrapKey(myPriv, senderPub, salt);
  const raw = await subtle.decrypt({ name: 'AES-GCM', iv: packed.subarray(0, 12) }, k, packed.subarray(12));
  const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(aad) }, key, unb64(ct));
  return JSON.parse(dec.decode(pt));
}

/**
 * Time capsules: the inner content is sealed with its own one-time key. That key is NOT in the
 * capsule message; it travels in a separate encrypted "key release" message that the server only
 * delivers on the opening date. Until then nobody (server, recipients, or someone reading the
 * phone's storage) holds the key.
 */
export async function sealCapsule(obj, aad) {
  const { ct, iv, rawKey } = await encryptPayload(obj, aad);
  return { sealed: { ct, iv }, key: b64(rawKey) };
}
export async function openCapsule(sealed, keyB64, aad) {
  const key = await subtle.importKey('raw', unb64(keyB64), 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: enc.encode(aad) }, key, unb64(sealed.ct));
  return JSON.parse(dec.decode(pt));
}

/** Encrypt file bytes with a one-time key (key travels inside the encrypted message). */
export async function encryptBytes(buf) {
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = rand(12);
  const data = await subtle.encrypt({ name: 'AES-GCM', iv }, key, buf);
  return { data, key: b64(await subtle.exportKey('raw', key)), iv: b64(iv) };
}
export async function decryptBytes(buf, keyB64, ivB64) {
  const key = await subtle.importKey('raw', unb64(keyB64), 'AES-GCM', false, ['decrypt']);
  return subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, key, buf);
}

/**
 * Safety number: 12 groups of 5 digits. Both people see the same number if, and only if,
 * neither side's device keys were swapped by the server. Compare it in person or on a call.
 */
async function fingerprint(userId, pubs) {
  let data = enc.encode(`${userId}|${[...pubs].sort().join(',')}`);
  for (let i = 0; i < 1024; i++) data = new Uint8Array(await subtle.digest('SHA-512', data));
  let s = '';
  for (let i = 0; i < 30; i += 5) {
    const n = ((data[i] * 2 ** 32) + ((data[i + 1] << 24) >>> 0) + (data[i + 2] << 16) + (data[i + 3] << 8) + data[i + 4]) % 100000;
    s += String(n).padStart(5, '0');
  }
  return s;
}
export async function safetyNumber(a, b) {
  const [fa, fb] = await Promise.all([fingerprint(a.id, a.pubs), fingerprint(b.id, b.pubs)]);
  const joined = a.id < b.id ? fa + fb : fb + fa;
  return joined.match(/.{5}/g);
}

/** App-lock PIN hashing (local only). */
export async function hashPin(pin, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : rand(16);
  const base = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210000 }, base, 256);
  return { salt: b64(salt), hash: b64(bits) };
}
