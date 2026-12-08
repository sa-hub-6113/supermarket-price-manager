import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireMember, adminHeaders, adminRest, userRest, bearerToken } from '../netlify/lib/supabase.mjs';
import { HttpError } from '../netlify/lib/http.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';

const env = { SUPABASE_URL: 'https://p.supabase.co/', SUPABASE_ANON_KEY: 'anon-key' };
const UID = '6f1c1f3e-0000-4000-8000-000000000001';
const reqWith = (auth) => new Request('https://x/api/scan', { method: 'POST', headers: auth === undefined ? {} : { Authorization: auth } });

function routes({ userStatus = 200, members = [{ family_id: 'fam1', role: 'member' }], memberStatus = 200 } = {}) {
  return createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: userStatus, body: userStatus === 200 ? { id: UID, email: 'a@example.com' } : { msg: 'invalid' } }) },
    { method: 'GET', url: /\/rest\/v1\/family_members/, respond: () => ({ status: memberStatus, body: members }) },
  ]);
}

async function rejectsWith(p, status, code) {
  await assert.rejects(p, (e) => e instanceof HttpError && e.status === status && e.code === code);
}

test('requireMember: ヘッダなし・形式不正・長すぎ → 401（Auth を呼ばない）', async () => {
  const f = routes();
  const deps = { env, fetch: f, log: createLog() };
  await rejectsWith(requireMember(reqWith(undefined), deps), 401, 'UNAUTHENTICATED');
  await rejectsWith(requireMember(reqWith('Basic abc'), deps), 401, 'UNAUTHENTICATED');
  await rejectsWith(requireMember(reqWith('Bearer '), deps), 401, 'UNAUTHENTICATED');
  await rejectsWith(requireMember(reqWith('Bearer a b'), deps), 401, 'UNAUTHENTICATED');
  await rejectsWith(requireMember(reqWith(`Bearer ${'a'.repeat(4097)}`), deps), 401, 'UNAUTHENTICATED');
  assert.equal(f.calls.length, 0);
  assert.equal(bearerToken(reqWith(`Bearer ${'a'.repeat(4096)}`)), 'a'.repeat(4096));
});

test('requireMember: /auth/v1/user 401 → 401、通信失敗も 401', async () => {
  await rejectsWith(requireMember(reqWith('Bearer tok'), { env, fetch: routes({ userStatus: 401 }) }), 401, 'UNAUTHENTICATED');
  const f = createMockFetch([{ url: /auth/, respond: () => new TypeError('network') }]);
  await rejectsWith(requireMember(reqWith('Bearer tok'), { env, fetch: f }), 401, 'UNAUTHENTICATED');
});

test('requireMember: 所属なし → 403 NOT_MEMBER', async () => {
  await rejectsWith(requireMember(reqWith('Bearer tok'), { env, fetch: routes({ members: [] }) }), 403, 'NOT_MEMBER');
});

test('requireMember: 正常（ユーザー JWT で family_members を問い合わせる）', async () => {
  const f = routes();
  const m = await requireMember(reqWith('Bearer tok.en-1'), { env, fetch: f });
  assert.deepEqual(m, { userId: UID, email: 'a@example.com', familyId: 'fam1', role: 'member', token: 'tok.en-1' });
  const [auth, rest] = f.calls;
  assert.equal(auth.headers.apikey, 'anon-key');
  assert.equal(auth.headers.authorization, 'Bearer tok.en-1');
  assert.ok(auth.signal instanceof AbortSignal);
  assert.equal(rest.headers.authorization, 'Bearer tok.en-1');
  assert.equal(rest.headers.apikey, 'anon-key');
  const sp = new URL(rest.url).searchParams;
  assert.equal(sp.get('user_id'), `eq.${UID}`);
  assert.equal(sp.get('select'), 'family_id,role');
  assert.equal(sp.get('limit'), '1');
  assert.ok(rest.url.startsWith('https://p.supabase.co/rest/v1/family_members?'));
});

test('requireMember: family_members が 401 → 401、5xx → 502', async () => {
  await rejectsWith(requireMember(reqWith('Bearer t'), { env, fetch: routes({ memberStatus: 401, members: {} }) }), 401, 'UNAUTHENTICATED');
  await rejectsWith(requireMember(reqWith('Bearer t'), { env, fetch: routes({ memberStatus: 500, members: {} }) }), 502, 'UPSTREAM_ERROR');
});

test('requireMember: 環境変数不足は 500 SERVER_MISCONFIG（変数名はログのみ）', async () => {
  const log = createLog();
  await rejectsWith(requireMember(reqWith('Bearer t'), { env: { SUPABASE_URL: 'https://p.supabase.co' }, fetch: routes(), log }), 500, 'SERVER_MISCONFIG');
  assert.ok(log.lines.some(([k, l]) => k === 'error' && l.includes('SUPABASE_ANON_KEY')));
});

test('adminHeaders: eyJ…（旧 JWT 形式）は Authorization あり、sb_secret_… は apikey のみ', () => {
  assert.deepEqual(adminHeaders('eyJhbGciOi.x.y'), { apikey: 'eyJhbGciOi.x.y', Authorization: 'Bearer eyJhbGciOi.x.y' });
  assert.deepEqual(adminHeaders('sb_secret_abc'), { apikey: 'sb_secret_abc' });
});

test('adminRest / userRest: URL・ヘッダ・本文', async () => {
  const f = createMockFetch([{ url: /rest/, respond: (c) => ({ status: 200, body: { echo: c.json ?? null } }) }]);
  const a = adminRest('sb_secret_x', { supabaseUrl: 'https://p.supabase.co', fetch: f });
  const r = await a('system_heartbeat', { method: 'PATCH', params: { id: 'eq.1' }, body: { x: 1 }, prefer: 'return=minimal' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, { echo: { x: 1 } });
  assert.equal(f.calls[0].url, 'https://p.supabase.co/rest/v1/system_heartbeat?id=eq.1');
  assert.equal(f.calls[0].headers.prefer, 'return=minimal');
  assert.equal(f.calls[0].headers.authorization, undefined);
  const u = userRest('tok', { supabaseUrl: 'https://p.supabase.co', anonKey: 'anon', fetch: f });
  await u('stores');
  assert.equal(f.calls[1].headers.authorization, 'Bearer tok');
});
