// P3: Web Push（RFC 8291 aes128gcm・RFC 8292 VAPID）と購読まわりの純粋関数
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  encryptAes128gcm, ecPrivateJwk, createVapidJwt, importVapidKeys, sendWebPush, vapidFromEnv, mapLimit, MAX_PLAINTEXT_BYTES,
} from '../netlify/lib/webpush.mjs';
import { b64urlToBytes, bytesToB64url, utf8ToB64url } from '../netlify/lib/b64url.mjs';
import { isFcmEndpoint, subscriptionToRpcArgs, pushState, endpointHost } from '../public/js/lib/push-sub.js';
import { generateVapidKeys } from '../scripts/gen-vapid.mjs';
import { createMockFetch } from './helpers/mock-fetch.mjs';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

// RFC 8291 付録 A
const TV = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('b64url: 往復・パディング・不正文字', () => {
  const b = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.deepEqual(b64urlToBytes(bytesToB64url(b)), b);
  assert.equal(bytesToB64url(new Uint8Array([251, 255])), '-_8');
  assert.deepEqual(b64urlToBytes('-_8='), new Uint8Array([251, 255]));
  assert.throws(() => b64urlToBytes('a+b/'));
  assert.throws(() => b64urlToBytes('abcde'));
  assert.equal(utf8ToB64url('{"a":"日本"}'), Buffer.from('{"a":"日本"}').toString('base64url'));
});

test('RFC 8291 付録 A のテストベクタと完全一致', async () => {
  const asPub = b64urlToBytes(TV.asPublic);
  const out = await encryptAes128gcm({
    plaintext: enc.encode(TV.plaintext),
    uaPublic: b64urlToBytes(TV.uaPublic),
    authSecret: b64urlToBytes(TV.authSecret),
    salt: b64urlToBytes(TV.salt),
    localKeys: { privateJwk: ecPrivateJwk(TV.asPrivate, asPub), publicRaw: asPub },
  });
  assert.equal(bytesToB64url(out), TV.body);
});

/** 受信側（ブラウザ）の復号を WebCrypto で実装（RFC 8291 3.4 / RFC 8188） */
async function decrypt(body, uaPrivateJwk, uaPublic, authSecret) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  const priv = await subtle.importKey('jwk', uaPrivateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, priv, 256));
  const hkdf = async (s, ikm, info, n) => new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info },
    await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(authSecret, ecdh, info, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
  assert.equal(pt[pt.length - 1], 2, '最後のレコードの区切り 0x02');
  return { rs, idlen, text: new TextDecoder().decode(pt.slice(0, -1)) };
}

test('テストベクタの暗号文を受信側の実装で復号できる', async () => {
  const uaPub = b64urlToBytes(TV.uaPublic);
  const r = await decrypt(b64urlToBytes(TV.body), ecPrivateJwk(TV.uaPrivate, uaPub), uaPub, b64urlToBytes(TV.authSecret));
  assert.equal(r.text, TV.plaintext);
  assert.equal(r.rs, 4096);
  assert.equal(r.idlen, 65);
});

async function newUa() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  const jwk = await subtle.exportKey('jwk', kp.privateKey);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pub, jwk, auth };
}

test('ランダムな鍵・salt で暗号化した日本語のペイロードを復号できる（鍵と salt は毎回変わる）', async () => {
  const ua = await newUa();
  const text = JSON.stringify({ title: '今日のセール 3件', body: '牛乳 198円（A店）\nほか2件' });
  const a = await encryptAes128gcm({ plaintext: enc.encode(text), uaPublic: ua.pub, authSecret: ua.auth });
  const b = await encryptAes128gcm({ plaintext: enc.encode(text), uaPublic: ua.pub, authSecret: ua.auth });
  assert.notDeepEqual(a.slice(0, 86), b.slice(0, 86));
  assert.equal((await decrypt(a, ua.jwk, ua.pub, ua.auth)).text, text);
  assert.equal((await decrypt(b, ua.jwk, ua.pub, ua.auth)).text, text);
  await assert.rejects(encryptAes128gcm({ plaintext: new Uint8Array(MAX_PLAINTEXT_BYTES + 1), uaPublic: ua.pub, authSecret: ua.auth }), RangeError);
  await assert.rejects(encryptAes128gcm({ plaintext: enc.encode('x'), uaPublic: ua.pub.slice(1), authSecret: ua.auth }), TypeError);
});

