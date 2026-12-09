// テスト用の VAPID 鍵と購読（受信側の鍵ペア）
import { generateVapidKeys } from '../../scripts/gen-vapid.mjs';
import { bytesToB64url } from '../../netlify/lib/b64url.mjs';

export async function vapidEnv(extra = {}) {
  const k = await generateVapidKeys();
  return { VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: 'mailto:admin@example.com', ...extra };
}

/** 本物の鍵を持つ購読行（id, endpoint, p256dh, auth） */
export async function makeSub(id, endpoint = `https://fcm.googleapis.com/fcm/send/${id}`, extra = {}) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  return { id, endpoint, p256dh: bytesToB64url(pub), auth: bytesToB64url(crypto.getRandomValues(new Uint8Array(16))), ...extra };
}
