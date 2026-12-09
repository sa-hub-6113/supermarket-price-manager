// Web Push（設計書 6.5）: RFC 8291（aes128gcm によるペイロード暗号化）と RFC 8292（VAPID）を WebCrypto で実装する。
// 外部ライブラリ・Buffer 不使用（Node 22 の crypto.subtle と fetch のみ）。
import { bytesToB64url, b64urlToBytes, utf8ToB64url } from './b64url.mjs';
import { isFcmEndpoint } from '../../public/js/lib/push-sub.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

/** 1 レコードに収めるための平文の上限（rs=4096 − ヘッダ類・タグ・区切り） */
export const MAX_PLAINTEXT_BYTES = 3000;
export const RECORD_SIZE = 4096;
/** VAPID JWT の有効期限（12 時間。仕様上 24 時間以内） */
export const VAPID_TTL_SEC = 43200;
export const PUSH_TIMEOUT_MS = 5000;

export class WebPushConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WebPushConfigError';
    this.code = 'SERVER_MISCONFIG';
  }
}

function concat(...parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/** 非圧縮の P-256 公開鍵（65 バイト）→ { x, y }（base64url） */
export function publicKeyXY(raw) {
  if (!(raw instanceof Uint8Array) || raw.length !== 65 || raw[0] !== 0x04) throw new TypeError('invalid P-256 public key');
  return { x: bytesToB64url(raw.subarray(1, 33)), y: bytesToB64url(raw.subarray(33, 65)) };
}

/** 秘密鍵 d（base64url）と公開鍵（65 バイト）→ JWK */
export function ecPrivateJwk(d, publicRaw) {
  return { kty: 'EC', crv: 'P-256', d, ...publicKeyXY(publicRaw), ext: true };
}

/**
 * RFC 8291 のペイロード暗号化（Content-Encoding: aes128gcm、単一レコード、パディングなし）
 * @param {{plaintext:Uint8Array, uaPublic:Uint8Array, authSecret:Uint8Array, salt?:Uint8Array,
 *          localKeys?:{privateJwk:object, publicRaw:Uint8Array}}} o
 *   localKeys・salt はテストベクタ用。通常は毎回新しい鍵ペアと乱数の salt を使う（再利用禁止）
 * @returns {Promise<Uint8Array>} salt(16) || rs(4) || idlen(1) || as_public(65) || ciphertext
 */
export async function encryptAes128gcm({ plaintext, uaPublic, authSecret, salt, localKeys }) {
  if (!(plaintext instanceof Uint8Array)) throw new TypeError('plaintext must be Uint8Array');
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new RangeError('payload too large');
  if (!(uaPublic instanceof Uint8Array) || uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new TypeError('invalid ua public key');
  if (!(authSecret instanceof Uint8Array) || authSecret.length !== 16) throw new TypeError('invalid auth secret');

  // 1. 送信側の鍵ペア（ECDH P-256）
  let asPrivate;
  let asPublic;
  if (localKeys) {
    asPrivate = await subtle.importKey('jwk', localKeys.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPublic = localKeys.publicRaw;
  } else {
    const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPrivate = kp.privateKey;
    asPublic = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  }
  // 2. ECDH
  const uaKey = await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256));
  // 3. IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info\0" || ua_public || as_public, 32)
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  // 4〜5. salt、CEK、NONCE
  const s = salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  if (s.length !== 16) throw new TypeError('salt must be 16 bytes');
  const cek = await hkdf(s, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(s, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  // 6. AES-128-GCM（平文 || 0x02 = 最後のレコード）
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, key, concat(plaintext, new Uint8Array([2]))));
  // 7. ヘッダ
  const header = new Uint8Array(21);
  header.set(s, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, ct);
}

/**
 * VAPID 鍵の取り込み（VAPID_PUBLIC_KEY: 65 バイト、VAPID_PRIVATE_KEY: 32 バイト。どちらも base64url）。
 * 組の不一致もここで検出する（署名して検証）。不正なら WebPushConfigError。
 * @returns {Promise<{publicKey:string, privateKey:CryptoKey, subject:string}>}
 */
export async function importVapidKeys({ publicKey, privateKey, subject }) {
  let pub;
  let d;
  try {
    pub = b64urlToBytes(publicKey);
    d = b64urlToBytes(privateKey);
  } catch {
    throw new WebPushConfigError('vapid keys are not base64url');
  }
  if (pub.length !== 65 || pub[0] !== 0x04 || d.length !== 32) throw new WebPushConfigError('vapid key length');
  if (typeof subject !== 'string' || !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject.trim())) {
    throw new WebPushConfigError('vapid subject');
  }
  let priv;
  try {
    priv = await subtle.importKey('jwk', { ...ecPrivateJwk(bytesToB64url(d), pub), ext: false }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const verifyKey = await subtle.importKey('raw', pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const msg = enc.encode('vapid-check');
    const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, msg);
    if (!(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, sig, msg))) throw new Error('mismatch');
  } catch {
    throw new WebPushConfigError('vapid key pair');
  }
  return { publicKey: bytesToB64url(pub), privateKey: priv, subject: subject.trim() };
}

