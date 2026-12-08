// 認証セッションの純粋ロジック（ハッシュ解析・JWT ペイロードのデコード・期限判定）

/**
 * マジックリンクのリダイレクトハッシュを解析する。
 * '#access_token=...&refresh_token=...&expires_at=...' または '#error=...&error_description=...'
 * @returns {object|null} 認証リダイレクトでなければ null
 */
export function parseAuthHash(hash) {
  if (typeof hash !== 'string') return null;
  const s = hash.replace(/^#/, '');
  if (!/^(access_token|error)=/.test(s)) return null;
  const q = new URLSearchParams(s);
  const out = {};
  for (const k of ['access_token', 'refresh_token', 'expires_at', 'expires_in', 'token_type', 'type', 'error', 'error_code', 'error_description']) {
    const v = q.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

function b64urlToBytes(s) {
  let b = s.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*$/.test(b)) throw new Error('bad base64url');
  while (b.length % 4) b += '=';
  const bin = atob(b);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** JWT のペイロードをデコードする（署名検証はしない。表示・キャッシュ用）。壊れていれば null */
export function decodeJwtPayload(token) {
  try {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const json = new TextDecoder('utf-8', { fatal: true }).decode(b64urlToBytes(parts[1]));
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

function buildSession(accessToken, refreshToken, expiresAt, expiresIn, nowSec, fallbackUser) {
  const payload = decodeJwtPayload(accessToken);
  if (!payload || typeof payload.sub !== 'string' || !refreshToken) return null;
  let exp = Number(expiresAt);
  if (!Number.isFinite(exp) || exp <= 0) {
    const inSec = Number(expiresIn);
    exp = Number.isFinite(inSec) && inSec > 0 ? nowSec + inSec : Number(payload.exp);
  }
  if (!Number.isFinite(exp) || exp <= 0) return null;
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: Math.floor(exp),
    user: { id: payload.sub, email: payload.email ?? fallbackUser?.email ?? null },
  };
}

/** parseAuthHash の結果からセッションを作る（user は JWT の sub / email から） */
export function sessionFromHash(parsed, nowSec) {
  if (!parsed || !parsed.access_token) return null;
  return buildSession(parsed.access_token, parsed.refresh_token, parsed.expires_at, parsed.expires_in, nowSec);
}

/** /auth/v1/token の応答からセッションを作る */
export function sessionFromTokenResponse(json, nowSec) {
  if (!json || typeof json !== 'object' || !json.access_token) return null;
  return buildSession(json.access_token, json.refresh_token, json.expires_at, json.expires_in, nowSec, json.user);
}

/** 期限の marginSec 秒前を過ぎていれば更新が必要 */
export function needsRefresh(session, nowSec, marginSec = 60) {
  if (!session || !Number.isFinite(session.expires_at)) return true;
  return nowSec >= session.expires_at - marginSec;
}
