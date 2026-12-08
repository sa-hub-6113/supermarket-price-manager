import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthHash, decodeJwtPayload, sessionFromHash, sessionFromTokenResponse, needsRefresh } from '../public/js/lib/auth-session.js';
import { createAuthClient, loginEmailErrorMessage, AUTH_MESSAGES, SESSION_KEY } from '../public/js/api/auth.js';
import { createMockFetch, fakeJwt } from './helpers/mock-fetch.mjs';

const UID = '6f1c1f3e-0000-4000-8000-000000000001';
const AT = fakeJwt({ sub: UID, email: 'a@example.com', exp: 2000003600, role: 'authenticated' });

test('parseAuthHash: access_token', () => {
  const p = parseAuthHash(`#access_token=${AT}&expires_at=2000003600&expires_in=3600&refresh_token=rt1&token_type=bearer&type=magiclink`);
  assert.equal(p.access_token, AT);
  assert.equal(p.refresh_token, 'rt1');
  assert.equal(p.expires_at, '2000003600');
  assert.equal(p.type, 'magiclink');
});

test('parseAuthHash: error', () => {
  const p = parseAuthHash('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
  assert.equal(p.error, 'access_denied');
  assert.equal(p.error_code, 'otp_expired');
  assert.equal(p.error_description, 'Email link is invalid or has expired');
});

test('parseAuthHash: 通常のルートは null', () => {
  assert.equal(parseAuthHash('#/products'), null);
  assert.equal(parseAuthHash(''), null);
  assert.equal(parseAuthHash(null), null);
});

test('decodeJwtPayload: base64url・パディングなし', () => {
  const p = decodeJwtPayload(AT);
  assert.equal(p.sub, UID);
  assert.equal(p.email, 'a@example.com');
  // '-' '_' を含む base64url（? と > を含む値で生成）
  const tok = fakeJwt({ sub: 'x', email: 'a+b@example.com', s: '>>>???' });
  assert.ok(/[-_]/.test(tok.split('.')[1]));
  assert.equal(decodeJwtPayload(tok).s, '>>>???');
  // 日本語を含んでも UTF-8 としてデコードできる
  assert.equal(decodeJwtPayload(fakeJwt({ sub: 'x', name: 'たろう' })).name, 'たろう');
});

test('decodeJwtPayload: 壊れた入力は null', () => {
  for (const bad of [null, '', 'abc', 'a.b', 'a.!!!.c', 'a..c', `a.${Buffer.from('[1,2]').toString('base64url')}.c`, `a.${Buffer.from('not json').toString('base64url')}.c`, 'a.b.c.d']) {
    assert.equal(decodeJwtPayload(bad), null, String(bad));
  }
});

test('sessionFromHash: user は JWT の sub / email から', () => {
  const s = sessionFromHash(parseAuthHash(`#access_token=${AT}&expires_at=2000003600&refresh_token=rt1`), 2000000000);
  assert.deepEqual(s, { access_token: AT, refresh_token: 'rt1', expires_at: 2000003600, user: { id: UID, email: 'a@example.com' } });
  // expires_at がなければ expires_in から
  assert.equal(sessionFromHash({ access_token: AT, refresh_token: 'r', expires_in: '3600' }, 100).expires_at, 3700);
  // どちらもなければ JWT の exp
  assert.equal(sessionFromHash({ access_token: AT, refresh_token: 'r' }, 100).expires_at, 2000003600);
  assert.equal(sessionFromHash({ access_token: 'broken', refresh_token: 'r' }, 100), null);
  assert.equal(sessionFromHash({ access_token: AT }, 100), null); // refresh_token なし
  assert.equal(sessionFromHash({ error: 'x' }, 100), null);
});

test('sessionFromTokenResponse', () => {
  const s = sessionFromTokenResponse({ access_token: AT, refresh_token: 'rt2', expires_in: 3600, user: { id: UID, email: 'old@example.com' } }, 1000);
  assert.equal(s.expires_at, 4600);
  assert.equal(s.user.email, 'a@example.com'); // JWT 優先
  assert.equal(sessionFromTokenResponse(null, 1), null);
  assert.equal(sessionFromTokenResponse({}, 1), null);
});

test('needsRefresh 境界', () => {
  const s = { expires_at: 1000 };
  assert.equal(needsRefresh(s, 939), false);
  assert.equal(needsRefresh(s, 940), true);
  assert.equal(needsRefresh(s, 989, 10), false);
  assert.equal(needsRefresh(s, 990, 10), true);
  assert.equal(needsRefresh(null, 0), true);
  assert.equal(needsRefresh({}, 0), true);
});

// ---- api/auth.js（fetch・storage をモック）----
function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
const config = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'anon' };

test('loginEmailErrorMessage: 未招待・429・その他', () => {
  assert.equal(loginEmailErrorMessage(403, ''), AUTH_MESSAGES.NOT_INVITED);
  assert.equal(loginEmailErrorMessage(422, '{"msg":"このメールアドレスは招待されていません"}'), AUTH_MESSAGES.NOT_INVITED);
  assert.equal(loginEmailErrorMessage(429, ''), AUTH_MESSAGES.RATE_LIMITED);
  assert.equal(loginEmailErrorMessage(400, 'For security purposes, you can only request this after 42 seconds.'), AUTH_MESSAGES.RATE_LIMITED);
  assert.equal(loginEmailErrorMessage(500, ''), AUTH_MESSAGES.SEND_FAILED);
});

