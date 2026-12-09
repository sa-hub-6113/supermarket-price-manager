// Web Push 購読まわりの純粋関数（設計書 6.6・11.3）。ブラウザ（push.js）と Functions（webpush.mjs）で共用。
import { isB64urlOfLength } from './b64url.js';

/** 送信を許可する Push サービス（Android Chrome = FCM のみ。SSRF 防止。レビュー L-5） */
export const FCM_PREFIX = 'https://fcm.googleapis.com/';
export const MAX_ENDPOINT_LENGTH = 1000;

/** endpoint が FCM の https URL か（DB の CHECK `^https://fcm\.googleapis\.com/` と同じ条件＋URL として妥当） */
export function isFcmEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  if (!endpoint.startsWith(FCM_PREFIX)) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && u.hostname === 'fcm.googleapis.com' && u.port === '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** ログ・応答用のホスト名（URL でなければ空） */
export function endpointHost(endpoint) {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return '';
  }
}

/**
 * PushSubscription.toJSON() → rpc/register_push_subscription の引数
 * @returns {{ok:true, args:{p_endpoint:string, p_p256dh:string, p_auth:string, p_user_agent:string|null}}
 *          |{ok:false, code:'NOT_FCM'|'INVALID'}}
 */
export function subscriptionToRpcArgs(json, userAgent = null) {
  const endpoint = json?.endpoint;
  const p256dh = json?.keys?.p256dh;
  const auth = json?.keys?.auth;
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof auth !== 'string') return { ok: false, code: 'INVALID' };
  if (!isFcmEndpoint(endpoint)) return { ok: false, code: 'NOT_FCM' };
  // p256dh = 非圧縮の P-256 公開鍵（65 バイト）、auth = 16 バイト
  if (!isB64urlOfLength(p256dh, 65) || !isB64urlOfLength(auth, 16)) return { ok: false, code: 'INVALID' };
  const ua = typeof userAgent === 'string' && userAgent ? Array.from(userAgent).slice(0, 200).join('') : null;
  return { ok: true, args: { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_user_agent: ua } };
}

/**
 * 通知の状態（S11 の表示用）
 * @param {{supported:boolean, configured:boolean, permission:'default'|'granted'|'denied'|string, subscribed:boolean}} o
 * @returns {'unsupported'|'unconfigured'|'denied'|'default'|'granted'|'subscribed'}
 */
export function pushState({ supported, configured, permission, subscribed }) {
  if (!supported) return 'unsupported';
  if (!configured) return 'unconfigured';
  if (permission === 'denied') return 'denied';
  if (permission === 'granted') return subscribed ? 'subscribed' : 'granted';
  return 'default';
}

/**
 * 購読が作られたときの applicationServerKey（ArrayBuffer 等）が、今の VAPID 公開鍵（バイト列）と同じか。
 * 鍵を作り直すと古い購読は FCM に 403 で拒否されるので、違えば作り直す（レビュー P3 M-1）。不明（null）は同じとみなす
 */
export function sameServerKey(subscriptionKey, configKeyBytes) {
  if (!subscriptionKey) return true;
  const a = subscriptionKey instanceof Uint8Array ? subscriptionKey : new Uint8Array(subscriptionKey);
  const b = configKeyBytes;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