/**
 * VAPID の JWT（ES256）。crypto.subtle.sign の ECDSA 出力は r||s（64 バイト）なので、そのまま JWS の署名になる。
 * @param {{audience:string, subject:string, privateKey:CryptoKey, nowSec:number, ttlSec?:number}} o
 */
export async function createVapidJwt({ audience, subject, privateKey, nowSec, ttlSec = VAPID_TTL_SEC }) {
  if (!(ttlSec > 0 && ttlSec <= 86400)) throw new RangeError('exp must be within 24 hours');
  const header = utf8ToB64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = utf8ToB64url(JSON.stringify({ aud: audience, exp: Math.floor(nowSec) + ttlSec, sub: subject }));
  const input = `${header}.${claims}`;
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(input)));
  return `${input}.${bytesToB64url(sig)}`;
}

/**
 * 1 件の購読へ送る
 * @param {{subscription:{endpoint:string, p256dh:string, auth:string}, payload:object|string,
 *          vapid:{publicKey:string, privateKey:CryptoKey, subject:string}, fetchImpl:Function,
 *          nowSec?:number, ttl?:number, urgency?:'very-low'|'low'|'normal'|'high', topic?:string, timeoutMs?:number}} o
 * @returns {Promise<{ok:boolean, status:number, gone:boolean, authError?:boolean, skipped?:boolean, error?:string}>}
 *   gone: 404/410（購読が無効）または購読の鍵が壊れていて暗号化できない → 購読を削除してよい
 *   authError: 401/403（VAPID の鍵が購読と合わない・JWT が不正。設定の不備。レビュー P3 M-1）
 */
export async function sendWebPush({
  subscription, payload, vapid, fetchImpl, nowSec = Date.now() / 1000, ttl = 86400, urgency = 'normal', topic, timeoutMs = PUSH_TIMEOUT_MS,
}) {
  const endpoint = subscription?.endpoint;
  // FCM 以外へは送らない（DB の CHECK に加えた二重の確認。SSRF 防止。レビュー L-5）
  if (!isFcmEndpoint(endpoint)) return { ok: false, status: 0, gone: false, skipped: true, error: 'NOT_FCM' };
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const plaintext = enc.encode(text);
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new RangeError('payload too large');
  // 購読の鍵が不正（base64url でない・長さ違い・曲線上にない点）なら購読を消してよい。
  // それ以外の暗号化の例外（WebCrypto の一時的な不具合等）は購読を消さない（レビュー P3 L-11）
  let uaPublic;
  let authSecret;
  try {
    uaPublic = b64urlToBytes(subscription.p256dh);
    authSecret = b64urlToBytes(subscription.auth);
    if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) throw new TypeError('length');
    await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    return { ok: false, status: 0, gone: true, error: 'INVALID_SUBSCRIPTION' };
  }
  let body;
  try {
    body = await encryptAes128gcm({ plaintext, uaPublic, authSecret });
  } catch {
    return { ok: false, status: 0, gone: false, error: 'ENCRYPT' };
  }
  const jwt = await createVapidJwt({ audience: new URL(endpoint).origin, subject: vapid.subject, privateKey: vapid.privateKey, nowSec });
  const headers = {
    TTL: String(Math.max(0, Math.floor(ttl))),
    Urgency: urgency,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
  };
  if (topic) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(topic)) throw new TypeError('invalid topic');
    headers.Topic = topic;
  }
  let res;
  try {
    res = await fetchImpl(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' };
  }
  try {
    await res.arrayBuffer();
  } catch {
    /* 本文は使わない */
  }
  const out = { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  if (res.status === 401 || res.status === 403) out.authError = true;
  return out;
}

/** 同時実行数を制限して map する（Push の同時送信 6 本） */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** 環境変数から VAPID を読む（未設定・不正は WebPushConfigError） */
export async function vapidFromEnv(env) {
  const pick = (n) => (typeof env?.[n] === 'string' ? env[n].trim() : '');
  const publicKey = pick('VAPID_PUBLIC_KEY');
  const privateKey = pick('VAPID_PRIVATE_KEY');
  const subject = pick('VAPID_SUBJECT');
  if (!publicKey || !privateKey || !subject) throw new WebPushConfigError('missing VAPID env');
  return importVapidKeys({ publicKey, privateKey, subject });
}
