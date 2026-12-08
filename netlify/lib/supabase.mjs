// Supabase へのアクセス（設計書 4.2）。fetch は deps から注入する。
import { buildRestUrl } from '../../public/js/lib/rest-url.js';
import { HttpError } from './http.mjs';
import { normalizeSupabaseUrl, requireEnv } from './env.mjs';

export const AUTH_TIMEOUT_MS = 5000;
export const MAX_TOKEN_LENGTH = 4096;

/** service role（secret）キー用ヘッダ。旧形式 JWT（eyJ…）なら Authorization も付ける */
export function adminHeaders(key) {
  const h = { apikey: key };
  if (typeof key === 'string' && key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
  return h;
}

/** Authorization: Bearer <token> を取り出す。不正なら null */
export function bearerToken(req) {
  const h = req.headers.get('authorization');
  if (!h) return null;
  const m = /^Bearer ([A-Za-z0-9\-_.~+/]+=*)$/.exec(h.trim());
  if (!m) return null;
  if (m[1].length > MAX_TOKEN_LENGTH) return null;
  return m[1];
}

/**
 * PostgREST クライアント（Functions 用）
 * @returns {(table:string, opts?:{method?:string, params?:object, body?:any, prefer?:string, timeoutMs?:number}) => Promise<{status:number, ok:boolean, data:any, headers:Headers}>}
 */
function makeRest(baseUrl, headers, fetchImpl) {
  return async (table, { method = 'GET', params, body, prefer, timeoutMs = AUTH_TIMEOUT_MS } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (prefer) h.Prefer = prefer;
    const res = await fetchImpl(buildRestUrl(baseUrl, table, params), {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: res.status, ok: res.ok, data, headers: res.headers };
  };
}

/** ユーザー JWT で PostgREST にアクセスする（RLS 適用） */
export function userRest(token, { supabaseUrl, anonKey, fetch: fetchImpl }) {
  return makeRest(supabaseUrl, { apikey: anonKey, Authorization: `Bearer ${token}` }, fetchImpl);
}

/** service role で PostgREST にアクセスする（RLS バイパス。daily-job のみ） */
export function adminRest(key, { supabaseUrl, fetch: fetchImpl }) {
  return makeRest(supabaseUrl, adminHeaders(key), fetchImpl);
}

/**
 * リクエストのユーザーが家族メンバーであることを確認する
 * @returns {Promise<{userId:string, email:string|null, familyId:string, role:string, token:string}>}
 */
export async function requireMember(req, deps) {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'UNAUTHENTICATED');
  const env = requireEnv(deps.env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY'], deps);
  const supabaseUrl = normalizeSupabaseUrl(env.SUPABASE_URL);
  if (!supabaseUrl) throw new HttpError(500, 'SERVER_MISCONFIG');
  const fetchImpl = deps.fetch;

  let user;
  try {
    const res = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
    if (res.status !== 200) throw new HttpError(401, 'UNAUTHENTICATED');
    user = await res.json();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(401, 'UNAUTHENTICATED');
  }
  if (!user || typeof user.id !== 'string') throw new HttpError(401, 'UNAUTHENTICATED');

  const rest = userRest(token, { supabaseUrl, anonKey: env.SUPABASE_ANON_KEY, fetch: fetchImpl });
  let r;
  try {
    r = await rest('family_members', {
      params: { select: 'family_id,role', user_id: `eq.${user.id}`, limit: 1 },
    });
  } catch {
    throw new HttpError(502, 'UPSTREAM_ERROR', '一時的に処理できません。しばらくしてから再試行してください');
  }
  if (r.status === 401) throw new HttpError(401, 'UNAUTHENTICATED');
  if (!r.ok) throw new HttpError(502, 'UPSTREAM_ERROR', '一時的に処理できません。しばらくしてから再試行してください');
  const row = Array.isArray(r.data) ? r.data[0] : null;
  if (!row) throw new HttpError(403, 'NOT_MEMBER');
  return { userId: user.id, email: user.email ?? null, familyId: row.family_id, role: row.role, token };
}
