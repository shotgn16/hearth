// Node's crypto functions that Hearth uses, on the audited @noble libraries, for the phone app.
import { gcm } from '@noble/ciphers/aes.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { sha1, md5 } from '@noble/hashes/legacy.js';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { p256 } from '@noble/curves/nist.js';
import { Buffer } from 'buffer';

const HASHES = { sha1, sha256, sha512, md5 };
const algo = (n) => { const h = HASHES[String(n).toLowerCase().replace('-', '')]; if (!h) throw new Error(`Unknown hash ${n}`); return h; };
const bytes = (x, enc) => (typeof x === 'string' ? Buffer.from(x, enc) : x);
const out = (u8, enc) => { const b = Buffer.from(u8); return enc ? b.toString(enc) : b; };

export const randomBytes = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));
export const randomUUID = () => globalThis.crypto.randomUUID();
const hasher = (h) => ({ update(x, enc) { h.update(bytes(x, enc)); return this; }, digest: (enc) => out(h.digest(), enc) });
export const createHash = (n) => hasher(algo(n).create());
export const createHmac = (n, key) => hasher(hmac.create(algo(n), bytes(key)));
export const scryptSync = (pw, salt, len, { N = 16384, r = 8, p = 1 } = {}) => Buffer.from(scrypt(bytes(pw), bytes(salt), { N, r, p, dkLen: len }));
export const hkdfSync = (n, ikm, salt, info, len) => { const u = hkdf(algo(n), bytes(ikm), bytes(salt), bytes(info), len); return u.buffer.slice(u.byteOffset, u.byteOffset + len); };
export function timingSafeEqual(a, b) { if (a.length !== b.length) throw new RangeError('Input buffers must have the same length'); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }

const only = (name) => { if (name !== 'aes-256-gcm') throw new Error(`Unsupported cipher ${name}`); };
export function createCipheriv(name, key, iv) {
  only(name); const parts = []; let tag;
  return { update(x, enc) { parts.push(bytes(x, enc)); return Buffer.alloc(0); },
    final() { const sealed = gcm(bytes(key), bytes(iv)).encrypt(Buffer.concat(parts)); tag = Buffer.from(sealed.subarray(-16)); return Buffer.from(sealed.subarray(0, -16)); }, getAuthTag: () => tag };
}
export function createDecipheriv(name, key, iv) {
  only(name); const parts = []; let tag;
  return { setAuthTag(t) { tag = t; return this; }, update(x) { parts.push(x); return Buffer.alloc(0); }, final: () => Buffer.from(gcm(bytes(key), bytes(iv)).decrypt(Buffer.concat([...parts, tag]))) };
}
export function createECDH(curve) {
  if (curve !== 'prime256v1') throw new Error(`Unsupported curve ${curve}`);
  let secret;
  return { generateKeys() { secret = p256.utils.randomSecretKey(); return Buffer.from(p256.getPublicKey(secret, false)); }, computeSecret: (other) => Buffer.from(p256.getSharedSecret(secret, other, true).slice(1)) };
}
export default { randomBytes, randomUUID, createHash, createHmac, scryptSync, hkdfSync, timingSafeEqual, createCipheriv, createDecipheriv, createECDH };