test('sendLoginEmail: redirect_to をエンコードし create_user:true を送る', async () => {
  const f = createMockFetch([{ method: 'POST', url: /\/auth\/v1\/otp/, respond: () => ({ status: 200, body: {} }) }]);
  const a = createAuthClient({ config, fetch: f, storage: memStorage() });
  assert.deepEqual(await a.sendLoginEmail('a@example.com', 'https://x.netlify.app/'), { ok: true });
  assert.equal(f.calls[0].url, 'https://p.supabase.co/auth/v1/otp?redirect_to=https%3A%2F%2Fx.netlify.app%2F');
  assert.deepEqual(f.calls[0].json, { email: 'a@example.com', create_user: true });
  assert.equal(f.calls[0].headers.apikey, 'anon');
});

test('sendLoginEmail: 403 / 429 / ネットワークエラー', async () => {
  for (const [status, msg] of [[403, AUTH_MESSAGES.NOT_INVITED], [429, AUTH_MESSAGES.RATE_LIMITED], [500, AUTH_MESSAGES.SEND_FAILED]]) {
    const f = createMockFetch([{ url: /otp/, respond: () => ({ status, body: { msg: 'x' } }) }]);
    const r = await createAuthClient({ config, fetch: f, storage: memStorage() }).sendLoginEmail('a@b.cd', 'https://x/');
    assert.equal(r.ok, false);
    assert.equal(r.message, msg);
  }
  const f = createMockFetch([{ url: /otp/, respond: () => new TypeError('offline') }]);
  assert.equal((await createAuthClient({ config, fetch: f, storage: memStorage() }).sendLoginEmail('a@b.cd', 'https://x/')).ok, false);
});

test('consumeRedirect: セッション保存とハッシュ消去', () => {
  const st = memStorage();
  const replaced = [];
  const a = createAuthClient({ config, storage: st, now: () => 2000000000 * 1000 });
  const r = a.consumeRedirect({ hash: `#access_token=${AT}&expires_at=2000003600&refresh_token=rt1` }, { replaceState: (...x) => replaced.push(x) });
  assert.deepEqual(r, { handled: true, error: null });
  assert.equal(a.getSession().user.id, UID);
  assert.deepEqual(replaced[0], [null, '', '/#/']);
  const r2 = a.consumeRedirect({ hash: '#error=access_denied&error_description=expired' }, { replaceState: (...x) => replaced.push(x) });
  assert.equal(r2.error, AUTH_MESSAGES.LINK_EXPIRED);
  assert.equal(replaced.length, 2);
  assert.deepEqual(a.consumeRedirect({ hash: '#/products' }, { replaceState: () => assert.fail() }), { handled: false, error: null });
});

test('getAccessToken: 期限内はそのまま、期限切れ間近は更新、400 でセッション破棄', async () => {
  const st = memStorage();
  let nowMs = 2000000000 * 1000;
  const NEW_AT = fakeJwt({ sub: UID, email: 'a@example.com', exp: 2000007200 });
  let status = 200;
  const f = createMockFetch([{ method: 'POST', url: /grant_type=refresh_token/, respond: () => (status === 200 ? { status, body: { access_token: NEW_AT, refresh_token: 'rt2', expires_in: 3600 } } : { status, body: {} }) }]);
  const a = createAuthClient({ config, fetch: f, storage: st, now: () => nowMs, locks: null });
  st.setItem(SESSION_KEY, JSON.stringify({ access_token: AT, refresh_token: 'rt1', expires_at: 2000003600, user: { id: UID } }));
  assert.equal(await a.getAccessToken(), AT);
  assert.equal(f.calls.length, 0);
  nowMs = (2000003600 - 30) * 1000;
  assert.equal(await a.getAccessToken(), NEW_AT);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].json, { refresh_token: 'rt1' });
  assert.equal(a.getSession().refresh_token, 'rt2');
  // 強制更新で 400 → 破棄 → onSignedOut
  status = 400;
  let signedOut = 0;
  a.onSignedOut(() => signedOut++);
  assert.equal(await a.getAccessToken({ force: true }), null);
  assert.equal(a.getSession(), null);
  assert.equal(signedOut, 1);
});

test('signOut: 失敗してもローカルを破棄', async () => {
  const st = memStorage();
  st.setItem(SESSION_KEY, JSON.stringify({ access_token: AT, refresh_token: 'r', expires_at: 1, user: { id: UID } }));
  const f = createMockFetch([{ url: /logout/, respond: () => new TypeError('offline') }]);
  const a = createAuthClient({ config, fetch: f, storage: st });
  await a.signOut();
  assert.equal(a.getSession(), null);
  assert.equal(f.calls[0].headers.authorization, `Bearer ${AT}`);
});
