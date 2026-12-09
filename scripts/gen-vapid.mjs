// VAPID 鍵ペア（P-256）を作って表示する（設計書 12.2）。Node 標準の WebCrypto のみ使用。
//   node scripts/gen-vapid.mjs
// VAPID_PUBLIC_KEY は public/js/config.js と Netlify の環境変数の両方に、
// VAPID_PRIVATE_KEY は Netlify の環境変数だけに設定する（リポジトリ・config.js には書かない）。
// 鍵を作り直すと既存の購読は無効になる（各端末で「通知を有効にする」をやり直す）。
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

function b64urlToBytes(s) {
  return new Uint8Array(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)).split('').map((c) => c.charCodeAt(0)));
}
function bytesToB64url(b) {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @returns {Promise<{publicKey:string, privateKey:string}>} どちらも base64url（公開鍵 65 バイト、秘密鍵 32 バイト） */
export async function generateVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = new Uint8Array(65);
  pub[0] = 0x04;
  pub.set(b64urlToBytes(jwk.x), 1);
  pub.set(b64urlToBytes(jwk.y), 33);
  return { publicKey: bytesToB64url(pub), privateKey: jwk.d };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const k = await generateVapidKeys();
  console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`);
  console.error('\n公開鍵は public/js/config.js（VAPID_PUBLIC_KEY）と Netlify の環境変数に、秘密鍵は Netlify の環境変数（Contains secret values）だけに設定してください。');
  console.error('VAPID_SUBJECT には mailto:<連絡先のメールアドレス> を設定してください。');
}
