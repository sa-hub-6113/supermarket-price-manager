// P3: POST /api/push-test（netlify/lib/push-test-handler.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPushTestHandler } from '../netlify/lib/push-test-handler.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';
import { vapidEnv, makeSub } from './helpers/push-keys.mjs';

const UID = '6f1c1f3e-0000-4000-8000-000000000001';
const TOKEN = 'user.jwt.TOKEN';
const NOW = new Date('2026-12-09T03:00:00.000Z');
const baseEnv = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'anon-key' };

function routes({ subs = [], pushStatus = () => 201, deleteStatus = 204, allowed = true } = {}) {
  return createMockFetch([
    { method: 'POST', url: /\/rest\/v1\/rpc\/push_test_reserve$/, respond: () => ({ status: 200, body: allowed }) },
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: 200, body: { id: UID, email: 'a@example.com' } }) },
    { method: 'GET', url: /\/rest\/v1\/family_members/, respond: () => ({ status: 200, body: [{ family_id: 'fam1', role: 'member' }] }) },
    { method: 'GET', url: /\/rest\/v1\/push_subscriptions/, respond: () => ({ status: 200, body: subs }) },
    { method: 'DELETE', url: /\/rest\/v1\/push_subscriptions/, respond: () => ({ status: deleteStatus }) },
    { method: 'POST', url: /^https:\/\/fcm\.googleapis\.com\//, respond: (c) => ({ status: pushStatus(c) }) },
  ]);
}

async function run(fetch, { env, method = 'POST', auth = `Bearer ${TOKEN}`, log = createLog() } = {}) {
  const h = createPushTestHandler({ env, fetch, now: () => NOW, log });
  const res = await h(new Request('https://x/api/push-test', { method, headers: auth ? { Authorization: auth } : {}, body: method === 'POST' ? '{}' : undefined }));
  return { status: res.status, body: await res.json(), log };
}

test('POST 以外 405、トークンなし 401', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  assert.equal((await run(routes(), { env, method: 'GET' })).status, 405);
  assert.equal((await run(routes(), { env, auth: null })).body.error.code, 'UNAUTHENTICATED');
});

test('購読 0 件なら results: []（本人分だけをユーザー JWT で問い合わせる）', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  const f = routes();
  const r = await run(f, { env });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, results: [] });
  const q = f.calls.find((c) => c.url.includes('/rest/v1/push_subscriptions'));
  assert.equal(q.headers.authorization, `Bearer ${TOKEN}`); // service role ではない
  assert.equal(q.headers.apikey, 'anon-key');
  assert.equal(new URL(q.url).searchParams.get('user_id'), `eq.${UID}`);
  assert.equal(new URL(q.url).searchParams.get('select'), 'id,endpoint,p256dh,auth');
});

test('各購読へテスト通知を送り、410 の購読を DELETE する。FCM 以外には送らない', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  const subs = [await makeSub('s1'), await makeSub('s2'), await makeSub('s3', 'https://evil.example.com/push')];
  const f = routes({ subs, pushStatus: (c) => (c.url.endsWith('/s2') ? 410 : 201) });
  const r = await run(f, { env });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results.map((x) => [x.endpointHost, x.status, x.ok, Boolean(x.removed)]), [
    ['fcm.googleapis.com', 201, true, false],
    ['fcm.googleapis.com', 410, false, true],
    ['evil.example.com', 0, false, false],
  ]);
  const posts = f.calls.filter((c) => c.method === 'POST' && c.url.startsWith('https://fcm'));
  assert.equal(posts.length, 2);
  assert.ok(!f.calls.some((c) => c.url.includes('evil.example.com')));
  assert.equal(posts[0].headers.ttl, '600');
  assert.match(posts[0].headers.authorization, /^vapid t=/);
  const del = f.calls.find((c) => c.method === 'DELETE');
  assert.equal(new URL(del.url).searchParams.get('id'), 'in.(s2)');
  assert.equal(del.headers.authorization, `Bearer ${TOKEN}`); // 本人の行なので RLS で消せる
});

test('VAPID 未設定・不正は 500 SERVER_MISCONFIG（秘密鍵をログ・応答に出さない）', async () => {
  const log = createLog();
  const r = await run(routes(), { env: baseEnv, log });
  assert.equal(r.status, 500);
  assert.equal(r.body.error.code, 'SERVER_MISCONFIG');
  const v = await vapidEnv();
  const r2 = await run(routes(), { env: { ...baseEnv, ...v, VAPID_PRIVATE_KEY: (await vapidEnv()).VAPID_PRIVATE_KEY }, log });
  assert.equal(r2.body.error.code, 'SERVER_MISCONFIG');
  assert.ok(!log.lines.some(([, l]) => l.includes(v.VAPID_PRIVATE_KEY)));
});

test('購読の取得に失敗したら 502 UPSTREAM_ERROR', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  const f = createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: 200, body: { id: UID } }) },
    { method: 'GET', url: /family_members/, respond: () => ({ status: 200, body: [{ family_id: 'f', role: 'member' }] }) },
    { method: 'GET', url: /push_subscriptions/, respond: () => ({ status: 404, body: { code: '42P01' } }) },
  ]);
  const r = await run(f, { env });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'UPSTREAM_ERROR');
});

test('サーバー側の間隔制限: push_test_reserve が false なら 429 PUSH_TEST_COOLDOWN（送らない）（レビュー P3 L-8）', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  const f = routes({ subs: [await makeSub('s1')], allowed: false });
  const r = await run(f, { env });
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'PUSH_TEST_COOLDOWN');
  assert.ok(!f.calls.some((c) => c.url.startsWith('https://fcm')));
  const rpc = f.calls.find((c) => c.url.endsWith('/rpc/push_test_reserve'));
  assert.equal(rpc.headers.authorization, `Bearer ${TOKEN}`);
});

test('401/403（VAPID の鍵が合わない）は rejected として返し、購読は消さない（レビュー P3 M-1）', async () => {
  const env = { ...baseEnv, ...(await vapidEnv()) };
  const f = routes({ subs: [await makeSub('s1')], pushStatus: () => 403 });
  const r = await run(f, { env });
  assert.deepEqual(r.body.results.map((x) => [x.status, x.ok, Boolean(x.rejected), Boolean(x.removed)]), [[403, false, true, false]]);
  assert.ok(!f.calls.some((c) => c.method === 'DELETE'));
});