async function vapidKeys() {
  const k = await generateVapidKeys();
  return { ...k, vapid: await importVapidKeys({ publicKey: k.publicKey, privateKey: k.privateKey, subject: 'mailto:admin@example.com' }) };
}

test('VAPID JWT: ヘッダ・クレーム（aud=origin, exp=12 時間後, sub）・公開鍵で verify が true', async () => {
  const k = await vapidKeys();
  const jwt = await createVapidJwt({ audience: 'https://fcm.googleapis.com', subject: 'mailto:admin@example.com', privateKey: k.vapid.privateKey, nowSec: 1_800_000_000.7 });
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64urlToBytes(h))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64urlToBytes(c))), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000 + 43200, sub: 'mailto:admin@example.com' });
  const s = b64urlToBytes(sig);
  assert.equal(s.length, 64); // r||s
  const pub = await subtle.importKey('raw', b64urlToBytes(k.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, s, enc.encode(`${h}.${c}`)), true);
  await assert.rejects(createVapidJwt({ audience: 'x', subject: 'y', privateKey: k.vapid.privateKey, nowSec: 0, ttlSec: 86401 }), RangeError);
});

test('VAPID 鍵の取り込み: 長さ・組の不一致・subject の不備は SERVER_MISCONFIG、env 不足も同様', async () => {
  const a = await generateVapidKeys();
  const b = await generateVapidKeys();
  const bad = (o) => assert.rejects(importVapidKeys({ subject: 'mailto:a@b.c', ...o }), (e) => e.code === 'SERVER_MISCONFIG');
  await bad({ publicKey: a.publicKey, privateKey: b.privateKey }); // 組が違う
  await bad({ publicKey: a.publicKey.slice(0, 40), privateKey: a.privateKey });
  await bad({ publicKey: a.publicKey, privateKey: 'not base64!' });
  await bad({ publicKey: a.publicKey, privateKey: a.privateKey, subject: 'admin@example.com' });
  await assert.rejects(vapidFromEnv({ VAPID_PUBLIC_KEY: a.publicKey, VAPID_PRIVATE_KEY: a.privateKey }), (e) => e.code === 'SERVER_MISCONFIG');
  const ok = await vapidFromEnv({ VAPID_PUBLIC_KEY: ` ${a.publicKey} `, VAPID_PRIVATE_KEY: a.privateKey, VAPID_SUBJECT: 'https://example.com/contact' });
  assert.equal(ok.publicKey, a.publicKey);
});

test('gen-vapid.mjs: 65 バイトの公開鍵と 32 バイトの秘密鍵を表示し、そのまま取り込める', async () => {
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/gen-vapid.mjs', import.meta.url))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const pub = /^VAPID_PUBLIC_KEY=([A-Za-z0-9_-]+)$/m.exec(out)[1];
  const priv = /^VAPID_PRIVATE_KEY=([A-Za-z0-9_-]+)$/m.exec(out)[1];
  assert.equal(b64urlToBytes(pub).length, 65);
  assert.equal(b64urlToBytes(pub)[0], 4);
  assert.equal(b64urlToBytes(priv).length, 32);
  await importVapidKeys({ publicKey: pub, privateKey: priv, subject: 'mailto:a@example.com' });
});

const FCM = 'https://fcm.googleapis.com/fcm/send/abc:APA91bXYZ';

