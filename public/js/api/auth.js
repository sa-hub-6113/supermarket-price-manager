// 認証クライアント（設計書 9.1）。Supabase Auth を fetch で直接呼ぶ。
// 依存（fetch, storage, location 等）は注入可能（テスト用）。既定はブラウザのグローバル。
import { parseAuthHash, sessionFromHash, sessionFromTokenResponse, needsRefresh } from '../lib/auth-session.js';

export const SESSION_KEY = 'spa.session';

export const AUTH_MESSAGES = {
  NOT_INVITED: 'このメールアドレスは招待されていません。家族の管理者に追加を依頼してください',
  RATE_LIMITED: 'しばらく待ってから再送してください',
  SEND_FAILED: '送信できませんでした',
  LINK_EXPIRED: 'リンクの有効期限が切れています。もう一度送信してください',
};

/** /auth/v1/otp の失敗応答 → 利用者向け文言 */
export function loginEmailErrorMessage(status, bodyText) {
  const t = String(bodyText ?? '');
  if (status === 403 || t.includes('招待されていません')) return AUTH_MESSAGES.NOT_INVITED;
  if (status === 429 || /rate limit|over_email_send_rate_limit|security purposes/i.test(t)) return AUTH_MESSAGES.RATE_LIMITED;
  return AUTH_MESSAGES.SEND_FAILED;
}

export function createAuthClient(deps = {}) {
  const cfg = () => deps.config;
  const doFetch = (...a) => (deps.fetch ?? globalThis.fetch.bind(globalThis))(...a);
  const storage = () => deps.storage ?? globalThis.localStorage;
  const nowSec = () => Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
  const listeners = new Set();
  let refreshing = null;

  function getSession() {
    try {
      const raw = storage().getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveSession(s) {
    storage().setItem(SESSION_KEY, JSON.stringify(s));
  }

  function clearSession() {
    try {
      storage().removeItem(SESSION_KEY);
    } catch {
      /* ignore */
    }
    for (const fn of listeners) fn();
  }

  /** セッションが破棄されたとき（更新失敗・ログアウト）に呼ばれる */
  function onSignedOut(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  async function sendLoginEmail(email, redirectTo) {
    const url = `${cfg().SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(redirectTo)}`;
    let res;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { apikey: cfg().SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, create_user: true }),
      });
    } catch {
      return { ok: false, message: AUTH_MESSAGES.SEND_FAILED };
    }
    if (res.ok) return { ok: true };
    const text = await res.text().catch(() => '');
    return { ok: false, status: res.status, message: loginEmailErrorMessage(res.status, text) };
  }

  /**
   * 認証リダイレクトのハッシュを処理する。
   * @returns {{handled:boolean, error:string|null}}
   */
  function consumeRedirect(loc = deps.location ?? globalThis.location, hist = deps.history ?? globalThis.history) {
    const parsed = parseAuthHash(loc.hash);
    if (!parsed) return { handled: false, error: null };
    let error = null;
    if (parsed.access_token) {
      const s = sessionFromHash(parsed, nowSec());
      if (s) saveSession(s);
      else error = AUTH_MESSAGES.LINK_EXPIRED;
    } else if (parsed.error || parsed.error_description) {
      error = AUTH_MESSAGES.LINK_EXPIRED;
    }
    hist.replaceState(null, '', '/#/');
    return { handled: true, error };
  }

  async function refresh(session) {
    const res = await doFetch(`${cfg().SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: cfg().SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      clearSession();
      return null;
    }
    if (!res.ok) throw new Error(`refresh failed: ${res.status}`);
    const s = sessionFromTokenResponse(await res.json(), nowSec());
    if (!s) {
      clearSession();
      return null;
    }
    saveSession(s);
    return s;
  }

  async function refreshLocked(force) {
    const run = async () => {
      // 他タブが更新済みかもしれないので読み直す
      const cur = getSession();
      if (!cur) return null;
      if (!force && !needsRefresh(cur, nowSec())) return cur;
      return refresh(cur);
    };
    const locks = deps.locks ?? globalThis.navigator?.locks;
    if (locks?.request) return locks.request('auth-refresh', run);
    return run();
  }

  /**
   * 有効なアクセストークンを返す（必要なら更新）。ログアウト状態なら null。
   * @param {{force?:boolean}} opts force: 401 を受けたときに強制更新
   */
  async function getAccessToken({ force = false } = {}) {
    const s = getSession();
    if (!s) return null;
    if (!force && !needsRefresh(s, nowSec())) return s.access_token;
    if (!refreshing) {
      refreshing = refreshLocked(force).finally(() => {
        refreshing = null;
      });
    }
    const ns = await refreshing;
    return ns ? ns.access_token : null;
  }

  async function signOut() {
    const s = getSession();
    if (s) {
      try {
        await doFetch(`${cfg().SUPABASE_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: cfg().SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}` },
        });
      } catch {
        /* 失敗しても破棄 */
      }
    }
    clearSession();
  }

  return { getSession, saveSession, clearSession, onSignedOut, sendLoginEmail, consumeRedirect, getAccessToken, signOut };
}