test('sendWebPush: ヘッダ（TTL・Urgency・Topic・aes128gcm・vapid t=, k=）と本文、201 で ok', async () => {
  const k = await vapidKeys();
  const ua = await newUa();
  const f = createMockFetch([{ method: 'POST', url: FCM, respond: () => ({ status: 201 }) }]);
  const payload = { title: 'テスト通知', body: '届いています' };
  const r = await sendWebPush({
    subscription: { endpoint: FCM, p256dh: bytesToB64url(ua.pub), auth: bytesToB64url(ua.auth) },
    payload, vapid: k.vapid, fetchImpl: f, nowSec: 1_800_000_000, ttl: 600, topic: 'sale-digest',
  });
  assert.deepEqual(r, { ok: true, status: 201, gone: false });
  const c = f.calls[0];
  assert.equal(c.headers.ttl, '600');
  assert.equal(c.headers.urgency, 'normal');
  assert.equal(c.headers.topic, 'sale-digest');
  assert.equal(c.headers['content-encoding'], 'aes128gcm');
  assert.equal(c.headers['content-type'], 'application/octet-stream');
  assert.match(c.headers.authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${k.publicKey}$`));
  const claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(c.headers.authorization.split('.')[1])));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(c.body instanceof Uint8Array);
  assert.equal(JSON.parse((await decrypt(c.body, ua.jwk, ua.pub, ua.auth)).text).title, 'テスト通知');
  assert.ok(c.signal instanceof AbortSignal);
});

test('sendWebPush: 404/410 は gone、5xx・通信エラーは gone でない、FCM 以外には送らない、壊れた鍵は gone', async () => {
  const k = await vapidKeys();
  const ua = await newUa();
  const sub = { endpoint: FCM, p256dh: bytesToB64url(ua.pub), auth: bytesToB64url(ua.auth) };
  for (const [status, gone] of [[404, true], [410, true], [500, false], [429, false]]) {
    const f = createMockFetch([{ method: 'POST', respond: () => ({ status }) }]);
    const r = await sendWebPush({ subscription: sub, payload: 'x', vapid: k.vapid, fetchImpl: f });
    assert.deepEqual([r.ok, r.gone, r.status], [false, gone, status]);
  }
  const net = createMockFetch([{ method: 'POST', respond: () => new TypeError('fetch failed') }]);
  assert.deepEqual(await sendWebPush({ subscription: sub, payload: 'x', vapid: k.vapid, fetchImpl: net }), { ok: false, status: 0, gone: false, error: 'NETWORK' });
  const f = createMockFetch([]);
  for (const endpoint of ['https://updates.push.services.mozilla.com/wpush/v2/x', 'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/?https://fcm.googleapis.com/']) {
    const r = await sendWebPush({ subscription: { ...sub, endpoint }, payload: 'x', vapid: k.vapid, fetchImpl: f });
    assert.equal(r.skipped, true, endpoint);
  }
  assert.equal(f.calls.length, 0);
  const broken = await sendWebPush({ subscription: { ...sub, p256dh: bytesToB64url(new Uint8Array(65)) }, payload: 'x', vapid: k.vapid, fetchImpl: f });
  assert.deepEqual(broken, { ok: false, status: 0, gone: true, error: 'INVALID_SUBSCRIPTION' });
  await assert.rejects(sendWebPush({ subscription: sub, payload: 'x'.repeat(3001), vapid: k.vapid, fetchImpl: f }), RangeError);
});

test('mapLimit: 同時実行数を守り、順序どおりに返す', async () => {
  let running = 0;
  let max = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3, async (x) => {
    running++;
    max = Math.max(max, running);
    await new Promise((r) => setTimeout(r, 2));
    running--;
    return x * 2;
  });
  assert.equal(max, 3);
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  assert.deepEqual(await mapLimit([], 6, async () => 1), []);
});

test('push-sub: isFcmEndpoint・subscriptionToRpcArgs・pushState', () => {
  assert.equal(isFcmEndpoint(FCM), true);
  assert.equal(isFcmEndpoint('https://fcm.googleapis.com:8443/x'), false);
  assert.equal(isFcmEndpoint('https://user@fcm.googleapis.com/x'), false);
  assert.equal(isFcmEndpoint(`${FCM}${'x'.repeat(1000)}`), false);
  assert.equal(endpointHost(FCM), 'fcm.googleapis.com');
  const p256dh = bytesToB64url(new Uint8Array(65).fill(4));
  const auth = bytesToB64url(new Uint8Array(16));
  assert.deepEqual(subscriptionToRpcArgs({ endpoint: FCM, keys: { p256dh, auth } }, 'Mozilla/5.0 Android'),
    { ok: true, args: { p_endpoint: FCM, p_p256dh: p256dh, p_auth: auth, p_user_agent: 'Mozilla/5.0 Android' } });
  assert.equal(subscriptionToRpcArgs({ endpoint: 'https://example.com/x', keys: { p256dh, auth } }).code, 'NOT_FCM');
  assert.equal(subscriptionToRpcArgs({ endpoint: FCM, keys: { p256dh: 'short', auth } }).code, 'INVALID');
  assert.equal(subscriptionToRpcArgs(null).code, 'INVALID');
  assert.equal(subscriptionToRpcArgs({ endpoint: FCM, keys: { p256dh, auth } }, 'u'.repeat(300)).args.p_user_agent.length, 200);
  assert.equal(pushState({ supported: false }), 'unsupported');
  assert.equal(pushState({ supported: true, configured: false, permission: 'granted' }), 'unconfigured');
  assert.equal(pushState({ supported: true, configured: true, permission: 'denied' }), 'denied');
  assert.equal(pushState({ supported: true, configured: true, permission: 'default' }), 'default');
  assert.equal(pushState({ supported: true, configured: true, permission: 'granted', subscribed: false }), 'granted');
  assert.equal(pushState({ supported: true, configured: true, permission: 'granted', subscribed: true }), 'subscribed');
});

test('[M-1/L-11] 401/403 は authError（購読は消さない）。曲線上にない鍵だけ gone、暗号化の予期しない失敗は gone にしない', async () => {
  const k = await vapidKeys();
  const ua = await newUa();
  const sub = { endpoint: FCM, p256dh: bytesToB64url(ua.pub), auth: bytesToB64url(ua.auth) };
  for (const status of [401, 403]) {
    const f = createMockFetch([{ method: 'POST', respond: () => ({ status }) }]);
    assert.deepEqual(await sendWebPush({ subscription: sub, payload: 'x', vapid: k.vapid, fetchImpl: f }), { ok: false, status, gone: false, authError: true });
  }
  const f = createMockFetch([]);
  const short = await sendWebPush({ subscription: { ...sub, auth: bytesToB64url(new Uint8Array(8)) }, payload: 'x', vapid: k.vapid, fetchImpl: f });
  assert.equal(short.gone, true);
  const notB64 = await sendWebPush({ subscription: { ...sub, p256dh: '***' }, payload: 'x', vapid: k.vapid, fetchImpl: f });
  assert.equal(notB64.gone, true);
  // WebCrypto の一時的な不具合を模す（encrypt だけ失敗）
  const orig = crypto.subtle.encrypt;
  crypto.subtle.encrypt = async () => { throw new Error('transient'); };
  try {
    const r = await sendWebPush({ subscription: sub, payload: 'x', vapid: k.vapid, fetchImpl: f });
    assert.deepEqual(r, { ok: false, status: 0, gone: false, error: 'ENCRYPT' });
  } finally {
    crypto.subtle.encrypt = orig;
  }
});

test('[M-1] sameServerKey: 購読の applicationServerKey と今の VAPID 公開鍵の比較', async () => {
  const { sameServerKey } = await import('../public/js/lib/push-sub.js');
  const a = new Uint8Array([4, 1, 2, 3]);
  assert.equal(sameServerKey(a.buffer.slice(0), new Uint8Array([4, 1, 2, 3])), true);
  assert.equal(sameServerKey(new Uint8Array([4, 1, 2, 9]), new Uint8Array([4, 1, 2, 3])), false);
  assert.equal(sameServerKey(new Uint8Array([4, 1]), new Uint8Array([4, 1, 2, 3])), false);
  assert.equal(sameServerKey(null, new Uint8Array([4])), true);
});
